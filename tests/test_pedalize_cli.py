"""pedalize_zd2.py and shared CLI behaviour, using synthetic files."""
from __future__ import annotations

import json
import struct
import subprocess
import sys
import tempfile
import unittest
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import pedalize_zd2  # noqa: E402


def fake_zd2(prmj: bytes | None = None) -> bytes:
    params = ("THRSH", "VOL")
    head = bytearray(0x80)
    head[0:8] = b"ZDLF" + struct.pack("<I", 120)
    head[0x5F] = 0x02
    struct.pack_into("<I", head, 0x60, 0x02000010)
    head[0x64:0x6A] = b"TestFX"
    table = b"".join(p.encode().ljust(12, b"\0") + struct.pack("<3I", 100, 50, 50) + bytes(32) for p in params)
    elf = b"\x7fELF" + bytes(60) + b"TestFX".ljust(12, b"\0") + b"\xff" * 4 + table
    meta = json.dumps({"Parameters": [{"name": p, "pedal": False} for p in params]}).encode()
    out = bytearray(bytes(head) + b"INFO" + struct.pack("<I", 24) + bytes(24))
    for tag, body in ((b"DATA", elf), (b"PRME", meta), (b"PRMJ", prmj or meta)):
        out += tag + struct.pack("<I", len(body)) + body
    out += bytes(16)
    struct.pack_into("<I", out, 8, zlib.crc32(out[12:-16]) ^ 0xFFFFFFFF)
    return bytes(out)


class Cli(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        (self.dir / "AG_PUSL.ZD2").write_bytes(fake_zd2())
        rec = bytearray(26)
        rec[:11] = b"AG_PUSL.ZD2"
        struct.pack_into("<I", rec, 19, 0x02000010)
        (self.dir / "FLST_SEQ.ZT2").write_bytes(bytes(rec))

    def run_cli(self, script, *args):
        return subprocess.run([sys.executable, "-B", str(ROOT / script), "AG_PUSL.ZD2", *args], cwd=self.dir,
                              stdin=subprocess.DEVNULL, capture_output=True, text=True)

    def test_each_parameter_gets_its_own_file(self):
        for param in ("THRSH", "VOL"):
            self.assertEqual(self.run_cli("pedalize_zd2.py", "-p", param).returncode, 0)
        self.assertEqual(sorted(p.name for p in self.dir.glob("PDL_*")), ["PDL_AG_1.ZD2", "PDL_AG_2.ZD2"])

    def test_bad_input_is_one_line(self):
        for script, *args in (
            ("pedalize_zd2.py", "-p", "NOPE"),
            ("pedalize_zd2.py", "-p", "VOL", "-n", "Caf\u00e9"),
            ("pedalize_zd2.py", "-p", "VOL", "-n", "ELEVENCHARS"),
            ("pedalize_zd2.py", "-p", "VOL", "--id", "zz"),
            ("port_zd2.py", "-t", "ms50gp", "-g", "CABINET"),
            ("port_zd2.py", "--flst", "missing.ZT2"),
        ):
            res = self.run_cli(script, *args)
            self.assertEqual(res.returncode, 1, args)
            self.assertTrue(res.stderr.startswith("Error: "), res.stderr)
            self.assertEqual(res.stderr.count("\n"), 1, res.stderr)

    def test_flst_ignores_the_file_being_replaced(self):
        res = self.run_cli("port_zd2.py", "--flst", "FLST_SEQ.ZT2", "-o", "out.ZD2")
        self.assertNotIn("0x02000010", res.stdout)
        res = self.run_cli("port_zd2.py", "--flst", "FLST_SEQ.ZT2")
        self.assertIn("id=0x02000010 (kept original ID)", res.stdout)

    def test_non_ascii_metadata_survives(self):
        prmj = '{"Parameters":[{"x":"\u97f3\u91cf","pedal":false},{"pedal":false}]}'.encode("shift_jis")
        raw = fake_zd2(prmj)
        out = pedalize_zd2.pedalize_zd2(raw, "VOL", "X", 0x0B001000)
        self.assertEqual(len(out), len(raw))
        self.assertIn("\u97f3\u91cf".encode("shift_jis"), out)


if __name__ == "__main__":
    unittest.main()
