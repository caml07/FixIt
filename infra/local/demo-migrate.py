#!/usr/bin/env python3
"""One-time cold migration of the legacy local demo; preserve rollback containers."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import time

spec = importlib.util.spec_from_file_location("backup_restore", Path(__file__).with_name("backup-restore.py"))
backup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backup)
ROOT, WORK, PARTS, MOUNTS = backup.ROOT, backup.WORK, backup.PARTS, backup.MOUNTS
run, inspect, exists, require = backup.run, backup.inspect, backup.exists, backup.require
OLD, NEW, ROLLBACK = "fixit-integration", "fixit-demo-candidate", "fixit-demo-rollback"
OLD_NET, NEW_NET = OLD + "-net", "fixit-demo-migrated-net"
SOURCE = WORK / "local-stack/runtime"
TARGET = WORK / "demo-migrated/runtime"
DATA = ("postgres", "mongo", "nats")
TABLES = ("auth.account_audit", "auth.sessions", "auth.users", "tickets.categories",
          "tickets.outbox", "tickets.support_tickets", "tickets.ticket_attachments", "tickets.ticket_timeline")


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def wait_ready(prefix, part):
    checks = {"postgres": ["pg_isready", "-h", "127.0.0.1", "-U", "postgres"],
              "mongo": ["mongosh", "--quiet", "--eval", "quit(db.runCommand({ping:1}).ok ? 0 : 1)"]}
    for _ in range(60):
        try:
            run("exec", f"{prefix}-{part}", *checks[part])
            return
        except RuntimeError:
            time.sleep(1)
    raise RuntimeError(f"{part} readiness timed out")


def legacy_inventory():
    containers = {p: inspect(f"{OLD}-{p}") for p in PARTS}
    for p, c in containers.items():
        labels = c["Config"]["Labels"]
        require(labels.get("fixit.local-integration") == "true" and
                "fixit.local-profile" not in labels, f"Not the legacy demo: {p}")
        require(set(c["NetworkSettings"]["Networks"]) == {OLD_NET}, f"Unexpected network: {p}")
        require(c["State"]["Status"] in ("running", "exited"), f"Unexpected state: {p}")
        for m in c["Mounts"]:
            if m["Type"] == "bind":
                source = Path(m["Source"]).resolve()
                require(source.is_relative_to(SOURCE) or source in
                        (ROOT / "infra/local/nginx.conf", ROOT / "apps/web/dist"),
                        f"Unexpected bind mount: {p}")
    volumes = {}
    for name, (part, destination) in MOUNTS.items():
        matches = [m for m in containers[part]["Mounts"] if m["Destination"] == destination]
        if name in ("nats", "attachments"):
            require(not matches, f"Expected legacy writable layer: {name}")
            continue
        require(len(matches) == 1 and matches[0]["Type"] == "volume", f"Missing source: {name}")
        volume = matches[0]["Name"]
        require(len(volume) == 64 and all(c in "0123456789abcdef" for c in volume),
                f"Expected anonymous volume: {name}")
        owners = run("ps", "-a", "--filter", f"volume={volume}", "--format", "{{.Names}}").splitlines()
        require(owners == [f"{OLD}-{part}"], f"Shared volume: {name}")
        volumes[name] = volume
    require(len(set(volumes.values())) == len(volumes), "Duplicate source volume")
    return containers, volumes


def db_snapshot(prefix):
    pg = f"{prefix}-postgres"
    result = {}
    for table in TABLES:
        sql = f"SELECT row_to_json(t)::text FROM {table} t ORDER BY row_to_json(t)::text"
        data = run("exec", pg, "psql", "-X", "-U", "postgres", "-At", "-v", "ON_ERROR_STOP=1", "-c", sql)
        count = run("exec", pg, "psql", "-X", "-U", "postgres", "-Atc", f"SELECT count(*) FROM {table}")
        result[table] = {"count": int(count), "sha256": digest(data)}
    # Output from mongosh is captured privately; only digests/counts reach the manifest.
    js = """const a=db.getSiblingDB('admin');
if(!a.auth(process.env.MONGO_INITDB_ROOT_USERNAME,process.env.MONGO_INITDB_ROOT_PASSWORD).ok) quit(2);
const d=db.getSiblingDB('fixit_chat');
print(EJSON.stringify(d.getCollectionNames().sort().map(n=>({name:n,docs:d.getCollection(n).find().sort({_id:1}).toArray(),indexes:d.getCollection(n).getIndexes()})),{relaxed:false}));"""
    raw = run("exec", f"{prefix}-mongo", "mongosh", "--quiet", "--eval", js)
    for item in json.loads(raw):
        result["mongo." + item["name"]] = {
            "count": len(item["docs"]), "sha256": digest(json.dumps(item, sort_keys=True, separators=(",", ":")))}
    return result


def tar_inventory(path):
    result = {}
    with tarfile.open(path) as archive:
        for member in archive:
            name = member.name.removeprefix("./").rstrip("/")
            require(not member.name.startswith("/") and ".." not in Path(name).parts,
                    "Unexpected archive path")
            if member.isdir():
                continue
            require(member.isfile() and name and name not in result, "Unexpected archive member")
            with archive.extractfile(member) as data:
                result[name] = (member.size, hashlib.file_digest(data, "sha256").hexdigest())
    return result


def checked_archive(directory):
    require(directory.is_dir() and not directory.is_symlink() and
            directory.stat().st_mode & 0o077 == 0, "Backup directory permissions")
    manifest_path = directory / "manifest.json"
    require(manifest_path.is_file() and not manifest_path.is_symlink() and
            manifest_path.stat().st_mode & 0o077 == 0, "Manifest permissions")
    manifest = json.loads(manifest_path.read_text())
    require(manifest["format"] == 1 and manifest["source"] == "legacy-demo", "Wrong backup format")
    require(set(manifest["archives"]) == {n + ".tar" for n in MOUNTS} | {"runtime.tar"},
            "Incomplete backup")
    require(set(manifest["images"]) == set(PARTS) and set(manifest["containers"]) == set(PARTS),
            "Incomplete container inventory")
    for name, entry in manifest["archives"].items():
        path = directory / name
        require(path.is_file() and not path.is_symlink() and path.stat().st_mode & 0o077 == 0
                and path.stat().st_size == entry["bytes"] and backup.hash_file(path) == entry["sha256"],
                f"Archive integrity/permissions failed: {name}")
    return manifest


def broker(prefix, state):
    env = dict(os.environ, NODE_EXTRA_CA_CERTS=str(state / "certs/ca.crt"))
    output = subprocess.check_output(["node", str(ROOT / "infra/local/demo-verify.mjs"),
                                      "broker", prefix, str(state)], env=env, text=True, timeout=30)
    return json.loads(output)


def make_backup(directory):
    containers, volumes = legacy_inventory()
    require(not directory.exists(), "Backup already exists")
    require(all(containers[p]["State"]["Status"] == "exited" for p in PARTS if p not in DATA),
            "Stop demo application writers and gateway first")
    require(all(containers[p]["State"]["Status"] == "running" for p in DATA),
            "Start only legacy databases and broker for baseline")
    baseline = db_snapshot(OLD)
    durable = broker(OLD, SOURCE)
    require(durable["pending"] == durable["ackPending"] == 0, "Broker not drained")
    directory.mkdir(mode=0o700, parents=True)
    for p in reversed(DATA):
        run("stop", "--time", "30", f"{OLD}-{p}")
    stopped, current = legacy_inventory()
    require(current == volumes and all(c["State"]["Status"] == "exited" and c["State"]["ExitCode"] == 0
                                     for c in stopped.values()), "Legacy stop/inventory failed")
    for name, (part, destination) in MOUNTS.items():
        path = directory / (name + ".tar")
        if name in volumes:
            run("volume", "export", "--output", str(path), volumes[name])
        else:
            with path.open("xb") as out:
                subprocess.run(["podman", "cp", f"{OLD}-{part}:{destination}/.", "-"],
                               stdout=out, stderr=subprocess.PIPE, check=True, timeout=120)
        path.chmod(0o600)
        files = tar_inventory(path)
        require(files or name == "mongo-config", f"Empty archive: {name}")
    with tarfile.open(directory / "runtime.tar", "w") as archive:
        for name in backup.FILES:
            archive.add(SOURCE / name, arcname=name)
    entries = {p.name: {"bytes": p.stat().st_size, "sha256": backup.hash_file(p)}
               for p in sorted(directory.glob("*.tar"))}
    manifest = {"format": 1, "source": "legacy-demo", "archives": entries, "baseline": baseline,
                "broker": durable, "volumes": volumes,
                "images": {p: c["Image"] for p, c in containers.items()},
                "containers": {p: c["Id"] for p, c in containers.items()},
                "ports": {p: containers[p]["NetworkSettings"]["Ports"][port][0]["HostPort"]
                          for p, port in (("postgres", "5432/tcp"), ("nats", "4222/tcp"))}}
    (directory / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    checked_archive(directory)
    print("PASS legacy demo cold backup:", len(entries), "archives,", sum(e["bytes"] for e in entries.values()), "bytes")
    print("PASS baseline:", {k: v["count"] for k, v in baseline.items()}, "broker", durable)


def stage(directory):
    manifest = checked_archive(directory)
    old, _ = legacy_inventory()
    require(all(c["Id"] == manifest["containers"][p] and c["State"]["Status"] == "exited"
                for p, c in old.items()), "Legacy containers changed")
    require(not TARGET.exists() and not exists("network", NEW_NET), "Candidate exists")
    for p in PARTS:
        require(not exists("container", f"{NEW}-{p}") and not exists("container", f"{ROLLBACK}-{p}"),
                "Candidate/rollback container exists")
        require(exists("image", manifest["images"][p]), "Original image missing")
    for name in MOUNTS:
        require(not exists("volume", f"{OLD}-{name}-data"), "Named destination volume exists")
    TARGET.mkdir(mode=0o700, parents=True)
    with tarfile.open(directory / "runtime.tar") as archive:
        archive.extractall(TARGET, filter="data")
    run("network", "create", NEW_NET)
    for name in MOUNTS:
        volume = f"{OLD}-{name}-data"
        path = directory / (name + ".tar")
        expected = tar_inventory(path)
        require(expected or name == "mongo-config", f"Empty archive: {name}")
        run("volume", "create", "--label", "fixit.local-profile=demo", volume)
        run("volume", "import", volume, str(path))
        with tempfile.TemporaryDirectory(dir=WORK) as temp:
            exported = Path(temp) / "volume.tar"
            run("volume", "export", "--output", str(exported), volume)
            require(tar_inventory(exported) == expected, f"Imported files differ: {name}")
    print("PASS all five imported volumes match archive file hashes")
    def vol(n, dest):
        return f"{OLD}-{n}-data:{dest}"
    def bind(n, dest):
        return f"{TARGET / n}:{dest}:ro,Z"
    def env(n):
        return ["--env-file", str(TARGET / (n + ".env"))]
    specs = {
        "postgres": [*env("postgres"), "-p", f"127.0.0.1:{manifest['ports']['postgres']}:5432", "-v", vol("postgres", "/var/lib/postgresql/data")],
        "mongo": [*env("mongo"), "-v", vol("mongo", "/data/db"), "-v", vol("mongo-config", "/data/configdb"), "-v", bind("mongo-init.js", "/docker-entrypoint-initdb.d/01-chat.js")],
        "nats": ["-p", f"127.0.0.1:{manifest['ports']['nats']}:4222", "-v", vol("nats", "/data"), "-v", bind("nats.conf", "/etc/nats/nats-server.conf"), "-v", bind("nats-tls", "/etc/nats/certs")],
        "auth": [*env("auth"), "-v", bind("blocklist.txt", "/run/fixit/blocklist.txt")],
        "tickets": [*env("tickets"), "-v", vol("attachments", "/var/lib/fixit/attachments") + ":U", "-v", bind("tickets-trust/ca.crt", "/run/fixit/ca.crt")],
        "chat": [*env("chat"), "-v", bind("chat-trust/ca.crt", "/run/fixit/ca.crt")],
        "nginx": ["-p", "127.0.0.1:8443:8443", "-e", "NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1", "-e", "NGINX_ENVSUBST_FILTER=^NGINX_LOCAL_RESOLVERS$", "-v", f"{ROOT / 'infra/local/nginx.conf'}:/etc/nginx/templates/default.conf.template:ro,z", "-v", bind("nginx-tls", "/etc/nginx/certs"), "-v", f"{ROOT / 'apps/web/dist'}:/usr/share/nginx/html:ro,z"],
    }
    for p in PARTS:
        run("run", "-d", "--pull=never", "--name", f"{NEW}-{p}", "--label", "fixit.local-integration=true",
            "--label", "fixit.local-profile=demo", "--network", NEW_NET, "--network-alias", p,
            *specs[p], manifest["images"][p])
        if p in ("postgres", "mongo"):
            wait_ready(NEW, p)
        if p == "nats":
            require(db_snapshot(NEW) == manifest["baseline"], "Restored database fingerprints differ")
            require(broker(NEW, TARGET) == manifest["broker"], "Restored broker differs")
            print("PASS exact fingerprints of eight PostgreSQL tables and Mongo collections/indexes; broker unchanged")
    print("PASS candidate started on original local origin; verify API before cutover")


def cutover(directory):
    manifest = checked_archive(directory)
    old, _ = legacy_inventory()
    require(all(c["Id"] == manifest["containers"][p] and c["State"]["Status"] == "exited"
                for p, c in old.items()), "Original containers changed")
    candidates = {p: inspect(f"{NEW}-{p}") for p in PARTS}
    for p, c in candidates.items():
        require(c["Config"]["Labels"].get("fixit.local-profile") == "demo"
                and set(c["NetworkSettings"]["Networks"]) == {NEW_NET}
                and c["State"]["Status"] == "running"
                and c["Image"] == manifest["images"][p],
                f"Unexpected candidate: {p}")
        require(not exists("container", f"{ROLLBACK}-{p}"), "Rollback name exists")
    for name, (p, destination) in MOUNTS.items():
        matches = [m for m in candidates[p]["Mounts"] if m["Destination"] == destination]
        require(len(matches) == 1 and matches[0]["Type"] == "volume"
                and matches[0]["Name"] == f"{OLD}-{name}-data", f"Unexpected candidate volume: {name}")
    for p in reversed(PARTS):
        run("stop", "--time", "30", f"{NEW}-{p}")
        c = inspect(f"{NEW}-{p}")
        require(c["State"]["Status"] == "exited" and c["State"]["ExitCode"] == 0,
                f"Candidate did not shut down cleanly: {p}")
    # Rename only; the old network, writable layers and anonymous volumes remain intact.
    for p in PARTS:
        run("rename", f"{OLD}-{p}", f"{ROLLBACK}-{p}")
    for p in PARTS:
        run("rename", f"{NEW}-{p}", f"{OLD}-{p}")
    for p in PARTS:
        require(inspect(f"{ROLLBACK}-{p}")["Id"] == manifest["containers"][p],
                f"Original container ID changed: {p}")
        require(inspect(f"{OLD}-{p}")["Id"] == candidates[p]["Id"],
                f"Candidate container ID changed: {p}")
        run("start", f"{OLD}-{p}")
        if p in ("postgres", "mongo"):
            wait_ready(OLD, p)
    print("PASS cutover; original IDs preserved under rollback names; canonical demo running")

def main():
    os.umask(0o077)
    require(len(sys.argv) == 3 and sys.argv[1] in ("backup", "verify", "stage", "cutover"), "Usage: demo-migrate.py backup|verify|stage|cutover ID")
    name = sys.argv[2]
    require(name.startswith("demo-") and name.isascii() and name.replace("-", "").isalnum(), "Invalid backup ID")
    directory = WORK / "backups" / name
    require(directory.parent.resolve() == WORK / "backups" and not directory.is_symlink(), "Invalid backup path")
    if sys.argv[1] == "backup":
        make_backup(directory)
    elif sys.argv[1] == "verify":
        checked_archive(directory)
        print("PASS demo archive checksums")
    elif sys.argv[1] == "stage":
        stage(directory)
    else:
        cutover(directory)


if __name__ == "__main__":
    main()
