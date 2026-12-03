# Temporary FixIt AWS demo

**Current deployment (Dec 2):** use [DEFENSE-RUNBOOK](DEFENSE-RUNBOOK.md), [FINAL-CLOUD-EVIDENCE](FINAL-CLOUD-EVIDENCE.md) and [025](../../docs/025.Cloud-Final-Checkpoint.md). The legacy CloudFront workflow below is historical and must not be rerun against the current runtime.

Start with the [deployment handoff to Eduardo](../../docs/024.Cloud-Deployment-Handoff-Eduardo.md)
for the published release, current Cloud Map and Route 53 failures, and
the exact recovery sequence. Publishing is already complete for the pinned release.

Run these commands only after the team approves the release commit, AWS
changes, and cost. The deadline is **Friday, December 4, 2026, at 12:00 p.m.
America/Managua (18:00 UTC)**. The schedule starts deletion at that time.
CloudFront, RDS snapshots, and CloudFormation deletion can take longer.
Start manual teardown as soon as the team has captured its evidence.

## Before deployment

- Use CloudShell in `us-east-1` with AWS CLI v2, Python 3.10+, Docker with
  Buildx, Bash, Git, and OpenSSL. Clone the reviewed
  `cloud/temporary-fargate-demo` commit into `/tmp`. Have at least 6 GiB free
  there and check the Docker storage location with
  `docker info --format '{{.DockerRootDir}}'`. The script pushes builds directly
  and avoids tarballs and npm caches in the CloudShell home directory.
- Verify that `fixit-foundation` still owns the intended VPC, app and data
  subnets, app route table, ECS cluster, four immutable ECR repositories, and
  private versioned release bucket. The script stops if an existing app
  default route points outside this deployment.
- The ingress stack supplies the browser URL in its `ViewerOrigin` output.
  CloudFront provides the hostname and trusted certificate. Cloud Map still
  creates private DNS for the six tasks inside the foundation VPC.
- Supply a reviewed CloudFormation execution role and authorized CloudShell
  operator. The operator needs permission to pass that role, read foundation
  and deployment state, publish to the four repositories and the release
  prefix, provision the demo secrets, run and stop only the demo initialization
  tasks, verify the schedule, and start/observe the teardown state machine.
  The read-only checks also require `cloudformation:ValidateTemplate`,
  `cloudformation:DescribeType`, and `iam:GetRole` for the reviewed role.
  CloudFormation uses the same execution role for later updates and deletions.
  Confirm role permissions for the resource types in these templates, including
  service-linked role creation where required and CloudFront disable/delete.
  Review all templates and role grants before execution.
- Use an approved password blocklist file of at most 64 KiB. Pick a private
  PKI output path outside Git. If resuming a partial PEM upload, supply the
  original directory. The CA private key and passphrase stay with the operator.
- Set a billing alert before the demo and review current usage and quotas.
  Verify that PostgreSQL 17.12 or an explicitly reviewed PostgreSQL 17 minor
  is orderable for `db.t4g.micro`.

## Prepare the execution role and blocklist

The execution role helper is pinned to account `322405786227` and region
`us-east-1`. It uses the existing `fixit-foundation` outputs to scope the
VPC, app route table, NAT subnet, and ECS cluster. The reviewed role trusts
only CloudFormation. Its seven customer-managed policies name the child
roles and scope `iam:PassRole` by destination service. Service-linked role
creation is limited to ECS, Elastic Load Balancing, and RDS. Secrets Manager
access covers the template's named secrets and RDS-managed secret creation.
The S3 grants cover configuration of the demo attachments bucket only.

The policy intentionally omits registry capabilities for template features
such as public DNS, imported or replicated secrets, database replicas, and
S3 object deletion. Cloud Map still needs private DNS. A few discovery and
create APIs have no resource ARN, and several resources receive IDs only
after creation. Review the wildcard resources, tags, and region conditions
in the rendered policy before provisioning. CloudFormation operators who
can update these stacks can use their associated service role. Limit stack
writes to authorized operators and reviewed templates.

Preview commands use read-only AWS APIs to get the exact foundation IDs and
the provider action inventory. The role render and its tests run offline.

```sh
cd /tmp/FixIt
export AWS_REGION=us-east-1 AWS_DEFAULT_REGION=us-east-1 AWS_PAGER=""
aws sts get-caller-identity --query Account --output text
aws cloudformation describe-stacks --stack-name fixit-foundation \
  --query 'Stacks[0].Outputs' --output json > /tmp/fixit-foundation-outputs.json
python3 -B infra/cloud/role-permissions.py > /tmp/fixit-provider-actions.json
python3 -B infra/cloud/execution-role.py render --foundation /tmp/fixit-foundation-outputs.json \
  > /tmp/fixit-execution-policies.json
python3 -B infra/cloud/test_execution_role.py
```

After IAM approval, an operator who can create the dedicated role and its
customer-managed policies can run:

```sh
python3 -B infra/cloud/execution-role.py provision
export EXPECTED_AWS_ACCOUNT_ID=322405786227
export FIXIT_CFN_ROLE_ARN=arn:aws:iam::322405786227:role/fixit-demo-cfn-execution
```

The deploy operator separately needs `iam:PassRole` for this role with
`iam:PassedToService` set to `cloudformation.amazonaws.com`, and for the
one-shot ECS task roles with `ecs-tasks.amazonaws.com`. Existing roles or
policies with unexpected content are left for manual review. The stack
uses named child roles and requires `CAPABILITY_NAMED_IAM`.

For an existing execution role, use the update command from the corrected
checkout. The preview reads all seven attached policies and lists the
versions that would change. The apply command changes only those defaults
and retains the previous versions. Run without another IAM update in
progress. The operator needs IAM policy inspection and
`iam:CreatePolicyVersion` on the seven named policies. If a policy already
has five versions, review its history and explicitly free a nondefault
version before retrying.

```sh
export AWS_REGION=us-east-1 AWS_DEFAULT_REGION=us-east-1 AWS_PAGER=""
export EXPECTED_AWS_ACCOUNT_ID=322405786227
export FIXIT_CFN_ROLE_ARN=arn:aws:iam::322405786227:role/fixit-demo-cfn-execution
python3 -B infra/cloud/execution-role.py update
python3 -B infra/cloud/execution-role.py update --apply
# At the prompt, type UPDATE-fixit-demo-cfn-execution
python3 -B infra/cloud/execution-role.py update
```

Both ARN forms cover IAM lookup and inline policy cleanup on the 19 exact
demo role names. Other IAM writes and `iam:PassRole` use the declared paths.
The Scheduler group deletion precheck requires `scheduler:DeleteSchedule`
on the whole `fixit-demo` group. Schedule creation, reading, and updating
remain on the single expiry schedule.

If the operator has `iam:SimulatePrincipalPolicy`, check the two rollback
permissions before recovery and expect `allowed` for each:

```sh
aws iam simulate-principal-policy --policy-source-arn "$FIXIT_CFN_ROLE_ARN" \
  --action-names iam:GetRole iam:DeleteRolePolicy --resource-arns \
  arn:aws:iam::322405786227:role/fixit-demo/states/fixit-demo-teardown-role \
  arn:aws:iam::322405786227:role/fixit-demo-teardown-role \
  --query 'EvaluationResults[].{Resource:EvalResourceName,Decision:EvalDecision}'
aws iam simulate-principal-policy --policy-source-arn "$FIXIT_CFN_ROLE_ARN" \
  --action-names scheduler:DeleteSchedule --resource-arns \
  'arn:aws:scheduler:us-east-1:322405786227:schedule/fixit-demo/*' \
  --query 'EvaluationResults[].{Resource:EvalResourceName,Decision:EvalDecision}'
```

### Provider permission audit

The ten demo templates contain 32 distinct resource types. The inventory
reports actions per create, read, update, delete, and list handler.
CloudFormation rollback can reuse delete and update handlers. Compare the
inventory with the policy render and check the ARN scopes separately.
Use the local schema bundle to review without AWS access:

```sh
schemas=$(/tmp/fixit-cfn-check/bin/python -c \
  'import cfnlint; from pathlib import Path; print(Path(cfnlint.__file__).parent / "data/schemas")')
python3 -B infra/cloud/role-permissions.py --schema-dir "$schemas"
```

The audit keeps provider permissions for unused features out of the role.
Examples include CloudFront VPC origins, EC2 address transfer and secondary
NAT addresses, Cognito listener actions, RDS replica/restore paths,
cross-Region secret replication, and Step Functions S3 definitions or
customer-managed encryption. IAM roles use inline policies and declare no
managed-policy attachments or permission boundaries. S3 puts and deletions
outside the declared bucket settings, and deletion of retained S3 and log
resources, remain excluded.

Cloud Map checks `TagResource` against an ARN ending in `*/*` before a
namespace ID exists. The grant covers only tagging in this demo's account
and region, requires the exact requested deployment tag, and allows only
the declared project and deployment keys plus CloudFormation system tags.
Namespace creation retains its private DNS and foundation VPC restrictions.
Service creation requires a demo-owned namespace and the deployment tag on
the new service. `GetOperation` retains its namespace and service scope so
CloudFormation can poll before tags are visible. Other resource reads and
lifecycle writes retain their existing scopes. Service-attribute writes and
instance registration are outside the CloudFormation resources declared
here. Cloud Map's provider delete handler removes the namespace without an
execution-role grant to delete arbitrary Route 53 hosted zones.

The audit also covers the Cloud Map list and tag lookups, load-balancer
capacity reservation reads, and log-policy discovery reads required by the
provider schemas. Where the service has no resource-level scope, these
actions are read-only and limited to `us-east-1`. The data-protection lookup
uses the demo log-group scope. The remaining schema read exceptions are
`s3:GetBucketDefaultStorageClass`, which offline IAM lint rejects, and
`kms:Decrypt` for a customer-managed state machine key. This template uses
Step Functions' default encryption. Offline lint and the registry audit
leave live authorization and provider-version differences unverified.

The password blocklist is an approved UTF-8 text file, one candidate per
line, at most 65,536 bytes. Include at least one entry with 15 or more
Unicode characters and at most 1,024 UTF-8 bytes after normalization.
Keep the file outside Git and never use real passwords as demonstration
inputs. Auth loads the file contents from its scoped Secrets Manager entry.

```sh
umask 077
FIXIT_INPUTS="$(mktemp -d /tmp/fixit-demo-inputs.XXXXXXXX)"
export FIXIT_APPROVED_BLOCKLIST="$FIXIT_INPUTS/password-blocklist.txt"
printf '%s\n' 'synthetic demo blocked phrase' 'example only never a password' \
  > "$FIXIT_APPROVED_BLOCKLIST"
PYTHONPATH=infra/cloud python3 -B -c \
  'from pathlib import Path; import sys; from demo import blocklist_file; blocklist_file(Path(sys.argv[1]))' \
  "$FIXIT_APPROVED_BLOCKLIST"
```

## Clone and validate in CloudShell

These commands make no AWS resource changes. Set account inputs from the
approved deployment record. Use the exact reviewed commit when cloning.

```sh
cd /tmp
git clone --single-branch --branch cloud/temporary-fargate-demo https://github.com/caml07/FixIt.git FixIt
cd /tmp/FixIt
git rev-parse HEAD
export AWS_REGION=us-east-1 AWS_DEFAULT_REGION=us-east-1 AWS_PAGER=""
demo_args=(--cfn-role "$FIXIT_CFN_ROLE_ARN"
  --pki-dir /tmp/fixit-private-pki --blocklist "$FIXIT_APPROVED_BLOCKLIST")
python3 -B infra/cloud/validate-demo.py
node scripts/ci/check-contract.mjs
node scripts/ci/check-docs.mjs
for script in infra/cloud/*.sh; do bash -n "$script" || exit; done
python3 -m venv /tmp/fixit-cfn-check
/tmp/fixit-cfn-check/bin/pip install --no-cache-dir cfn-lint==1.61.0
/tmp/fixit-cfn-check/bin/cfn-lint -r us-east-1 -- infra/cloud/*.json
for template in infra/cloud/*.json; do
  aws cloudformation validate-template --template-body "file://$PWD/$template" >/dev/null || exit
done
aws iam get-role --role-name "${FIXIT_CFN_ROLE_ARN##*/}" --query 'Role.{Arn:Arn,Trust:AssumeRolePolicyDocument}'
python3 -B infra/cloud/role-permissions.py
python3 -B infra/cloud/demo.py --account "$EXPECTED_AWS_ACCOUNT_ID" preflight "${demo_args[@]}"
```

Run the Linux verification on GitHub rather than accumulating package and
Docker caches in CloudShell. GitHub requires `workflow_dispatch` workflows to
exist on the default branch. While this workflow is exclusive to the demo
branch, deliberately opt in with a marked empty commit from a clean clone:

```sh
git switch cloud/temporary-fargate-demo
git pull --ff-only origin cloud/temporary-fargate-demo
git commit --allow-empty -m 'ci: request Linux verification [fixit-cloud-verify]'
git push origin HEAD:refs/heads/cloud/temporary-fargate-demo
gh run list --repo caml07/FixIt --branch cloud/temporary-fargate-demo \
  --commit "$(git rev-parse HEAD)"
gh run watch --repo caml07/FixIt RUN_ID --exit-status
gh run view --repo caml07/FixIt RUN_ID --log-failed
```

Alternatively use the repository Actions tab and select the run for the
exact commit. Check that all jobs ran, including four package jobs, eight
image jobs, the contracts job, and the HTTPS browser gateway job. If the
workflow is later approved on the default branch, GitHub also supports
`gh workflow run cloud-demo-verification.yml --repo caml07/FixIt --ref cloud/temporary-fargate-demo`.

The jobs use Ubuntu 24.04 and Node 24.22.3. Tests use disposable data and
services. Auth exercises Chromium HTTPS, PostgreSQL recovery and a Linux PTY.
The older test-only Auth-to-Tickets CSRF verifier remains skipped. The Tickets
job exercises real session-bound CSRF against the Auth code at the same SHA.
The gateway browser job uses the existing local verification profile and its
authenticated, bridge-only MongoDB fixture. The image matrix separately checks
production Chat startup with TLS MongoDB and checks the private MongoDB and
NATS images with a disposable CA. Local image tests and offline IAM linting
leave AWS runtime, CloudFront behavior and effective IAM authorization for an
authorized deployment.

Direct-to-ECR publishing still writes BuildKit snapshots and temporary layers
on the Docker daemon's filesystem. The publish script now creates one
disposable builder per target, removes its cache after each build, and checks
for 4 GiB free on the daemon, checkout and scratch filesystems before building.
That is a minimum headroom check. A single build can still require more.
If capacity remains insufficient, use the same script and reviewed commit on
a roomier Linux amd64 Docker host with authorized ECR/S3 access. Move git
clones and local scratch files to `/tmp` in CloudShell. Avoid running the
full Linux suite on the publishing host. Completed immutable ECR tags are
reused on retry. The script leaves other builders, images, volumes and caches
alone.

## Deploy and verify

### Finish the pinned release in GitHub Actions

Historical publishing procedure for this release. The handoff records the
successful run and the resume command that reuses its outputs.

The publisher builds from `8956adb2a33b503dca4056ed432c1d6abe497243` and
reuses existing immutable tags with that SHA. The workflow checkout can
advance independently. It uploads the React archive and writes its
`.published` marker after all eight tags and archive uploads succeed.
Run one publisher at a time. Leave the enabled expiry schedule in place.

From the updated checkout in CloudShell, use an IAM operator with permission
to create the GitHub OIDC provider if absent, create the dedicated role, and
attach its inline policy. Preview the exact permissions first:

```sh
cd /tmp/FixIt
export AWS_REGION=us-east-1 AWS_DEFAULT_REGION=us-east-1 AWS_PAGER=""
test "$(aws sts get-caller-identity --query Account --output text)" = 322405786227
aws cloudformation describe-stacks --stack-name fixit-foundation \
  --query 'Stacks[0]' --output json > /tmp/fixit-publisher-foundation.json
python3 -B infra/cloud/publish-role.py --render /tmp/fixit-publisher-foundation.json
python3 -B infra/cloud/publish-role.py --provision
# Type PROVISION-fixit-demo-github-publisher at the prompt.
```

The script reuses a GitHub provider with the `sts.amazonaws.com` audience
and refuses to overwrite a different role or policy. The role trusts only
the immutable GitHub repository identity and the demo branch. Its grants
expire at the teardown deadline. ECR pushes are limited to the four
foundation repositories. S3 writes are limited to the pinned web prefix.

GitHub requires the workflow file on the default branch for
`workflow_dispatch`. While the workflow lives only on the demo branch,
publish the reviewed workflow commit and opt in with a marked empty commit
from a clean checkout that contains it:

```sh
git switch cloud/temporary-fargate-demo
git commit --allow-empty -m 'ci: publish the pinned FixIt release [fixit-cloud-publish]'
git push origin HEAD:refs/heads/cloud/temporary-fargate-demo
gh run list --repo caml07/FixIt --branch cloud/temporary-fargate-demo \
  --commit "$(git rev-parse HEAD)"
# Use the run ID for "Publish FixIt demo release".
gh run watch RUN_ID --repo caml07/FixIt --exit-status
```

After the job succeeds, use an updated clean CloudShell checkout. Set
`demo_args` as above with your existing execution role, PKI directory, and
approved blocklist. The read-only preflight checks all eight immutable
image digests, the archive marker, and the active expiry schedule. The
deploy command skips Docker and reuses the existing expiry stack:

```sh
git pull --ff-only origin cloud/temporary-fargate-demo
export EXPECTED_AWS_ACCOUNT_ID=322405786227
release=8956adb2a33b503dca4056ed432c1d6abe497243
python3 -B infra/cloud/demo.py --account "$EXPECTED_AWS_ACCOUNT_ID" preflight \
  "${demo_args[@]}" --published-release "$release"
# After preflight passes and runtime deployment is authorized:
python3 -B infra/cloud/demo.py --account "$EXPECTED_AWS_ACCOUNT_ID" deploy \
  "${demo_args[@]}" --published-release "$release"
```

### Recover from a rejected network parameter

Inspect only the network stack after a `VpcCidr` validation failure or an
initial network rollback. For a Cloud Map tag denial, pull the corrected
commit and apply the IAM update above before deleting the failed record.
The update preview should show `discovery`, `ingress`, and `data` if the
live role was on the preceding policy version.

```sh
aws cloudformation describe-stacks --stack-name fixit-demo-network --region us-east-1 \
  --query 'Stacks[0].{Id:StackId,Status:StackStatus,Tags:Tags}'
```

If CloudFormation confirms the stack is absent, resume with
`--published-release 8956adb2a33b503dca4056ed432c1d6abe497243` using the
preflight and deploy commands above. A tagged, empty `REVIEW_IN_PROGRESS`
stack can also be retried as a create after you confirm its prior change set
is not running. If an empty review placeholder blocks preflight, or the
network stack is `ROLLBACK_COMPLETE` with no remaining resources, set
`network_id` to the exact ARN returned by the first command and inspect it:

```sh
aws cloudformation list-stack-resources --stack-name "$network_id" --region us-east-1
aws cloudformation list-change-sets --stack-name "$network_id" --region us-east-1
```

Confirm the record belongs to this failed attempt and has no remaining
resources or pending or executable change set. Only then run:

```sh
(
  set -e
  case "$network_id" in
    arn:aws:cloudformation:us-east-1:322405786227:stack/fixit-demo-network/*) ;;
    *) exit 1 ;;
  esac
  case "$(aws cloudformation describe-stacks --stack-name "$network_id" --region us-east-1 \
    --query 'Stacks[0].StackStatus' --output text)" in
    REVIEW_IN_PROGRESS|ROLLBACK_COMPLETE) ;;
    *) exit 1 ;;
  esac
  test "$(aws cloudformation list-stack-resources --stack-name "$network_id" --region us-east-1 \
    --query 'length(StackResourceSummaries[?ResourceStatus!=`"DELETE_COMPLETE"`])' --output json)" = 0
  test "$(aws cloudformation list-change-sets --stack-name "$network_id" --region us-east-1 \
    --query 'length(Summaries[?Status==`"CREATE_PENDING"` || Status==`"CREATE_IN_PROGRESS"` || ExecutionStatus==`"AVAILABLE"` || ExecutionStatus==`"EXECUTE_IN_PROGRESS"`])' --output json)" = 0
  aws cloudformation delete-stack --stack-name "$network_id" --region us-east-1
  aws cloudformation wait stack-delete-complete --stack-name "$network_id" --region us-east-1
)
```

Stop for review if other resources remain or the stack has another
status. The pinned release resume path verifies the existing expiry stack
and uses the uploaded images and archive.

### Validate the rendered teardown workflow

Run the AWS Step Functions syntax check from the reviewed checkout before
retrying deployment. It uses `states:ValidateStateMachineDefinition` and
creates no state machine. Inspect diagnostics and require `result: OK`
before proceeding:

```sh
(
  set -euo pipefail
  asl="$(mktemp /tmp/fixit-teardown.XXXXXXXX)"
  trap 'rm -f -- "$asl"' EXIT
  python3 -B infra/cloud/validate-demo.py --render-teardown-asl > "$asl"
  aws stepfunctions validate-state-machine-definition --region us-east-1 \
    --type STANDARD --severity WARNING --definition "file://$asl" \
    --output json --no-cli-pager | tee /dev/stderr | jq -e '.result == "OK"'
)
```

### Recover the expiry stack after an initial rollback failure

After applying the corrected IAM policies, inspect the failed stack and its
resources. Use the exact expiry stack ARN for both `ROLLBACK_FAILED` and
`ROLLBACK_COMPLETE`. In `ROLLBACK_COMPLETE`, a failed creation can leave a
stack record after its resources have been removed. Delete that record before
creating the stack again. If the failure instead occurred before
executing its first change set, use the placeholder procedure below.

```sh
expiry_id="$(aws cloudformation describe-stacks --stack-name fixit-demo-expiry \
  --region us-east-1 --query 'Stacks[0].StackId' --output text)"
aws cloudformation describe-stack-events --stack-name "$expiry_id" --region us-east-1 \
  --query 'StackEvents[?ResourceStatusReason!=null].[LogicalResourceId,ResourceStatus,ResourceStatusReason]'
aws cloudformation list-stack-resources --stack-name "$expiry_id" --region us-east-1
aws scheduler list-schedules --group-name fixit-demo --region us-east-1 \
  --query 'Schedules[].{Name:Name,State:State}'
```

Review the events and resource list before deleting the failed expiry stack.
Confirm it belongs to this attempt and no active demo depends on its
schedule. Run this guarded cleanup only for that stack:

```sh
(
  set -e
  test "$(aws sts get-caller-identity --query Account --output text)" = 322405786227
  case "$expiry_id" in
    arn:aws:cloudformation:us-east-1:322405786227:stack/fixit-demo-expiry/*) ;;
    *) exit 1 ;;
  esac
  case "$(aws cloudformation describe-stacks --stack-name "$expiry_id" --region us-east-1 \
    --query 'Stacks[0].StackStatus' --output text)" in
    ROLLBACK_COMPLETE|ROLLBACK_FAILED|DELETE_FAILED) ;;
    *) exit 1 ;;
  esac
  test "$(aws cloudformation describe-stacks --stack-name "$expiry_id" --region us-east-1 \
    --query "Stacks[0].Tags[?Key=='Deployment'].Value | [0]" --output text)" = fixit-demo-2026-12-04
  aws cloudformation delete-stack --stack-name "$expiry_id" --region us-east-1 \
    --role-arn "$FIXIT_CFN_ROLE_ARN"
  aws cloudformation wait stack-delete-complete --stack-name "$expiry_id" --region us-east-1
)
```

If the wait fails, inspect the new events and resolve the reported blocker.
Keep the execution role and foundation for the next attempt. A successful
cleanup lets the normal deployment recreate and verify the expiry schedule
before provisioning the runtime.

### Retry an unexecuted change set

If the first `fixit-demo-expiry` change set failed before execution, inspect
the expiry stack in `us-east-1` before retrying:

```sh
aws cloudformation describe-stacks --stack-name fixit-demo-expiry --region us-east-1 \
  --query 'Stacks[0].{Id:StackId,Status:StackStatus,Tags:Tags}'
# If the stack exists, set expiry_id to the exact stack ARN returned above.
aws cloudformation list-stack-resources --stack-name "$expiry_id" --region us-east-1
aws cloudformation list-change-sets --stack-name "$expiry_id" --region us-east-1 \
  --query 'Summaries[].{Id:ChangeSetId,Status:Status,Execution:ExecutionStatus}'
```

If CloudFormation confirms the stack does not exist, retry directly. An
unexecuted first change set can leave an empty `REVIEW_IN_PROGRESS`
placeholder. AWS CLI `deploy` treats that status as a create. Retry directly
if the placeholder has the expected deployment tag. If the preflight
rejects an untagged placeholder, confirm it belongs to this failed attempt,
has no resources, and has no change set pending or available for execution.
Then remove only that placeholder and wait before retrying:

```sh
aws cloudformation delete-stack --stack-name "$expiry_id" --region us-east-1
aws cloudformation wait stack-delete-complete --stack-name "$expiry_id" --region us-east-1
```

Stop for review if the stack has a different status or any resources. A
change-set creation failure alone does not require removing the foundation,
execution role, or retained data.

```sh
cd /tmp/FixIt
python3 -B infra/cloud/demo.py --account "$EXPECTED_AWS_ACCOUNT_ID" deploy "${demo_args[@]}"
```

This deploys reviewed templates through CloudFormation change sets. It
checks the account, branch, deadline, stack ownership and prerequisites,
then installs and verifies the one-time Scheduler entry before provisioning
the runtime. It resolves each ECR tag to an immutable digest. It archives
the React build under `releases/fixit/<commit>/web/` in the foundation bucket
while serving the same build from the NGINX image. The bucket policy stays
private and intact.

The browser uses HTTPS and WSS on the generated `*.cloudfront.net` hostname
with CloudFront's default trusted certificate and viewer TLS policy. React
uses relative API and Socket.IO URLs. Auth, Tickets and Chat receive the
exact HTTPS `ViewerOrigin` for their origin checks. CloudFront forwards
cookies, Origin, Fetch Metadata, the CSRF header and WebSocket upgrades.
Only hashed assets are cached. The NGINX gateway strips forwarded-IP and
origin-verification headers and continues to block internal HTTP routes.

CloudFront connects to the generated ALB DNS name over **HTTP port 80**.
The generated ALB name has no matching trusted certificate for CloudFront
origin TLS. The CloudFront origin-facing managed prefix list is the only ALB
ingress rule. The listener forwards only with the deployment's Secrets
Manager origin header and returns 403 by default. The prefix list and header
restrict access, but the hop carries the origin token, session cookies and
request data without transport encryption. Use synthetic data and disposable
credentials for this demo. All six ECS tasks keep private addresses.
[AWS origin TLS requirements](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/using-https-cloudfront-to-custom-origin.html)
· [ALB origin restrictions](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/restrict-access-to-load-balancer.html)

RDS forces TLS. The runtime and psql use `verify-full` with the RDS CA
bundle. The one-shot Prisma job uses required TLS with strict certificate
and hostname verification through the same trust bundle. The script checks
exit codes from role bootstrap, password setup, canonical migrations,
runtime grants, and synthetic Admin creation. Mongo and NATS are health
checked before the initial application rollout. On task replacement, Mongo
loses Chat data and JetStream loses messages and offsets.

Use the deployed viewer URL in a browser. Activate `admin@example.invalid`
using the temporary password entered in CloudShell. Rotate it through the
browser form, then create synthetic Reporter and Agent accounts through the
Admin UI. Keep their temporary credentials out of the recording.

```sh
FIXIT_VIEWER_ORIGIN="$(aws cloudformation describe-stacks --stack-name fixit-demo-ingress \
  --query "Stacks[0].Outputs[?OutputKey=='ViewerOrigin'].OutputValue | [0]" --output text)"
python3 -B infra/cloud/smoke-demo.py "$FIXIT_VIEWER_ORIGIN" admin@example.invalid
aws scheduler get-schedule --region us-east-1 --group-name fixit-demo \
  --name fixit-demo-expiry \
  --query '{state:State,time:ScheduleExpression,zone:ScheduleExpressionTimezone,target:Target.Arn}'
```

The smoke exercises React asset and deep-link delivery, login cookies,
protected API access, authenticated Socket.IO over WSS, CSRF rejection, and
logout. Also verify Reporter ticket creation and private evidence upload and
download, Agent claim and lifecycle, and Chat messages and notifications in
two browser sessions. This checks the broker and persistence path that health
and the smoke script alone cannot prove. Capture sanitized results and
screenshots under a reviewed `evidence/fixit/<commit>/` release-bucket prefix.
Exclude credentials, cookies, private keys, tokens and unredacted logs.

## Teardown

```sh
python3 -B infra/cloud/demo.py --account "$EXPECTED_AWS_ACCOUNT_ID" teardown
```

The command starts or watches the same Standard Step Functions workflow
used by EventBridge Scheduler. The scheduler can invoke only that machine.
The machine acts on nine named demo stacks and can update only the ingress
stack to disable its distribution before deletion. Its stack list comes
from its definition, independent of the execution payload. It removes ECS
services before ingress, then task definitions, IAM, RDS, attachment stack,
observability, demo secrets, and the temporary network including NAT/EIP.
The foundation, release data, ECR images, attachment bucket, RDS snapshot,
and short-retention logs remain. Copies of secrets are not academic evidence.

Check the execution and confirm there are no demo ECS tasks, enabled demo
CloudFront distribution, demo ALB, NAT gateway, or allocated demo EIP.
Inspect the output from CloudFormation for failed deletions and use a
reviewed repeat of the teardown workflow after correcting the reported
issue. Confirm the RDS snapshot and S3 evidence are present. Once the
execution and evidence are verified, delete the `fixit-demo-expiry` stack
separately to remove the schedule and automation roles. Leave retained
objects and backups for separate approval.

After verifying teardown and deleting the expiry stack, remove the
execution role and the policies owned by this workflow:

```sh
python3 -B infra/cloud/execution-role.py remove --confirm-teardown
```

The command checks all ten stack names before any IAM deletion. It leaves
the service-linked roles, foundation, evidence and retained data intact.

## Cost estimate

Illustrative on-demand rates for Northern Virginia, before credits and tax.
The six tasks total 2.75 vCPU and 5.5 GiB at about **$0.136/hour**. One NAT
gateway and its IPv4 add about **$0.050/hour** before data processing.
One ALB and two public IPv4 addresses add about **$0.033/hour** before LCUs.
Allow **$0.02–0.03/hour** for the micro RDS instance and 20 GiB storage,
subject to region and current pricing. The fixed total is approximately
**$1.9–2.0 for 8 hours** or **$17–18 for 72 hours**. Budget about **$25**
for a short light-traffic run, allowing for requests, transfer, migrations,
logs and secrets. Confirm rates, account eligibility and projected retention
charges before approving spend. Snapshots, S3 objects, ECR layers, and
retained log bytes can continue to incur charges.

The workflow verifies the deadline before runtime creation, limits execution
to the 72-hour window and stops starting stages 30 minutes before expiry.
Templates cap services at one task each, use one NAT gateway and ALB, and
disable RDS storage autoscaling by omitting its threshold. These controls
reduce exposure but billing alerts do not cap spend. Monitor the teardown
execution and Billing console, especially if CloudFormation reports failure.

Pricing references [Fargate and ALB](https://docs.aws.amazon.com/solutions/latest/prebid-server-deployment-on-aws/cost1.html),
[NAT and IPv4](https://aws.amazon.com/vpc/pricing/), and
[RDS for PostgreSQL](https://aws.amazon.com/rds/postgresql/pricing/).
