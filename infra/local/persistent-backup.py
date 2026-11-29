#!/usr/bin/env python3
"""Repeatable cold backups of named local volumes; never stops or starts a stack."""
import datetime
import fcntl
import importlib.util
import json
import os
from pathlib import Path, PurePosixPath
import subprocess
import sys
import tarfile

spec = importlib.util.spec_from_file_location("backup_restore", Path(__file__).with_name("backup-restore.py"))
common = importlib.util.module_from_spec(spec)
spec.loader.exec_module(common)
ROOT, WORK, PARTS, MOUNTS, FILES = common.ROOT, common.WORK, common.PARTS, common.MOUNTS, common.FILES
run, inspect, require, hash_file = common.run, common.inspect, common.require, common.hash_file
PROFILES = {
    "demo": ("fixit-integration", "fixit-demo-migrated-net", "demo-migrated/runtime"),
    "verification": ("fixit-verification", "fixit-verification-net", "verification/runtime"),
}
ARCHIVES = {name + ".tar" for name in MOUNTS} | {"runtime.tar", "deployment.tar"}


def inventory(profile):
    prefix, network, relative = PROFILES[profile]
    source = WORK / relative
    require(source.is_dir() and source.resolve() == source, "Unexpected runtime directory")
    containers = {part: inspect(f"{prefix}-{part}") for part in PARTS}
    for part, c in containers.items():
        require(c["Config"]["Labels"].get("fixit.local-profile") == profile,
                f"Unexpected container profile: {part}")
        require(set(c["NetworkSettings"]["Networks"]) == {network}, f"Unexpected network: {part}")
        state = c["State"]
        require(state["Status"] in ("exited", "stopped") and state["ExitCode"] == 0
                and not any(state.get(flag) for flag in ("Running", "Paused", "OOMKilled")),
                f"Stop {part} cleanly before backup; this command never stops containers")
        for m in c["Mounts"]:
            if m["Type"] == "bind":
                path = Path(m["Source"]).resolve()
                require(path.is_relative_to(source) or path in
                        (ROOT / "infra/local/nginx.conf", ROOT / "apps/web/dist"),
                        f"Unexpected bind source: {part}")
    volumes = {}
    for name, (part, destination) in MOUNTS.items():
        matches = [m for m in containers[part]["Mounts"] if m["Destination"] == destination]
        volume = f"{prefix}-{name}-data"
        require(len(matches) == 1 and matches[0]["Type"] == "volume"
                and matches[0]["Name"] == volume, f"Unexpected mount: {name}")
        labels = json.loads(run("volume", "inspect", volume))[0]["Labels"]
        require(labels.get("fixit.local-profile") == profile, f"Unexpected volume label: {name}")
        owners = run("ps", "-a", "--filter", f"volume={volume}", "--format", "{{.Names}}").splitlines()
        require(owners == [f"{prefix}-{part}"], f"Shared volume: {name}")
        volumes[name] = volume
    # Include exact bound edge artifacts, not just a Git revision.
    nginx = containers["nginx"]["Mounts"]
    for dest, path in (
        ("/etc/nginx/templates/default.conf.template", ROOT / "infra/local/nginx.conf"),
        ("/usr/share/nginx/html", ROOT / "apps/web/dist"),
    ):
        require(any(m["Type"] == "bind" and m["Destination"] == dest
                    and Path(m["Source"]).resolve() == path for m in nginx),
                f"Unexpected edge artifact: {dest}")
    return {p: {"id": c["Id"], "image": c["Image"]} for p, c in containers.items()}, volumes


def safe_tree(path):
    require(path.exists() and not path.is_symlink(), "Missing or linked backup source")
    require(path.is_file() or path.is_dir(), "Unexpected backup source")
    if path.is_dir():
        for child in path.rglob("*"):
            require(not child.is_symlink() and (child.is_file() or child.is_dir()),
                    "Linked or special backup source")


def tar_sources(path, sources):
    with tarfile.open(path, "w", dereference=True) as archive:
        for source, arcname in sources:
            safe_tree(source)
            archive.add(source, arcname=arcname)
    path.chmod(0o600)


def check_tar(path):
    seen = set()
    with tarfile.open(path) as archive:
        for entry in archive:
            name = PurePosixPath(entry.name)
            require(not name.is_absolute() and ".." not in name.parts,
                    "Unsafe archive path")
            require(entry.isdir() or entry.isfile(), "Unexpected archive member type")
            require(name not in seen, "Duplicate archive member")
            seen.add(name)
    return seen


def private_file(path):
    return path.is_file() and not path.is_symlink() and path.stat().st_mode & 0o077 == 0


def verify(directory, profile):
    require(directory.is_dir() and not directory.is_symlink()
            and directory.stat().st_mode & 0o077 == 0, "Backup directory permissions")
    manifest_path = directory / "manifest.json"
    require(private_file(manifest_path), "Missing/private manifest required")
    manifest = json.loads(manifest_path.read_text())
    require(manifest["format"] == 2 and manifest["profile"] == profile, "Wrong backup format/profile")
    require(set(manifest["archives"]) == ARCHIVES and set(manifest["containers"]) == set(PARTS),
            "Incomplete backup")
    prefix = PROFILES[profile][0]
    require(manifest["volumes"] == {name: f"{prefix}-{name}-data" for name in MOUNTS},
            "Unexpected volume inventory")
    for container in manifest["containers"].values():
        require(set(container) == {"id", "image"} and
                all(isinstance(value, str) and value for value in container.values()),
                "Invalid container inventory")
    require(set(p.name for p in directory.iterdir()) == ARCHIVES | {"manifest.json"},
            "Unexpected backup files")
    for name, entry in manifest["archives"].items():
        path = directory / name
        require(private_file(path) and path.stat().st_size == entry["bytes"]
                and hash_file(path) == entry["sha256"], f"Archive integrity/permissions failed: {name}")
        members = check_tar(path)
        if name == "runtime.tar":
            require({PurePosixPath(f) for f in FILES} <= members, "Missing runtime inputs")
        if name == "deployment.tar":
            require({PurePosixPath("nginx.conf"), PurePosixPath("web/index.html")} <= members,
                    "Missing edge artifacts")
    return manifest


def backup(directory, profile):
    before, volumes = inventory(profile)
    require(not directory.exists(), "Backup destination already exists")
    directory.mkdir(mode=0o700)
    for name, volume in volumes.items():
        path = directory / (name + ".tar")
        run("volume", "export", "--output", str(path), volume)
        path.chmod(0o600)
    source = WORK / PROFILES[profile][2]
    tar_sources(directory / "runtime.tar", [(source / name, name) for name in FILES])
    tar_sources(directory / "deployment.tar", [
        (ROOT / "infra/local/nginx.conf", "nginx.conf"),
        (ROOT / "apps/web/dist", "web"),
    ])
    require(inventory(profile) == (before, volumes), "Source changed during export")
    entries = {}
    for name in sorted(ARCHIVES):
        path = directory / name
        check_tar(path)
        entries[name] = {"bytes": path.stat().st_size, "sha256": hash_file(path)}
    manifest = {
        "format": 2, "profile": profile,
        "createdAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "revision": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
        "containers": before, "volumes": volumes, "archives": entries,
    }
    path = directory / "manifest.json"
    with path.open("x") as output:
        json.dump(manifest, output, indent=2)
        output.write("\n")
    return verify(directory, profile)


def main():
    os.umask(0o077)
    require(len(sys.argv) == 4 and sys.argv[1] in ("backup", "verify")
            and sys.argv[2] in PROFILES, "Usage: persistent-backup.py backup|verify demo|verification BACKUP_ID")
    action, profile, name = sys.argv[1:]
    require(name.isascii() and name.replace("-", "").isalnum() and name.startswith(profile + "-"),
            "Backup ID must start with profile-")
    parent = WORK / "backups"
    require(parent.is_dir() and parent.resolve() == parent and parent.stat().st_mode & 0o077 == 0,
            "Private backup parent required")
    directory = parent / name
    require(not directory.is_symlink(), "Invalid backup path")
    # Coordinates this command only: operator must exclude external starts and file changes.
    with (parent / ".persistent-backup.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        manifest = backup(directory, profile) if action == "backup" else verify(directory, profile)
    print(f"PASS {profile} {action}: {len(manifest['archives'])} archives, "
          f"{sum(entry['bytes'] for entry in manifest['archives'].values())} bytes")


if __name__ == "__main__":
    main()
