#!/usr/bin/env python3
"""
port_zd2.py - Cross-load Zoom .ZD2 effect files between compatible pedals
(e.g. A1X FOUR, B3n, G3Xn, G5n -> G1X FOUR or MS-50G+ / MS+). Stdlib-only, zero dependencies.

Examples:
    python3 port_zd2.py AG_PUSL.ZD2
    python3 port_zd2.py BAGGSEQ.ZD2 --target ms50gp
    python3 port_zd2.py AG_PUSL.ZD2 --target g1xfour --group FILTER --flst FLST_SEQ.ZT2
    python3 port_zd2.py B_COMP.ZD2 --target g1xfour -o B_COMP_G.ZD2
"""

from __future__ import annotations

import argparse
import json
import os
import re
import struct
import sys
import zlib

GROUPS: dict[int, tuple[str, bytes]] = {
    0x01: ("DYNAMICS", b"DYNDYNMCS\x00\x00\x00"),
    0x02: ("FILTER", b"FLTFILTER\x00\x00\x00"),
    0x03: ("DRIVE", b"DRVDRIVE\x00\x00\x00\x00"),
    0x04: ("AMP", b"AMPAMP\x00\x00\x00\x00\x00\x00"),
    0x05: ("CABINET", b"CABCAB.\x00\x00\x00\x00\x00"),
    0x06: ("MODULATION", b"MODMOD.\x00\x00\x00\x00\x00"),
    0x07: ("SFX", b"SFXSFX\x00\x00\x00\x00\x00\x00"),
    0x08: ("DELAY", b"DLYDELAY\x00\x00\x00\x00"),
    0x09: ("REVERB", b"REVREVERB\x00\x00\x00"),
    0x0B: ("PEDAL", b"PDLPEDAL\x00\x00\x00\x00"),
    0x14: ("AG MODEL", b"AGMAG MOD\x00\x00\x00"),
}

GROUP_ALIASES: dict[str, int] = {
    "dynamics": 0x01, "dyn": 0x01,
    "filter": 0x02, "flt": 0x02,
    "drive": 0x03, "drv": 0x03,
    "amp": 0x04,
    "cabinet": 0x05, "cab": 0x05,
    "modulation": 0x06, "mod": 0x06,
    "sfx": 0x07,
    "delay": 0x08, "dly": 0x08,
    "reverb": 0x09, "rev": 0x09,
    "pedal": 0x0B, "pdl": 0x0B,
    "agmodel": 0x14, "agm": 0x14, "ag": 0x14,
}

# Stock files that Zoom shipped with a checksum that doesn't match: name -> (size, CRC32 of the whole file).
# Same list in zoom_midi.js and pedalize_zd2.py.
KNOWN_ZOOM_FILES: dict[str, tuple[int, int]] = {
    "CHRM_WAH.ZD2": (26525, 0x55aef39c),
    "OPTCOMP.ZD2": (14380, 0xabae4af4),
    "BG_GRID.ZD2": (20196, 0xd0c45628),
    "FDMA2X12.ZD2": (33390, 0x8a60d401),
    "MK1_1X12.ZD2": (34453, 0x07850e45),
    "MS4X12GB.ZD2": (33650, 0x55e1b685),
    "DUO_PHA.ZD2": (21071, 0xf78196d5),
    "STBGEQ1U.ZD2": (19738, 0x3f1ea3d8),
    "BASS_BB.ZD2": (17092, 0x13aebc89),
    "OUT_VP.ZD2": (4944, 0x81fa5f64),
}


def zd2_blocks_complete(raw: bytes) -> bool:
    """Tagged blocks (4-byte tag, 4-byte length, data) run from 0x80 to the 16-byte trailer."""
    end = len(raw) - 16
    off = 0x80
    while off + 8 <= end:
        if any(c < 0x21 or c > 0x7E for c in raw[off : off + 4]):
            return False
        off += 8 + struct.unpack_from("<I", raw, off + 4)[0]
    return off == end and end > 0x80


def check_zd2(raw: bytes, path: str) -> str:
    """Return "ok", or "known" for a stock file listed above. Raise if the file is damaged or built wrong."""
    name = os.path.basename(path)
    if len(raw) < 0x80 or raw[:4] != b"ZDLF":
        raise ValueError("Not a valid .ZD2 (ZDLF) file")
    header, stored = struct.unpack_from("<2I", raw, 4)
    if header != 120:
        raise ValueError(f"{name}: the header length at 0x04 is {header}, not 120. The file is damaged or built wrong.")
    if not zd2_blocks_complete(raw):
        raise ValueError(f"{name}: the data blocks don't end 16 bytes before the end of the file. "
                         "The file is cut short, damaged or built wrong.")
    expected = zlib.crc32(raw[12:-16]) ^ 0xFFFFFFFF
    if stored == expected:
        return "ok"
    if KNOWN_ZOOM_FILES.get(name.upper()) == (len(raw), zlib.crc32(raw)):
        return "known"
    raise ValueError(f"{name}: the checksum at 0x08 is 0x{stored:08x}, but the contents give 0x{expected:08x}. "
                     "The file is damaged, or was edited without updating the checksum. "
                     "If it is an unmodified Zoom file, please open an issue on GitHub.")


def check_source(raw: bytes, path: str) -> None:
    """The output always gets a valid checksum, so say so when the source didn't have one."""
    if check_zd2(raw, path) == "known":
        print(f"Note: {os.path.basename(path)} is a known Zoom file whose checksum doesn't match. "
              "The new file gets a valid one.", file=sys.stderr)


# Bitwise-OR target header flag masks relative to offset 0x0C (derived from stock corpora).
# id_byte2: second Effect ID bytes the target accepts (None = any). G1X FOUR: 0x40, 0x80 and 0xA0 are
# tested, and 0xFF is used by a stock effect. G1 FOUR is untested, so it keeps 0x00 only.
TARGETS: dict[str, dict] = {
    "g1xfour": {
        "label": "G1X FOUR",
        "or_flags": {0x00: 0x02, 0x04: 0x01, 0x0C: 0x80},
        "groups": [0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0B, 0x14],
        "id_byte2": [0x00, 0x40, 0x80, 0xA0, 0xFF],
        "single_screen": True,
    },
    "g1four": {
        "label": "G1 FOUR",
        "or_flags": {0x00: 0x02, 0x04: 0x01, 0x0C: 0x80},
        "groups": [0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09],
        "id_byte2": [0x00],
        "single_screen": True,
    },
    "a1xfour": {
        "label": "A1X FOUR",
        "or_flags": {0x00: 0x02, 0x06: 0x01},
        "groups": [0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0B, 0x14],
        "id_byte2": None,
        "single_screen": True,
    },
    "a1four": {
        "label": "A1 FOUR",
        "or_flags": {0x00: 0x02, 0x06: 0x01},
        "groups": [0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x14],
        "id_byte2": None,
        "single_screen": True,
    },
    "b1xfour": {
        "label": "B1X FOUR",
        "or_flags": {0x00: 0x02, 0x08: 0x01},
        "groups": [0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0B],
        "id_byte2": None,
        "single_screen": True,
    },
    "b1four": {
        "label": "B1 FOUR",
        "or_flags": {0x00: 0x02, 0x08: 0x01},
        "groups": [0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09],
        "id_byte2": None,
        "single_screen": True,
    },
    "g3xn": {
        "label": "G3Xn",
        "or_flags": {0x00: 0x01, 0x04: 0x01, 0x0C: 0x80},
        "groups": [0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0B],
        "id_byte2": None,
        "single_screen": False,
    },
    "g3n": {
        "label": "G3n",
        "or_flags": {0x00: 0x01, 0x04: 0x01, 0x0C: 0x80},
        "groups": [0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0B],
        "id_byte2": None,
        "single_screen": False,
    },
    "g5n": {
        "label": "G5n",
        "or_flags": {0x00: 0x01, 0x04: 0x01, 0x0C: 0x80},
        "groups": [0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0B],
        "id_byte2": None,
        "single_screen": False,
    },
    "b3n": {
        "label": "B3n",
        "or_flags": {0x00: 0x01, 0x08: 0x01},
        "groups": [0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0B],
        "id_byte2": None,
        "single_screen": False,
    },
    "ms50gp": {
        "label": "MS-50G+",
        "clear_flags": {0x00: 0x03},
        "or_flags": {0x00: 0x90},
        "groups": [0x01, 0x02, 0x03, 0x04, 0x06, 0x07, 0x08, 0x09],
        "id_byte2": None,
        "single_screen": False,
        "requires_zic": True,
    },
    "ms60bp": {
        "label": "MS-60B+",
        "clear_flags": {0x00: 0x03},
        "or_flags": {0x00: 0x90},
        "groups": [0x01, 0x02, 0x03, 0x04, 0x06, 0x07, 0x08, 0x09],
        "id_byte2": None,
        "single_screen": False,
        "requires_zic": True,
    },
    "ms70cdrp": {
        "label": "MS-70CDR+",
        "clear_flags": {0x00: 0x03},
        "or_flags": {0x00: 0x90},
        "groups": [0x01, 0x02, 0x03, 0x06, 0x07, 0x08, 0x09],
        "id_byte2": None,
        "single_screen": False,
        "requires_zic": True,
    },
}


def parse_flst_ids(data: bytes) -> dict[int, str]:
    ids: dict[int, str] = {}
    for off in range(0, len(data) - 25, 26):
        rec = data[off : off + 26]
        if not any(rec) or rec[:4] in (b">>>\x00", b"<<<\x00"):
            continue
        name = rec[:12].split(b"\x00", 1)[0].decode("ascii", errors="replace")
        eid = struct.unpack_from("<I", rec, 19)[0]
        if name and eid:
            ids[eid] = name
    return ids


def parse_prme_param_count(data: bytes) -> int:
    idx = data.find(b"PRME")
    if idx == -1:
        return 0
    size = struct.unpack_from("<I", data, idx + 4)[0]
    raw_json = data[idx + 8 : idx + 8 + size].split(b"\x00")[0].decode("utf-8", errors="replace")
    cleaned = re.sub(r",\s*([}\]])", r"\1", raw_json)
    try:
        parsed = json.loads(cleaned)
        return len(parsed.get("Parameters", []))
    except Exception:
        return 0


def parse_group_arg(value: str) -> int:
    key = re.sub(r"[\s_-]+", "", value).lower()
    if key in GROUP_ALIASES:
        return GROUP_ALIASES[key]
    try:
        g = int(value, 16) if value.lower().startswith("0x") else int(value, 10)
        if g in GROUPS:
            return g
    except ValueError:
        pass
    valid = ", ".join(f"{name} (0x{gid:02x})" for gid, (name, _) in sorted(GROUPS.items()))
    raise ValueError(f"Unknown group '{value}'. Valid groups: {valid}")


def default_target_group(orig_group: int, target_key: str) -> int:
    allowed = TARGETS[target_key]["groups"]
    if orig_group in allowed:
        return orig_group
    if orig_group == 0x14 and 0x02 in allowed:
        return 0x02  # AG MODEL -> FILTER
    return 0x07 if 0x07 in allowed else allowed[0]


def id_byte2_ok(effect_id: int, target_key: str) -> bool:
    allowed = TARGETS[target_key]["id_byte2"]
    return allowed is None or ((effect_id >> 16) & 0xFF) in allowed


def id_byte2_error(target_key: str) -> str:
    tgt = TARGETS[target_key]
    allowed = " or ".join(f"0x{b:02x}" for b in tgt["id_byte2"])
    return f"Byte 2 of Effect ID must be {allowed} for {tgt['label']}."


def suggest_port_id(
    orig_id: int,
    target_group: int,
    target_key: str,
    used_ids: set[int] | None = None,
) -> tuple[int, str]:
    orig_group = (orig_id >> 24) & 0xFF
    orig_b2 = (orig_id >> 16) & 0xFF
    b2_ok = id_byte2_ok(orig_id, target_key)
    collides = bool(used_ids and orig_id in used_ids)

    if target_group == orig_group and b2_ok and not collides:
        return orig_id, "kept original ID"

    reasons = []
    if target_group != orig_group:
        reasons.append("group remapped")
    if not b2_ok:
        reasons.append(f"byte 2 was 0x{orig_b2:02x}")
    if collides:
        reasons.append("original ID collided")

    base = ((target_group & 0xFF) << 24) | 0x00001000
    seed = f"{orig_id:08x}:port:{target_group:02x}".encode("utf-8")
    slot = (zlib.crc32(seed) & 0xFFFFFFFF) % 0x7000
    cand = base + slot
    if used_ids:
        for _ in range(0x7000):
            if cand not in used_ids:
                return cand, "; ".join(reasons)
            slot = (slot + 1) % 0x7000
            cand = base + slot
    return cand, "; ".join(reasons)


FONT_5X7: dict[str, tuple[int, ...]] = {
    " ": (0x00,0x00,0x00,0x00,0x00), "-": (0x08,0x08,0x08,0x08,0x08), ".": (0x00,0x60,0x60,0x00,0x00),
    "/": (0x20,0x10,0x08,0x04,0x02), "+": (0x08,0x08,0x3E,0x08,0x08), "_": (0x40,0x40,0x40,0x40,0x40),
    "0": (0x3E,0x51,0x49,0x45,0x3E), "1": (0x00,0x42,0x7F,0x40,0x00), "2": (0x42,0x61,0x51,0x49,0x46),
    "3": (0x21,0x41,0x45,0x4B,0x31), "4": (0x18,0x14,0x12,0x7F,0x10), "5": (0x27,0x45,0x45,0x45,0x39),
    "6": (0x3C,0x4A,0x49,0x49,0x30), "7": (0x01,0x71,0x09,0x05,0x03), "8": (0x36,0x49,0x49,0x49,0x36),
    "9": (0x06,0x49,0x49,0x29,0x1E), "A": (0x7E,0x11,0x11,0x11,0x7E), "B": (0x7F,0x49,0x49,0x49,0x36),
    "C": (0x3E,0x41,0x41,0x41,0x22), "D": (0x7F,0x41,0x41,0x22,0x1C), "E": (0x7F,0x49,0x49,0x49,0x41),
    "F": (0x7F,0x09,0x09,0x09,0x01), "G": (0x3E,0x41,0x49,0x49,0x7A), "H": (0x7F,0x08,0x08,0x08,0x7F),
    "I": (0x00,0x41,0x7F,0x41,0x00), "J": (0x20,0x40,0x41,0x3F,0x01), "K": (0x7F,0x08,0x14,0x22,0x41),
    "L": (0x7F,0x40,0x40,0x40,0x40), "M": (0x7F,0x02,0x0C,0x02,0x7F), "N": (0x7F,0x04,0x08,0x10,0x7F),
    "O": (0x3E,0x41,0x41,0x41,0x3E), "P": (0x7F,0x09,0x09,0x09,0x06), "Q": (0x3E,0x41,0x51,0x21,0x5E),
    "R": (0x7F,0x09,0x19,0x29,0x46), "S": (0x46,0x49,0x49,0x49,0x31), "T": (0x01,0x01,0x7F,0x01,0x01),
    "U": (0x3F,0x40,0x40,0x40,0x3F), "V": (0x1F,0x20,0x40,0x20,0x1F), "W": (0x3F,0x40,0x38,0x40,0x3F),
    "X": (0x63,0x14,0x08,0x14,0x63), "Y": (0x07,0x08,0x70,0x08,0x07), "Z": (0x61,0x51,0x49,0x45,0x43),
}


def _render_zic_icon(w: int, h: int, label: str) -> bytes:
    stripes = ((h - 1) >> 3) + 1
    buf = bytearray(w * stripes)

    def set_px(x: int, y: int) -> None:
        if 0 <= x < w and 0 <= y < h:
            buf[(y >> 3) * w + x] |= 1 << (y & 7)

    for x in range(2, w - 2):
        set_px(x, 0); set_px(x, 1); set_px(x, h - 2); set_px(x, h - 1)
    for y in range(2, h - 2):
        set_px(0, y); set_px(1, y); set_px(w - 2, y); set_px(w - 1, y)
    for px, py in ((1,1),(2,2),(w-2,1),(w-3,2),(1,h-2),(2,h-3),(w-2,h-2),(w-3,h-3)):
        set_px(px, py)

    ky = round(h * 0.22)
    r = max(4, round(w * 0.08))
    for cx in (round(w * 0.28), round(w * 0.5), round(w * 0.72)):
        for dy in range(-r, r + 1):
            for dx in range(-r, r + 1):
                d2 = dx * dx + dy * dy
                if (r - 2) * (r - 2) <= d2 <= r * r:
                    set_px(cx + dx, ky + dy)
        for dy in range(-r + 2, 1):
            set_px(cx, ky + dy)

    fy0, fy1 = round(h * 0.74), round(h * 0.88)
    fx0, fx1 = round(w * 0.22), round(w * 0.78)
    for x in range(fx0, fx1 + 1):
        set_px(x, fy0); set_px(x, fy1)
    for y in range(fy0, fy1 + 1):
        set_px(fx0, y); set_px(fx1, y)

    clean = re.sub(r"[^A-Z0-9 ./+_-]", " ", (label or "EFFECT").upper()).strip() or "EFFECT"
    scale = 2 if w >= 96 else 1
    max_chars = max(4, (w - 10) // (6 * scale))
    if len(clean) <= max_chars:
        lines = [clean]
    else:
        sp = clean.rfind(" ", 0, max_chars + 1)
        if sp > 0:
            lines = [clean[:sp].strip(), clean[sp + 1 :].strip()[:max_chars]]
        else:
            lines = [clean[:max_chars], clean[max_chars : max_chars * 2]]

    line_h = 7 * scale
    gap = 3 * scale
    total_h = len(lines) * line_h + (len(lines) - 1) * gap
    start_y = round(h * 0.52 - total_h / 2)
    for li, ln in enumerate(lines):
        lw = len(ln) * 6 * scale - scale
        start_x = round((w - lw) / 2)
        y0 = start_y + li * (line_h + gap)
        for ci, ch in enumerate(ln):
            glyph = FONT_5X7.get(ch, FONT_5X7[" "])
            x0 = start_x + ci * 6 * scale
            for col, bits in enumerate(glyph):
                for row in range(7):
                    if bits & (1 << row):
                        for sy in range(scale):
                            for sx in range(scale):
                                set_px(x0 + col * scale + sx, y0 + row * scale + sy)
    return bytes(buf)


def generate_zic(display_name: str) -> bytes:
    """Generate a standard 2,600-byte MS+ ZBMP .ZIC icon file (72x97 + 102x128)."""
    out = bytearray(2600)
    out[0:4] = b"ZBMP"
    struct.pack_into("<IHHHH", out, 4, 24, 72, 97, 102, 128)
    out[32:968] = _render_zic_icon(72, 97, display_name)
    out[968:2600] = _render_zic_icon(102, 128, display_name)
    return bytes(out)


def compatibility_warnings(raw: bytes, filename: str, target_key: str) -> list[str]:
    warns = []
    tgt = TARGETS[target_key]
    upper = os.path.basename(filename).upper()
    grp = raw[0x5F]
    if grp == 0x0B and 0x0B not in tgt["groups"]:
        warns.append(
            f"PEDAL-category effects require an expression pedal, which {tgt['label']} does not have; "
            "remapping to another category disables expression-pedal control."
        )
    if tgt.get("requires_zic"):
        if grp == 0x14 or upper.startswith("MDL_"):
            tested = "" if target_key == "ms50gp" else f" Not tested on {tgt['label']}."
            warns.append(
                "A1X acoustic models (MDL_* / AG MODEL) work on the MS-50G+, including their body FIR. "
                f"Most mix it in below the direct sound, so the change can be subtle.{tested}"
            )
        if grp == 0x05:
            warns.append(
                f"{tgt['label']} has no standalone CABINET category (amps bundle cab IRs via .ZIR files)."
            )
        if upper.endswith("_LT.ZD2"):
            warns.append(
                f"MS+ amp models (*_LT.ZD2) also require a matching .ZIR cabinet impulse response file."
            )
    if tgt["single_screen"]:
        n_params = parse_prme_param_count(raw)
        screens = raw[0x58]  # knob screens, 4 knobs each
        if n_params > screens * 4:
            warns.append(f"Has {n_params} knobs, but its header (0x58 = {screens}) only makes room for {screens * 4}. The rest may not show on {tgt['label']}.")
        is_big_origin = bool(raw[0x0C] & 0x01) and not bool(raw[0x0C] & 0x02)
        if is_big_origin and grp in (0x08, 0x09) and "3S" not in upper:
            warns.append(f"Delay/reverb from a G3n/G5n/B3n without '3S' in filename may exceed {tgt['label']} RAM.")
    return warns


def check_display_name(name: str) -> str:
    if not re.fullmatch(r"[\x20-\x7e]{1,10}", name) or not name.strip():
        raise ValueError(f"Display name must be 1-10 plain ASCII characters (got '{name}')")
    return name


def drop_own_entry(flst_ids: dict[int, str], output_path: str) -> dict[int, str]:
    """Ignore the entry this output replaces, as the web app does."""
    own = os.path.basename(output_path).upper()
    return {eid: name for eid, name in flst_ids.items() if name.upper() != own}


def port_zd2(
    raw: bytes,
    target_key: str,
    target_group: int | None = None,
    new_id: int | None = None,
    display_name: str | None = None,
    used_ids: set[int] | None = None,
) -> tuple[bytes, dict]:
    if len(raw) < 0x80 or raw[:4] != b"ZDLF":
        raise ValueError("Not a valid .ZD2 (ZDLF) file")
    if target_key not in TARGETS:
        raise ValueError(f"Unknown target '{target_key}'. Valid: {', '.join(TARGETS)}")

    tgt = TARGETS[target_key]
    orig_group = raw[0x5F]
    orig_id = struct.unpack_from("<I", raw, 0x60)[0]
    orig_name = raw[0x64:0x6F].split(b"\x00")[0].decode("ascii", errors="replace")

    if target_group is None:
        target_group = default_target_group(orig_group, target_key)
    if target_group not in GROUPS:
        raise ValueError(f"Unsupported group 0x{target_group:02x}")
    if target_group not in tgt["groups"]:
        allowed = ", ".join(GROUPS[g][0] for g in tgt["groups"])
        raise ValueError(f"{tgt['label']} has no {GROUPS[target_group][0]} category. Choose from: {allowed}")

    if new_id is None:
        new_id, id_reason = suggest_port_id(orig_id, target_group, target_key, used_ids)
    else:
        id_reason = "user-specified"
        if (new_id >> 24) != target_group:
            raise ValueError(f"Effect ID 0x{new_id:08x} top byte must match group 0x{target_group:02x}")
        if not id_byte2_ok(new_id, target_key):
            raise ValueError(id_byte2_error(target_key))

    final_name = display_name.strip() if display_name else orig_name
    if final_name != orig_name:
        check_display_name(final_name)
    elif not final_name:
        raise ValueError("Display name cannot be empty")

    out = bytearray(raw)

    # 1. Clear incompatible bits (e.g. FOUR/n bits on MS+) and OR target device flags into 0x0C..0x1F
    for rel_off, mask in tgt.get("clear_flags", {}).items():
        out[0x0C + rel_off] &= (~mask) & 0xFF
    for rel_off, mask in tgt["or_flags"].items():
        out[0x0C + rel_off] |= mask

    # 2. Update group byte, group label, and INFO chunk tag if group changed
    if target_group != orig_group:
        g_label, info_tag = GROUPS[target_group]
        out[0x5F] = target_group
        out[0x6F:0x7A] = g_label.encode("ascii")[:10].ljust(11, b"\x00")
        info_idx = out.find(b"INFO")
        if info_idx == -1:
            raise ValueError("INFO chunk not found")
        out[info_idx + 12 : info_idx + 24] = info_tag

    # 3. Update Effect ID if changed
    if new_id != orig_id:
        struct.pack_into("<I", out, 0x60, new_id)

    # 4. Update display name in header and in-ELF sentinel if changed
    if final_name != orig_name:
        out[0x64:0x6F] = final_name.encode("ascii")[:10].ljust(11, b"\x00")
        elf_start = out.find(b"\x7fELF")
        if elf_start != -1 and orig_name:
            needle = raw[0x64:0x6F].split(b"\x00")[0].ljust(12, b"\x00") + b"\xff\xff\xff\xff"
            name_hit = out.find(needle, elf_start)
            if name_hit != -1:
                out[name_hit : name_hit + 12] = final_name.encode("ascii")[:11].ljust(12, b"\x00")

    # 5. Recompute inverted CRC32 over bytes [12:-16]
    crc = zlib.crc32(out[12:-16], 0) ^ 0xFFFFFFFF
    struct.pack_into("<I", out, 8, crc)

    meta = {
        "orig_id": orig_id,
        "new_id": new_id,
        "id_reason": id_reason,
        "orig_group": orig_group,
        "target_group": target_group,
        "display_name": final_name,
        "crc": crc,
    }
    return bytes(out), meta


def is_same_file(a: str, b: str) -> bool:
    return os.path.exists(a) and os.path.exists(b) and os.path.samefile(a, b)


def default_output_path(input_path: str, target_key: str) -> str:
    """Keep the pedal filename; use a <target>/ subfolder when that would overwrite the source."""
    stem = re.sub(r"[^A-Za-z0-9_]", "", os.path.splitext(os.path.basename(input_path))[0])
    name = f"{stem[:8].upper()}.ZD2"
    return os.path.join(target_key, name) if is_same_file(input_path, name) else name


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Cross-load Zoom .ZD2 effects between compatible pedals (e.g. A1X FOUR / B3n / G5n -> G1X FOUR)."
    )
    parser.add_argument("input", help="Source .ZD2 effect file")
    parser.add_argument("-t", "--target", default="g1xfour", choices=sorted(TARGETS), help="Target pedal (default: g1xfour)")
    parser.add_argument("-g", "--group", help="Target category name or hex byte (e.g. FILTER, AMP, 0x02). Default: keep if supported, else remap.")
    parser.add_argument("-n", "--name", help="Optional new display name (max 10 ASCII chars)")
    parser.add_argument("--id", help="Optional custom 32-bit hex Effect ID (default: keep if safe, else auto-pick)")
    parser.add_argument("--flst", help="Optional FLST_SEQ.ZT2 file to check against for Effect ID collisions")
    parser.add_argument("--no-zic", action="store_true", help="Skip generating companion .ZIC icon on MS+ targets")
    parser.add_argument("-o", "--output", help="Output .ZD2 filename (default: source name, in a <target>/ subfolder if it would overwrite the source)")
    args = parser.parse_args()

    with open(args.input, "rb") as f:
        raw = f.read()

    check_source(raw, args.input)

    flst_ids: dict[int, str] = {}
    if args.flst:
        with open(args.flst, "rb") as f:
            flst_ids = parse_flst_ids(f.read())

    orig_group = raw[0x5F]
    orig_id = struct.unpack_from("<I", raw, 0x60)[0]
    orig_name = raw[0x64:0x6F].split(b"\x00")[0].decode("ascii", errors="replace")
    orig_glabel = GROUPS.get(orig_group, (f"0x{orig_group:02x}", b""))[0]

    for w in compatibility_warnings(raw, args.input, args.target):
        print(f"Warning: {w}", file=sys.stderr)

    target_group = parse_group_arg(args.group) if args.group else default_target_group(orig_group, args.target)
    new_id = int(args.id, 16) if args.id else None
    display_name = args.name
    output_path = args.output

    if not args.group and not args.id and not args.name and not args.output and sys.stdin.isatty():
        try:
            tgt = TARGETS[args.target]
            print(f"{os.path.basename(args.input)}  name='{orig_name}'  group={orig_glabel} (0x{orig_group:02x})  id=0x{orig_id:08x}")
            print(f"Target pedal: {tgt['label']}")
            if orig_group not in tgt["groups"]:
                print(f"Note: Group {orig_glabel} (0x{orig_group:02x}) does not exist on {tgt['label']} and will be remapped.")
            allowed_str = ", ".join(GROUPS[g][0] for g in tgt["groups"])
            def_gname = GROUPS[target_group][0]
            while True:
                g_in = input(f"Target category ({allowed_str}) [{def_gname}]: ").strip()
                if not g_in:
                    break
                try:
                    cand_g = parse_group_arg(g_in)
                    if cand_g not in tgt["groups"]:
                        print(f"  {GROUPS[cand_g][0]} is not a standard category on {tgt['label']}.")
                        continue
                    target_group = cand_g
                    break
                except ValueError as e:
                    print(f"  {e}")

            sug_out = default_output_path(args.input, args.target)
            flst_ids = drop_own_entry(flst_ids, sug_out)
            sug_id, reason = suggest_port_id(orig_id, target_group, args.target, set(flst_ids))
            while True:
                i_in = input(f"Effect ID ({reason}) [0x{sug_id:08x}]: ").strip()
                if not i_in:
                    new_id = sug_id
                    break
                try:
                    cand_id = int(i_in, 16)
                    if (cand_id >> 24) != target_group:
                        print(f"  Top byte must be 0x{target_group:02x} to match {GROUPS[target_group][0]}.")
                        continue
                    if not id_byte2_ok(cand_id, args.target):
                        print(f"  {id_byte2_error(args.target)}")
                        continue
                    if cand_id in flst_ids:
                        print(f"  Collides with {flst_ids[cand_id]} in {args.flst}.")
                        continue
                    new_id = cand_id
                    break
                except ValueError:
                    print("  Enter a hex ID like 0x02001000 (or press Enter).")

            d_in = input(f"Display name (max 10 ASCII) [{orig_name}]: ").strip()
            display_name = (d_in or orig_name)[:10]

            o_in = input(f"Output filename [{sug_out}]: ").strip()
            output_path = o_in or sug_out
        except (KeyboardInterrupt, EOFError):
            sys.exit("\nCancelled.")
    else:
        if not output_path:
            output_path = default_output_path(args.input, args.target)
        flst_ids = drop_own_entry(flst_ids, output_path)
        if new_id is not None and new_id in flst_ids:
            sys.exit(f"Error: Effect ID 0x{new_id:08x} collides with {flst_ids[new_id]} in {args.flst}")

    if is_same_file(args.input, output_path):
        sys.exit(f"Error: {output_path} is the source file. Choose a different -o path.")

    patched, meta = port_zd2(
        raw,
        target_key=args.target,
        target_group=target_group,
        new_id=new_id,
        display_name=display_name,
        used_ids=set(flst_ids),
    )

    out_dir = os.path.dirname(output_path)
    if out_dir == args.target:
        os.makedirs(out_dir, exist_ok=True)
    with open(output_path, "wb") as f:
        f.write(patched)

    zic_note = ""
    if TARGETS[args.target].get("requires_zic") and not args.no_zic:
        zic_path = os.path.splitext(output_path)[0] + ".ZIC"
        zic_bytes = generate_zic(meta["display_name"])
        with open(zic_path, "wb") as f:
            f.write(zic_bytes)
        zic_note = f" + {zic_path} ({len(zic_bytes)} B)"

    g_out = GROUPS[meta["target_group"]][0]
    print(
        f"Wrote {output_path} ({len(patched)} B){zic_note} | target={TARGETS[args.target]['label']} | "
        f"'{meta['display_name']}' | group={g_out} (0x{meta['target_group']:02x}) | "
        f"id=0x{meta['new_id']:08x} ({meta['id_reason']}) | crc=0x{meta['crc']:08x}"
    )


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, struct.error) as exc:
        sys.exit(f"Error: {exc}")
