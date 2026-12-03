# Final cloud evidence — December 2, 2026 (Managua)
Six ECS services running, release 0.7.0 candidate; private RDS and 12 restored users/tickets/attachment references; zero imported sessions; four Prisma migrations; 16 MongoDB messages and 12 projections; 12 SHA-256 checked S3 objects; four CPU alarms OK; verified HTTPS and authenticated smoke. Five subnets: public 10.20.1.0/24 and 10.20.2.0/24; application 10.20.10.0/24; data 10.20.20.0/24 and 10.20.21.0/24. Public IGW routes; app NAT; isolated data local-only route. No public task IP or DB.
## Active network tests
Three one-time Fargate probes, private app subnet, existing migration/edge/chat SGs, no changed network rules; each STOPPED with exit 0. CloudWatch group /fixit/demo/db-admin, stream prefix connectivity/probe/. Not an active egress test from isolated data subnets.

### migration
```text
BEGIN connectivity probe: migration
HTTPS_EGRESS=PASS
wget: download timed out
HTTP_EGRESS=BLOCKED
fixit-demo-postgres.csfoc6c20qf5.us-east-1.rds.amazonaws.com:5432 - accepting connections
RDS_ALLOWED=PASS
PROBE_COMPLETE
```

### edge
```text
BEGIN connectivity probe: edge
HTTPS_EGRESS=PASS
wget: download timed out
HTTP_EGRESS=BLOCKED
fixit-demo-postgres.csfoc6c20qf5.us-east-1.rds.amazonaws.com:5432 - no response
RDS_DENIED=PASS
MONGO_DENIED=PASS
PROBE_COMPLETE
```

### chat
```text
BEGIN connectivity probe: chat
HTTPS_EGRESS=PASS
wget: download timed out
HTTP_EGRESS=BLOCKED
MONGO_ALLOWED=PASS
NATS_ALLOWED=PASS
PROBE_COMPLETE
```

## Annual cost estimate
730 hours/month, us-east-1, before credits. Five 0.5 vCPU/1 GiB tasks + NATS 0.25/0.5 = 2.75 vCPU/5.5 GiB. Fargate 99.110275 USD/month; RDS db.t4g.micro 11.68 + gp3 20 GiB 2.30; EBS 10 GiB 0.80; NAT 32.895 (1 GB); ALB 17.009 (0.1 average LCU); 3 assumed public IPv4 10.95; 24 secrets 9.60; Cloud Map/DNS 1.10; CloudWatch 0.93; ECR 0.30 (3 GB); S3 0.023 (1 GB).
Total 186.697275 USD/month, 2240.3673 USD/year. RDS rates verified via AWS Price List API: 0.016/hour and 0.115/GB-month. Other rates based on published AWS pricing and stated usage assumptions. Excludes variable API/DNS requests, additional transfer, burst CPU, extra backups, taxes and workflow usage. This is a manual rate model, not a Pricing Calculator export.
Cost Explorer account-wide usage Nov 23–Dec 2: 0.0847243681 USD, credits -0.0847243683 USD; December data estimated, billing latency applies. Not FixIt-specific or final.
## Academic evidence
First report A2 static S3 site was demonstrated and removed; existing screenshots are historical. C literature survey exists; updated standalone point F report includes literature, live connectivity results, and cost model. Official Calculator screenshot/export, final static website if needed, presentation/video, pause/resume verification and retained-resource cleanup remain pending.
Point F: https://docs.google.com/document/d/1LBrwPtsN8IUNbzInr4Ux7WhiIlEq121UoZ_quPhxskQ/edit
