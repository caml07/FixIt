# FixIt defense runbook - Dec 3, 2026

Current project checkpoint, academic deliverables and final topology: [025](../../docs/025.Cloud-Final-Checkpoint.md). The live deployment was confirmed again on Dec 2 Managua time. Keep application and database tasks running until the team completes its demonstration.

Run from this repository root in an AWS-authenticated terminal (Fish supported).
Deployment branch/worktree: cloud/recovery-eduardo. No CloudFront or public
PostgreSQL/MongoDB. The release images are pinned by digest in ECS.

## Verified data and infrastructure

- RDS private and encrypted; 12 synthetic users, 12 tickets, 12 attachment
  references restored; zero sessions; all four Prisma migrations applied;
  least-privilege grants task exited zero.
- 12 attachment files in private S3, with SHA-256 verification.
- MongoDB restored and verified: 16 messages, 12 ticket projections.
- Mongo and NATS ECS services healthy; 5 GiB encrypted EBS each.
- NGINX and Cloudflare Quick Tunnel run together in the Edge Fargate task.
  HTTPS health and React shell verified. No custom domain needed.
- The original services stack is a rolled-back, empty audit record.
  fixit-demo-runtime is the live services stack and is included in teardown.
- The original four updated ECR images are tagged
  tree-4db588cf374abd989c7ed62cf5efc67aeca2bc63; remaining service images
  use 8956adb2a33b503dca4056ed432c1d6abe497243.

## Access and first activation

    python3 -B infra/cloud/defense.py status
    python3 -B infra/cloud/defense.py verify

If the temporary URL changes or Auth/Tickets/Chat are not activated:

    python3 -B infra/cloud/defense.py activate --apply

This discovers the URL from the active Edge task log, verifies HTTPS,
configures exactly that allowed origin in Auth/Tickets/Chat, and starts them.
It refuses to update the database or Edge task definitions unexpectedly.

    cat ~/.local/state/fixit-demo-2026-12-04/public-origin

The URL is temporary and may change after an Edge task restart. Re-run activate
and share the new URL if that occurs. Do not repeat either data import.
Use the existing synthetic test accounts, never personal/production data.

## Authenticated verification

    python3 -B infra/cloud/smoke-demo.py (cat ~/.local/state/fixit-demo-2026-12-04/public-origin) EMAIL

Replace EMAIL with an existing activated synthetic account; enter the password
in the private prompt. The smoke test checks React assets/SPA, login cookie,
Tickets reads, authenticated WSS, CSRF and logout. Check a ticket and chat with
the team in the browser too.

## Pause after testing

    python3 -B infra/cloud/defense.py pause --apply

Stops application writers, creates and waits for encrypted EBS snapshots,
then scales Mongo/NATS to zero and requests RDS stop. No stateful stop if
snapshot validation fails. NAT, ALB, storage and snapshots still incur charges.
Snapshot recovery is crash-consistent, not automatic zero-loss recovery
after unplanned ECS replacement. Pause/start must be verified live.
Do not delete stacks tonight: the demo must resume tomorrow.

## Start before defense

    python3 -B infra/cloud/defense.py start --apply
    python3 -B infra/cloud/defense.py verify

Requires verified EBS checkpoint IDs (saved in
~/.local/state/fixit-demo-2026-12-04/snapshots.json) and private RDS.
Restarts data services first, starts Edge, discovers its new URL, updates
allowed origins and starts application services. Refuses to launch empty
stateful stores. If no pause was performed, use verify instead.

## Friday cleanup

Automatic Step Functions teardown remains scheduled Dec 4 at noon Managua.
It includes the runtime stack, and excludes the CloudFront disable phase.
Foundation, S3 objects, ECR, retained log groups, RDS snapshots, ACM and any
EBS snapshots require separate final cleanup. Export approved evidence and
backups and verify the inventory; do not remove shared or unrelated resources.
The final retained-resource cleanup is not yet automated or verified.

## Active connectivity and cost evidence

See FINAL-CLOUD-EVIDENCE.md. All three private diagnostic probes completed with exit 0. Capture CloudWatch group /fixit/demo/db-admin, connectivity/probe/ streams, and route tables for A5. The diagnostic tasks are stopped; no service security group was changed. The 24/7 cost estimate is $186.70/month, $2,240.37/year before credits; not actual billed spend.
