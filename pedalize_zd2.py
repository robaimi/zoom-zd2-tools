#!/usr/bin/env python3
"""
pedalize_zd2.py - Bind a Zoom G1X/B1X/A1X FOUR expression pedal to any
parameter of an existing .ZD2 effect file (stdlib-only, zero dependencies).

Example:
    python3 pedalize_zd2.py RACKCOMP.ZD2 -p VOL -n "PDL RComp" --id 0x0b0001f0 -o PDL_RCMP.ZD2
    python3 pedalize_zd2.py RACKCOMP.ZD2 --list
"""

from __future__ import annotations

import argparse
import json
import os
import re
import struct
import sys
import zlib

G1X_HEADER_FLAGS = bytes.fromhex("0700000001000100000000008000000000000000")
PEDAL_GROUP = 0x0B


# Stock files that Zoom shipped with a checksum that doesn't match: name -> (size, CRC32 of the whole file).
# Same list in zoom_midi.js and port_zd2.py.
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
    """Return "ok", "known" (a stock file listed above) or "mismatch". Raise if the file is cut short."""
    name = os.path.basename(path)
    if len(raw) < 0x80 or raw[:4] != b"ZDLF":
        raise ValueError("Not a valid .ZD2 (ZDLF) file")
    if not zd2_blocks_complete(raw):
        raise ValueError(f"{name}: the file is cut short or damaged (its data blocks don't end where they should).")
    if struct.unpack_from("<I", raw, 8)[0] == zlib.crc32(raw[12:-16]) ^ 0xFFFFFFFF:
        return "ok"
    return "known" if KNOWN_ZOOM_FILES.get(name.upper()) == (len(raw), zlib.crc32(raw)) else "mismatch"


def confirm_source_checksum(raw: bytes, path: str, accept: bool) -> None:
    """The output always gets a valid checksum, so never let that hide a source that didn't have one."""
    status = check_zd2(raw, path)
    name = os.path.basename(path)
    if status == "known":
        print(f"Note: {name} is a known Zoom file whose checksum doesn't match. The new file gets a valid one.", file=sys.stderr)
    elif status == "mismatch":
        print(f"Warning: {name}: checksum doesn't match, so the file may be damaged. "
              "The new file gets a valid one, which would hide that.", file=sys.stderr)
        if accept:
            return
        if not sys.stdin.isatty():
            sys.exit("Error: stopped because of the checksum (use --accept-bad-checksum to continue anyway)")
        try:
            answer = input("Use it anyway? [y/N]: ").strip().lower()
        except (KeyboardInterrupt, EOFError):
            answer = ""
        if answer not in ("y", "yes"):
            sys.exit("Cancelled. Nothing was written.")


def _norm_name(name: str) -> str:
    return re.sub(r"\s+", "", name).lower()


def parse_prme_names(data: bytes) -> list[str]:
    idx = data.find(b"PRME")
    if idx == -1:
        raise ValueError("PRME chunk not found in .ZD2 file")
    size = struct.unpack_from("<I", data, idx + 4)[0]
    raw_json = data[idx + 8 : idx + 8 + size].split(b"\x00")[0].decode("utf-8", errors="replace")
    # Some stock Zoom .ZD2 files contain trailing commas in PRME JSON
    cleaned = re.sub(r",\s*([}\]])", r"\1", raw_json)
    parsed = json.loads(cleaned)
    return [p["name"] for p in parsed.get("Parameters", [])]


def find_elf_param_table(data: bytes, param_names: list[str]) -> tuple[int, list[str]]:
    elf_start = data.find(b"\x7fELF")
    if elf_start == -1:
        raise ValueError("Embedded ELF binary not found in .ZD2 file")
    if not param_names:
        raise ValueError("No parameters listed in PRME chunk")

    expected_norms = {_norm_name(n) for n in param_names}
    first_norm = _norm_name(param_names[0])
    n_params = len(param_names)

    # Scan for any candidate starting record matching one of the expected names
    for anchor in (param_names[0], param_names[0].upper(), param_names[0].lower()):
        key = anchor.encode("ascii", errors="ignore") + b"\x00"
        pos = elf_start
        while True:
            hit = data.find(key, pos)
            if hit == -1:
                break
            if hit + 56 * n_params <= len(data):
                elf_names = [
                    data[hit + i * 56 : hit + i * 56 + 12].split(b"\x00")[0].decode("ascii", errors="replace")
                    for i in range(n_params)
                ]
                elf_norms = [_norm_name(n) for n in elf_names]
                if len(set(elf_norms)) == n_params and set(elf_norms) == expected_norms:
                    return hit, elf_names
            pos = hit + 1

    # Fallback: scan every 4-byte aligned offset in ELF for a matching first record
    for hit in range(elf_start, len(data) - 56 * n_params, 4):
        cand0 = data[hit : hit + 12].split(b"\x00")[0].decode("ascii", errors="ignore")
        if _norm_name(cand0) != first_norm:
            continue
        elf_names = [
            data[hit + i * 56 : hit + i * 56 + 12].split(b"\x00")[0].decode("ascii", errors="replace")
            for i in range(n_params)
        ]
        elf_norms = [_norm_name(n) for n in elf_names]
        if len(set(elf_norms)) == n_params and set(elf_norms) == expected_norms:
            return hit, elf_names

    raise ValueError(f"Could not locate 56-byte ELF parameter table for {param_names}")


def patch_prm_json(data: bytearray, tag: bytes, target_index: int) -> None:
    idx = data.find(tag)
    if idx == -1:
        return
    size = struct.unpack_from("<I", data, idx + 4)[0]
    chunk = data[idx + 8 : idx + 8 + size]
    text = chunk.decode("latin-1")  # one character per byte, so non-ASCII text survives unchanged

    matches = list(re.finditer(r'"pedal"\s*:\s*(true|false)', text))
    if target_index >= len(matches):
        return

    # Replace in reverse order; preserve exact chunk length when false->true (trailing space),
    # and cleanly resize the chunk if a 4-byte true must become a 5-byte false.
    parts = list(text)
    for i in range(len(matches) - 1, -1, -1):
        m = matches[i]
        span_len = m.end(1) - m.start(1)
        want = "true" if i == target_index else "false"
        if len(want) <= span_len:
            replacement = want.ljust(span_len)
        else:
            replacement = want
        parts[m.start(1) : m.end(1)] = list(replacement)

    encoded = "".join(parts).encode("latin-1")
    if len(encoded) == size:
        data[idx + 8 : idx + 8 + size] = encoded
    else:
        struct.pack_into("<I", data, idx + 4, len(encoded))
        data[idx + 8 : idx + 8 + size] = encoded


def check_display_name(name: str) -> str:
    if not re.fullmatch(r"[\x20-\x7e]{1,10}", name) or not name.strip():
        raise ValueError(f"Display name must be 1-10 plain ASCII characters (got '{name}')")
    return name


def drop_own_entry(flst_ids: dict[int, str], output_path: str) -> dict[int, str]:
    """Ignore the entry this output replaces, as the web app does."""
    own = os.path.basename(output_path).upper()
    return {eid: name for eid, name in flst_ids.items() if name.upper() != own}


def suggest_filename(input_path: str, slot: int) -> str:
    """PDL_ + source stem + ELF slot number, so each parameter of an effect gets its own file."""
    stem = re.sub(r"[^A-Za-z0-9_]", "", os.path.splitext(os.path.basename(input_path))[0])
    n = str(slot)
    return f"PDL_{stem[:4 - len(n)]}{n}".upper() + ".ZD2"


def pedalize_zd2(
    raw: bytes,
    param_name: str,
    display_name: str,
    new_id: int,
    force_g1x_flags: bool = True,
    max_val: int | None = None,
) -> bytes:
    if raw[:4] != b"ZDLF":
        raise ValueError("Not a valid .ZD2 (ZDLF) file")
    if (new_id >> 24) != PEDAL_GROUP:
        raise ValueError(f"Effect ID must be in PEDAL group 0x0b (got 0x{new_id:08x})")
    if ((new_id >> 16) & 0xFF) != 0:
        raise ValueError(f"Byte 2 of effect ID should be 0x00 for G1X FOUR visibility (got 0x{new_id:08x})")

    check_display_name(display_name)

    param_names = parse_prme_names(raw)
    table_off, elf_names = find_elf_param_table(raw, param_names)

    prme_lookup = {_norm_name(n): i for i, n in enumerate(param_names)}
    elf_lookup = {_norm_name(n): i for i, n in enumerate(elf_names)}
    key = _norm_name(param_name)
    if key not in prme_lookup:
        raise ValueError(f"Parameter '{param_name}' not found. Available: {', '.join(param_names)}")
    prme_idx = prme_lookup[key]
    elf_idx = elf_lookup[key]

    out = bytearray(raw)

    # 1. Optional G1X FOUR target flags (0x0C..0x1F)
    if force_g1x_flags:
        out[0x0C:0x20] = G1X_HEADER_FLAGS

    # 2. Header group (0x5F), ID (0x60..0x63), 11-byte name (0x64..0x6E), 11-byte group label (0x6F..0x79)
    orig_name = raw[0x64:0x6F].split(b"\x00")[0]
    out[0x5F] = PEDAL_GROUP
    struct.pack_into("<I", out, 0x60, new_id)
    out[0x64:0x6F] = display_name.encode("ascii")[:10].ljust(11, b"\x00")
    out[0x6F:0x7A] = b"PEDAL".ljust(11, b"\x00")

    # 3. INFO chunk group tags (3-byte short + 9-byte padded name)
    info_idx = out.find(b"INFO")
    if info_idx == -1:
        raise ValueError("INFO chunk not found")
    out[info_idx + 12 : info_idx + 24] = b"PDLPEDAL\x00\x00\x00\x00"

    # 4. ELF 56-byte parameter table: set bit 0x40 on target param flags (+0x30) and optional max ceiling
    for i in range(len(elf_names)):
        rec_off = table_off + i * 56
        flag_off = rec_off + 0x30
        if i == elf_idx:
            out[flag_off] |= 0x40
            if max_val is not None:
                orig_max, orig_def, orig_14 = struct.unpack_from("<3I", out, rec_off + 12)
                if max_val < 1 or max_val > orig_max:
                    raise ValueError(f"--max must be between 1 and {orig_max} for '{param_names[prme_idx]}' (got {max_val})")
                if max_val < orig_max:
                    struct.pack_into("<I", out, rec_off + 12, max_val)
                    if orig_def > max_val:
                        struct.pack_into("<I", out, rec_off + 16, max_val)
                    if orig_14 > max_val:
                        struct.pack_into("<I", out, rec_off + 20, max_val)
        else:
            out[flag_off] &= ~0x40

    # 5. Update 12-byte in-ELF LCD display name (precedes 0xFFFFFFFF sentinel) if present
    elf_start = out.find(b"\x7fELF")
    if elf_start != -1 and orig_name:
        needle = orig_name.ljust(12, b"\x00") + b"\xff\xff\xff\xff"
        name_hit = out.find(needle, elf_start)
        if name_hit != -1:
            out[name_hit : name_hit + 12] = display_name.encode("ascii")[:11].ljust(12, b"\x00")

    # 6. PRME / PRMJ JSON metadata
    patch_prm_json(out, b"PRME", prme_idx)
    patch_prm_json(out, b"PRMJ", prme_idx)

    # 7. Recompute inverted CRC32 over bytes [12:-16]
    crc = zlib.crc32(out[12:-16], 0) ^ 0xFFFFFFFF
    struct.pack_into("<I", out, 8, crc)

    return bytes(out)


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


def suggest_effect_id(
    orig_id: int,
    param_name: str,
    used_ids: set[int] | None = None,
    group: int = PEDAL_GROUP,
) -> int:
    # Deterministic custom range 0x<group>001000..0x<group>007fff (28,672 slots; clear of stock IDs)
    base = ((group & 0xFF) << 24) | 0x00001000
    seed = f"{orig_id:08x}:{_norm_name(param_name)}".encode("utf-8")
    slot = (zlib.crc32(seed) & 0xFFFFFFFF) % 0x7000
    cand = base + slot
    if used_ids:
        for _ in range(0x7000):
            if cand not in used_ids:
                return cand
            slot = (slot + 1) % 0x7000
            cand = base + slot
    return cand


def print_param_table(input_path: str, raw: bytes, param_names: list[str], table_off: int) -> list[tuple[str, int, int, int]]:
    fx_id = struct.unpack_from("<I", raw, 0x60)[0]
    fx_name = raw[0x64:0x6F].split(b"\x00")[0].decode("ascii", errors="replace")
    print(f"{os.path.basename(input_path)}  name='{fx_name}'  id=0x{fx_id:08x}")
    rows = []
    for i, pname in enumerate(param_names):
        pmax, pdef = struct.unpack_from("<II", raw, table_off + i * 56 + 12)
        flags = raw[table_off + i * 56 + 0x30]
        pdl = " [PEDAL]" if (flags & 0x40) else ""
        print(f"  {i + 1}. {pname:10s}  range=0-{pmax:<4d}  default={pdef:<4d}  flags=0x{flags:02x}{pdl}")
        rows.append((pname, pmax, pdef, flags))
    return rows


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Bind the Zoom G1X/B1X/A1X FOUR expression pedal to any parameter of a .ZD2 effect."
    )
    parser.add_argument("input", help="Source .ZD2 effect file")
    parser.add_argument("-l", "--list", action="store_true", help="List available parameters and exit")
    parser.add_argument("-p", "--param", help="Parameter name to bind to the expression pedal (omit for interactive mode)")
    parser.add_argument("-n", "--name", help="New display name (max 10 ASCII chars, e.g. 'PDL RComp')")
    parser.add_argument("--id", help="New unique 32-bit hex ID in group 0x0b (default: auto-picked from 0x0b001000-0x0b007fff)")
    parser.add_argument("--flst", help="Optional FLST_SEQ.ZT2 file to check against for Effect ID collisions")
    parser.add_argument("--max", type=int, dest="max_val", help="Optional lower maximum (caps both toe-down sweep and knob ceiling)")
    parser.add_argument("-o", "--output", help="Output .ZD2 filename (<= 8.3 recommended, e.g. PDL_RCMP.ZD2)")
    parser.add_argument("--keep-flags", action="store_true", help="Do not overwrite header bytes 0x0C..0x1F")
    parser.add_argument("--accept-bad-checksum", action="store_true", help="Use a source file whose checksum doesn't match without asking")
    args = parser.parse_args()

    with open(args.input, "rb") as f:
        raw = f.read()

    if args.list:
        if check_zd2(raw, args.input) == "mismatch":
            print("Warning: checksum doesn't match, so the file may be damaged.", file=sys.stderr)
    else:
        confirm_source_checksum(raw, args.input, args.accept_bad_checksum)

    flst_ids: dict[int, str] = {}
    if args.flst:
        with open(args.flst, "rb") as f:
            flst_ids = parse_flst_ids(f.read())

    param_names = parse_prme_names(raw)
    table_off, elf_names = find_elf_param_table(raw, param_names)

    if args.list:
        print_param_table(args.input, raw, elf_names, table_off)
        return

    orig_name = raw[0x64:0x6F].split(b"\x00")[0].decode("ascii", errors="replace")
    orig_id = struct.unpack_from("<I", raw, 0x60)[0]
    sug_name = f"PDL {orig_name}"[:10].strip()

    param_name = args.param
    max_val = args.max_val
    display_name = args.name
    new_id = int(args.id, 16) if args.id else None
    output_path = args.output

    if not param_name:
        if not sys.stdin.isatty():
            sys.exit("Error: --param is required in non-interactive mode (or use --list to inspect parameters)")
        try:
            rows = print_param_table(args.input, raw, elf_names, table_off)
            print("Note: Patched effect is placed in PEDAL category (0x0b); 1 parameter per effect, 1 PEDAL effect per patch.\n")
            default_idx = next((i for i, (n, *_) in enumerate(rows) if n.upper() == "VOL"), 0)
            while True:
                choice = input(f"Parameter to bind [1-{len(rows)} or name, default {default_idx + 1} ({rows[default_idx][0]})]: ").strip()
                if not choice:
                    picked_idx = default_idx
                    break
                if choice.isdigit() and 1 <= int(choice) <= len(rows):
                    picked_idx = int(choice) - 1
                    break
                match = next((i for i, (n, *_) in enumerate(rows) if _norm_name(n) == _norm_name(choice)), None)
                if match is not None:
                    picked_idx = match
                    break
                print(f"  Invalid choice '{choice}'. Enter 1-{len(rows)} or a parameter name.")

            param_name, native_max, _, _ = rows[picked_idx]
            sug_out = suggest_filename(args.input, picked_idx + 1)
            flst_ids = drop_own_entry(flst_ids, output_path or sug_out)
            sug_id = suggest_effect_id(orig_id, param_name, set(flst_ids))

            if max_val is None:
                while True:
                    m_in = input(f"Max value / toe-down ceiling [1-{native_max}, Enter for {native_max}]: ").strip()
                    if not m_in:
                        break
                    if m_in.isdigit() and 1 <= int(m_in) <= native_max:
                        if int(m_in) < native_max:
                            max_val = int(m_in)
                        break
                    print(f"  Enter a whole number between 1 and {native_max} (or press Enter).")

            if not display_name:
                d_in = input(f"Display name (max 10 ASCII) [{sug_name}]: ").strip()
                display_name = (d_in or sug_name)[:10]

            if new_id is None:
                flst_note = f", checked vs {len(flst_ids)} IDs" if flst_ids else ", safe custom range"
                while True:
                    i_in = input(f"Effect ID (auto-generated{flst_note}) [0x{sug_id:08x}]: ").strip()
                    if not i_in:
                        new_id = sug_id
                        break
                    try:
                        cand = int(i_in, 16)
                        if (cand >> 24) != PEDAL_GROUP or ((cand >> 16) & 0xFF) != 0:
                            print("  ID must be in group 0x0b with byte 2 = 0x00 (e.g. 0x0b001000).")
                            continue
                        if cand in flst_ids:
                            print(f"  ID 0x{cand:08x} collides with {flst_ids[cand]} in {args.flst}. Pick another or press Enter.")
                            continue
                        new_id = cand
                        break
                    except ValueError:
                        print("  Enter a hex ID like 0x0b001000 (or press Enter).")

            if not output_path:
                o_in = input(f"Output filename [{sug_out}]: ").strip()
                output_path = o_in or sug_out
        except (KeyboardInterrupt, EOFError):
            sys.exit("\nCancelled.")
    else:
        display_name = (display_name or sug_name).strip()
        slot = next((i for i, n in enumerate(elf_names) if _norm_name(n) == _norm_name(param_name)), None)
        if slot is None:
            raise ValueError(f"Parameter '{param_name}' not found. Available: {', '.join(elf_names)}")
        output_path = output_path or suggest_filename(args.input, slot + 1)
        flst_ids = drop_own_entry(flst_ids, output_path)
        if new_id is None:
            new_id = suggest_effect_id(orig_id, param_name, set(flst_ids))
        elif new_id in flst_ids:
            sys.exit(f"Error: Effect ID 0x{new_id:08x} collides with {flst_ids[new_id]} in {args.flst} (omit --id to auto-pick a free ID)")

    patched = pedalize_zd2(
        raw,
        param_name=param_name,
        display_name=display_name,
        new_id=new_id,
        force_g1x_flags=not args.keep_flags,
        max_val=max_val,
    )
    with open(output_path, "wb") as f:
        f.write(patched)

    crc = struct.unpack_from("<I", patched, 8)[0]
    max_note = f" | max={max_val}" if max_val is not None else ""
    print(f"Wrote {output_path} ({len(patched)} B) | '{display_name}' | id=0x{new_id:08x} | pedal='{param_name}'{max_note} | crc=0x{crc:08x}")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, struct.error) as exc:
        sys.exit(f"Error: {exc}")
