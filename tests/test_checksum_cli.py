"""Both CLIs write a new checksum, so they must refuse a bad source instead of hiding the problem."""
import contextlib
import io
import subprocess
import sys
import tempfile
import unittest
import zlib
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tests"))
import pedalize_zd2  # noqa: E402
import port_zd2  # noqa: E402
from test_pedalize_cli import fake_zd2  # noqa: E402

CLIS = ((pedalize_zd2, ["-p", "VOL"]), (port_zd2, ["-t", "ms50gp"]))


def stale_zd2() -> bytes:
    """A later version number with the old checksum, as in Zoom's own files."""
    b = bytearray(fake_zd2())
    b[0x59:0x5D] = b"1.10"
    return bytes(b)


class SourceChecksum(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.src = self.dir / "SRC.ZD2"
        self.out = self.dir / "OUT.ZD2"

    def run_cli(self, mod, args):
        return subprocess.run([sys.executable, "-B", str(ROOT / f"{mod.__name__}.py"), str(self.src), *args, "-o", str(self.out)],
                              cwd=self.dir, stdin=subprocess.DEVNULL, capture_output=True, text=True)

    def run_main(self, mod, args):
        """Run in this process, so the known-file list can be patched."""
        err = io.StringIO()
        with mock.patch.object(sys, "argv", [mod.__name__, str(self.src), *args, "-o", str(self.out)]), \
                contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(err):
            mod.main()
        return err.getvalue()

    def test_bad_source_is_refused_with_the_reason(self):
        header = bytearray(fake_zd2())
        header[4] = 121
        cases = ((bytes(header), "header length at 0x04"), (fake_zd2()[:-40], "data blocks don't end"),
                 (stale_zd2(), "checksum at 0x08"))
        for raw, why in cases:
            self.src.write_bytes(raw)
            for mod, args in CLIS:
                res = self.run_cli(mod, args)
                self.assertEqual(res.returncode, 1)
                self.assertTrue(res.stderr.startswith("Error: SRC.ZD2: "), res.stderr)
                self.assertIn(why, res.stderr)
                self.assertEqual(res.stderr.count("\n"), 1)
                self.assertFalse(self.out.exists())

    def test_known_zoom_file_gets_a_note(self):
        raw = stale_zd2()
        self.src.write_bytes(raw)
        for mod, args in CLIS:
            with mock.patch.dict(mod.KNOWN_ZOOM_FILES, {"SRC.ZD2": (len(raw), zlib.crc32(raw))}):
                self.assertIn("known Zoom file", self.run_main(mod, args))
            self.assertEqual(mod.check_zd2(self.out.read_bytes(), "SRC.ZD2"), "ok")
            self.out.unlink()

    def test_output_passes_the_block_check(self):
        self.src.write_bytes(fake_zd2())
        for mod, args in CLIS:
            res = self.run_cli(mod, args)
            self.assertEqual((res.returncode, res.stderr), (0, ""))
            self.assertEqual(mod.check_zd2(self.out.read_bytes(), "OUT.ZD2"), "ok")
            self.out.unlink()


if __name__ == "__main__":
    unittest.main()
