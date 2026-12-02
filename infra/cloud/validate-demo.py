#!/usr/bin/env python3
"""Check deployment wiring and safety invariants without AWS access."""

import ast
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import demo

HERE = Path(__file__).resolve().parent
TEMPLATES = {name: json.loads((HERE / f"{file}.json").read_text(encoding="utf-8"))
             for name, file in demo.STACKS.items()}


def check(condition, message):
    if not condition:
        raise AssertionError(message)


def template_checks():
    for file in HERE.glob("*.py"):
        ast.parse(file.read_text(encoding="utf-8"), str(file))
    for name, template in TEMPLATES.items():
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
    expiry = TEMPLATES["expiry"]["Resources"]
    schedule = expiry["Expiry"]["Properties"]
    check(schedule["ScheduleExpression"] == demo.EXPRESSION and
          schedule["ScheduleExpressionTimezone"] == "UTC" and
          schedule["FlexibleTimeWindow"] == {"Mode": "OFF"}, "Expiry does not match operator verification")
    definition = expiry["TeardownMachine"]["Properties"]["Definition"]
    states = definition["States"]
    names = states["Initialize"]["Result"]
    check(set(names) == {demo.stack_name(k) for k in demo.STACKS if k != "expiry"}, "Teardown stack scope differs")
    check(names[:2] == ["fixit-demo-services", "fixit-demo-ingress"] and names[-1] == "fixit-demo-network",
          "Invalid dependency order")
    role = expiry["TeardownRole"]["Properties"]["Policies"][0]["PolicyDocument"]["Statement"]
    scope = {x["Fn::Sub"].split(":stack/", 1)[1] for x in role[0]["Resource"]}
    check(scope == {name + "/*" for name in names}, "Delete IAM scope differs from teardown")
    check(states["DeleteStacks"]["MaxConcurrency"] == 1, "Stack deletion must be sequential")
    ingress = TEMPLATES["ingress"]["Resources"]
    headers = ingress["ApiOriginRequestPolicy"]["Properties"]["OriginRequestPolicyConfig"]["HeadersConfig"]
    check(headers == {"HeaderBehavior": "allExcept", "Headers": ["Host"]},
          "CloudFront must forward browser headers while replacing Host")

    def graph(entry, nodes):
        seen = set()

        def visit(state):
            if state in seen:
                return
            seen.add(state)
            node = nodes[state]
            for key in ("Next", "Default"):
                if key in node:
                    visit(node[key])
            for edge in node.get("Choices", []) + node.get("Catch", []):
                visit(edge["Next"])

        visit(entry)
        check(seen == nodes.keys(), "Unreachable workflow states")

    graph(definition["StartAt"], states)
    graph("Describe", states["DeleteStacks"]["ItemProcessor"]["States"])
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


def wiring_check():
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
        return {name: "test-" + name for name in TEMPLATES[key].get("Outputs", {})}

    args = SimpleNamespace(pg_version="17.12", domain="demo.example.invalid", origin="edge.example.invalid", zone="ZEXAMPLE", blocklist=None)
    with patch.multiple(demo, validate_local=lambda: None, check_window=lambda: None,
                        describe_stack=lambda _: base, outputs=lambda value: value,
                        blocklist_file=lambda _: None,
                        owned_stack=lambda *_a, **_k: None, deploy=deploy,
                        preflight=lambda *_: {key: "test-" + key for key in (
                            "VpcCidr", "InternetGatewayId", "PublicSubnetBAz", "CloudFrontPrefixListId")},
                        verify_schedule=lambda _: events.append(("verified", None)),
                        image_uris=lambda *_: {f"{i}ImageDigestUri": "test-" + i for i in (
                            *demo.SERVICES, "Migration", "DbAdmin")},
                        provision_pki=lambda *_: None, write_database_urls=lambda _: None,
                        provision_demo_admin_password=lambda _: None,
                        wait_services=lambda _v, names: events.append(("wait", names)),
                        run_database_task=lambda _v, key: events.append(("db", key))):
        with patch.object(demo.subprocess, "run"), patch.object(demo.subprocess, "check_output", return_value="test"):
            demo.deploy_demo(args, "000000000000")
    check(events[:2] == [("expiry", None), ("verified", None)], "Scheduler must be verified before networking")
    check(events[-5:] == [("services", "0"), ("wait", ("Mongo", "Nats")), ("services", "1"),
                         ("wait", demo.SERVICES), ("verified", None)], "Unexpected service start order")
    check([v for k, v in events if k == "db"] == [
        "DbBootstrap", "DbSetPasswords", "Migration", "DbApplyGrants", "DemoAdmin"],
        "Unexpected database initialization order")


if __name__ == "__main__":
    template_checks()
    wiring_check()
    print("PASS: template references and sizes, teardown state graph and IAM, service protections, mocked deployment wiring.")
