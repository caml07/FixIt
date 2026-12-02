"""Offline policy and IAM workflow checks using synthetic foundation outputs."""

import argparse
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
