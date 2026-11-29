import importlib.util
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("persistent_backup", Path(__file__).with_name("persistent-backup.py"))
backup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backup)


class PersistentBackupTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.directory = Path(self.tmp.name)
        self.directory.chmod(0o700)
        entries = {}
        for name in backup.ARCHIVES:
            path = self.directory / name
            with tarfile.open(path, "w") as archive:
                members = backup.FILES if name == "runtime.tar" else (
                    ("nginx.conf", "web/index.html") if name == "deployment.tar" else ("file",))
                for member in members:
                    info = tarfile.TarInfo(member)
                    info.size = 1
                    archive.addfile(info, io.BytesIO(b"x"))
            path.chmod(0o600)
            entries[name] = {"bytes": path.stat().st_size, "sha256": backup.hash_file(path)}
        self.manifest = self.directory / "manifest.json"
        self.manifest.write_text(json.dumps({"format": 2, "profile": "demo", "archives": entries,
                                            "containers": {p: {"id": "fixture", "image": "fixture"} for p in backup.PARTS},
                                            "volumes": {name: f"fixit-integration-{name}-data" for name in backup.MOUNTS}}))
        self.manifest.chmod(0o600)

    def test_valid_manifest(self):
        self.assertEqual(backup.verify(self.directory, "demo")["format"], 2)

    def test_wrong_profile(self):
        with self.assertRaisesRegex(RuntimeError, "profile"):
            backup.verify(self.directory, "verification")

    def test_corrupt_archive(self):
        with (self.directory / "postgres.tar").open("ab") as output:
            output.write(b"x")
        with self.assertRaisesRegex(RuntimeError, "integrity"):
            backup.verify(self.directory, "demo")

    def test_insecure_permissions(self):
        (self.directory / "runtime.tar").chmod(0o644)
        with self.assertRaisesRegex(RuntimeError, "permissions"):
            backup.verify(self.directory, "demo")

    def test_unsafe_tar_path(self):
        path = self.directory / "unsafe.tar"
        with tarfile.open(path, "w") as archive:
            archive.addfile(tarfile.TarInfo("../escaped"))
        with self.assertRaisesRegex(RuntimeError, "Unsafe"):
            backup.check_tar(path)

    def test_symlink_tar_member(self):
        path = self.directory / "unsafe.tar"
        with tarfile.open(path, "w") as archive:
            info = tarfile.TarInfo("link")
            info.type = tarfile.SYMTYPE
            info.linkname = "/etc/passwd"
            archive.addfile(info)
        with self.assertRaisesRegex(RuntimeError, "member type"):
            backup.check_tar(path)

    def test_running_source_refused(self):
        source = self.directory / "demo-migrated/runtime"
        source.mkdir(parents=True)
        running = {"Config": {"Labels": {"fixit.local-profile": "demo"}},
                   "NetworkSettings": {"Networks": {"fixit-demo-migrated-net": {}}},
                   "State": {"Status": "running", "ExitCode": 0}}
        with patch.object(backup, "WORK", self.directory), patch.object(backup, "inspect", return_value=running):
            with self.assertRaisesRegex(RuntimeError, "Stop"):
                backup.inventory("demo")

    def test_existing_backup_never_overwritten(self):
        with patch.object(backup, "inventory", return_value=({}, {})):
            with self.assertRaisesRegex(RuntimeError, "already exists"):
                backup.backup(self.directory, "demo")


if __name__ == "__main__":
    unittest.main()
