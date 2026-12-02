"""Offline policy and IAM workflow checks using synthetic foundation outputs."""

import argparse
from fnmatch import fnmatchcase
import importlib.util
import json
from pathlib import Path
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location("execution_role", Path(__file__).with_name("execution-role.py"))
role = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(role)
FOUNDATION = {
    "VpcId": "vpc-11111111111111111", "AppRouteTableId": "rtb-11111111111111111",
    "PublicSubnetId": "subnet-11111111111111111", "AppSubnetId": "subnet-22222222222222222",
    "DataSubnetAId": "subnet-33333333333333333", "DataSubnetBId": "subnet-44444444444444444",
    "ClusterName": "fixit-foundation-Cluster-EXAMPLE",
}


class RoleTests(unittest.TestCase):
    def setUp(self):
        self.policies = role.make_policies(FOUNDATION)
        self.statements = [s for p in self.policies.values() for s in p["Statement"]]

    def grants(self, action):
        return [s for s in self.statements if action in s["Action"]]

    def test_sizes_and_non_admin_actions(self):
        self.assertEqual(set(self.policies), set(role.POLICY_NAMES))
        for name, policy in self.policies.items():
            text = role.compact(policy)
            with self.subTest(name=name):
                self.assertEqual(json.loads(text), policy)
                self.assertLessEqual(len(text), 6144)
        self.assertLessEqual(len(self.policies), 10)
        for statement in self.statements:
            for action in statement["Action"]:
                self.assertNotIn("*", action)
                self.assertFalse(action.startswith(("acm:", "ecr:")))
        for action in ("iam:AttachRolePolicy", "s3:DeleteObject", "s3:DeleteBucket", "logs:DeleteLogGroup"):
            self.assertFalse(self.grants(action))
        self.assertEqual(role.TRUST["Statement"][0]["Principal"], {"Service": "cloudformation.amazonaws.com"})

    def test_role_scope_and_pass_role_service_conditions(self):
        allowed = set(self.grants("iam:CreateRole")[0]["Resource"])
        self.assertNotIn(role.ROLE_ARN, allowed)
        self.assertTrue(all("*" not in arn and ":role/fixit-demo/" in arn for arn in allowed))
        expected = {f"{s}.amazonaws.com" for s in ("ecs-tasks", "states", "scheduler")}
        passed = self.grants("iam:PassRole")
        self.assertEqual({s["Condition"]["StringEquals"]["iam:PassedToService"] for s in passed}, expected)
        self.assertEqual({arn for s in passed for arn in s["Resource"]}, allowed)
        linked = self.grants("iam:CreateServiceLinkedRole")
        self.assertEqual(len(linked), 3)
        self.assertTrue(all("/aws-service-role/" in s["Resource"] and "*" not in s["Resource"] for s in linked))

    def test_every_named_child_role_has_exact_getrole_alias_and_path(self):
        prefix = f"arn:aws:iam::{role.ACCOUNT}:role"
        path_arns = set()
        name_arns = set()
        passed = {}
        for statement in self.grants("iam:PassRole"):
            for arn in statement["Resource"]:
                passed[arn] = statement["Condition"]["StringEquals"]["iam:PassedToService"]

        for key in role.STACKS:
            for item in role.template(key)["Resources"].values():
                if item["Type"] != "AWS::IAM::Role":
                    continue
                props = item["Properties"]
                name_arns.add(f"{prefix}/{props['RoleName']}")
                arn = f"{prefix}{props['Path']}{props['RoleName']}"
                path_arns.add(arn)
                self.assertEqual(passed[arn], props["AssumeRolePolicyDocument"]["Statement"][0]["Principal"]["Service"])
        self.assertEqual(len(path_arns), 19)
        self.assertIn(f"{prefix}/fixit-demo/states/fixit-demo-teardown-role", path_arns)
        self.assertIn(f"{prefix}/fixit-demo-teardown-role", name_arns)
        self.assertEqual(set(passed), path_arns)
        get_role = set()
        for statement in self.statements:
            resources = statement["Resource"]
            matched = name_arns.intersection([resources] if isinstance(resources, str) else resources)
            if matched:
                self.assertEqual(set(statement["Action"]), {"iam:GetRole", "iam:DeleteRolePolicy"})
            if "iam:GetRole" in statement["Action"]:
                get_role.update([resources] if isinstance(resources, str) else resources)
        self.assertEqual(get_role, path_arns | name_arns | {s["Resource"] for s in self.grants("iam:CreateServiceLinkedRole")})
        for action in ("iam:CreateRole", "iam:DeleteRole", "iam:PutRolePolicy", "iam:UpdateAssumeRolePolicy"):
            self.assertEqual(set(self.grants(action)[0]["Resource"]), path_arns)

    def test_expiry_rollback_denials_and_scope(self):
        def permits(action, arn):
            for statement in self.grants(action):
                resources = statement["Resource"]
                for pattern in [resources] if isinstance(resources, str) else resources:
                    if fnmatchcase(arn, pattern):
                        return True
            return False

        iam = "arn:aws:iam::322405786227:role/"
        self.assertTrue(permits("iam:DeleteRolePolicy", iam + "fixit-demo-teardown-role"))
        self.assertTrue(permits("iam:DeleteRolePolicy", iam + "fixit-demo/states/fixit-demo-teardown-role"))
        self.assertFalse(permits("iam:DeleteRolePolicy", role.ROLE_ARN))
        self.assertFalse(permits("iam:DeleteRolePolicy", iam + "fixit-demo-unrelated-role"))
        for action in ("iam:DeleteRole", "iam:PutRolePolicy", "iam:PassRole"):
            self.assertFalse(permits(action, iam + "fixit-demo-teardown-role"))

        schedule = "arn:aws:scheduler:us-east-1:322405786227:schedule/"
        expiry = role.template("expiry")["Resources"]
        self.assertEqual(expiry["ScheduleGroup"]["Properties"]["Name"], "fixit-demo")
        self.assertEqual(expiry["Expiry"]["Properties"]["Name"], "fixit-demo-expiry")
        self.assertEqual(expiry["Expiry"]["Properties"]["GroupName"], {"Ref": "ScheduleGroup"})
        self.assertTrue(permits("scheduler:DeleteSchedule", schedule + "fixit-demo/*"))
        self.assertTrue(permits("scheduler:DeleteSchedule", schedule + "fixit-demo/fixit-demo-expiry"))
        self.assertFalse(permits("scheduler:DeleteSchedule", schedule + "default/fixit-demo-expiry"))
        self.assertFalse(permits("scheduler:DeleteSchedule", schedule + "fixit-demo-other/fixit-demo-expiry"))
        for action in ("scheduler:CreateSchedule", "scheduler:GetSchedule", "scheduler:UpdateSchedule"):
            self.assertTrue(permits(action, schedule + "fixit-demo/fixit-demo-expiry"))
            self.assertFalse(permits(action, schedule + "fixit-demo/another-schedule"))

    def test_secrets_bucket_and_foundation_scope(self):
        arn = f"arn:aws:s3:::fixit-demo-attachments-{role.ACCOUNT}-{role.REGION}"
        self.assertTrue(all(s["Resource"] == arn for s in self.statements if s["Action"][0].startswith("s3:")))
        for statement in self.grants("secretsmanager:GetSecretValue"):
            resources = statement["Resource"]
            self.assertTrue(all(":secret:fixit/demo/" in r and r.endswith("-??????")
                                for r in ([resources] if isinstance(resources, str) else resources)))
        self.assertIn(FOUNDATION["AppRouteTableId"], self.grants("ec2:CreateRoute")[0]["Resource"])
        self.assertIn(FOUNDATION["VpcId"], self.grants("ec2:CreateSubnet")[0]["Resource"][0])
        zone = self.grants("route53:CreateHostedZone")[0]["Condition"]
        self.assertEqual(zone["Null"], {"route53:VPCs": "false"})
        self.assertEqual(zone["ForAllValues:StringEquals"]["route53:VPCs"],
                         f"VPCId={FOUNDATION['VpcId']},VPCRegion={role.REGION}")
        with self.assertRaisesRegex(RuntimeError, "Invalid foundation output"):
            role.make_policies(FOUNDATION | {"VpcId": "vpc-*"})

    def test_cloud_map_can_tag_before_a_resource_id_exists(self):
        prefix = "arn:aws:servicediscovery:us-east-1:322405786227:"
        grant, = (s for s in self.grants("servicediscovery:TagResource") if s["Resource"] == prefix + "*/*")
        self.assertEqual(grant["Action"], ["servicediscovery:TagResource"])
        conditions = grant["Condition"]
        self.assertEqual(conditions["StringEquals"], {
            "aws:RequestTag/Deployment": role.TAG, "aws:RequestedRegion": "us-east-1",
        })
        keys = conditions["ForAllValues:StringLike"]["aws:TagKeys"]
        self.assertCountEqual(keys, ["Deployment", "Project", "aws:cloudformation:*"])
        self.assertTrue(fnmatchcase(prefix + "*/*", grant["Resource"]))
        self.assertFalse(fnmatchcase(prefix.replace("322405786227", "000000000000") + "*/*", grant["Resource"]))
        self.assertFalse(fnmatchcase(prefix.replace("us-east-1", "us-west-2") + "*/*", grant["Resource"]))

        for key in ("network", "services"):
            for resource in role.template(key)["Resources"].values():
                if resource["Type"].startswith("AWS::ServiceDiscovery::"):
                    tags = {tag["Key"]: tag["Value"] for tag in resource["Properties"]["Tags"]}
                    self.assertEqual(tags["Deployment"], role.TAG)
                    self.assertTrue(all(any(fnmatchcase(tag, k) for k in keys) for tag in tags))

    def test_provider_reads_do_not_expand_mutation_scope(self):
        for action in ("servicediscovery:ListServices", "servicediscovery:ListTagsForResource",
                       "elasticloadbalancing:DescribeCapacityReservation", "logs:DescribeIndexPolicies",
                       "logs:DescribeResourcePolicies"):
            statement, = self.grants(action)
            self.assertEqual(statement["Resource"], "*")
            self.assertEqual(statement["Condition"], {"StringEquals": {"aws:RequestedRegion": "us-east-1"}})
        logs, = self.grants("logs:GetDataProtectionPolicy")
        self.assertTrue(all(arn.startswith("arn:aws:logs:us-east-1:322405786227:log-group:")
                            for arn in logs["Resource"]))
        for action in ("servicediscovery:DeleteNamespace", "servicediscovery:UpdatePrivateDnsNamespace",
                       "servicediscovery:DeleteService", "servicediscovery:UpdateService",
                       "servicediscovery:UntagResource"):
            statement, = self.grants(action)
            self.assertEqual(statement["Condition"], role.OWNED)
            self.assertNotIn(statement["Resource"], ("*", "arn:aws:servicediscovery:us-east-1:322405786227:*/*"))

    def test_provision_only_attaches_rendered_policies(self):
        attached = {role.policy_arn(k) for k in self.policies}
        def aws(service, command, *args):
            self.assertEqual(service, "iam")
            if command == "create-policy":
                name = args[args.index("--policy-name") + 1]
                key = name.removeprefix(role.ROLE + "-")
                self.assertEqual(json.loads(args[args.index("--policy-document") + 1]), self.policies[key])
                return {"Policy": {"Arn": role.policy_arn(key)}}
            self.assertIn(command, {"create-role", "attach-role-policy", "wait"})

        with patch.multiple(role, describe_stack=lambda _: FOUNDATION, outputs=lambda x: x,
                            current_role=lambda: None, current_policy=lambda _: None,
                            attachments=lambda: attached, cli=aws):
            with patch("builtins.print") as report:
                role.provision()
        report.assert_called_once_with(f"export FIXIT_CFN_ROLE_ARN={role.ROLE_ARN}")

    def test_update_previews_activates_and_is_idempotent(self):
        identifiers = {role.policy_arn(k): k for k in self.policies}
        defaults = dict.fromkeys(identifiers, "v1")
        documents = {arn: self.policies[k] for arn, k in identifiers.items()}
        changed = {role.policy_arn(k) for k in ("discovery", "ingress", "data")}
        for arn in changed:
            documents[arn] = {"Version": "2012-10-17", "Statement": []}
        writes = []

        def active(arn):
            return {"Arn": arn, "DefaultVersionId": defaults[arn]}

        def aws(service, command, *args):
            self.assertEqual(service, "iam")
            arn = args[args.index("--policy-arn") + 1]
            self.assertIn(arn, identifiers)
            if command == "get-policy-version":
                return {"PolicyVersion": {"Document": documents[arn]}}
            if command == "list-policy-versions":
                return {"Versions": [{"VersionId": "v1", "IsDefaultVersion": True}]}
            if command == "get-policy":
                return {"Policy": active(arn)}
            self.assertEqual(command, "create-policy-version")
            self.assertIn("--set-as-default", args)
            writes.append(arn)
            documents[arn] = json.loads(args[args.index("--policy-document") + 1])
            self.assertEqual(documents[arn], self.policies[identifiers[arn]])
            defaults[arn] = "v2"
            return {"PolicyVersion": {"VersionId": "v2"}}

        with patch.multiple(role, describe_stack=lambda _: FOUNDATION, outputs=lambda x: x,
                            current_role=lambda: {"Arn": role.ROLE_ARN}, attachments=lambda: set(identifiers),
                            current_policy=lambda section: active(role.policy_arn(section)), cli=aws):
            with patch("builtins.print"):
                role.update()
                self.assertEqual(writes, [])
                role.update(apply=True)
                self.assertCountEqual(writes, changed)
                role.update(apply=True)
                self.assertCountEqual(writes, changed)

    def test_update_refuses_wrong_attachments_boundary_quota_and_version_drift(self):
        attached = {role.policy_arn(k) for k in self.policies}
        for scenario, error in (
            ("foreign", "seven expected policy attachments"),
            ("boundary", "exclusive demo policy"),
            ("quota", "has five versions"),
            ("drift", "changed during review"),
        ):
            with self.subTest(scenario=scenario):
                def aws(service, action, *_args):
                    self.assertEqual(service, "iam")
                    if action == "get-policy-version":
                        return {"PolicyVersion": {"Document": {}}}
                    if action == "list-policy-versions":
                        return {"Versions": [{}] * (5 if scenario == "quota" else 1)}
                    self.assertEqual(action, "get-policy")
                    return {"Policy": {"DefaultVersionId": "v2"}}

                with patch.multiple(role, describe_stack=lambda _: FOUNDATION, outputs=lambda x: x,
                                    current_role=lambda: {"Arn": role.ROLE_ARN}, cli=aws,
                                    attachments=lambda: attached | ({"foreign"} if scenario == "foreign" else set()),
                                    current_policy=lambda key: {"Arn": role.policy_arn(key), "DefaultVersionId": "v1",
                                                               "PermissionsBoundaryUsageCount": int(scenario == "boundary")}):
                    with self.assertRaisesRegex(RuntimeError, error), patch("builtins.print"):
                        role.update(apply=True)

    def test_remove_refuses_while_a_demo_stack_exists(self):
        with patch.object(role, "describe_stack", side_effect=lambda name, required: (
            {"StackStatus": "DELETE_IN_PROGRESS"} if name == "fixit-demo-expiry" else None
        )), patch.object(role, "cli") as aws:
            with self.assertRaisesRegex(RuntimeError, "fixit-demo-expiry"):
                role.remove()
        aws.assert_not_called()

    def test_remove_targets_only_the_dedicated_role_and_policies(self):
        attached = {role.policy_arn(k) for k in self.policies}
        def aws(service, command, *args):
            self.assertEqual(service, "iam")
            if command == "list-policy-versions":
                return {"Versions": [{"VersionId": "v1", "IsDefaultVersion": True}]}
            if command in {"detach-role-policy", "delete-role"}:
                self.assertEqual(args[args.index("--role-name") + 1], role.ROLE)
            if command in {"detach-role-policy", "delete-policy"}:
                self.assertIn(args[args.index("--policy-arn") + 1], attached)
            self.assertIn(command, {"detach-role-policy", "delete-role", "delete-policy"})

        with patch.multiple(role, describe_stack=lambda *_a, **_k: None, current_role=lambda: {"Arn": role.ROLE_ARN},
                            current_policy=lambda k: {"Arn": role.policy_arn(k)}, attachments=lambda: attached, cli=aws):
            with patch("builtins.print"):
                role.remove()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--render-cfn", type=Path, metavar="FILE",
                        help="Render synthetic IAM documents inside a template for offline cfn-lint")
    args, unittest_args = parser.parse_known_args()
    if args.render_cfn:
        if unittest_args:
            parser.error("unexpected arguments with --render-cfn")
        resources = {"ExecutionRole": {"Type": "AWS::IAM::Role", "Properties": {
            "AssumeRolePolicyDocument": role.TRUST,
        }}}
        for section, document in role.make_policies(FOUNDATION).items():
            resources[section.title()] = {"Type": "AWS::IAM::ManagedPolicy", "Properties": {
                "PolicyDocument": document, "Roles": [{"Ref": "ExecutionRole"}],
            }}
        args.render_cfn.write_text(json.dumps({"Resources": resources}, indent=2), encoding="utf-8")
    else:
        unittest.main(argv=[__file__, *unittest_args])
