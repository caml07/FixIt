"""Offline tests for OIDC scope and the prepublished deployment path."""

from pathlib import Path
import runpy
import unittest
from unittest.mock import patch

import demo


publisher = runpy.run_path(str(Path(__file__).with_name("publish-role.py")))
release = publisher["RELEASE"]
stack_id = "arn:aws:cloudformation:us-east-1:322405786227:stack/fixit-foundation/12345678-abcd-abcd-abcd-123456789012"
fixture = {"StackId": stack_id, "Outputs": [
    {"OutputKey": name + "RepositoryUri", "OutputValue": f"322405786227.dkr.ecr.us-east-1.amazonaws.com/{name.lower()}"}
    for name in ("Auth", "Tickets", "Chat", "Edge")
] + [{"OutputKey": "ReleaseBucketName", "OutputValue": "synthetic-fixit-release"}]}


class PublisherTests(unittest.TestCase):
    def test_trust_and_policy_are_scoped_to_branch_foundation_and_release(self):
        trust, = publisher["TRUST"]["Statement"]
        self.assertEqual(trust["Condition"]["StringEquals"], {
            "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
            "token.actions.githubusercontent.com:sub":
                "repo:caml07@202025878/FixIt@1452194408:ref:refs/heads/cloud/temporary-fargate-demo",
        })
        statements = publisher["policy"](fixture)["Statement"]
        self.assertEqual(statements[0]["Resource"], stack_id)
        self.assertEqual(statements[1]["Action"], ["ecr:GetAuthorizationToken"])
        self.assertEqual(statements[1]["Resource"], "*")
        self.assertEqual(len(set(statements[2]["Resource"])), 4)
        self.assertFalse(any("*" in arn for arn in statements[2]["Resource"]))
        prefix = f"releases/fixit/{release}/web/*"
        self.assertEqual(statements[3]["Condition"]["StringLike"], {"s3:prefix": prefix})
        self.assertEqual(statements[4]["Resource"], f"arn:aws:s3:::synthetic-fixit-release/{prefix}")
        for statement in statements[3:]:
            self.assertEqual(statement["Condition"]["StringEquals"], {"s3:ResourceAccount": "322405786227"})
        for scoped in (trust, *statements):
            self.assertEqual(scoped["Condition"]["DateLessThan"], {"aws:CurrentTime": "2026-12-04T18:00:00Z"})
        actions = {action for statement in statements for action in statement["Action"]}
        self.assertFalse(any(action.startswith(("iam:", "ecs:", "scheduler:")) for action in actions))
        self.assertNotIn("s3:DeleteObject", actions)

    def test_rejects_a_foreign_foundation(self):
        with self.assertRaisesRegex(RuntimeError, "Unexpected foundation stack ARN"):
            publisher["policy"](fixture | {"StackId": stack_id.replace("322405786227", "000000000000")})

    def test_resume_rejects_an_incomplete_archive(self):
        stack = {"StackStatus": "CREATE_COMPLETE", "Outputs": [
            {"OutputKey": "StateMachineArn", "OutputValue": "fixture-machine"}
        ]}
        base = demo.outputs(fixture)
        with (patch.object(demo, "owned_stack", return_value=stack),
              patch.object(demo, "verify_schedule") as schedule,
              patch.object(demo, "image_uris", return_value={"image": "immutable"}) as images,
              patch.object(demo, "cli", return_value="wrong-release")):
            with self.assertRaisesRegex(RuntimeError, "archive marker"):
                demo.published_artifacts(base, release)
        schedule.assert_called_once_with("fixture-machine")
        images.assert_called_once_with(base, release)


if __name__ == "__main__":
    unittest.main()
