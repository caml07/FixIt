# Temporary FixIt AWS demo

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
- Supply an existing, publicly delegated Route 53 hosted zone in the same
  account and two unused names in that zone. The ingress stack generates a
  DNS-validated ACM certificate for both names. Verify the zone delegation,
  ACM issuance permission and, if present, CAA policy before starting.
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

Use `fixit-demo.<approved-zone>` for the browser and
`fixit-origin.<approved-zone>` for the ALB origin. The real zone name and
zone ID are account inputs. The authoritative public zone must delegate to
the Route 53 name servers. Leave both A aliases unused. The ingress stack
creates the CloudFront alias, ALB alias and ACM DNS validation records. Use
the viewer name for Auth and every browser test.

The execution role must trust `cloudformation.amazonaws.com`. The exact
regional provider action inventory comes from
`python3 -B infra/cloud/role-permissions.py` in CloudShell. Review create,
read, update, delete and tagging permissions for every listed resource.
Use the specific foundation VPC, app route table, subnet and ECS cluster
where supported. Scope DNS writes to the one hosted zone and the two alias
names plus the ACM validation CNAMEs beneath them. Scope dynamic reference
`secretsmanager:GetSecretValue` to
`arn:aws:secretsmanager:us-east-1:<account>:secret:fixit/demo/cloudfront-origin-token-*`.
Limit `iam:PassRole` to this deployment's task and automation roles with
`iam:PassedToService` set to the corresponding ECS Tasks, Step Functions,
or Scheduler service. Restrict any required `iam:CreateServiceLinkedRole`
to the AWS service names from the provider report. Some create or describe
actions lack resource-level scoping. Review those separately and apply
region, account and request-tag conditions where the service supports them.
The operator, separately, needs `iam:PassRole` for this one CloudFormation
role and for the specific one-shot task roles passed to ECS.

The password blocklist is an approved UTF-8 text file, one candidate per
line, at most 65,536 bytes. Include at least one entry with 15 or more
Unicode characters and at most 1,024 UTF-8 bytes after normalization.
Keep the file outside Git and never use real passwords as demonstration
inputs. Auth loads the file contents from its scoped Secrets Manager entry.

## Clone and validate in CloudShell

These commands make no AWS resource changes. Set account inputs from the
approved deployment record. Use the exact reviewed commit when cloning.

```sh
cd /tmp
git clone --single-branch --branch cloud/temporary-fargate-demo https://github.com/caml07/FixIt.git FixIt
cd /tmp/FixIt
git rev-parse HEAD
export AWS_REGION=us-east-1 AWS_DEFAULT_REGION=us-east-1 AWS_PAGER=""
export FIXIT_VIEWER_NAME="fixit-demo.$FIXIT_PUBLIC_ZONE"
export FIXIT_ALB_NAME="fixit-origin.$FIXIT_PUBLIC_ZONE"
demo_args=(--cfn-role "$FIXIT_CFN_ROLE_ARN" --zone "$FIXIT_ZONE_ID"
  --domain "$FIXIT_VIEWER_NAME" --origin "$FIXIT_ALB_NAME"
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
dig +short NS "$FIXIT_PUBLIC_ZONE"
aws route53 get-hosted-zone --id "$FIXIT_ZONE_ID" --query 'DelegationSet.NameServers'
aws iam get-role --role-name "${FIXIT_CFN_ROLE_ARN##*/}" --query 'Role.{Arn:Arn,Trust:AssumeRolePolicyDocument}'
python3 -B infra/cloud/role-permissions.py
python3 -B infra/cloud/demo.py --account "$EXPECTED_AWS_ACCOUNT_ID" preflight "${demo_args[@]}"
```

Compare the two NS results and verify that the certificate authority
authorization records, if configured, permit ACM. Before opening the
deployment window, use Node 24.22.3 and a local Docker engine for the
remaining checks. These commands use local containers and tags.

```sh
test "$(node --version)" = v24.22.3
npx --yes @redocly/cli@2.79.0 lint docs/openapi.json
CONTAINER_ENGINE=docker node scripts/ci/check-apps.mjs
CONTAINER_ENGINE=docker sh scripts/ci/check-migration.sh
docker build --platform linux/amd64 -f services/auth/Dockerfile -t fixit-auth:local-check .
node scripts/ci/check-auth-image.mjs
docker build --platform linux/amd64 -t fixit-tickets:local-check services/tickets
docker build --platform linux/amd64 -t fixit-chat:local-check services/chat
docker build --platform linux/amd64 -f infra/cloud/mongo.Dockerfile -t fixit-mongo:local-check .
docker build --platform linux/amd64 -f infra/cloud/nats.Dockerfile -t fixit-nats:local-check .
docker build --platform linux/amd64 --target migrate -f services/auth/Dockerfile -t fixit-migrate:local-check .
docker build --platform linux/amd64 -f infra/cloud/db-admin.Dockerfile -t fixit-db-admin:local-check .
docker build --platform linux/amd64 -f infra/cloud/edge.Dockerfile -t fixit-edge:local-check .
docker run --rm --network none fixit-edge:local-check nginx -t
```

## Deploy and verify

```sh
cd /tmp/FixIt
python3 -B infra/cloud/demo.py --account "$EXPECTED_AWS_ACCOUNT_ID" deploy \
  --cfn-role "$FIXIT_CFN_ROLE_ARN" --zone "$FIXIT_ZONE_ID" \
  --domain "$FIXIT_VIEWER_NAME" --origin "$FIXIT_ALB_NAME" \
  --pki-dir /tmp/fixit-private-pki --blocklist "$FIXIT_APPROVED_BLOCKLIST"
```

This deploys reviewed templates through CloudFormation change sets. It
checks the account, branch, deadline, stack ownership and prerequisites,
then installs and verifies the one-time Scheduler entry before provisioning
the runtime. It resolves each ECR tag to an immutable digest. It archives
the React build under `releases/fixit/<commit>/web/` in the foundation bucket
while serving the same build from the NGINX image. The bucket policy stays
private and intact.

The viewer and ALB origin both use HTTPS. CloudFront forwards the browser's
cookies, Origin, Fetch Metadata, CSRF header and WebSocket handshake. Only
hashed assets are cached. ALB ingress is restricted to CloudFront's managed
prefix list and requires the deployment's origin header. The edge forwards
public routes only and strips forwarded-IP and origin-verification headers.
All six tasks use private IPs, with Chat and Tickets reaching their data
services through private Cloud Map records and scoped network rules.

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
python3 -B infra/cloud/smoke-demo.py "https://$FIXIT_VIEWER_NAME" admin@example.invalid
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
separately to remove the schedule and automation roles. Check for orphaned
ACM DNS validation records in the existing hosted zone and review them
before removal. Leave retained objects and backups for separate approval.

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
