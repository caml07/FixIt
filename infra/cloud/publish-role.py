#!/usr/bin/env python3
"""Render or provision the temporary GitHub OIDC publisher for the FixIt demo."""

import argparse
import json
from pathlib import Path
import re
from urllib.parse import unquote

from demo import EXPIRY, FOUNDATION, TAG, CommandError, cli, describe_stack, outputs

ACCOUNT = "322405786227"
REGION = "us-east-1"
RELEASE = "8956adb2a33b503dca4056ed432c1d6abe497243"
ROLE = "fixit-demo-github-publisher"
POLICY = "fixit-demo-release-publish"
HOST = "token.actions.githubusercontent.com"
PROVIDER = f"arn:aws:iam::{ACCOUNT}:oidc-provider/{HOST}"
SUBJECT = "repo:caml07@202025878/FixIt@1452194408:ref:refs/heads/cloud/temporary-fargate-demo"
DEADLINE = {"aws:CurrentTime": EXPIRY.strftime("%Y-%m-%dT%H:%M:%SZ")}
TRUST = {"Version": "2012-10-17", "Statement": [{
    "Effect": "Allow",
    "Principal": {"Federated": PROVIDER},
    "Action": "sts:AssumeRoleWithWebIdentity",
    "Condition": {
        "StringEquals": {f"{HOST}:aud": "sts.amazonaws.com", f"{HOST}:sub": SUBJECT},
        "DateLessThan": DEADLINE,
    },
}]}


def policy(stack):
    stack_id = stack["StackId"]
    if not re.fullmatch(rf"arn:aws:cloudformation:{REGION}:{ACCOUNT}:stack/{FOUNDATION}/[0-9a-f-]{{36}}",
                        stack_id):
        raise RuntimeError("Unexpected foundation stack ARN")
    values = outputs(stack)
    registry = f"{ACCOUNT}.dkr.ecr.{REGION}.amazonaws.com/"
    repos = []
    for label in ("Auth", "Tickets", "Chat", "Edge"):
        uri = values[f"{label}RepositoryUri"]
        name = uri.removeprefix(registry)
        if not uri.startswith(registry) or not re.fullmatch(r"[a-z0-9_-]+(?:/[a-z0-9_-]+)*", name):
            raise RuntimeError(f"Unexpected ECR repository for {label}")
        repos.append(f"arn:aws:ecr:{REGION}:{ACCOUNT}:repository/{name}")
    if len(set(repos)) != 4:
        raise RuntimeError("Expected four distinct ECR repositories")
    bucket = values["ReleaseBucketName"]
    if not re.fullmatch(r"[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]", bucket):
        raise RuntimeError("Unexpected release bucket name")
    bucket_arn = f"arn:aws:s3:::{bucket}"
    prefix = f"releases/fixit/{RELEASE}/web/"
    owner = {"StringEquals": {"s3:ResourceAccount": ACCOUNT}}

    def allow(actions, resources, conditions=None):
        return {"Effect": "Allow", "Action": actions.split(), "Resource": resources,
                "Condition": {"DateLessThan": DEADLINE, **(conditions or {})}}

    return {"Version": "2012-10-17", "Statement": [
        allow("cloudformation:DescribeStacks", stack_id),
        allow("ecr:GetAuthorizationToken", "*", {"StringEquals": {"aws:RequestedRegion": REGION}}),
        allow("ecr:DescribeImages ecr:BatchCheckLayerAvailability ecr:BatchGetImage "
              "ecr:InitiateLayerUpload ecr:UploadLayerPart ecr:CompleteLayerUpload ecr:PutImage", repos),
        allow("s3:ListBucket", bucket_arn, {**owner, "StringLike": {"s3:prefix": prefix + "*"}}),
        allow("s3:PutObject s3:AbortMultipartUpload", bucket_arn + "/" + prefix + "*", owner),
    ]}


def iam_if_present(*args):
    try:
        return cli("iam", *args)
    except CommandError as error:
        if "(NoSuchEntity)" in str(error):
            return None
        raise


def decoded(document):
    return json.loads(unquote(document)) if isinstance(document, str) else document


def provision():
    if cli("sts", "get-caller-identity")["Account"] != ACCOUNT:
        raise RuntimeError(f"Expected AWS account {ACCOUNT}")
    if input(f"Type PROVISION-{ROLE} to continue: ") != f"PROVISION-{ROLE}":
        raise RuntimeError("Confirmation mismatch")
    document = policy(describe_stack(FOUNDATION))
    provider = iam_if_present("get-open-id-connect-provider", "--open-id-connect-provider-arn", PROVIDER)
    if provider and (provider["Url"].removeprefix("https://") != HOST or
                     "sts.amazonaws.com" not in provider["ClientIDList"]):
        raise RuntimeError("Review the existing GitHub OIDC provider and its sts.amazonaws.com audience")
    role_args = ("--role-name", ROLE)
    tag = {"Key": "Deployment", "Value": TAG}
    existing = iam_if_present("get-role", *role_args)
    already_applied = False
    if existing:
        role = existing["Role"]
        if role["Arn"] != f"arn:aws:iam::{ACCOUNT}:role/{ROLE}" or role.get("PermissionsBoundary") or (
            tag not in role.get("Tags", []) or role["MaxSessionDuration"] != 3600 or
            decoded(role["AssumeRolePolicyDocument"]) != TRUST
        ):
            raise RuntimeError("Existing publisher role differs from the reviewed configuration")
        if cli("iam", "list-attached-role-policies", *role_args)["AttachedPolicies"] or (
            set(cli("iam", "list-role-policies", *role_args)["PolicyNames"]) - {POLICY}
        ):
            raise RuntimeError("Existing publisher role has unexpected permissions")
        current = iam_if_present("get-role-policy", *role_args, "--policy-name", POLICY)
        if current and decoded(current["PolicyDocument"]) != document:
            raise RuntimeError("Existing publisher policy differs from the reviewed policy")
        already_applied = current is not None
    if not provider:
        cli("iam", "create-open-id-connect-provider", "--url", f"https://{HOST}",
            "--client-id-list", "sts.amazonaws.com")
    if not existing:
        cli("iam", "create-role", *role_args, "--assume-role-policy-document", json.dumps(TRUST),
            "--max-session-duration", "3600", "--tags", json.dumps([tag]))
        cli("iam", "wait", "role-exists", *role_args)
    if not already_applied:
        cli("iam", "put-role-policy", *role_args, "--policy-name", POLICY, "--policy-document", json.dumps(document))
    print(f"Publisher ready: arn:aws:iam::{ACCOUNT}:role/{ROLE}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    operation = parser.add_mutually_exclusive_group(required=True)
    operation.add_argument("--render", type=Path, metavar="FOUNDATION_JSON")
    operation.add_argument("--provision", action="store_true")
    args = parser.parse_args()
    if args.render:
        stack = json.loads(args.render.read_text(encoding="utf-8"))
        print(json.dumps({"Trust": TRUST, "Policy": policy(stack)}, indent=2))
    else:
        provision()


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError, ValueError, KeyError) as error:
        raise SystemExit(str(error)) from None
