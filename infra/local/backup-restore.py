#!/usr/bin/env python3
"""Cold backup drill for recovery only; restore to fresh local resources."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import time

ROOT = Path(__file__).resolve().parents[2]
WORK = ROOT / ".gate2-work"
SOURCE = WORK / "recovery/runtime"
TARGET = WORK / "restore/runtime"
PARTS = ("postgres", "mongo", "nats", "auth", "tickets", "chat", "nginx")
MOUNTS = {
    "postgres": ("postgres", "/var/lib/postgresql/data"),
    "mongo": ("mongo", "/data/db"),
    "mongo-config": ("mongo", "/data/configdb"),
    "nats": ("nats", "/data"),
    "attachments": ("tickets", "/var/lib/fixit/attachments"),
}
FILES = ("accounts.json", "postgres.env", "mongo.env", "mongo-init.js",
         "nats.conf", "auth.env", "tickets.env", "chat.env", "blocklist.txt",
         "certs/ca.crt", "certs/nginx.crt", "certs/nats.crt",
         "nginx-tls", "nats-tls", "tickets-trust", "chat-trust")


def run(*args):
    result = subprocess.run(["podman", *args], stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, check=False, timeout=180)
    if result.returncode:
        # Podman errors can contain command data; report only the operation.
        raise RuntimeError(f"Podman {args[0]} failed ({result.returncode})")
    return result.stdout.decode().strip()


def inspect(name):
    return json.loads(run("inspect", name))[0]


def exists(kind, name):
    result = subprocess.run(["podman", kind, "exists", name], timeout=20)
    if result.returncode not in (0, 1):
        raise RuntimeError(f"Cannot check {kind} existence")
    return result.returncode == 0


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def hash_file(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def inventory():
    containers = {part: inspect(f"fixit-recovery-{part}") for part in PARTS}
    for part, info in containers.items():
        require(info["Config"]["Labels"].get("fixit.local-profile") == "recovery",
                f"Wrong source label: {part}")
        require(set(info["NetworkSettings"]["Networks"]) == {"fixit-recovery-net"},
                f"Wrong source network: {part}")
    volumes = {}
    for name, (part, destination) in MOUNTS.items():
        mounts = [m for m in containers[part]["Mounts"] if m["Destination"] == destination]
        require(len(mounts) == 1 and mounts[0]["Type"] == "volume",
                f"Missing volume: {name}")
        volume = mounts[0]["Name"]
        if name == "mongo-config":
            require(len(volume) == 64 and all(c in "0123456789abcdef" for c in volume),
                    "Unexpected anonymous Mongo config volume")
        else:
            require(volume == f"fixit-recovery-{name}-data", f"Wrong volume: {name}")
            labels = json.loads(run("volume", "inspect", volume))[0]["Labels"]
            require(labels.get("fixit.local-profile") == "recovery", f"Wrong volume label: {name}")
        # Include stopped containers: no other stack may share a source volume.
        owners = run("ps", "-a", "--filter", f"volume={volume}", "--format", "{{.Names}}").splitlines()
        require(owners == [f"fixit-recovery-{part}"], f"Shared source volume: {name}")
        volumes[name] = volume
    return containers, volumes


def backup(directory):
    containers, volumes = inventory()
    require(all(i["State"]["Status"] == "running" for i in containers.values()),
            "Start and verify recovery before taking a backup")
    require(not directory.exists(), "Backup destination already exists")
    directory.mkdir(mode=0o700, parents=True)
    # Stop ingress and writers before databases; no forced kill is acceptable.
    for part in reversed(PARTS):
        run("stop", "--time", "30", f"fixit-recovery-{part}")
        info = inspect(f"fixit-recovery-{part}")
        require(info["State"]["Status"] == "exited" and info["State"]["ExitCode"] == 0,
                f"Source did not shut down cleanly: {part}")
    _, current = inventory()
    require(current == volumes, "Source mounts changed")
    for name, volume in volumes.items():
        path = directory / (name + ".tar")
        run("volume", "export", "--output", str(path), volume)
        path.chmod(0o600)
    with tarfile.open(directory / "runtime.tar", "w") as archive:
        for name in FILES:
            archive.add(SOURCE / name, arcname=name)
    entries = {p.name: {"sha256": hash_file(p), "bytes": p.stat().st_size}
               for p in sorted(directory.glob("*.tar"))}
    manifest = {"format": 1, "source": "recovery", "archives": entries,
                "images": {p: c["Image"] for p, c in containers.items()},
                "revision": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()}
    (directory / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    verify(directory)
    print(f"PASS cold backup: {len(entries)} archives, {sum(e['bytes'] for e in entries.values())} bytes")


def verify(directory):
    require(directory.is_dir() and not directory.is_symlink() and
            directory.stat().st_mode & 0o077 == 0, "Backup directory permissions")
    manifest_path = directory / "manifest.json"
    require(manifest_path.is_file() and not manifest_path.is_symlink() and
            manifest_path.stat().st_mode & 0o077 == 0, "Manifest permissions")
    manifest = json.loads(manifest_path.read_text())
    require(manifest["format"] == 1 and manifest["source"] == "recovery", "Wrong backup format")
    expected = {name + ".tar" for name in MOUNTS} | {"runtime.tar"}
    require(set(manifest["archives"]) == expected, "Incomplete manifest")
    require(set(manifest["images"]) == set(PARTS), "Incomplete image inventory")
    for name, entry in manifest["archives"].items():
        path = directory / name
        require(path.is_file() and not path.is_symlink() and
                path.stat().st_size == entry["bytes"] and hash_file(path) == entry["sha256"],
                f"Archive integrity failed: {name}")
        require(path.stat().st_mode & 0o077 == 0, f"Archive permissions: {name}")
    return manifest


def restore(directory):
    manifest = verify(directory)
    prefix = "fixit-restore"
    network = prefix + "-net"
    require(not TARGET.exists() and not exists("network", network), "Restore destination exists")
    for part in PARTS:
        require(not exists("container", f"{prefix}-{part}"), "Restore container already exists")
        require(exists("image", manifest["images"][part]), f"Backup image missing: {part}")
    for name in MOUNTS:
        require(not exists("volume", f"{prefix}-{name}-data"), "Restore volume already exists")
    require((ROOT / "apps/web/dist/index.html").is_file(), "Web build missing")
    TARGET.mkdir(mode=0o700, parents=True)
    with tarfile.open(directory / "runtime.tar") as archive:
        archive.extractall(TARGET, filter="data")
    # Keep database credentials and service tokens from the backup; change only origin.
    for name in ("auth.env", "tickets.env", "chat.env"):
        path = TARGET / name
        content = path.read_text()
        require(content.count("https://localhost:9443") == 1, "Unexpected source origin")
        path.write_text(content.replace("https://localhost:9443", "https://localhost:10443"))
    run("network", "create", network)
    for name in MOUNTS:
        volume = f"{prefix}-{name}-data"
        run("volume", "create", "--label", "fixit.local-profile=restore", volume)
        run("volume", "import", volume, str(directory / (name + ".tar")))
    def vol(name, destination):
        return f"{prefix}-{name}-data:{destination}"
    def bind(name, destination):
        return f"{TARGET / name}:{destination}:ro,Z"
    def env(name):
        return ["--env-file", str(TARGET / (name + ".env"))]
    specs = {
        "postgres": [*env("postgres"), "-v", vol("postgres", "/var/lib/postgresql/data")],
        "mongo": [*env("mongo"), "-v", vol("mongo", "/data/db"), "-v", vol("mongo-config", "/data/configdb"), "-v", bind("mongo-init.js", "/docker-entrypoint-initdb.d/01-chat.js")],
        "nats": ["-p", "127.0.0.1::4222", "-v", vol("nats", "/data"), "-v", bind("nats.conf", "/etc/nats/nats-server.conf"), "-v", bind("nats-tls", "/etc/nats/certs")],
        "auth": [*env("auth"), "-v", bind("blocklist.txt", "/run/fixit/blocklist.txt")],
        "tickets": [*env("tickets"), "-v", vol("attachments", "/var/lib/fixit/attachments") + ":U", "-v", bind("tickets-trust/ca.crt", "/run/fixit/ca.crt")],
        "chat": [*env("chat"), "-v", bind("chat-trust/ca.crt", "/run/fixit/ca.crt")],
        "nginx": ["-p", "127.0.0.1:10443:8443", "-e", "NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1", "-e", "NGINX_ENVSUBST_FILTER=^NGINX_LOCAL_RESOLVERS$", "-v", f"{ROOT / 'infra/local/nginx.conf'}:/etc/nginx/templates/default.conf.template:ro,z", "-v", bind("nginx-tls", "/etc/nginx/certs"), "-v", f"{ROOT / 'apps/web/dist'}:/usr/share/nginx/html:ro,z"],
    }
    for part in PARTS:
        run("run", "-d", "--pull=never", "--name", f"{prefix}-{part}",
            "--label", "fixit.local-profile=restore", "--network", network,
            "--network-alias", part, *specs[part], manifest["images"][part])
        if part in ("postgres", "mongo"):
            # Wait for the original database engine to open the restored files.
            check = (["pg_isready", "-h", "127.0.0.1", "-U", "postgres"] if part == "postgres"
                     else ["mongosh", "--quiet", "--eval", "quit(db.runCommand({ping:1}).ok ? 0 : 1)"])
            for _ in range(60):
                try:
                    run("exec", f"{prefix}-{part}", *check)
                    break
                except RuntimeError:
                    time.sleep(1)
            else:
                raise RuntimeError(f"Restored {part} not ready")
    print("PASS restore created fresh volumes and isolated containers; run API verification")


def main():
    os.umask(0o077)
    require(len(sys.argv) == 3 and sys.argv[1] in ("backup", "verify", "restore"),
            "Usage: backup-restore.py backup|verify|restore BACKUP_ID")
    name = sys.argv[2]
    require(name.isascii() and name.replace("-", "").isalnum(), "Invalid backup ID")
    directory = WORK / "backups" / name
    require(not directory.is_symlink() and directory.parent.resolve() == WORK / "backups", "Invalid backup path")
    action = {"backup": backup, "verify": verify, "restore": restore}[sys.argv[1]]
    action(directory)
    if sys.argv[1] == "verify":
        print("PASS archive checksums")


if __name__ == "__main__":
    main()
