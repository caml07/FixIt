"""Offline safety regressions for the legacy demo migration."""
import importlib.util
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("demo_migrate", Path(__file__).with_name("demo-migrate.py"))
migration = importlib.util.module_from_spec(spec)
spec.loader.exec_module(migration)


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.path = self.directory / "test.tar"

    def make_tar(self, entries):
        with tarfile.open(self.path, "w") as archive:
            for name, kind, body in entries:
                member = tarfile.TarInfo(name)
                member.type = kind
                member.size = len(body)
                archive.addfile(member, io.BytesIO(body))

    def test_empty_configdb_is_valid(self):
        self.make_tar([(".", tarfile.DIRTYPE, b"")])
        self.assertEqual(migration.tar_inventory(self.path), {})

    def test_file_hash_independent_of_tar_order(self):
        entries = [("a", tarfile.REGTYPE, b"a"), ("./b", tarfile.REGTYPE, b"b")]
        self.make_tar(entries)
        expected = migration.tar_inventory(self.path)
        self.make_tar(list(reversed(entries)))
        self.assertEqual(migration.tar_inventory(self.path), expected)
        self.assertEqual(set(expected), {"a", "b"})

    def test_unsafe_directory_rejected(self):
        self.make_tar([("../escape", tarfile.DIRTYPE, b"")])
        with self.assertRaisesRegex(RuntimeError, "Unexpected archive path"):
            migration.tar_inventory(self.path)

    def test_absolute_path_rejected(self):
        self.make_tar([("/escape", tarfile.REGTYPE, b"x")])
        with self.assertRaisesRegex(RuntimeError, "Unexpected archive path"):
            migration.tar_inventory(self.path)

    def test_symlink_rejected(self):
        self.make_tar([("link", tarfile.SYMTYPE, b"")])
        with self.assertRaisesRegex(RuntimeError, "Unexpected archive member"):
            migration.tar_inventory(self.path)

    def test_duplicate_file_rejected(self):
        self.make_tar([("a", tarfile.REGTYPE, b"x"), ("./a", tarfile.REGTYPE, b"y")])
        with self.assertRaisesRegex(RuntimeError, "Unexpected archive member"):
            migration.tar_inventory(self.path)

    def test_recovery_manifest_rejected(self):
        path = self.directory / "manifest.json"
        path.write_text(json.dumps({"format": 1, "source": "recovery"}))
        path.chmod(0o600)
        with self.assertRaisesRegex(RuntimeError, "Wrong backup format"):
            migration.checked_archive(self.directory)


if __name__ == "__main__":
    unittest.main()
