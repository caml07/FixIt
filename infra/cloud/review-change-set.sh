#!/usr/bin/env bash
set -euo pipefail
if [[ "${1:-}" != "--review-only" || $# -ne 6 ]]; then
  echo "Usage: $0 --review-only STACK_NAME CREATE_OR_UPDATE CHANGE_SET_NAME TEMPLATE_FILE PARAMETERS_FILE" >&2
  echo "Creates and describes a change set only; it never executes one." >&2
  exit 2
fi
stack="$2" change_type="$3" changeset="$4" template="$5" parameters="$6"
[[ "$change_type" == "CREATE" || "$change_type" == "UPDATE" ]] || { echo "Change type must be CREATE or UPDATE." >&2; exit 2; }
[[ -f "$template" && -f "$parameters" ]] || { echo "Template or parameter JSON is missing." >&2; exit 2; }
for name in EXPECTED_AWS_ACCOUNT_ID AWS_REGION; do
  [[ -n "${!name:-}" ]] || { echo "Set $name." >&2; exit 2; }
done
account="$(aws sts get-caller-identity --query Account --output text --region "$AWS_REGION")"
[[ "$account" == "$EXPECTED_AWS_ACCOUNT_ID" ]] || { echo "Account mismatch; stop." >&2; exit 2; }
aws cloudformation validate-template --template-body "file://$template" --region "$AWS_REGION"
echo "Review only. This creates a change set but does not provision resources."
read -r -p "Type REVIEW-$stack to create the change set: " answer
[[ "$answer" == "REVIEW-$stack" ]] || { echo "Confirmation mismatch." >&2; exit 2; }
aws cloudformation create-change-set --stack-name "$stack" --change-set-name "$changeset" \
  --change-set-type "$change_type" --template-body "file://$template" --parameters "file://$parameters" \
  --capabilities CAPABILITY_NAMED_IAM --region "$AWS_REGION"
aws cloudformation wait change-set-create-complete --stack-name "$stack" --change-set-name "$changeset" --region "$AWS_REGION"
aws cloudformation describe-change-set --stack-name "$stack" --change-set-name "$changeset" --region "$AWS_REGION"
echo "STOP: inspect every change. This script does not call execute-change-set."
