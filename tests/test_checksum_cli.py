"""Both CLIs write a new checksum, so they must not hide a source whose own checksum is wrong."""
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

    def run_main(self, mod, args, answer=None):
        """Run in this process, with a terminal that types `answer`."""
        err = io.StringIO()
        argv = [mod.__name__, str(self.src), *args, "-o", str(self.out)]
        stdin = mock.Mock(isatty=lambda: True)
        typed = mock.Mock(return_value=answer, side_effect=None if answer is not None else AssertionError("asked"))
        with mock.patch.object(sys, "argv", argv), mock.patch.object(sys, "stdin", stdin), \
                mock.patch("builtins.input", typed), \
                contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(err):
            mod.main()
        return err.getvalue()

    def test_mismatch_stops_without_a_terminal(self):
        self.src.write_bytes(stale_zd2())
        for mod, args in CLIS:
            res = self.run_cli(mod, args)
            self.assertEqual(res.returncode, 1)
            self.assertIn("checksum doesn't match", res.stderr)
            self.assertFalse(self.out.exists())

    def test_flag_accepts_a_mismatch_with_a_warning(self):
        self.src.write_bytes(stale_zd2())
        for mod, args in CLIS:
            res = self.run_cli(mod, [*args, "--accept-bad-checksum"])
            self.assertEqual(res.returncode, 0, res.stderr)
            self.assertIn("Warning: SRC.ZD2: checksum doesn't match", res.stderr)
            self.assertEqual(mod.check_zd2(self.out.read_bytes(), "OUT.ZD2"), "ok")
            self.out.unlink()

    def test_prompt_defaults_to_no(self):
        self.src.write_bytes(stale_zd2())
        for mod, args in CLIS:
            for answer in ("", "n"):
                with self.assertRaises(SystemExit):
                    self.run_main(mod, args, answer)
                self.assertFalse(self.out.exists())
            self.run_main(mod, args, "y")
            self.assertTrue(self.out.exists())
            self.out.unlink()

    def test_known_zoom_file_gets_a_note_and_no_prompt(self):
        raw = stale_zd2()
        self.src.write_bytes(raw)
        for mod, args in CLIS:
            with mock.patch.dict(mod.KNOWN_ZOOM_FILES, {"SRC.ZD2": (len(raw), zlib.crc32(raw))}):
                self.assertIn("known Zoom file", self.run_main(mod, args))
            self.assertTrue(self.out.exists())
            self.out.unlink()

    def test_cut_short_is_refused_even_with_the_flag(self):
        self.src.write_bytes(fake_zd2()[:-40])
        for mod, args in CLIS:
            res = self.run_cli(mod, [*args, "--accept-bad-checksum"])
            self.assertEqual(res.returncode, 1)
            self.assertTrue(res.stderr.startswith("Error: SRC.ZD2: the file is cut short"), res.stderr)
            self.assertEqual(res.stderr.count("\n"), 1)
            self.assertFalse(self.out.exists())

    def test_output_passes_the_block_check(self):
        self.src.write_bytes(fake_zd2())
        for mod, args in CLIS:
            res = self.run_cli(mod, args)
            self.assertEqual((res.returncode, res.stderr), (0, ""))
            self.assertEqual(mod.check_zd2(self.out.read_bytes(), "OUT.ZD2"), "ok")
            self.out.unlink()


if __name__ == "__main__":
    unittest.main()
