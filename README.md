# Zoom ZD2 Tools

Small, zero-dependency tools for patching your own Zoom `.ZD2` effect files locally. No Zoom binaries are included or redistributed.

**Live web patcher (runs 100% in your browser):** enable GitHub Pages on this repo to serve `index.html`.

## What's Included

1. **`index.html` — Browser `.ZD2` Expression-Pedal Patcher**
   Drag in a `.ZD2` file you backed up from your pedal, pick a parameter to bind to the expression pedal, optionally change the display name / ID, and download the patched `.ZD2`. Nothing leaves your computer.
2. **`pedalize_zd2.py` — Standalone Python CLI (stdlib only)**
   ```sh
   python3 pedalize_zd2.py RACKCOMP.ZD2 --list
   python3 pedalize_zd2.py RACKCOMP.ZD2 -p VOL -n "PDL RComp" --id 0x0b0001f0 -o PDL_RCMP.ZD2
   ```

## Why This Exists

On the **Zoom G1X FOUR** (and similar X-series pedals), adding a volume pedal normally uses one of your five effect slots. By moving an existing effect (such as `RACKCOMP.ZD2`) into the `PEDAL` group (`0x0b`) and flipping the expression-pedal flag on its `VOL` parameter, you get a compressor and a volume pedal in a single slot.

## Hardware Verification Status

- **Verified on hardware (Zoom G1X FOUR):** `RACKCOMP.ZD2` patched to `PDL RComp` (`0x0b0001f0`) with expression pedal bound to `VOL` (parameter **slot 4 of 4**, range `0-100`). The pedal sweeps `VOL` cleanly while `THRSH`, `Ratio`, and `ATTCK` stay adjustable.
- **Not yet tested on hardware:** parameter slots 1-3, non-volume parameters (e.g., `Mix`, `Gain`, `Rate`), and other pedals (B1X FOUR, A1X FOUR, G3Xn, G5n). If you test another effect or pedal, please open an Issue with what worked (or didn't).

## How the Patch Works (Zero ELF Code / Relocation Changes)

1. **Header (`0x5F..0x79`):** Set group byte `0x5F = 0x0b` (`PEDAL`), assign a unique ID at `0x60` in group `0x0b` with byte 2 = `0x00`, update the 11-byte null-padded name at `0x64`, and set the 11-byte group label at `0x6F` to `PEDAL` (null-padded).
2. **`INFO` chunk:** Set the 12-byte group tag at `INFO + 12..24` to `PDLPEDAL\x00\x00\x00\x00`.
3. **ELF parameter table (`DATA`):** In the 56-byte TI C6000 ELF parameter record (documented by [Comet Flower Labs](https://github.com/Comet-Flower-Labs/comet-flower-updater/blob/master/FORMAT.md)), set bit `0x40` on the target parameter's flags byte at offset `+0x30` (e.g. `0x16` -> `0x56` on `VOL`) and clear `0x40` on other parameters.
4. **In-ELF LCD display name:** Update the 12-byte null-padded effect name immediately preceding `0xFFFFFFFF`.
5. **`PRME` / `PRMJ` metadata:** Flip `"pedal": false` to `"pedal": true ` (trailing space preserves exact chunk length).
6. **CRC32 (`0x08`):** Recompute `zlib.crc32(raw[12:-16], 0) ^ 0xFFFFFFFF`.
7. **G1X FOUR target flags (`0x0C..0x1F`, optional):** Set to `07000000 01000100 00000000 80000000 00000000` (matching stock G1X FOUR `.ZD2` files, notably `0x10 = 0x01` and `0x18 = 0x80`).

## Installing the Patched `.ZD2`

Use your preferred uploader (e.g. [`zoom-zt2`](https://github.com/mungewell/zoom-zt2) or Zoom Effect Manager) to install the patched `.ZD2` onto your pedal, then power-cycle it. Always keep a backup of your pedal before modifying installed effects.

## Credits & Disclosure

- **Credits:** [`mungewell/zoom-zt2`](https://github.com/mungewell/zoom-zt2) for the Zoom `.ZD2` upload tooling and format research, and [Comet Flower Labs](https://github.com/Comet-Flower-Labs) for documenting the 56-byte ELF parameter table.
- **Legal:** This repo contains **no** Zoom firmware or `.ZD2` files. You supply your own `.ZD2` files dumped from hardware you own.
- **AI Disclosure:** The binary reverse-engineering, `pedalize_zd2.py`, and `index.html` were created with **Gemini** (Google); Roberto directed the project and flashed/verified `PDL_RCMP.ZD2` on real G1X FOUR hardware. Because of that, code from this repo is not intended for submission to `zoom-zt2` (see its `ai.md`).
