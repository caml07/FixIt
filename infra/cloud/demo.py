#!/usr/bin/env python3
"""Deploy or remove the fixed set of FixIt demo stacks from an authorized CloudShell."""

import argparse
from datetime import datetime, timedelta, timezone
from getpass import getpass
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unicodedata
from urllib.parse import quote, urlencode

ROOT = Path(__file__).resolve().parents[2]
CLOUD = ROOT / "infra/cloud"
FOUNDATION = "fixit-foundation"
EXPIRY = datetime(2026, 12, 4, 18, tzinfo=timezone.utc)
EXPRESSION = "at(2026-12-04T18:00:00)"
TAG = "fixit-demo-2026-12-04"
STACKS = {
    "expiry": "automatic-teardown", "network": "application-network",
    "postgres": "private-postgres", "attachments": "private-attachments",
    "secrets": "secrets", "ingress": "https-ingress", "iam": "task-iam",
    "logs": "observability", "tasks": "task-definitions", "services": "ecs-services",
}
SERVICES = ("Auth", "Tickets", "Chat", "Edge", "Mongo", "Nats")
TLS_OPTIONS = urlencode({"sslmode": "verify-full",
                         "sslrootcert": "/etc/ssl/certs/fixit-rds.pem"})


class CommandError(RuntimeError):
    pass


def cli(*args, query=None):
    command = ["aws", *args, "--region", "us-east-1", "--no-cli-pager", "--output", "json"]
    if query:
        command += ["--query", query]
    result = subprocess.run(command, check=False, capture_output=True, text=True)
    if result.returncode:
        raise CommandError(result.stderr.strip())
    return json.loads(result.stdout) if result.stdout.strip() else None


def stack_name(key):
    return f"fixit-demo-{key}"


def describe_stack(name, required=True):
    try:
        return cli("cloudformation", "describe-stacks", "--stack-name", name)["Stacks"][0]
    except CommandError as error:
        if not required and "ValidationError" in str(error) and "does not exist" in str(error):
            return None
        raise


def outputs(stack):
    return {i["OutputKey"]: i["OutputValue"] for i in stack.get("Outputs", [])}


def owned_stack(key, required=True):
    stack = describe_stack(stack_name(key), required)
    if stack and {"Key": "Deployment", "Value": TAG} not in stack.get("Tags", []):
        raise RuntimeError(f"Stack {stack_name(key)} lacks the expected ownership tag")
    return stack


def check_window():
    remaining = EXPIRY - datetime.now(timezone.utc)
    if not timedelta(minutes=30) < remaining <= timedelta(hours=72):
        raise RuntimeError("Deployment window must be within 72 hours and end at least 30 minutes before expiry")


def deploy(key, args, values):
    check_window()
    owned_stack(key, required=False)
    template = CLOUD / f"{STACKS[key]}.json"
    model = json.loads(template.read_text(encoding="utf-8"))
    params = model.get("Parameters", {})
    missing = [k for k, v in params.items() if k not in values and "Default" not in v]
    if missing:
        raise RuntimeError(f"{key}: missing template inputs {', '.join(missing)}")
    pairs = [f"{p}={values[p]}" for p in params if p in values]
    command = [
        "aws", "cloudformation", "deploy", "--region", "us-east-1", "--no-cli-pager",
        "--stack-name", stack_name(key), "--template-file", str(template),
        "--role-arn", args.cfn_role, "--capabilities", "CAPABILITY_NAMED_IAM",
        "--no-fail-on-empty-changeset", "--tags", "Project=FixIt", f"Deployment={TAG}",
    ]
    if pairs:
        command += ["--parameter-overrides", *pairs]
    subprocess.run(command, cwd=ROOT, check=True)
    return outputs(owned_stack(key))


def verify_schedule(machine):
    schedule = cli("scheduler", "get-schedule", "--group-name", "fixit-demo",
                   "--name", "fixit-demo-expiry")
    if not (
        schedule["State"] == "ENABLED"
        and schedule["ScheduleExpression"] == EXPRESSION
        and schedule["ScheduleExpressionTimezone"] == "UTC"
        and schedule["FlexibleTimeWindow"]["Mode"] == "OFF"
        and schedule["Target"]["Arn"] == machine
    ):
        raise RuntimeError("Teardown schedule has unexpected settings")
    print("Verified teardown scheduling for 2026-12-04 18:00 UTC.", flush=True)


def validate_local(publishing=True):
    tools = ("aws", "bash", "git", "openssl") + (("docker",) if publishing else ())
    for tool in tools:
        if not shutil.which(tool):
            raise RuntimeError(f"Required command missing: {tool}")
    if publishing and shutil.disk_usage("/tmp").free < 6 * 1024**3:
        raise RuntimeError("CloudShell requires at least 6 GiB free under /tmp for this workflow")
    if not ROOT.is_relative_to(Path("/tmp")):
        raise RuntimeError("Clone the release into /tmp in CloudShell")
    if publishing:
        subprocess.run(["docker", "info", "--format", "{{.ServerVersion}}"], check=True)
        subprocess.run(["docker", "buildx", "version"], check=True)
    branch = subprocess.check_output(["git", "branch", "--show-current"], cwd=ROOT, text=True).strip()
    if branch != "cloud/temporary-fargate-demo" or subprocess.check_output(
        ["git", "status", "--porcelain"], cwd=ROOT, text=True
    ).strip():
        raise RuntimeError("Use a clean, reviewed cloud/temporary-fargate-demo release commit")


def preflight(args, base):
    vpc = base["VpcId"]
    cidr = cli("ec2", "describe-vpcs", "--vpc-ids", vpc)["Vpcs"][0]["CidrBlock"]
    internet = cli("ec2", "describe-internet-gateways", "--filters", f"Name=attachment.vpc-id,Values={vpc}")
    if len(internet["InternetGateways"]) != 1:
        raise RuntimeError("Expected one internet gateway attached to the foundation VPC")
    prefix = cli("ec2", "describe-managed-prefix-lists", "--filters",
                 "Name=prefix-list-name,Values=com.amazonaws.global.cloudfront.origin-facing")["PrefixLists"]
    public_az = cli("ec2", "describe-subnets", "--subnet-ids", base["PublicSubnetId"])["Subnets"][0]["AvailabilityZone"]
    zones = cli("ec2", "describe-availability-zones", "--filters", "Name=state,Values=available",
                "Name=zone-type,Values=availability-zone")["AvailabilityZones"]
    other = next((z["ZoneName"] for z in zones if z["ZoneName"] != public_az), None)
    offerings = cli("rds", "describe-orderable-db-instance-options", "--engine", "postgres",
                    "--engine-version", args.pg_version, "--db-instance-class", "db.t4g.micro")
    if not other or len(prefix) != 1 or not offerings["OrderableDBInstanceOptions"]:
        raise RuntimeError("Missing second AZ, CloudFront managed prefix list, or the requested RDS offering")
    routes = cli("ec2", "describe-route-tables", "--route-table-ids", base["AppRouteTableId"])
    if any(r.get("DestinationCidrBlock") == "0.0.0.0/0"
           for r in routes["RouteTables"][0]["Routes"]):
        network = owned_stack("network", required=False)
        if not network:
            raise RuntimeError("Foundation app route table already has a default route")
        nat_id = cli("cloudformation", "describe-stack-resource", "--stack-name",
                     network["StackId"], "--logical-resource-id", "NatGateway")["StackResourceDetail"]["PhysicalResourceId"]
        if not any(r.get("NatGatewayId") == nat_id for r in routes["RouteTables"][0]["Routes"]
                   if r.get("DestinationCidrBlock") == "0.0.0.0/0"):
            raise RuntimeError("Existing default route does not point to the demo NAT gateway")
    return {"VpcCidr": cidr, "InternetGatewayId": internet["InternetGateways"][0]["InternetGatewayId"],
            "PublicSubnetBAz": other, "CloudFrontPrefixListId": prefix[0]["PrefixListId"]}


def blocklist_file(path):
    data = path.read_bytes()
    if len(data) > 65536:
        raise RuntimeError("Approved password blocklist exceeds 64 KiB")
    lines = [unicodedata.normalize("NFC", line).strip() for line in data.decode("utf-8").splitlines()]
    if not any(len(line) >= 15 and len(line.encode("utf-8")) <= 1024 for line in lines):
        raise RuntimeError("Approved password blocklist has no usable entry")


def has_value(arn):
    metadata = cli("secretsmanager", "describe-secret", "--secret-id", arn)
    return any("AWSCURRENT" in stages for stages in metadata.get("VersionIdsToStages", {}).values())


def put_file(arn, file):
    cli("secretsmanager", "put-secret-value", "--secret-id", arn, "--secret-string", f"file://{file}")


def provision_pki(args, values):
    names = {f"{dep}{kind}Arn": file for dep in ("Mongo", "Nats") for kind, file in (
        ("CaCertificate", "ca-cert.pem"), ("ServerCertificate", f"{dep.lower()}-server-cert.pem"),
        ("ServerPrivateKey", f"{dep.lower()}-server-key.pem"))}
    missing = [name for name in names if not has_value(values[name])]
    if missing:
        if not args.pki_dir.is_dir():
            if len(missing) != len(names):
                raise RuntimeError("Recover the original PKI files before resuming a partial secret upload")
            subprocess.run(["bash", str(CLOUD / "generate-private-service-pki.sh"), str(args.pki_dir)],
                           cwd=ROOT, check=True)
        if args.pki_dir.is_symlink() or args.pki_dir.stat().st_mode & 0o077:
            raise RuntimeError("PKI directory permissions must be owner-only")
        ca = args.pki_dir / "ca-cert.pem"
        for dep in ("mongo", "nats"):
            cert = args.pki_dir / f"{dep}-server-cert.pem"
            key = args.pki_dir / f"{dep}-server-key.pem"
            for pem in (cert, ca, key):
                if not pem.is_file() or pem.is_symlink() or pem.stat().st_mode & 0o077:
                    raise RuntimeError(f"PKI file must be a regular owner-only file: {pem.name}")
            subprocess.run(["openssl", "verify", "-CAfile", str(ca), "-purpose", "sslserver",
                            "-verify_hostname", f"{dep}.fixit.internal", str(cert)], check=True)
            if dep == "mongo":
                subprocess.run(["openssl", "verify", "-CAfile", str(ca), "-purpose", "sslserver",
                                "-verify_ip", "127.0.0.1", str(cert)], check=True)
            if subprocess.check_output(["openssl", "x509", "-in", str(cert), "-pubkey", "-noout"]) != (
                subprocess.check_output(["openssl", "pkey", "-in", str(key), "-pubout"])
            ):
                raise RuntimeError(f"{dep} server certificate does not match its key")
        for name in missing:
            put_file(values[name], args.pki_dir / names[name])
    blocklist = values["PasswordBlocklistContentArn"]
    if not has_value(blocklist):
        blocklist_file(args.blocklist)
        put_file(blocklist, args.blocklist)


def write_database_urls(values):
    def secret(key):
        return cli("secretsmanager", "get-secret-value", "--secret-id",
                   values[key], query="SecretString")

    master = json.loads(secret("DBMasterSecretArn"))
    credentials = {
        "Master": (master["username"], master["password"]),
        "Auth": ("fixit_auth_app", secret("AuthRuntimePasswordArn")),
        "Tickets": ("fixit_tickets_app", secret("TicketsRuntimePasswordArn")),
        "Migration": ("fixit_migration_owner", secret("MigrationOwnerPasswordArn")),
    }
    host = values["DBEndpointAddress"]
    if not re.fullmatch(r"[\w.-]+\.rds\.amazonaws\.com", host, re.ASCII):
        raise RuntimeError("Unexpected RDS endpoint")
    with tempfile.TemporaryDirectory(prefix="fixit-db-", dir="/tmp") as tmp:
        for kind, (user, password) in credentials.items():
            arn = values[f"{kind}DatabaseUrlArn"]
            # RDS-managed master credentials can rotate. Refresh its URL on each deployment.
            if kind != "Master" and has_value(arn):
                continue
            path = Path(tmp) / "url"
            with path.open("x", encoding="utf-8") as file:
                file.write(f"postgresql://{quote(user, safe='')}:{quote(password, safe='')}@{host}:5432/fixit?{TLS_OPTIONS}")
            put_file(arn, path)
            path.unlink()


def provision_demo_admin_password(values):
    arn = values["DemoAdminPasswordArn"]
    if has_value(arn):
        return
    if not sys.stdin.isatty():
        raise RuntimeError("Enter the bootstrap password in a private interactive terminal")
    password = getpass("Choose the synthetic Admin temporary password (24 to 128 printable non-space ASCII characters): ")
    if not re.fullmatch(r"[!-~]{24,128}", password) or password != getpass("Repeat the temporary password: "):
        raise RuntimeError("Invalid temporary password or confirmation mismatch")
    with tempfile.TemporaryDirectory(prefix="fixit-admin-", dir="/tmp") as tmp:
        file = Path(tmp) / "password"
        file.write_text(password, encoding="ascii")
        put_file(arn, file)


def image_uris(base, tag):
    result = {}
    for image, repo, suffix in (
        ("Auth", "Auth", ""), ("Tickets", "Tickets", ""), ("Chat", "Chat", ""),
        ("Edge", "Edge", ""), ("Migration", "Auth", "-migrate"),
        ("DbAdmin", "Auth", "-db-admin"), ("Nats", "Chat", "-nats"),
        ("Mongo", "Chat", "-mongo"),
    ):
        uri = base[f"{repo}RepositoryUri"]
        digest = cli("ecr", "describe-images", "--repository-name", uri.split("/", 1)[1],
                     "--image-ids", f"imageTag={tag}{suffix}", query="imageDetails[0].imageDigest")
        if not re.fullmatch(r"sha256:[a-f0-9]{64}", digest or ""):
            raise RuntimeError(f"Invalid ECR image digest for {image}")
        result[f"{image}ImageDigestUri"] = f"{uri}@{digest}"
    return result


def run_database_task(values, key):
    check_window()
    cluster = values["ClusterName"]
    spec = {"awsvpcConfiguration": {"subnets": [values["AppSubnetId"]],
                                   "securityGroups": [values["MigrationSecurityGroupId"]],
                                   "assignPublicIp": "DISABLED"}}
    definition = values[f"{key}TaskDefinitionArn"]
    launch = cli("ecs", "run-task", "--cluster", cluster, "--launch-type", "FARGATE",
                 "--platform-version", "1.4.0", "--task-definition", definition,
                 "--count", "1", "--started-by", "fixit-demo-db",
                 "--network-configuration", json.dumps(spec))
    tasks = launch.get("tasks", [])
    if launch.get("failures") or len(tasks) != 1:
        raise RuntimeError(f"{key} did not create one initialization task")
    arn = tasks[0]["taskArn"]
    try:
        for _ in range(90):
            task = cli("ecs", "describe-tasks", "--cluster", cluster, "--tasks", arn)["tasks"][0]
            if task["lastStatus"] == "STOPPED":
                if all(c.get("exitCode") == 0 for c in task["containers"]) and task["containers"]:
                    print(f"{key}: completed with exit code 0", flush=True)
                    return
                raise RuntimeError(f"{key} failed. Review the private task logs for {arn}.")
            time.sleep(5)
        raise RuntimeError(f"{key} exceeded its initialization timeout")
    finally:
        if 'task' not in locals() or task["lastStatus"] != "STOPPED":
            cli("ecs", "stop-task", "--cluster", cluster, "--task", arn,
                "--reason", "FixIt demo initialization stopped before completion")


def wait_services(values, services):
    cluster = values["ClusterName"]
    names = [values[f"{s}ServiceName"] for s in services]
    cli("ecs", "wait", "services-stable", "--cluster", cluster, "--services", *names)
    found = cli("ecs", "describe-services", "--cluster", cluster, "--services", *names)["services"]
    for service in services:
        current = next((s for s in found if s["serviceName"] == values[f"{service}ServiceName"]), {})
        if not (current.get("desiredCount") == current.get("runningCount") == 1
                and current.get("taskDefinition") == values[f"{service}TaskDefinitionArn"]
                and any(d.get("status") == "PRIMARY" and d.get("rolloutState") == "COMPLETED"
                        for d in current.get("deployments", []))):
            raise RuntimeError(f"{service} did not stabilize on the submitted task definition")
        if service in {"Mongo", "Nats"}:
            running = cli("ecs", "list-tasks", "--cluster", cluster,
                          "--service-name", current["serviceName"], "--desired-status", "RUNNING")
            arns = running["taskArns"]
            if len(arns) != 1:
                raise RuntimeError(f"{service} must have exactly one running task")
            task = cli("ecs", "describe-tasks", "--cluster", cluster, "--tasks", arns[0])["tasks"][0]
            if task.get("healthStatus") != "HEALTHY":
                raise RuntimeError(f"{service} has not passed its container health check")


def check_preflight(args):
    validate_local(publishing=not args.published_release)
    if args.published_release:
        subprocess.run(["git", "merge-base", "--is-ancestor", args.published_release, "HEAD"],
                       cwd=ROOT, check=True)
    check_window()
    base = outputs(describe_stack(FOUNDATION))
    required = ("VpcId", "PublicSubnetId", "AppSubnetId", "AppRouteTableId", "DataSubnetAId",
                "DataSubnetBId", "ClusterName", "ReleaseBucketName",
                *(f"{name}RepositoryUri" for name in ("Auth", "Tickets", "Chat", "Edge")))
    if any(not base.get(k) for k in required):
        raise RuntimeError("Missing a required foundation output")
    for key in STACKS:
        owned_stack(key, required=False)
    blocklist_file(args.blocklist)
    return base, preflight(args, base)


def viewer_origin(ingress):
    domain = ingress.get("CloudFrontDomainName", "")
    origin = ingress.get("ViewerOrigin")
    if not re.fullmatch(r"d[a-z0-9]+\.cloudfront\.net", domain) or origin != f"https://{domain}":
        raise RuntimeError("Ingress must provide its generated HTTPS CloudFront viewer origin")
    return origin


def published_artifacts(base, release):
    stack = owned_stack("expiry")
    if stack["StackStatus"] not in {"CREATE_COMPLETE", "UPDATE_COMPLETE"}:
        raise RuntimeError("Resume requires a completed expiry stack")
    expiry = outputs(stack)
    verify_schedule(expiry["StateMachineArn"])
    images = image_uris(base, release)
    marker = cli("s3api", "head-object", "--bucket", base["ReleaseBucketName"],
                 "--key", f"releases/fixit/{release}/web/.published", query="Metadata.release")
    if marker != release:
        raise RuntimeError("The published React archive marker does not match the requested release")
    return expiry, images


def deploy_demo(args, account):
    base, settings = check_preflight(args)
    values = {**base, **settings}
    tag = args.published_release
    if tag:
        expiry, images = published_artifacts(base, tag)
    else:
        expiry = deploy("expiry", args, {})
        verify_schedule(expiry["StateMachineArn"])
        env = {**os.environ, "EXPECTED_AWS_ACCOUNT_ID": account, "AWS_REGION": "us-east-1",
               "FOUNDATION_STACK": FOUNDATION}
        subprocess.run(["bash", str(CLOUD / "publish-images.sh"), "--publish"],
                       cwd=ROOT, env=env, check=True)
        tag = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
        images = image_uris(base, tag)
    values.update(images)
    values.update(deploy("network", args, values | {"FoundationPublicSubnetA": base["PublicSubnetId"]}))
    values.update(deploy("postgres", args, values | {"DBEngineVersion": args.pg_version,
                  "DataSubnetIds": f'{base["DataSubnetAId"]},{base["DataSubnetBId"]}'}))
    values.update(deploy("attachments", args, values))
    values.update(deploy("secrets", args, values))
    provision_pki(args, values)
    write_database_urls(values)
    provision_demo_admin_password(values)
    values.update(deploy("logs", args, values | {"LogRetentionDays": "3"}))
    for name in ("Auth", "Tickets", "Chat", "Edge"):
        uri = base[f"{name}RepositoryUri"]
        values[f"{name}RepositoryArn"] = f"arn:aws:ecr:us-east-1:{account}:repository/{uri.split('/', 1)[1]}"
    for role, secrets in {
        "Auth": ["AuthDatabaseUrl", "AuthCsrfKey", "AuthTicketsToken", "SharedChatToken", "PasswordBlocklistContent"],
        "Tickets": ["TicketsDatabaseUrl", "AuthTicketsToken", "SharedChatToken"],
        "Chat": ["SharedChatToken", "MongoChatPassword", "MongoCaCertificate"],
        "Migration": ["MigrationDatabaseUrl"],
        "Mongo": ["MongoRootPassword", "MongoChatPassword", "MongoCaCertificate", "MongoServerCertificate", "MongoServerPrivateKey"],
    }.items():
        values[f"{role}SecretArns"] = ",".join(values[f"{name}Arn"] for name in secrets)
    values.update(deploy("iam", args, values))
    ingress = deploy("ingress", args, values | {
        "PublicSubnetIds": f'{base["PublicSubnetId"]},{values["PublicSubnetB"]}',
        "OriginTokenSecretArn": values["CloudFrontOriginTokenArn"],
    })
    values.update(ingress)
    values["PublicOrigin"] = viewer_origin(ingress)
    values.update(deploy("tasks", args, values))
    for task in ("DbBootstrap", "DbSetPasswords", "Migration", "DbApplyGrants", "DemoAdmin"):
        run_database_task(values, task)
    values.update({"FoundationClusterName": base["ClusterName"], "PrivateAppSubnetIds": base["AppSubnetId"],
                   "MongoDesiredCount": "1", "NatsDesiredCount": "1"})
    existing = owned_stack("services", required=False)
    current_count = next((p["ParameterValue"] for p in existing.get("Parameters", [])
                          if p["ParameterKey"] == "DesiredCount"), "0") if existing else "0"
    values.update(deploy("services", args, values | {"DesiredCount": current_count}))
    wait_services(values, ("Mongo", "Nats"))
    values.update(deploy("services", args, values | {"DesiredCount": "1"}))
    wait_services(values, SERVICES)
    verify_schedule(expiry["StateMachineArn"])
    print(f'HTTPS demo: {values["PublicOrigin"]}')
    print(f'Release archive: s3://{base["ReleaseBucketName"]}/releases/fixit/{tag}/web')
    print("Activate admin@example.invalid in the browser, then run the authenticated smoke test.")


def teardown():
    machine = outputs(owned_stack("expiry"))["StateMachineArn"]
    active = cli("stepfunctions", "list-executions", "--state-machine-arn", machine,
                 "--status-filter", "RUNNING")
    if active["executions"]:
        execution = active["executions"][0]
    else:
        execution = cli("stepfunctions", "start-execution", "--state-machine-arn", machine, "--input", "{}")
    arn = execution["executionArn"]
    print(f"Teardown execution: {arn}", flush=True)
    for _ in range(480):
        state = cli("stepfunctions", "describe-execution", "--execution-arn", arn)["status"]
        if state == "SUCCEEDED":
            print("Teardown completed. Confirm retained evidence and residual charges.")
            return
        if state != "RUNNING":
            raise RuntimeError(f"Teardown ended in {state}. Review its execution history.")
        time.sleep(30)
    raise RuntimeError("Teardown still running. Check its execution ARN before retrying.")


def main():
    os.umask(0o077)
    os.environ["AWS_PAGER"] = ""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--account", required=True, help="Expected 12-digit AWS account")
    commands = parser.add_subparsers(dest="action", required=True)
    options = argparse.ArgumentParser(add_help=False)
    prepare = options
    prepare.add_argument("--cfn-role", required=True, help="Reviewed CloudFormation service role ARN")
    prepare.add_argument("--pg-version", default="17.12")
    prepare.add_argument("--pki-dir", required=True, type=lambda p: Path(p).absolute())
    prepare.add_argument("--blocklist", required=True, type=Path)
    prepare.add_argument("--published-release", help="Resume with the full SHA of an already published release")
    commands.add_parser("deploy", parents=[options])
    commands.add_parser("preflight", parents=[options], help="Read-only account and deployment prerequisite checks")
    commands.add_parser("teardown")
    args = parser.parse_args()
    if not re.fullmatch(r"[0-9]{12}", args.account):
        parser.error("invalid AWS account ID")
    if args.action in {"deploy", "preflight"}:
        if args.published_release and not re.fullmatch(r"[0-9a-f]{40}", args.published_release):
            parser.error("published release must be a full lowercase Git SHA")
        if not re.fullmatch(rf"arn:aws:iam::{args.account}:role/[\w+=,.@/-]+", args.cfn_role, re.ASCII):
            parser.error("invalid CloudFormation role ARN")
        if not re.fullmatch(r"17\.[0-9]+", args.pg_version):
            parser.error("invalid PostgreSQL minor version")
        if args.pki_dir.resolve().is_relative_to(ROOT) or not args.blocklist.is_file():
            parser.error("PKI directory must be outside Git and the approved blocklist file must exist")
    if cli("sts", "get-caller-identity")["Account"] != args.account:
        raise RuntimeError("AWS account mismatch")
    if args.action == "preflight":
        base, _ = check_preflight(args)
        if args.published_release:
            published_artifacts(base, args.published_release)
        print(f'Read-only preflight passed for cluster {base["ClusterName"]}.')
        return
    confirmation = f"{args.action.upper()}-FIXIT-{args.account}"
    if input(f"Type {confirmation} to continue: ") != confirmation:
        raise RuntimeError("Confirmation mismatch")
    if args.action == "deploy":
        deploy_demo(args, args.account)
    else:
        teardown()


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError, ValueError, subprocess.CalledProcessError, KeyboardInterrupt) as error:
        raise SystemExit(str(error)) from None
