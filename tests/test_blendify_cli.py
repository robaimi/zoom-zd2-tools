"""blendify_zd2.py must refuse anything but a stock acoustic model, and never overwrite its source."""
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from test_port_cli import fake_zd2

SCRIPT = Path(__file__).resolve().parent.parent / "blendify_zd2.py"


class Refusals(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)

    def run_cli(self, data, *args):
        (self.dir / "MDL_D28.ZD2").write_bytes(data)
        res = subprocess.run([sys.executable, str(SCRIPT), "MDL_D28.ZD2", *args], cwd=self.dir,
                             stdin=subprocess.DEVNULL, capture_output=True, text=True)
        self.assertEqual([p.name for p in self.dir.iterdir()], ["MDL_D28.ZD2"], "wrote a file")
        self.assertEqual((self.dir / "MDL_D28.ZD2").read_bytes(), data)
        self.assertNotEqual(res.returncode, 0)
        self.assertNotIn("Traceback", res.stderr)
        return res.stderr

    def test_other_effects_are_refused_whatever_the_filename(self):
        self.assertIn("isn't a stock A1X FOUR acoustic model", self.run_cli(fake_zd2()))

    def test_damaged_files_are_refused(self):
        data = bytearray(fake_zd2())
        data[200] ^= 1
        self.assertIn("checksum", self.run_cli(bytes(data)))
        self.assertIn("header length", self.run_cli(bytes(data[:4]) + struct.pack("<I", 1) + bytes(data[8:])))


if __name__ == "__main__":
    unittest.main()
