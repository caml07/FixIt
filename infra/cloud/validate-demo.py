#!/usr/bin/env python3
"""Check deployment wiring and safety invariants without AWS access."""

import argparse
import ast
from copy import deepcopy
import json
from pathlib import Path
import re
from types import SimpleNamespace
from unittest.mock import patch

import demo

HERE = Path(__file__).resolve().parent
TEMPLATES = {name: json.loads((HERE / f"{file}.json").read_text(encoding="utf-8"))
             for name, file in demo.STACKS.items()}
FOUNDATION_CIDR = json.loads((HERE.parent / "cloudformation" / "foundation.json").read_text(
    encoding="utf-8"))["Resources"]["Vpc"]["Properties"]["CidrBlock"]


def check(condition, message):
    if not condition:
        raise AssertionError(message)


def reject_template_nulls(node, path):
    check(node is not None, f"{path}: CloudFormation template contains a literal null")
    if isinstance(node, dict):
        for key, value in node.items():
            reject_template_nulls(value, f"{path}/{key}")
    elif isinstance(node, list):
        for index, value in enumerate(node):
            reject_template_nulls(value, f"{path}/{index}")


def teardown_definition_string(properties):
    check("Definition" not in properties, "Use DefinitionString to preserve ASL nulls in CloudFormation")
    check(properties["DefinitionSubstitutions"] == {"Partition": {"Ref": "AWS::Partition"}},
          "Unexpected teardown ASL substitutions")
    separator, lines = properties["DefinitionString"]["Fn::Join"]
    return separator.join(lines).replace("${Partition}", "aws")


def parse_asl(text):
    def unique_keys(pairs):
        obj = {}
        for key, value in pairs:
            check(key not in obj, f"Duplicate JSON key in ASL: {key!r}")
            obj[key] = value
        return obj

    return json.loads(text, object_pairs_hook=unique_keys)


def validate_state_graph(definition):
    locations = {}

    def validate_scope(scope, path):
        states = scope["States"]
        start = scope.get("StartAt")
        check(isinstance(start, str) and start in states,
              f"{path}/StartAt: invalid local state target {start!r}")
        targets = {}
        for name, state in states.items():
            where = f"{path}/States/{name}"
            check(name not in locations,
                  f"{where}: duplicate state name {name!r} (first declared at {locations.get(name)})")
            locations[name] = where
            refs = [(key, state[key]) for key in ("Next", "Default") if key in state]
            for key in ("Choices", "Catch"):
                refs.extend((f"{key}/{index}/Next", rule.get("Next"))
                            for index, rule in enumerate(state.get(key, [])))
            for key, target in refs:
                check(isinstance(target, str) and target in states,
                      f"{where}/{key}: invalid local state target {target!r}")
            targets[name] = [target for _, target in refs]
            for key in ("ItemProcessor", "Iterator"):
                if key in state:
                    validate_scope(state[key], f"{where}/{key}")
            for index, branch in enumerate(state.get("Branches", [])):
                validate_scope(branch, f"{where}/Branches/{index}")

        seen = set()
        pending = [start]
        while pending:
            name = pending.pop()
            if name not in seen:
                seen.add(name)
                pending.extend(targets[name])
        check(seen == states.keys(), f"{path}/States: unreachable states {sorted(states.keys() - seen)}")

    validate_scope(definition, "")


def network_cidr_checks():
    pattern = TEMPLATES["network"]["Parameters"]["VpcCidr"]["AllowedPattern"]
    for cidr in (FOUNDATION_CIDR, "10.255.255.240/28", "172.16.0.0/16", "172.31.0.0/24", "192.168.1.0/24"):
        check(re.fullmatch(pattern, cidr) is not None, f"VpcCidr must accept {cidr}")
    for cidr in ("10.", "10.20.0.0", "10.256.0.0/16", "10.20.256.0/16", "10.20.0.256/16",
                 "10.20.0.0/15", "10.20.0.0/29", "10.20.0.0/16extra", " 10.20.0.0/16",
                 "172.15.0.0/16", "172.32.0.0/16", "192.169.0.0/16", "8.8.0.0/16", "fd00::/16"):
        check(re.fullmatch(pattern, cidr) is None, f"VpcCidr must reject {cidr}")


def template_checks():
    for file in HERE.glob("*.py"):
        ast.parse(file.read_text(encoding="utf-8"), str(file))
    for file in (HERE.parent / "cloudformation").glob("*.json"):
        reject_template_nulls(json.loads(file.read_text(encoding="utf-8")), file.name)
    for name, template in TEMPLATES.items():
        reject_template_nulls(template, demo.STACKS[name] + ".json")
        check((HERE / f"{demo.STACKS[name]}.json").stat().st_size <= 51200, f"{name}: inline template exceeds 51,200 bytes")
        ids = set(template.get("Parameters", {})) | set(template["Resources"])

        def walk(node):
            if isinstance(node, list):
                for child in node:
                    walk(child)
            if isinstance(node, dict):
                if "Ref" in node:
                    check(node["Ref"] in ids or node["Ref"].startswith("AWS::"),
                          f"{name}: invalid Ref {node['Ref']}")
                if isinstance(node.get("Fn::GetAtt"), list):
                    check(node["Fn::GetAtt"][0] in template["Resources"], f"{name}: invalid GetAtt")
                for child in node.values():
                    walk(child)

        walk(template)
    network_cidr_checks()
    expiry = TEMPLATES["expiry"]["Resources"]
    schedule = expiry["Expiry"]["Properties"]
    check(schedule["ScheduleExpression"] == demo.EXPRESSION and
          schedule["ScheduleExpressionTimezone"] == "UTC" and
          schedule["FlexibleTimeWindow"] == {"Mode": "OFF"}, "Expiry does not match operator verification")
    definition = parse_asl(teardown_definition_string(expiry["TeardownMachine"]["Properties"]))
    validate_state_graph(definition)
    states = definition["States"]
    processor = states["DeleteStacks"]["ItemProcessor"]
    teardown_steps = processor["States"]
    for name in ("Delete", "DisableIngress"):
        step = teardown_steps[name]
        check("ResultPath" in step and step["ResultPath"] is None,
              f"{name} must discard its result and preserve the stack name in the input")
    for name, action in (("Describe", "describeStacks"), ("Delete", "deleteStack"),
                         ("Poll", "describeStacks"), ("DisableIngress", "updateStack")):
        check(teardown_steps[name]["Resource"] == f"arn:aws:states:::aws-sdk:cloudformation:{action}",
              f"{name}: invalid CloudFormation SDK integration ARN")
    names = states["Initialize"]["Result"]
    check(set(names) == {demo.stack_name(k) for k in demo.STACKS if k != "expiry"}, "Teardown stack scope differs")
    check(names[:2] == ["fixit-demo-services", "fixit-demo-ingress"] and names[-1] == "fixit-demo-network",
          "Invalid dependency order")
    role = expiry["TeardownRole"]["Properties"]["Policies"][0]["PolicyDocument"]["Statement"]
    scope = {x["Fn::Sub"].split(":stack/", 1)[1] for x in role[0]["Resource"]}
    check(scope == {name + "/*" for name in names}, "Delete IAM scope differs from teardown")
    check(states["DeleteStacks"]["MaxConcurrency"] == 1, "Stack deletion must be sequential")
    ingress = TEMPLATES["ingress"]["Resources"]
    policy = ingress["ApiOriginRequestPolicy"]["Properties"]["OriginRequestPolicyConfig"]
    headers = policy["HeadersConfig"]
    check(headers == {"HeaderBehavior": "allExcept", "Headers": ["Host"]},
          "CloudFront must forward browser headers while replacing Host")
    check(policy["CookiesConfig"] == {"CookieBehavior": "all"} and
          policy["QueryStringsConfig"] == {"QueryStringBehavior": "all"},
          "CloudFront must forward sessions and Socket.IO query parameters")
    distribution = ingress["WebDistribution"]["Properties"]["DistributionConfig"]
    check(distribution["ViewerCertificate"] == {"CloudFrontDefaultCertificate": True}
          and not distribution.get("Aliases"), "The viewer must use the default CloudFront certificate")
    default = distribution["DefaultCacheBehavior"]
    check(default["CachePolicyId"] == "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"
          and all(b["ViewerProtocolPolicy"] == "https-only"
                  for b in [default, *distribution["CacheBehaviors"]]),
          "Viewer HTTPS and uncached application routes are required")
    origin, = distribution["Origins"]
    check(origin["DomainName"] == {"Fn::GetAtt": ["ApplicationLoadBalancer", "DNSName"]} and
          origin["CustomOriginConfig"] == {"OriginProtocolPolicy": "http-only", "HTTPPort": 80},
          "CloudFront must reach the generated ALB DNS name on port 80")
    listener = ingress["HttpListener"]["Properties"]
    rule = ingress["CloudFrontOriginRule"]["Properties"]
    header, = origin["OriginCustomHeaders"]
    check(listener["Protocol"] == "HTTP" and listener["Port"] == 80 and
          listener["DefaultActions"][0]["FixedResponseConfig"]["StatusCode"] == "403" and
          rule["ListenerArn"] == {"Ref": "HttpListener"} and
          rule["Conditions"] == [{"Field": "http-header", "HttpHeaderConfig": {
              "HttpHeaderName": header["HeaderName"], "Values": [header["HeaderValue"]]}}],
          "The origin listener must reject requests without the matching CloudFront header")
    network = TEMPLATES["network"]["Resources"]
    alb_group = {"Fn::GetAtt": ["AlbSecurityGroup", "GroupId"]}
    rules = [r["Properties"] for r in network.values() if r["Type"] == "AWS::EC2::SecurityGroupIngress"
             and r["Properties"]["GroupId"] == alb_group]
    check(rules == [{"GroupId": alb_group, "IpProtocol": "tcp", "FromPort": 80, "ToPort": 80,
                     "SourcePrefixListId": {"Ref": "CloudFrontPrefixListId"}}]
          and not network["AlbSecurityGroup"]["Properties"].get("SecurityGroupIngress"),
          "The ALB must accept ingress only from the CloudFront origin-facing prefix list")
    attrs = ingress["ApplicationLoadBalancer"]["Properties"]["LoadBalancerAttributes"]
    check({"Key": "deletion_protection.enabled", "Value": "false"} in attrs,
          "ALB deletion protection must not block teardown")
    check(not any(r["Type"].startswith(("AWS::Route53::", "AWS::CertificateManager::"))
                  for r in ingress.values()), "Ingress must not require a domain or certificate")
    disable = teardown_steps["DisableIngress"]["Parameters"]
    check({p["ParameterKey"] for p in disable["Parameters"]} == set(TEMPLATES["ingress"]["Parameters"]),
          "The teardown stack update must match the domain-free ingress parameters")
    task_resources = TEMPLATES["tasks"]["Resources"]
    for service, variable in (("Auth", "AUTH_PUBLIC_ORIGIN"), ("Tickets", "TICKETS_PUBLIC_ORIGIN"),
                              ("Chat", "PUBLIC_ORIGIN")):
        container = task_resources[service + "Task"]["Properties"]["ContainerDefinitions"][0]
        check({"Name": variable, "Value": {"Ref": "PublicOrigin"}} in container["Environment"],
              f"{service} must receive the CloudFront viewer origin")

    service = TEMPLATES["services"]["Resources"]
    check(not any(r["Type"] == "AWS::ECS::Cluster" for r in service.values()), "Demo creates a new cluster")
    for name in demo.SERVICES:
        spec = service[name + "Service"]["Properties"]
        check(spec["Cluster"] == {"Ref": "FoundationClusterName"}, f"{name}: not using foundation cluster")
        check(spec["NetworkConfiguration"]["AwsvpcConfiguration"]["AssignPublicIp"] == "DISABLED",
              f"{name}: task gets a public IP")
    for task in TEMPLATES["tasks"]["Resources"].values():
        for container in task["Properties"]["ContainerDefinitions"]:
            group = container["LogConfiguration"]["Options"]["awslogs-group"]["Fn::Sub"]
            group = group.replace("${LogGroupPrefix}", "/fixit/demo")
            check(any(r["Properties"].get("LogGroupName") == group
                      for r in TEMPLATES["logs"]["Resources"].values()), f"Missing group: {group}")
    check(TEMPLATES["postgres"]["Resources"]["Database"]["DeletionPolicy"] == "Snapshot",
          "RDS snapshot would be lost")
    check(any(r.get("DeletionPolicy") == "Retain" for r in TEMPLATES["attachments"]["Resources"].values()),
          "Attachment evidence would be lost")


def wiring_check(published_release=None):
    events = []
    base = {key: "test-" + key for key in (
        "VpcId", "PublicSubnetId", "AppSubnetId", "AppRouteTableId", "DataSubnetAId", "DataSubnetBId",
        "ClusterName", "ReleaseBucketName", *(f"{s}RepositoryUri" for s in demo.SERVICES[:4]))}
    for service in demo.SERVICES[:4]:
        base[f"{service}RepositoryUri"] = f"example.invalid/fixit-{service.lower()}"

    def deploy(key, _args, values):
        events.append((key, values.get("DesiredCount")))
        missing = set(p for p, model in TEMPLATES[key].get("Parameters", {}).items()
                      if "Default" not in model) - values.keys()
        check(not missing, f"{key}: missing inputs {missing}")
        if key == "network":
            check(values["VpcCidr"] == FOUNDATION_CIDR, "Use the foundation VPC CIDR without modification")
        result = {name: "test-" + name for name in TEMPLATES[key].get("Outputs", {})}
        if key == "ingress":
            result.update(CloudFrontDomainName="dexample.cloudfront.net",
                          ViewerOrigin="https://dexample.cloudfront.net")
        if key == "tasks":
            check(values["PublicOrigin"] == "https://dexample.cloudfront.net",
                  "Task definitions must use the generated HTTPS viewer origin")
        return result

    args = SimpleNamespace(pg_version="17.12", blocklist=None, published_release=published_release)
    with (patch.multiple(demo, validate_local=lambda **_: None, check_window=lambda: None,
                        describe_stack=lambda _: base, outputs=lambda value: value,
                        blocklist_file=lambda _: None,
                        owned_stack=lambda key, **_k: {"StackStatus": "CREATE_COMPLETE", "StateMachineArn": "test-machine"}
                        if key == "expiry" and published_release else None, deploy=deploy,
                        preflight=lambda *_: {"VpcCidr": FOUNDATION_CIDR, **{key: "test-" + key for key in (
                            "InternetGatewayId", "PublicSubnetBAz", "CloudFrontPrefixListId")}},
                        verify_schedule=lambda _: events.append(("verified", None)),
                        image_uris=lambda *_: {f"{i}ImageDigestUri": "test-" + i for i in (
                            *demo.SERVICES, "Migration", "DbAdmin")},
                        provision_pki=lambda *_: None, write_database_urls=lambda _: None,
                        provision_demo_admin_password=lambda _: None,
                        wait_services=lambda _v, names: events.append(("wait", names)),
                        run_database_task=lambda _v, key: events.append(("db", key))),
          patch.object(demo, "cli", return_value=published_release) as aws):
        with patch.object(demo.subprocess, "run") as shell, patch.object(
            demo.subprocess, "check_output", return_value="test"
        ):
            demo.deploy_demo(args, "000000000000")
        if published_release:
            check(events[:2] == [("verified", None), ("network", None)] and ("expiry", None) not in events,
                  "Resume must verify and reuse the existing expiry schedule")
            check(all("publish-images.sh" not in str(call) for call in shell.call_args_list),
                  "Resume unexpectedly builds images")
            aws.assert_called_once_with("s3api", "head-object", "--bucket", base["ReleaseBucketName"],
                                        "--key", f"releases/fixit/{published_release}/web/.published",
                                        query="Metadata.release")
        else:
            check(events[:2] == [("expiry", None), ("verified", None)], "Scheduler must be verified before networking")
    check(events[-5:] == [("services", "0"), ("wait", ("Mongo", "Nats")), ("services", "1"),
                         ("wait", demo.SERVICES), ("verified", None)], "Unexpected service start order")
    check([v for k, v in events if k == "db"] == [
        "DbBootstrap", "DbSetPasswords", "Migration", "DbApplyGrants", "DemoAdmin"],
        "Unexpected database initialization order")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    formats = parser.add_mutually_exclusive_group()
    formats.add_argument("--render-expiry-template", action="store_true",
                         help="Print an offline lint copy with DefinitionString materialized for the aws partition")
    formats.add_argument("--render-teardown-asl", action="store_true",
                         help="Print the deployed ASL JSON with the aws partition substitution resolved")
    args = parser.parse_args()
    template_checks()
    if args.render_teardown_asl:
        print(teardown_definition_string(TEMPLATES["expiry"]["Resources"]["TeardownMachine"]["Properties"]))
        raise SystemExit(0)
    if args.render_expiry_template:
        template = deepcopy(TEMPLATES["expiry"])
        properties = template["Resources"]["TeardownMachine"]["Properties"]
        properties["DefinitionString"] = teardown_definition_string(properties)
        del properties["DefinitionSubstitutions"]
        print(json.dumps(template, indent=2))
        raise SystemExit(0)
    wiring_check()
    wiring_check("f" * 40)
    for domain, origin in (("origin.example.invalid", "https://origin.example.invalid"),
                           ("dexample.cloudfront.net", "http://dexample.cloudfront.net"),
                           ("dexample.cloudfront.net", "https://dother.cloudfront.net")):
        try:
            demo.viewer_origin({"CloudFrontDomainName": domain, "ViewerOrigin": origin})
        except RuntimeError:
            continue
        raise AssertionError(f"Accepted an invalid public origin: {origin}")
    print("PASS: domain-free ingress, private services, teardown scope, and mocked deployment wiring.")
