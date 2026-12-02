#!/usr/bin/env python3
"""Inventory CloudFormation provider actions by handler phase."""

import argparse
import json
from pathlib import Path

from demo import CLOUD, STACKS, cli


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--schema-dir", type=Path,
                        help="Read the cfn-lint data/schemas directory offline instead of querying the registry")
    args = parser.parse_args()
    if args.schema_dir:
        index = json.loads((args.schema_dir / "providers/us-east-1.json").read_text(encoding="utf-8"))

    def read_schema(name):
        if args.schema_dir:
            return json.loads((args.schema_dir / "resources" / f"{index[name]}.json").read_text(encoding="utf-8"))
        return json.loads(cli("cloudformation", "describe-type", "--type", "RESOURCE",
                              "--type-name", name, query="Schema"))

    types = {
        resource["Type"]
        for file in STACKS.values()
        for resource in json.loads((CLOUD / f"{file}.json").read_text(encoding="utf-8"))["Resources"].values()
    }
    required = {}
    by_phase = {}
    unavailable = []
    for name in sorted(types):
        handlers = read_schema(name).get("handlers", {})
        by_phase[name] = {phase: sorted(set(handlers[phase].get("permissions", [])))
                          for phase in ("create", "read", "update", "delete", "list") if phase in handlers}
        actions = {action for items in by_phase[name].values() for action in items}
        if not actions:
            unavailable.append(name)
        required[name] = sorted(actions)
    print(json.dumps({
        "handlerActionsByResourceType": required,
        "handlerActionsByResourceTypeAndPhase": by_phase,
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
