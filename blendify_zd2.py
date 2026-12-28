#!/usr/bin/env python3
"""
blendify_zd2.py - Make a copy of a Zoom A1X FOUR acoustic model (MDL_*.ZD2) with a
Blend knob in place of Gain. Blend goes from the direct sound (0) to the body only (100),
and stays about as loud as bypass.

Standard library only, but keep it next to port_zd2.py, which it uses for the target
pedals, file checks and MS+ icons.

Example:
    python3 blendify_zd2.py MDL_D28.ZD2
    python3 blendify_zd2.py MDL_RESO.ZD2 --target ms50gp
"""

from __future__ import annotations

import argparse
import math
import os
import re
import struct
import sys
import zlib

from port_zd2 import (
    GROUPS, TARGETS, check_display_name, check_source, drop_own_entry,
    generate_zic, id_byte2_error, id_byte2_ok, is_same_file, parse_flst_ids,
)

# All 28 stock models have the same .text (10,656 bytes). CRC32 before and after patching.
TEXT_SIZE = 10656
TEXT_CRC_STOCK = 0xA8426988
TEXT_CRC_BLEND = 0x402B4AB9

# Name in the effect's symbol table: (file stem, name shown on the pedal, max 10 characters)
MODELS: dict[str, tuple[str, str]] = {
    "12STR": ("12ST", "12Str Blnd"), "314CE": ("314", "314ce Blnd"), "ADAMAS": ("ADMS", "Adams Blnd"),
    "ADVJUMBO": ("ADVJ", "AdvJ Blnd"), "D18": ("D18", "D-18 Blnd"), "D28": ("D28", "D-28 Blnd"),
    "D45": ("D45", "D-45 Blnd"), "DOVE": ("DOVE", "Dove Blnd"), "F55": ("F55", "F-55 Blnd"),
    "HUMMING": ("HB", "HBird Blnd"), "J160E": ("J160", "J-160 Blnd"), "J45": ("J45", "J-45 Blnd"),
    "LG0": ("LG0", "LG-0 Blnd"), "LG2": ("LG2", "LG-2 Blnd"), "CTMLGND": ("LGN", "Legnd Blnd"),
    "LL36": ("LL36", "LL36 Blnd"), "LL66": ("LL66", "LL66 Blnd"), "NYLON": ("NYLN", "Nylon Blnd"),
    "OOO18": ("O318", "OOO18 Blnd"), "OOO28": ("O328", "OOO28 Blnd"), "OM18": ("OM18", "OM-18 Blnd"),
    "OM28": ("OM28", "OM-28 Blnd"), "OM42": ("OM42", "OM-42 Blnd"), "OO18": ("OO18", "OO-18 Blnd"),
    "OO21": ("OO21", "OO-21 Blnd"), "DOBRO": ("RESO", "Reso Blnd"), "J200": ("SJ20", "SJ200 Blnd"),
    "UPRIGHT": ("UPBS", "UpBs Blnd"),
}

# Addresses in the effect. The same in all 28 models.
CONST_BASE = 0x80000000
FIR_VA = 0x80000000        # body recording: 1,024 floats, last sample first
COEFF_VA = 0x80001000      # main table: 173 floats
KNOB_VA = 0x800012B8       # knob records, 56 bytes each: OnOff, name, Gain, Bass, MID, Treble
MODEL_VA = 0x80001724      # model table: replaces entries 46-78 of the main table when the effect loads
BLEND_VA = 0x80001538      # Gain's text and level tables, 492 bytes. Blend's levels go here

# Our own code for the Blend knob, over Gain's knob handler and its text function. (.text offset, instruction)
# It reads the knob, looks up two levels and has the pedal ramp to them: c[51] body, c[52] direct.
CODE: tuple[tuple[int, int], ...] = (
    (0x26CC, 0x00003C12), (0x26D0, 0x07FFF452), (0x26D4, 0x053C23C4), (0x26D8, 0x00004000),
    (0x26E0, 0x0FAC005A), (0x26E4, 0x10004812), (0x26E8, 0x022C2266), (0x26EC, 0x02288058),
    (0x26F0, 0x03333328), (0x26F4, 0x03221868), (0x26F8, 0x0FAC005A), (0x26FC, 0x10004812),
    (0x2700, 0x01A8005A), (0x2704, 0x053C23E4), (0x2708, 0x053C43E6), (0x270C, 0x07800C52),
    (0x2710, 0x00000000), (0x27B0, 0x03005A28), (0x28A0, 0x053C43C6), (0x28A4, 0x058A9C28),
    (0x28A8, 0x050C005A), (0x28AC, 0x05102264), (0x28B0, 0x05C00068), (0x28B4, 0x02100264),
    (0x28B8, 0x059062E6), (0x28BC, 0x02005052), (0x28C0, 0x001002E6), (0x28C4, 0x0200012A),
    (0x28C8, 0x05006650), (0x28CC, 0x00002000), (0x28D0, 0x0F80005A), (0x28D4, 0x10000C12),
    (0x28D8, 0x021029A0), (0x28DC, 0x05AC9E40), (0x28E0, 0x022C0266), (0x28E4, 0x03333328),
    (0x28E8, 0x03221868), (0x28EC, 0x02280058), (0x28F0, 0x0FFFC012), (0x28F4, 0x00008000),
)
# The last word of an instruction block says which of its words are 16-bit pairs. Clear the bits for the
# words replaced above. (.text offset, words)
BLOCK_HEADERS = ((0x26DC, (3, 4, 5, 6)), (0x28FC, (0, 1, 2, 3, 4, 5)), (0x271C, (0, 1, 2, 3, 4)))
# Links to Gain's tables that the new code doesn't use
DROP_RELOCS = (0x8000134C, 0x26EC, 0x26F0)

BLEND_MAX = 100
STEPS = 50                 # levels are stored for every second Blend value
PEAK_CAP = 5.011872336272722            # +14 dB
BIN_COS, BIN_SIN = 0.9999997058628822, -0.0007669903187427045  # e^(-2*pi*i/8192): one step of 44100/8192 Hz
BIN_PEAK, BIN_LOW, BIN_HIGH = 12, 19, 743                      # 60 Hz, 100 Hz and 4 kHz


def _biquad(c, i: int, zr: float, zi: float, yr: float, yi: float, flip: bool = False) -> tuple[float, float]:
    """Response of the five-value filter at c[i], at z^-1 = (zr, zi) and z^-2 = (yr, yi)."""
    a1, a2 = (c[i + 3], c[i + 4]) if flip else (-c[i + 3], -c[i + 4])
    nr = c[i] + c[i + 1] * zr + c[i + 2] * yr
    ni = c[i + 1] * zi + c[i + 2] * yi
    dr = 1.0 + a1 * zr + a2 * yr
    di = a1 * zi + a2 * yi
    m = dr * dr + di * di
    return (nr * dr + ni * di) / m, (ni * dr - nr * di) / m


def _split(c, i: int, zr: float, zi: float) -> tuple[float, float]:
    """One side of a compressor split: b0, b1, a1 at c[i]."""
    nr = c[i] + c[i + 1] * zr
    ni = c[i + 1] * zi
    dr = 1.0 - c[i + 2] * zr
    di = -c[i + 2] * zi
    m = dr * dr + di * di
    return (nr * dr + ni * di) / m, (ni * dr - nr * di) / m


def _mul(ar: float, ai: float, br: float, bi: float) -> tuple[float, float]:
    return ar * br - ai * bi, ar * bi + ai * br


def _compressor(c, i: int, zr: float, zi: float) -> tuple[float, float]:
    """The four bands added up, below the threshold. The splits start at c[i]."""
    r1, i1 = _split(c, i, zr, zi)
    r2, i2 = _mul(*_split(c, i + 3, zr, zi), *_split(c, i + 6, zr, zi))
    r3, i3 = _mul(*_split(c, i + 9, zr, zi), *_split(c, i + 12, zr, zi))
    r4, i4 = _split(c, i + 15, zr, zi)
    return r1 + c[i + 19] * r2 + r3 + c[i + 18] * r4, i1 + c[i + 19] * i2 + i3 + c[i + 18] * i4


def blend_levels(fir, c) -> tuple[list[tuple[float, float]], int]:
    """(body, direct) levels for Blend 0, 2 ... 100, and the Blend value closest to the stock mix.

    fir: the 1,024 floats as stored. c: the main table with the model table copied over it.
    Only uses + - * / and sqrt, in the same order as blendLevels() in blendify.html, so both give the same bytes.
    """
    body = both = direct = total = peak = 0.0
    zr, zi = 1.0, 0.0
    for k in range(1, BIN_HIGH + 1):
        zr, zi = _mul(zr, zi, BIN_COS, BIN_SIN)
        if k < BIN_PEAK:
            continue
        yr, yi = _mul(zr, zi, zr, zi)
        # Everything both paths go through: only its size matters
        power = c[2] * c[2]
        for i in (26, 115):
            r, m = _compressor(c, i, zr, zi)
            power *= r * r + m * m
        for i in (80, 87):  # notches
            r, m = _biquad(c, i, zr, zi, yr, yi, True)
            r = c[i + 6] + c[i + 5] * r
            m = c[i + 5] * m
            power *= r * r + m * m
        for i in (135, 140, 145):
            r, m = _biquad(c, i, zr, zi, yr, yi)
            power *= r * r + m * m
        # Body path: two filters, the recording, one sample of delay
        hr = hi = 0.0
        for s in fir:
            hr, hi = hr * zr - hi * zi + s, hr * zi + hi * zr
        hr, hi = _mul(hr, hi, zr, zi)
        for i in (54, 59):
            hr, hi = _mul(hr, hi, *_biquad(c, i, zr, zi, yr, yi))
        hr *= c[50]
        hi *= c[50]
        hh = power * (hr * hr + hi * hi)
        if hh > peak:
            peak = hh
        if k < BIN_LOW:
            continue
        # Direct path: two filters
        dr, di = _mul(*_biquad(c, 69, zr, zi, yr, yi), *_biquad(c, 74, zr, zi, yr, yi))
        body += hh / k
        both += power * (hr * dr + hi * di) / k
        direct += power * (dr * dr + di * di) / k
        total += 1.0 / k

    body_match = math.sqrt(total / body)
    direct_match = math.sqrt(total / direct)
    cap = PEAK_CAP / math.sqrt(peak)
    full = body_match if body_match < cap else cap
    stock = c[51] / (c[51] + c[52])
    levels = []
    best, best_err = 0, 9.0
    for n in range(STEPS + 1):
        a = math.sqrt(n / STEPS) * full
        b = math.sqrt((STEPS - n) / STEPS) * direct_match
        scale = math.sqrt(total / (a * a * body + 2.0 * a * b * both + b * b * direct))
        if a * scale > cap:
            scale = cap / a
        a *= scale
        b *= scale
        levels.append((a, b))
        err = abs(a / (a + b) - stock)
        if 0 < n < STEPS and err < best_err:
            best, best_err = n, err
    return levels, best * (BLEND_MAX // STEPS)


def read_sections(elf) -> dict[str, tuple[int, int, int]]:
    """Section name -> (offset, size, offset of its header). Empty sections are skipped."""
    shoff = struct.unpack_from("<I", elf, 32)[0]
    size, count, names = struct.unpack_from("<3H", elf, 46)
    names_off = struct.unpack_from("<I", elf, shoff + names * size + 16)[0]
    out = {}
    for i in range(count):
        head = shoff + i * size
        name, off, length = struct.unpack_from("<I", elf, head)[0], *struct.unpack_from("<2I", elf, head + 16)
        if length:
            out[bytes(elf[names_off + name : names_off + name + 32]).split(b"\x00")[0].decode("latin-1")] = (off, length, head)
    return out


def read_model(raw: bytes) -> dict:
    """Find the model and its tables. Raises unless the code is exactly Zoom's."""
    not_stock = ("This isn't a stock A1X FOUR acoustic model (MDL_*.ZD2). "
                 "Blendify writes new code into the effect, so it only accepts those.")
    start = raw.find(b"\x7fELF")
    if start < 0:
        raise ValueError(not_stock)
    elf = raw[start:]
    try:
        sec = read_sections(elf)
        text, text_size, _ = sec[".text"]
        const = sec[".const"][0]
        crc = zlib.crc32(elf[text : text + text_size])
        knob = elf[const + KNOB_VA - CONST_BASE + 112 :][:12].split(b"\x00")[0]
        coeff = list(struct.unpack_from("<173f", elf, const + COEFF_VA - CONST_BASE))
        coeff[46:79] = struct.unpack_from("<33f", elf, const + MODEL_VA - CONST_BASE)
        fir = struct.unpack_from("<1024f", elf, const + FIR_VA - CONST_BASE)
        sec[".rela.dyn"], sec[".dynamic"]
    except (KeyError, struct.error):
        raise ValueError(not_stock) from None
    if text_size == TEXT_SIZE and crc == TEXT_CRC_BLEND:
        raise ValueError("This effect already has a Blend knob. Start from Zoom's original MDL_*.ZD2.")
    if text_size != TEXT_SIZE or crc != TEXT_CRC_STOCK or knob != b"Gain":
        raise ValueError(not_stock)
    hit = elf.find(b"g_firCoe_")
    model = elf[hit + 9 : hit + 25].split(b"\x00")[0].decode("latin-1") if hit >= 0 else ""
    if model not in MODELS:
        raise ValueError(not_stock)
    return {"start": start, "sections": sec, "model": model, "coeff": coeff, "fir": fir}


def suggest_filename(model: str) -> str:
    stem = MODELS[model][0]
    return (stem + ("BLND" if len(stem) > 3 else "_BLND")) + ".ZD2"


def blend_group(target_key: str) -> int:
    """AG MODEL on pedals that have it, otherwise FILTER."""
    return 0x14 if 0x14 in TARGETS[target_key]["groups"] else 0x02


def suggest_blend_id(orig_id: int, group: int, used_ids: set[int] | None = None) -> int:
    """A new ID in 0x<group>001000-0x<group>007fff, the same every time for the same source and group."""
    base = (group << 24) | 0x1000
    slot = zlib.crc32(f"{orig_id:08x}:blend:{group:02x}".encode()) % 0x7000
    for _ in range(0x7000):
        if not used_ids or base + slot not in used_ids:
            break
        slot = (slot + 1) % 0x7000
    return base + slot


# The two parameter descriptions: (tag, what to find, what to write)
KNOB_TEXT = (
    ("PRMJ", "ゲインを調節します。", "ダイレクト音とボディ音のバランスを調節します。"),
    ("PRME", "Adjusts the gain.", "Adjusts the balance of direct and body sound."),
)


def patch_text(raw: bytes) -> bytes:
    """Rename Gain in the English and Japanese descriptions. The blocks get longer."""
    for tag, old, new in KNOB_TEXT:
        off = 0x80
        while raw[off : off + 4] != tag.encode():
            off += 8 + struct.unpack_from("<I", raw, off + 4)[0]
            if off >= len(raw) - 16:
                raise ValueError(f"{tag} chunk not found.")
        end = off + 8 + struct.unpack_from("<I", raw, off + 4)[0]
        text = raw[off + 8 : end]
        text = text.replace(b'"Gain"', b'"Blend"', 1).replace(old.encode(), new.encode(), 1)
        raw = raw[: off + 4] + struct.pack("<I", len(text)) + text + raw[end:]
    return raw


def blendify_zd2(
    raw: bytes,
    target_key: str = "g1xfour",
    new_id: int | None = None,
    display_name: str | None = None,
    used_ids: set[int] | None = None,
) -> tuple[bytes, dict]:
    info = read_model(raw)
    tgt = TARGETS[target_key]
    group = blend_group(target_key)
    orig_id = struct.unpack_from("<I", raw, 0x60)[0]
    if new_id is None:
        new_id = suggest_blend_id(orig_id, group, used_ids)
    if (new_id >> 24) != group:
        raise ValueError(f"Effect ID top byte must match group 0x{group:02x}.")
    if not id_byte2_ok(new_id, target_key):
        raise ValueError(id_byte2_error(target_key))
    if new_id == orig_id:
        raise ValueError("The new effect needs its own Effect ID, not the original's.")
    name = check_display_name((display_name or MODELS[info["model"]][1]).strip())

    levels, default = blend_levels(info["fir"], info["coeff"])
    out = bytearray(raw)
    start, sec = info["start"], info["sections"]
    text = start + sec[".text"][0]
    const = start + sec[".const"][0] - CONST_BASE

    # 1. Blend's levels, over Gain's tables. The last pair fills the rest
    for i in range(61):
        struct.pack_into("<2f", out, const + BLEND_VA + i * 8, *levels[min(i, STEPS)])

    # 2. Knob record 2: name, maximum, default, and no text function
    knob = const + KNOB_VA + 112
    out[knob : knob + 12] = b"Blend".ljust(12, b"\x00")
    struct.pack_into("<2I", out, knob + 0x0C, BLEND_MAX, default)
    struct.pack_into("<I", out, knob + 0x24, 0)

    # 3. Code
    for off, word in CODE:
        struct.pack_into("<I", out, text + off, word)
    for off, words in BLOCK_HEADERS:
        word = struct.unpack_from("<I", out, text + off)[0]
        for w in words:
            word &= ~((1 << (21 + w)) | (3 << (2 * w)))
        struct.pack_into("<I", out, text + off, word)
    if zlib.crc32(out[text : text + TEXT_SIZE]) != TEXT_CRC_BLEND:
        raise ValueError("The patched code isn't what was tested. Nothing was saved.")

    # 4. Gain was the only thing that set c[172], a level at the input. Store 1.0 there: the code above
    #    makes the load routine copy the whole table instead of its first 600 bytes
    struct.pack_into("<f", out, const + COEFF_VA + 172 * 4, 1.0)

    # 5. Drop the links that pointed at Gain's tables, keeping the rest in order
    off, size, head = sec[".rela.dyn"]
    links = [bytes(out[start + p : start + p + 12]) for p in range(off, off + size, 12)]
    kept = [r for r in links if struct.unpack_from("<I", r)[0] not in DROP_RELOCS]
    if len(links) - len(kept) != len(DROP_RELOCS):
        raise ValueError("The effect's link table isn't what was expected.")
    out[start + off : start + off + size] = b"".join(kept).ljust(size, b"\x00")
    struct.pack_into("<I", out, start + head + 20, len(kept) * 12)
    off, size, _ = sec[".dynamic"]
    for p in range(start + off, start + off + size, 8):
        if struct.unpack_from("<I", out, p)[0] == 8:  # DT_RELASZ
            struct.pack_into("<I", out, p + 4, len(kept) * 12)

    # 6. Name, target pedal, category and ID
    out[const + KNOB_VA + 56 : const + KNOB_VA + 68] = name.encode("ascii").ljust(12, b"\x00")
    out[0x64:0x6F] = name.encode("ascii").ljust(11, b"\x00")
    for rel, mask in tgt.get("clear_flags", {}).items():
        out[0x0C + rel] &= ~mask & 0xFF
    for rel, mask in tgt["or_flags"].items():
        out[0x0C + rel] |= mask
    if group != raw[0x5F]:
        label, tag = GROUPS[group]
        out[0x5F] = group
        out[0x6F:0x7A] = label.encode("ascii").ljust(11, b"\x00")
        p = out.find(b"INFO")
        out[p + 12 : p + 24] = tag
    struct.pack_into("<I", out, 0x60, new_id)

    # 7. Descriptions and checksum
    out = bytearray(patch_text(bytes(out)))
    crc = zlib.crc32(out[12:-16]) ^ 0xFFFFFFFF
    struct.pack_into("<I", out, 8, crc)
    return bytes(out), {"id": new_id, "group": group, "name": name, "default": default, "crc": crc, "model": info["model"]}


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Make a copy of a Zoom A1X FOUR acoustic model (MDL_*.ZD2) with a Blend knob in place of Gain."
    )
    parser.add_argument("input", help="Stock MDL_*.ZD2 file")
    parser.add_argument("-t", "--target", default="g1xfour", choices=sorted(TARGETS), help="Target pedal (default: g1xfour)")
    parser.add_argument("-n", "--name", help="Name on the pedal, max 10 ASCII characters (default: the model's name plus Blnd)")
    parser.add_argument("--id", help="Hex Effect ID (default: auto-picked)")
    parser.add_argument("--flst", help="FLST_SEQ.ZT2 from the target pedal, to check for Effect ID collisions")
    parser.add_argument("--no-zic", action="store_true", help="Skip the .ZIC icon on MS+ targets")
    parser.add_argument("-o", "--output", help="Output filename (default: like D28_BLND.ZD2)")
    args = parser.parse_args()

    with open(args.input, "rb") as f:
        raw = f.read()
    check_source(raw, args.input)
    output = args.output or suggest_filename(read_model(raw)["model"])
    if is_same_file(args.input, output):
        sys.exit(f"Error: {output} is the source file. Choose a different -o path.")

    flst_ids: dict[int, str] = {}
    if args.flst:
        with open(args.flst, "rb") as f:
            flst_ids = drop_own_entry(parse_flst_ids(f.read()), output)
    new_id = int(args.id, 16) if args.id else None
    if new_id in flst_ids:
        sys.exit(f"Error: Effect ID 0x{new_id:08x} collides with {flst_ids[new_id]} in {args.flst}")

    out, meta = blendify_zd2(raw, args.target, new_id, args.name, set(flst_ids))
    with open(output, "wb") as f:
        f.write(out)
    zic_note = ""
    if TARGETS[args.target].get("requires_zic") and not args.no_zic:
        zic_path = re.sub(r"\.zd2$", "", output, flags=re.I) + ".ZIC"
        with open(zic_path, "wb") as f:
            f.write(generate_zic(meta["name"]))
        zic_note = f" + {os.path.basename(zic_path)}"
    print(f"Wrote {output} ({len(out)} B){zic_note} | target={TARGETS[args.target]['label']} | '{meta['name']}' | "
          f"group={GROUPS[meta['group']][0]} | id=0x{meta['id']:08x} | Blend default={meta['default']} | crc=0x{meta['crc']:08x}")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, struct.error) as exc:
        sys.exit(f"Error: {exc}")
