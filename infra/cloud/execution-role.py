#!/usr/bin/env python3
"""Render, provision, update, or remove the dedicated FixIt CloudFormation role."""

import argparse
import json
from pathlib import Path
import re
from time import sleep
from urllib.parse import unquote

from demo import CLOUD, FOUNDATION, STACKS, TAG, CommandError, cli, describe_stack, outputs, stack_name

ACCOUNT = "322405786227"
REGION = "us-east-1"
ROLE = "fixit-demo-cfn-execution"
POLICY_PATH = "/fixit-demo-execution/"
POLICY_NAMES = ("network", "discovery", "ingress", "iam", "runtime", "data", "secrets")
TAG_SPEC = f"Key=Deployment,Value={TAG}"
BUCKET_PATTERN = "fixit-demo-attachments-${AWS::AccountId}-${AWS::Region}"
OWNED = {"StringEquals": {"aws:ResourceTag/Deployment": TAG}}
ROLE_ARN = f"arn:aws:iam::{ACCOUNT}:role/{ROLE}"
TRUST = {"Version": "2012-10-17", "Statement": [{
    "Effect": "Allow", "Principal": {"Service": "cloudformation.amazonaws.com"},
    "Action": "sts:AssumeRole",
}]}


def template(key):
    return json.loads((CLOUD / f"{STACKS[key]}.json").read_text(encoding="utf-8"))


def compact(value):
    return json.dumps(value, separators=(",", ":"), ensure_ascii=True)


def make_policies(foundation):
    def arn(service, resource):
        return f"arn:aws:{service}:{REGION}:{ACCOUNT}:{resource}"

    def foundation_id(key, prefix):
        value = foundation.get(key, "")
        if not re.fullmatch(prefix + r"-[0-9a-f]{8,17}", value):
            raise RuntimeError(f"Invalid foundation output {key}")
        return value

    vpc = foundation_id("VpcId", "vpc")
    route = foundation_id("AppRouteTableId", "rtb")
    subnets = [foundation_id(k, "subnet") for k in
               ("PublicSubnetId", "AppSubnetId", "DataSubnetAId", "DataSubnetBId")]
    if len(set(subnets)) != len(subnets):
        raise RuntimeError("Expected four distinct foundation subnets")
    cluster = foundation.get("ClusterName", "").removeprefix(arn("ecs", "cluster/"))
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,255}", cluster):
        raise RuntimeError("Invalid foundation ECS cluster")
    if len(compact(TRUST)) > 2048:
        raise RuntimeError("Trust policy exceeds the default role trust policy limit")

    policies = {name: {"Version": "2012-10-17", "Statement": []} for name in POLICY_NAMES}

    def add(section, service, operations, resources="*", condition=None):
        actions = [f"{service}:{op}" for op in operations.split()]
        if not actions or any(not re.fullmatch(r"[a-z0-9-]+:[A-Za-z][A-Za-z0-9]+", a) for a in actions):
            raise RuntimeError(f"Invalid action list for {service}")
        if not resources or any(not r.startswith("arn:aws:") for r in
                                ([resources] if isinstance(resources, str) and resources != "*"
                                 else resources if isinstance(resources, list) else [])):
            raise RuntimeError(f"Invalid resource scope for {service}")
        statement = {"Effect": "Allow", "Action": actions, "Resource": resources}
        if condition:
            statement["Condition"] = condition
        policies[section]["Statement"].append(statement)

    ec2_types = ("subnet", "route-table", "security-group", "elastic-ip", "natgateway")
    ec2 = {kind: arn("ec2", kind + "/*") for kind in ec2_types}
    vpc_arn = arn("ec2", f"vpc/{vpc}")
    app_route = arn("ec2", f"route-table/{route}")
    region_only = {"StringEquals": {"aws:RequestedRegion": REGION}}
    add("network", "ec2", "DescribeAddresses DescribeNatGateways DescribeNetworkInterfaces "
        "DescribeRouteTables DescribeInstances DescribeSecurityGroups DescribeSecurityGroupRules "
        "DescribeNetworkAcls DescribeSubnets DescribeRegions DescribeVpcs DescribeAccountAttributes "
        "DescribeAvailabilityZones DescribeInternetGateways DescribeVpcAttribute", condition=region_only)
    for action, kind in (("CreateSubnet", "subnet"), ("CreateRouteTable", "route-table"),
                         ("CreateSecurityGroup", "security-group")):
        add("network", "ec2", action, [vpc_arn, ec2[kind]])
    add("network", "ec2", "AllocateAddress", ec2["elastic-ip"])
    add("network", "ec2", "CreateNatGateway", [ec2["natgateway"],
        arn("ec2", f"subnet/{subnets[0]}")])
    add("network", "ec2", "CreateNatGateway", ec2["elastic-ip"], OWNED)
    add("network", "ec2", "CreateTags", list(ec2.values()), {"StringEquals": {"ec2:CreateAction":
        ["AllocateAddress", "CreateSubnet", "CreateRouteTable", "CreateSecurityGroup", "CreateNatGateway"]}})
    add("network", "ec2", "CreateTags DeleteTags", list(ec2.values()), OWNED)
    for operations, kind in (("DeleteSubnet ModifySubnetAttribute", "subnet"),
        ("DeleteRouteTable", "route-table"), ("ReleaseAddress", "elastic-ip"),
        ("DeleteNatGateway", "natgateway"), ("DeleteSecurityGroup AuthorizeSecurityGroupIngress "
        "AuthorizeSecurityGroupEgress RevokeSecurityGroupIngress RevokeSecurityGroupEgress "
        "UpdateSecurityGroupRuleDescriptionsIngress UpdateSecurityGroupRuleDescriptionsEgress", "security-group")):
        add("network", "ec2", operations, ec2[kind], OWNED)
    add("network", "ec2", "CreateRoute DeleteRoute ReplaceRoute", app_route)
    add("network", "ec2", "CreateRoute DeleteRoute ReplaceRoute", ec2["route-table"], OWNED)
    add("network", "ec2", "AssociateRouteTable DisassociateRouteTable ReplaceRouteTableAssociation",
        [ec2["route-table"], ec2["subnet"]], OWNED)

    namespace, service = [arn("servicediscovery", k + "/*") for k in ("namespace", "service")]
    request_tag = {"StringEquals": {"aws:RequestTag/Deployment": TAG, "aws:RequestedRegion": REGION}}
    add("discovery", "servicediscovery", "CreatePrivateDnsNamespace", "*", request_tag)
    add("discovery", "servicediscovery", "GetOperation", [namespace, service])
    add("discovery", "servicediscovery", "GetNamespace DeleteNamespace UpdatePrivateDnsNamespace", namespace, OWNED)
    add("discovery", "servicediscovery", "CreateService", namespace, OWNED)
    add("discovery", "servicediscovery", "CreateService", service, request_tag)
    add("discovery", "servicediscovery", "GetService GetServiceAttributes UpdateService DeleteService", service, OWNED)
    # Create-time dependent tagging is authorized against */* before Cloud Map assigns an ID.
    add("discovery", "servicediscovery", "TagResource", arn("servicediscovery", "*/*"), {
        **request_tag, "ForAllValues:StringLike": {"aws:TagKeys": ["Deployment", "Project", "aws:cloudformation:*"]},
    })
    add("discovery", "servicediscovery", "TagResource UntagResource", [namespace, service], OWNED)
    # Cloud Map does not expose resource-level scoping for these provider lookups.
    add("discovery", "servicediscovery", "ListServices ListTagsForResource", condition=region_only)
    add("discovery", "route53", "CreateHostedZone", "*", {
        "ForAllValues:StringEquals": {"route53:VPCs": f"VPCId={vpc},VPCRegion={REGION}"},
        "Null": {"route53:VPCs": "false"},
    })
    add("discovery", "route53", "ListHostedZonesByName")
    add("discovery", "route53", "GetHostedZone", "arn:aws:route53:::hostedzone/*")
    add("discovery", "route53", "ChangeResourceRecordSets", "arn:aws:route53:::hostedzone/*", {
        "ForAllValues:StringLike": {"route53:ChangeResourceRecordSetsNormalizedRecordNames":
                                   ["fixit.internal", "*.fixit.internal"]},
        "Null": {"route53:ChangeResourceRecordSetsNormalizedRecordNames": "false"},
    })

    ingress = template("ingress")["Resources"]
    alb = ingress["ApplicationLoadBalancer"]["Properties"]["Name"]
    target = ingress["EdgeTargetGroup"]["Properties"]["Name"]
    alb_resources = [arn("elasticloadbalancing", resource) for resource in
                     (f"loadbalancer/app/{alb}/*", f"listener/app/{alb}/*/*",
                      f"listener-rule/app/{alb}/*/*/*", f"targetgroup/{target}/*")]
    add("ingress", "elasticloadbalancing", "DescribeLoadBalancers DescribeListeners DescribeRules "
        "DescribeTargetGroups DescribeTags DescribeLoadBalancerAttributes DescribeListenerAttributes "
        "DescribeTargetGroupAttributes DescribeTargetHealth DescribeCapacityReservation", condition=region_only)
    add("ingress", "elasticloadbalancing", "CreateLoadBalancer DeleteLoadBalancer ModifyLoadBalancerAttributes "
        "SetSubnets SetSecurityGroups SetIpAddressType CreateListener", alb_resources[0])
    add("ingress", "elasticloadbalancing", "DeleteListener ModifyListener ModifyListenerAttributes CreateRule",
        alb_resources[1])
    add("ingress", "elasticloadbalancing", "DeleteRule ModifyRule SetRulePriorities", alb_resources[2])
    add("ingress", "elasticloadbalancing", "CreateTargetGroup DeleteTargetGroup ModifyTargetGroup "
        "ModifyTargetGroupAttributes", alb_resources[3])
    add("ingress", "elasticloadbalancing", "AddTags RemoveTags", alb_resources)
    cloudfront = f"arn:aws:cloudfront::{ACCOUNT}:"
    add("ingress", "cloudfront", "CreateDistribution CreateOriginRequestPolicy")
    add("ingress", "cloudfront", "TagResource", cloudfront + "distribution/*", {
        "StringEquals": {"aws:RequestTag/Deployment": TAG}})
    add("ingress", "cloudfront", "GetDistribution GetDistributionConfig ListTagsForResource "
        "UpdateDistribution DeleteDistribution TagResource UntagResource", cloudfront + "distribution/*", OWNED)
    add("ingress", "cloudfront", "GetOriginRequestPolicy UpdateOriginRequestPolicy DeleteOriginRequestPolicy",
        cloudfront + "origin-request-policy/*")
    origin_name = template("secrets")["Resources"]["CloudFrontOriginToken"]["Properties"]["Name"]
    add("ingress", "secretsmanager", "GetSecretValue", arn("secretsmanager", f"secret:{origin_name}-??????"))

    child_roles = {k: [] for k in ("ecs", "states", "scheduler")}
    lookup_roles = {k: [] for k in ("iam", "runtime")}
    role_names = set()
    for key in STACKS:
        for logical_id, resource in template(key)["Resources"].items():
            if resource["Type"] != "AWS::IAM::Role":
                continue
            props = resource["Properties"]
            path, name = props.get("Path", ""), props.get("RoleName", "")
            match = re.fullmatch(r"/fixit-demo/(ecs|states|scheduler)/", path)
            if key not in ("iam", "expiry") or not match or (match[1] == "ecs") != (key == "iam") or (
                name == ROLE or name in role_names or
                not re.fullmatch(r"fixit-demo-[a-z0-9-]{1,53}", name)
            ):
                raise RuntimeError("Unexpected IAM child role outside the demo namespace")
            child_roles[match[1]].append(f"arn:aws:iam::{ACCOUNT}:role{path}{name}")
            role_names.add(name)
            section = "runtime" if key == "iam" and logical_id.endswith("ExecutionRole") else "iam"
            lookup_roles[section].append(f"arn:aws:iam::{ACCOUNT}:role/{name}")
    add("iam", "iam", "CreateRole DeleteRole GetRole GetRolePolicy ListAttachedRolePolicies ListRolePolicies "
        "PutRolePolicy DeleteRolePolicy TagRole UntagRole UpdateRole UpdateRoleDescription UpdateAssumeRolePolicy",
        [r for roles in child_roles.values() for r in roles])
    # The provider addresses roles by name for existence checks and inline policy cleanup.
    # Keep all other IAM writes and PassRole on the declared paths.
    for section, resources in lookup_roles.items():
        add(section, "iam", "GetRole DeleteRolePolicy", resources)
    for path, principal in (("ecs", "ecs-tasks"), ("states", "states"), ("scheduler", "scheduler")):
        add("iam", "iam", "PassRole", child_roles[path],
            {"StringEquals": {"iam:PassedToService": principal + ".amazonaws.com"}})
    for principal, name in (("ecs", "ECS"), ("elasticloadbalancing", "ElasticLoadBalancing"), ("rds", "RDS")):
        dns = principal + ".amazonaws.com"
        linked = f"arn:aws:iam::{ACCOUNT}:role/aws-service-role/{dns}/AWSServiceRoleFor{name}"
        add("iam", "iam", "CreateServiceLinkedRole", linked, {"StringEquals": {"iam:AWSServiceName": dns}})
        add("iam", "iam", "GetRole", linked)
    task_arns = [arn("ecs", f'task-definition/{r["Properties"]["Family"]}:*')
                 for r in template("tasks")["Resources"].values()]
    service_arns = [arn("ecs", f'service/{cluster}/{r["Properties"]["ServiceName"]}')
                    for r in template("services")["Resources"].values() if r["Type"] == "AWS::ECS::Service"]
    add("runtime", "ecs", "DescribeTaskDefinition DeregisterTaskDefinition", "*", region_only)
    add("runtime", "ecs", "RegisterTaskDefinition", task_arns)
    add("runtime", "ecs", "CreateService DescribeServices UpdateService DeleteService ListServiceDeployments "
        "DescribeServiceDeployments StopServiceDeployment",
        service_arns, {"ArnEquals": {"ecs:cluster": arn("ecs", f"cluster/{cluster}")}})
    add("runtime", "ecs", "DescribeServiceDeployments StopServiceDeployment",
        [item.replace(":service/", ":service-deployment/") + "/*" for item in service_arns])
    add("runtime", "ecs", "ListTagsForResource TagResource UntagResource", [*task_arns, *service_arns])
    add("runtime", "states", "CreateStateMachine DescribeStateMachine UpdateStateMachine DeleteStateMachine "
        "ListTagsForResource TagResource UntagResource", arn("states", "stateMachine:fixit-demo-teardown"))
    add("runtime", "scheduler", "CreateSchedule GetSchedule UpdateSchedule",
        arn("scheduler", "schedule/fixit-demo/fixit-demo-expiry"))
    # DeleteScheduleGroup checks permission over all schedules in the group.
    add("runtime", "scheduler", "DeleteSchedule", arn("scheduler", "schedule/fixit-demo/*"))
    add("runtime", "scheduler", "CreateScheduleGroup GetScheduleGroup DeleteScheduleGroup "
        "ListTagsForResource TagResource UntagResource", arn("scheduler", "schedule-group/fixit-demo"))

    bucket = template("attachments")["Resources"]["AttachmentsBucket"]["Properties"]["BucketName"]
    if bucket != {"Fn::Sub": BUCKET_PATTERN}:
        raise RuntimeError("Attachment bucket name no longer matches the policy")
    add("data", "s3", "CreateBucket ListBucket GetBucketAcl GetBucketTagging "
        "GetBucketVersioning GetBucketPublicAccessBlock GetBucketOwnershipControls GetEncryptionConfiguration "
        "GetAccelerateConfiguration GetLifecycleConfiguration GetAnalyticsConfiguration GetBucketCORS "
        "GetInventoryConfiguration GetBucketLogging GetMetricsConfiguration GetBucketNotification "
        "GetReplicationConfiguration GetBucketWebsite GetBucketObjectLockConfiguration GetBucketAbac "
        "GetIntelligentTieringConfiguration GetBucketMetadataTableConfiguration "
        "GetBucketPolicy PutBucketVersioning PutBucketPublicAccessBlock PutBucketOwnershipControls "
        "PutEncryptionConfiguration PutBucketTagging PutBucketPolicy ListTagsForResource TagResource UntagResource",
        f"arn:aws:s3:::fixit-demo-attachments-{ACCOUNT}-{REGION}")
    secrets = [arn("secretsmanager", f'secret:{r["Properties"]["Name"]}-??????')
               for r in template("secrets")["Resources"].values()]
    add("secrets", "secretsmanager", "CreateSecret DescribeSecret GetSecretValue UpdateSecret DeleteSecret "
        "TagResource UntagResource",
        secrets)
    add("secrets", "secretsmanager", "GetRandomPassword", "*", region_only)
    add("secrets", "secretsmanager", "CreateSecret TagResource", arn("secretsmanager", "secret:rds!db-*"))
    add("secrets", "kms", "DescribeKey", arn("kms", "key/*"), {
        "ForAnyValue:StringEquals": {"kms:ResourceAliases": ["alias/aws/rds", "alias/aws/secretsmanager"]}})
    add("secrets", "kms", "CreateGrant", arn("kms", "key/*"), {"Bool": {"kms:GrantIsForAWSResource": "true"},
        "ForAnyValue:StringEquals": {"kms:ResourceAliases": "alias/aws/rds"}})
    db = arn("rds", "db:fixit-demo-postgres")
    subnet = arn("rds", "subgrp:fixit-demo-postgres-subnets")
    parameter = arn("rds", "pg:fixit-demo-postgres-tls")
    snapshot = arn("rds", "snapshot:fixit-demo-postgres-*")
    add("data", "rds", "CreateDBInstance", [db, subnet, parameter])
    add("data", "rds", "ModifyDBInstance DeleteDBInstance RebootDBInstance", db)
    add("data", "rds", "CreateDBSnapshot", [db, snapshot])
    add("data", "rds", "CreateDBSubnetGroup ModifyDBSubnetGroup DeleteDBSubnetGroup", subnet)
    add("data", "rds", "CreateDBParameterGroup ModifyDBParameterGroup ResetDBParameterGroup DeleteDBParameterGroup",
        parameter)
    add("data", "rds", "DescribeDBInstances DescribeDBSnapshots DescribeDBInstanceAutomatedBackups "
        "DescribeDBEngineVersions DescribeEvents DescribeDBSubnetGroups DescribeDBParameterGroups "
        "DescribeDBParameters DescribeEngineDefaultParameters", "*", region_only)
    add("data", "rds", "ListTagsForResource AddTagsToResource RemoveTagsFromResource", [db, subnet, parameter, snapshot])
    logs = [arn("logs", "log-group:/fixit/demo/*"), arn("logs", "log-group:/aws/rds/instance/fixit-demo-postgres/postgresql")]
    add("data", "logs", "CreateLogGroup PutRetentionPolicy DeleteRetentionPolicy ListTagsForResource "
        "TagResource UntagResource", logs)
    add("data", "logs", "GetDataProtectionPolicy", logs)
    add("data", "logs", "DescribeLogGroups DescribeIndexPolicies DescribeResourcePolicies", "*", region_only)
    add("data", "cloudwatch", "DescribeAlarms", "*", region_only)
    add("data", "cloudwatch", "PutMetricAlarm DeleteAlarms ListTagsForResource TagResource UntagResource",
        [arn("cloudwatch", f'alarm:{r["Properties"]["AlarmName"]}') for r in
         template("logs")["Resources"].values() if r["Type"] == "AWS::CloudWatch::Alarm"])

    for name, policy in policies.items():
        if len(compact(policy)) > 6144:
            raise RuntimeError(f"The {name} policy exceeds 6,144 IAM characters")
    if len(policies) > 10:
        raise RuntimeError("Too many managed policies for the default role quota")
    return policies


def aws_get(*args):
    try:
        return cli("iam", *args)
    except CommandError as error:
        if "(NoSuchEntity)" in str(error):
            return None
        raise


def decoded(document):
    return json.loads(unquote(document)) if isinstance(document, str) else document


def owned(tags):
    return {"Key": "Deployment", "Value": TAG} in tags


def current_role():
    result = aws_get("get-role", "--role-name", ROLE)
    if not result:
        return None
    role = result["Role"]
    if role["Arn"] != ROLE_ARN or not owned(role.get("Tags", [])) or (
        decoded(role["AssumeRolePolicyDocument"]) != TRUST
    ):
        raise RuntimeError("Existing role does not match the dedicated FixIt role")
    if role.get("PermissionsBoundary") or cli("iam", "list-role-policies", "--role-name", ROLE)["PolicyNames"] or (
        cli("iam", "list-instance-profiles-for-role", "--role-name", ROLE)["InstanceProfiles"]
    ):
        raise RuntimeError("Existing role has an unexpected boundary, inline policy, or instance profile")
    return role


def policy_arn(section):
    return f"arn:aws:iam::{ACCOUNT}:policy{POLICY_PATH}{ROLE}-{section}"


def attachments():
    return {item["PolicyArn"] for item in cli("iam", "list-attached-role-policies",
            "--role-name", ROLE)["AttachedPolicies"]}


def current_policy(section):
    identifier = policy_arn(section)
    result = aws_get("get-policy", "--policy-arn", identifier)
    if not result:
        return None
    tags = cli("iam", "list-policy-tags", "--policy-arn", identifier)["Tags"]
    if not owned(tags):
        raise RuntimeError(f"Existing {section} policy lacks the demo ownership tag")
    associations = cli("iam", "list-entities-for-policy", "--policy-arn", identifier)
    if associations["PolicyGroups"] or associations["PolicyUsers"] or any(
        p["RoleName"] != ROLE for p in associations["PolicyRoles"]
    ):
        raise RuntimeError(f"The {section} policy is in use outside this execution role")
    return result["Policy"]


def policy_document(identifier, version):
    value = cli("iam", "get-policy-version", "--policy-arn", identifier,
                "--version-id", version)["PolicyVersion"]["Document"]
    return decoded(value)


def provision():
    policies = make_policies(outputs(describe_stack(FOUNDATION)))
    role = current_role()
    existing = attachments() if role else set()
    if existing - {policy_arn(k) for k in policies}:
        raise RuntimeError("Existing role has unexpected attached policies")
    prior = {section: current_policy(section) for section in policies}
    for section, policy in prior.items():
        if policy and policy_document(policy["Arn"], policy["DefaultVersionId"]) != policies[section]:
            raise RuntimeError(f"Existing {section} policy differs. Review it before making changes.")
    if not role:
        cli("iam", "create-role", "--role-name", ROLE,
            "--assume-role-policy-document", compact(TRUST), "--tags", TAG_SPEC)
        cli("iam", "wait", "role-exists", "--role-name", ROLE)
    for section, policy in policies.items():
        identifier = policy_arn(section)
        if not prior[section]:
            created = cli("iam", "create-policy", "--policy-name", f"{ROLE}-{section}", "--path",
                          POLICY_PATH, "--policy-document", compact(policy), "--tags", TAG_SPEC)
            if created["Policy"]["Arn"] != identifier:
                raise RuntimeError("IAM returned an unexpected policy ARN")
        if identifier not in existing:
            cli("iam", "attach-role-policy", "--role-name", ROLE, "--policy-arn", identifier)
    if attachments() != {policy_arn(k) for k in policies}:
        raise RuntimeError("Role attachment verification did not match the rendered policies")
    print(f"export FIXIT_CFN_ROLE_ARN={ROLE_ARN}")


def update(apply=False):
    policies = make_policies(outputs(describe_stack(FOUNDATION)))
    if not current_role() or attachments() != {policy_arn(section) for section in policies}:
        raise RuntimeError("Update requires the dedicated role and all seven expected policy attachments")

    changes = []
    for section, document in policies.items():
        policy = current_policy(section)
        identifier = policy_arn(section)
        if not policy or policy["Arn"] != identifier or policy.get("PermissionsBoundaryUsageCount", 0):
            raise RuntimeError(f"Expected an exclusive demo policy for {section}")
        default = policy["DefaultVersionId"]
        if policy_document(identifier, default) != document:
            versions = cli("iam", "list-policy-versions", "--policy-arn", identifier)["Versions"]
            if len(versions) >= 5:
                raise RuntimeError(f"{identifier} has five versions. Review its nondefault versions before retrying.")
            changes.append((identifier, default, document))

    if not changes:
        print("All seven policies already match. No update needed.")
        return

    for identifier, previous, _ in changes:
        print(f"{identifier}: replace default {previous} with a new version")
    if not apply:
        print("Preview only. Use update --apply to activate the reviewed policies.")
        return

    for identifier, previous, document in changes:
        if cli("iam", "get-policy", "--policy-arn", identifier)["Policy"]["DefaultVersionId"] != previous:
            raise RuntimeError(f"{identifier} changed during review. Preview again before retrying.")
        created = cli("iam", "create-policy-version", "--policy-arn", identifier,
                      "--policy-document", compact(document), "--set-as-default")["PolicyVersion"]["VersionId"]
        for attempt in range(6):
            active = cli("iam", "get-policy", "--policy-arn", identifier)["Policy"]["DefaultVersionId"]
            if active == created:
                break
            if active != previous or attempt == 5:
                raise RuntimeError(f"Could not confirm default {created} for {identifier}. Preview before retrying.")
            sleep(1)
        if policy_document(identifier, created) != document:
            raise RuntimeError(f"Unexpected policy document for {identifier} default {created}")
        print(f"{identifier}: verified default {created}; previous {previous} retained")


def remove():
    remaining = [stack_name(k) for k in STACKS if describe_stack(stack_name(k), required=False)]
    if remaining:
        raise RuntimeError("Remove only after all demo stacks are gone: " + ", ".join(remaining))
    keys = POLICY_NAMES
    prior = {section: current_policy(section) for section in keys}
    role = current_role()
    existing = attachments() if role else set()
    if existing - {policy_arn(k) for k in keys}:
        raise RuntimeError("Existing role has unexpected attached policies")
    for identifier in sorted(existing):
        cli("iam", "detach-role-policy", "--role-name", ROLE, "--policy-arn", identifier)
    if role:
        cli("iam", "delete-role", "--role-name", ROLE)
    for section, policy in prior.items():
        if policy:
            versions = cli("iam", "list-policy-versions", "--policy-arn", policy["Arn"])["Versions"]
            for version in versions:
                if not version["IsDefaultVersion"]:
                    cli("iam", "delete-policy-version", "--policy-arn", policy["Arn"],
                        "--version-id", version["VersionId"])
            cli("iam", "delete-policy", "--policy-arn", policy["Arn"])
    print("Execution role and demo execution policies removed.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    preview = commands.add_parser("render", help="Print trust and permissions from a saved foundation outputs JSON")
    preview.add_argument("--foundation", required=True, type=Path)
    commands.add_parser("provision", help="Create the role and attach only the reviewed policies")
    refresh = commands.add_parser("update", help="Preview or activate updates to the existing seven policies")
    refresh.add_argument("--apply", action="store_true", help="Create new default versions for changed policies")
    cleanup = commands.add_parser("remove", help="Remove the role and policies after verified teardown")
    cleanup.add_argument("--confirm-teardown", action="store_true", required=True)
    args = parser.parse_args()
    if args.command == "render":
        data = json.loads(args.foundation.read_text(encoding="utf-8"))
        if isinstance(data, list):
            data = outputs({"Outputs": data})
        print(json.dumps({"Trust": TRUST, "Policies": make_policies(data)}, indent=2))
        return
    if cli("sts", "get-caller-identity")["Account"] != ACCOUNT:
        raise RuntimeError(f"This workflow requires AWS account {ACCOUNT}")
    if args.command == "update" and not args.apply:
        update()
        return
    confirmation = f"{args.command.upper()}-{ROLE}"
    if input(f"Type {confirmation} to continue: ") != confirmation:
        raise RuntimeError("Confirmation mismatch")
    if args.command == "provision":
        provision()
    elif args.command == "update":
        update(apply=True)
    else:
        remove()


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError, ValueError, KeyError) as error:
        raise SystemExit(str(error)) from None
