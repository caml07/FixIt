"""Manifest verification must fail closed before any restore resources are created."""
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("backup_restore", Path(__file__).with_name("backup-restore.py"))
backup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backup)


class ManifestTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        archives = {}
        for name in [*backup.MOUNTS, "runtime"]:
            path = self.directory / (name + ".tar")
            path.write_bytes(name.encode())
            path.chmod(0o600)
            archives[path.name] = {"sha256": hashlib.sha256(name.encode()).hexdigest(), "bytes": len(name)}
        self.manifest = {"format": 1, "source": "recovery", "archives": archives,
                         "images": {part: "sha256:" + "a" * 64 for part in backup.PARTS}}
        self.write_manifest()

    def write_manifest(self):
        path = self.directory / "manifest.json"
        path.write_text(json.dumps(self.manifest))
        path.chmod(0o600)

    def test_valid_manifest(self):
        self.assertEqual(backup.verify(self.directory), self.manifest)

    def test_same_size_corruption(self):
        (self.directory / "nats.tar").write_bytes(b"oops")
        with self.assertRaisesRegex(RuntimeError, "Archive integrity failed"):
            backup.verify(self.directory)

    def test_missing_archive(self):
        (self.directory / "mongo.tar").unlink()
        with self.assertRaisesRegex(RuntimeError, "Archive integrity failed"):
            backup.verify(self.directory)

    def test_incomplete_manifest(self):
        del self.manifest["archives"]["runtime.tar"]
        self.write_manifest()
        with self.assertRaisesRegex(RuntimeError, "Incomplete manifest"):
            backup.verify(self.directory)

    def test_demo_manifest_rejected(self):
        self.manifest["source"] = "demo"
        self.write_manifest()
        with self.assertRaisesRegex(RuntimeError, "Wrong backup format"):
            backup.verify(self.directory)

    def test_archive_must_not_be_group_or_world_readable(self):
        (self.directory / "postgres.tar").chmod(0o644)
        with self.assertRaisesRegex(RuntimeError, "Archive permissions"):
            backup.verify(self.directory)


if __name__ == "__main__":
    unittest.main()
