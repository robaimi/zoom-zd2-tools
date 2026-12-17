#!/usr/bin/env python3
"""
pedalize_zd2.py - Bind a Zoom G1X/B1X/A1X FOUR expression pedal to any
parameter of an existing .ZD2 effect file (stdlib-only, zero dependencies).

Example:
    python3 pedalize_zd2.py RACKCOMP.ZD2 -p VOL -n "PDL RComp" --id 0x0b0001f0 -o PDL_RCMP.ZD2
    python3 pedalize_zd2.py RACKCOMP.ZD2 --list
"""

import argparse
import json
import os
import re
import struct
import sys
import zlib

G1X_HEADER_FLAGS = bytes.fromhex("0700000001000100000000008000000000000000")
PEDAL_GROUP = 0x0B


def parse_prme_names(data: bytes) -> list[str]:
    idx = data.find(b"PRME")
    if idx == -1:
        raise ValueError("PRME chunk not found in .ZD2 file")
    size = struct.unpack_from("<I", data, idx + 4)[0]
    raw_json = data[idx + 8 : idx + 8 + size].split(b"\x00")[0].decode("utf-8", errors="replace")
    parsed = json.loads(raw_json)
    return [p["name"] for p in parsed.get("Parameters", [])]


def find_elf_param_table(data: bytes, param_names: list[str]) -> int:
    elf_start = data.find(b"\x7fELF")
    if elf_start == -1:
        raise ValueError("Embedded ELF binary not found in .ZD2 file")
    if not param_names:
        raise ValueError("No parameters listed in PRME chunk")

    key0 = param_names[0].encode("ascii") + b"\x00"
    pos = elf_start
    while True:
        hit = data.find(key0, pos)
        if hit == -1:
            raise ValueError(f"Could not locate 56-byte ELF parameter table for {param_names}")
        if hit + 56 * len(param_names) <= len(data):
            if all(
                data[hit + i * 56 : hit + i * 56 + 12].split(b"\x00")[0].decode("ascii", errors="replace") == name
                for i, name in enumerate(param_names)
            ):
                return hit
        pos = hit + 1


def patch_prm_json(data: bytearray, tag: bytes, target_index: int) -> None:
    idx = data.find(tag)
    if idx == -1:
        return
    size = struct.unpack_from("<I", data, idx + 4)[0]
    chunk = data[idx + 8 : idx + 8 + size]
    text = chunk.decode("utf-8", errors="replace")

    matches = list(re.finditer(r'"pedal"\s*:\s*(true|false)', text))
    if target_index >= len(matches):
        return

    # Replace in-place preserving exact byte length (using trailing space after true)
    new_text = list(text)
    for i, m in enumerate(matches):
        span_len = m.end(1) - m.start(1)
        replacement = ("true" if i == target_index else "false").ljust(span_len)[:span_len]
        new_text[m.start(1) : m.end(1)] = list(replacement)

    encoded = "".join(new_text).encode("utf-8")
    if len(encoded) == size:
        data[idx + 8 : idx + 8 + size] = encoded


def pedalize_zd2(
    raw: bytes,
    param_name: str,
    display_name: str,
    new_id: int,
    force_g1x_flags: bool = True,
) -> bytes:
    if raw[:4] != b"ZDLF":
        raise ValueError("Not a valid .ZD2 (ZDLF) file")
    if (new_id >> 24) != PEDAL_GROUP:
        raise ValueError(f"Effect ID must be in PEDAL group 0x0b (got 0x{new_id:08x})")
    if ((new_id >> 16) & 0xFF) != 0:
        raise ValueError(f"Byte 2 of effect ID should be 0x00 for G1X FOUR visibility (got 0x{new_id:08x})")

    param_names = parse_prme_names(raw)
    lookup = {n.lower(): i for i, n in enumerate(param_names)}
    if param_name.lower() not in lookup:
        raise ValueError(f"Parameter '{param_name}' not found. Available: {', '.join(param_names)}")
    target_idx = lookup[param_name.lower()]

    table_off = find_elf_param_table(raw, param_names)
    out = bytearray(raw)

    # 1. Optional G1X FOUR target flags (0x0C..0x1F)
    if force_g1x_flags:
        out[0x0C:0x20] = G1X_HEADER_FLAGS

    # 2. Header group (0x5F), ID (0x60..0x63), 11-byte name (0x64..0x6E), 11-byte group label (0x6F..0x79)
    orig_name = raw[0x64:0x6F].split(b"\x00")[0].decode("ascii", errors="replace")
    out[0x5F] = PEDAL_GROUP
    struct.pack_into("<I", out, 0x60, new_id)
    out[0x64:0x6F] = display_name.encode("ascii")[:10].ljust(11, b"\x00")
    out[0x6F:0x7A] = b"PEDAL".ljust(11, b"\x00")

    # 3. INFO chunk group tags (3-byte short + 9-byte padded name)
    info_idx = out.find(b"INFO")
    if info_idx == -1:
        raise ValueError("INFO chunk not found")
    out[info_idx + 12 : info_idx + 24] = b"PDLPEDAL\x00\x00\x00\x00"

    # 4. ELF 56-byte parameter table: set bit 0x40 on target param flags (+0x30)
    for i in range(len(param_names)):
        flag_off = table_off + i * 56 + 0x30
        if i == target_idx:
            out[flag_off] |= 0x40
        else:
            out[flag_off] &= ~0x40

    # 5. Update 12-byte in-ELF LCD display name (precedes 0xFFFFFFFF sentinel) if present
    elf_start = out.find(b"\x7fELF")
    if elf_start != -1 and orig_name:
        needle = orig_name.encode("ascii").ljust(12, b"\x00") + b"\xff\xff\xff\xff"
        name_hit = out.find(needle, elf_start)
        if name_hit != -1:
            out[name_hit : name_hit + 12] = display_name.encode("ascii")[:11].ljust(12, b"\x00")

    # 6. PRME / PRMJ JSON metadata
    patch_prm_json(out, b"PRME", target_idx)
    patch_prm_json(out, b"PRMJ", target_idx)

    # 7. Recompute inverted CRC32 over bytes [12:-16]
    crc = zlib.crc32(out[12:-16], 0) ^ 0xFFFFFFFF
    struct.pack_into("<I", out, 8, crc)

    return bytes(out)


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Bind the Zoom G1X/B1X/A1X FOUR expression pedal to any parameter of a .ZD2 effect."
    )
    parser.add_argument("input", help="Source .ZD2 effect file")
    parser.add_argument("-l", "--list", action="store_true", help="List available parameters and exit")
    parser.add_argument("-p", "--param", help="Parameter name to bind to the expression pedal (e.g. VOL, Mix, Gain)")
    parser.add_argument("-n", "--name", help="New display name (max 10 ASCII chars, e.g. 'PDL RComp')")
    parser.add_argument("--id", help="New unique 32-bit hex ID in group 0x0b (e.g. 0x0b0001f0)")
    parser.add_argument("-o", "--output", help="Output .ZD2 filename (<= 8.3 recommended, e.g. PDL_RCMP.ZD2)")
    parser.add_argument("--keep-flags", action="store_true", help="Do not overwrite header bytes 0x0C..0x1F")
    args = parser.parse_args()

    with open(args.input, "rb") as f:
        raw = f.read()

    param_names = parse_prme_names(raw)
    if args.list:
        fx_id = struct.unpack_from("<I", raw, 0x60)[0]
        fx_name = raw[0x64:0x6F].split(b"\x00")[0].decode("ascii", errors="replace")
        table_off = find_elf_param_table(raw, param_names)
        print(f"{os.path.basename(args.input)}  name='{fx_name}'  id=0x{fx_id:08x}")
        for i, pname in enumerate(param_names):
            pmax, pdef = struct.unpack_from("<II", raw, table_off + i * 56 + 12)
            flags = raw[table_off + i * 56 + 0x30]
            pdl = " [PEDAL]" if (flags & 0x40) else ""
            print(f"  {i + 1}. {pname:10s}  max={pmax:<4d}  default={pdef:<4d}  flags=0x{flags:02x}{pdl}")
        return

    if not args.param:
        sys.exit("Error: --param is required (or use --list to inspect parameters)")

    orig_name = raw[0x64:0x6F].split(b"\x00")[0].decode("ascii", errors="replace")
    orig_id = struct.unpack_from("<I", raw, 0x60)[0]
    display_name = args.name or f"PDL {orig_name}"[:10]
    new_id = int(args.id, 16) if args.id else (0x0B000100 | (orig_id & 0xFF))
    output_path = args.output or f"PDL_{os.path.basename(args.input)}"

    patched = pedalize_zd2(
        raw,
        param_name=args.param,
        display_name=display_name,
        new_id=new_id,
        force_g1x_flags=not args.keep_flags,
    )
    with open(output_path, "wb") as f:
        f.write(patched)

    crc = struct.unpack_from("<I", patched, 8)[0]
    print(f"Wrote {output_path} ({len(patched)} B) | '{display_name}' | id=0x{new_id:08x} | pedal='{args.param}' | crc=0x{crc:08x}")


if __name__ == "__main__":
    main()
