"""port_zd2.py must never overwrite its source file."""
import struct
import subprocess
import sys
import tempfile
import unittest
import zlib
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "port_zd2.py"


def fake_zd2(effect_id: int = 0x02000010) -> bytes:
    b = bytearray(400)
    b[0:8] = b"ZDLF" + struct.pack("<I", 120)
    b[0x0C], b[0x12], b[0x5F] = 0x02, 0x01, effect_id >> 24
    struct.pack_into("<I", b, 0x60, effect_id)
    b[0x64:0x6A] = b"TestFX"
    b[0x80:0x88] = b"DATA" + struct.pack("<I", len(b) - 16 - 0x88)
    struct.pack_into("<I", b, 8, zlib.crc32(b[12:-16]) ^ 0xFFFFFFFF)
    return bytes(b)


class SourceIsKept(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.src = self.dir / "AG_PUSL.ZD2"
        self.src.write_bytes(fake_zd2())

    def run_cli(self, *args, cwd=None):
        res = subprocess.run(
            [sys.executable, str(SCRIPT), *args], cwd=cwd or self.dir,
            stdin=subprocess.DEVNULL, capture_output=True, text=True,
        )
        self.assertEqual(self.src.read_bytes(), fake_zd2(), "source file changed")
        return res

    def test_default_output_goes_to_target_folder(self):
        res = self.run_cli("AG_PUSL.ZD2", "--target", "ms50gp")
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual((self.dir / "ms50gp" / "AG_PUSL.ZD2").read_bytes()[0x0C], 0x90)
        self.assertEqual((self.dir / "ms50gp" / "AG_PUSL.ZIC").stat().st_size, 2600)

    def test_explicit_source_path_is_refused(self):
        res = self.run_cli("AG_PUSL.ZD2", "-o", "./AG_PUSL.ZD2")
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("source file", res.stderr)

    def test_plain_name_is_kept_when_source_is_elsewhere(self):
        out = self.dir / "out"
        out.mkdir()
        res = self.run_cli("../AG_PUSL.ZD2", cwd=out)
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertTrue((out / "AG_PUSL.ZD2").exists())


class G1xFourIds(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)

    def port(self, effect_id, *args):
        (self.dir / "SRC.ZD2").write_bytes(fake_zd2(effect_id))
        res = subprocess.run([sys.executable, str(SCRIPT), "SRC.ZD2", "-o", "OUT.ZD2", *args], cwd=self.dir,
                             stdin=subprocess.DEVNULL, capture_output=True, text=True)
        out = self.dir / "OUT.ZD2"
        return res, struct.unpack_from("<I", out.read_bytes(), 0x60)[0] if out.exists() else None

    def test_tested_second_bytes_and_ag_model_are_kept(self):
        for effect_id in (0x02400030, 0x01A01000, 0x144000A0):
            res, new_id = self.port(effect_id)
            self.assertEqual((res.returncode, new_id, res.stderr), (0, effect_id, ""))

    def test_g1_four_still_needs_zero(self):
        self.assertEqual((self.port(0x02400030, "--target", "g1four")[1] >> 16) & 0xFF, 0)

    def test_untested_second_byte_is_refused_when_typed(self):
        res, new_id = self.port(0x02000010, "--id", "0x02080010")
        self.assertIsNone(new_id)
        self.assertIn("Byte 2", res.stderr)

    def test_ms_plus_acoustic_warning(self):
        res, _ = self.port(0x144000A0, "--target", "ms50gp")
        self.assertIn("including their body FIR", res.stderr)
        self.assertNotIn("not supported", res.stderr)


if __name__ == "__main__":
    unittest.main()
