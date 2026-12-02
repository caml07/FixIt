#!/usr/bin/env python3
"""Print required CloudFormation provider actions for policy review, without creating resources."""

import json

from demo import CLOUD, STACKS, cli


def main():
    types = {
        resource["Type"]
        for file in STACKS.values()
        for resource in json.loads((CLOUD / f"{file}.json").read_text(encoding="utf-8"))["Resources"].values()
    }
    required = {}
    unavailable = []
    for name in sorted(types):
        schema = json.loads(cli("cloudformation", "describe-type", "--type", "RESOURCE",
                                "--type-name", name, query="Schema"))
        actions = {
            action
            for handler_name, handler in schema.get("handlers", {}).items()
            if handler_name in {"create", "read", "update", "delete", "list"}
            for action in handler.get("permissions", [])
        }
        if not actions:
            unavailable.append(name)
        required[name] = sorted(actions)
    print(json.dumps({
        "handlerActionsByResourceType": required,
        "additionalActions": [
            "iam:PassRole",
            "secretsmanager:GetSecretValue",
        ],
        "resourceTypesRequiringManualPermissionReview": unavailable,
    }, indent=2))
    if unavailable:
        raise SystemExit("Some registry schemas omit permissions. Complete the listed types' policy review manually.")


if __name__ == "__main__":
    main()
