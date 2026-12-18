# Zoom ZD2 Tools

**Turn any Zoom `.ZD2` effect into a PEDAL-category effect so your expression pedal sweeps one of its parameters—no extra patch slot needed.**

Normally, adding a volume pedal or expression control on a G1X FOUR takes one of the five effect slots. This tool converts a non-pedal `.ZD2` effect file (for example, `RACKCOMP.ZD2`) into a `PEDAL`-category effect so the expression pedal directly sweeps one of its parameters (like `VOL`) e.g. giving you a compressor **and** a volume pedal in a single slot. You can also lower the parameter's maximum value to set the toe-down ceiling.  Firmware still limits you to **one PEDAL-category effect per patch** and **one expression-controlled parameter per effect.**  

- **Convert in your browser (no install, nothing uploaded):** open `index.html` via GitHub Pages (link in the repo About box) or locally in any browser.  
- **No Zoom binaries included:** You supply your own `.ZD2` files backed up from hardware you own.

## Tools Included

1. **Pedalize Effect (`index.html`) & CLI (`pedalize_zd2.py`)** — Turn any `.ZD2` effect into a `PEDAL`-category effect so your expression pedal sweeps one of its parameters (with optional toe-down ceiling). Download the patched file or install it directly to your pedal over USB.
   ```sh
   python3 pedalize_zd2.py RACKCOMP.ZD2
   python3 pedalize_zd2.py RACKCOMP.ZD2 --list
   python3 pedalize_zd2.py RACKCOMP.ZD2 -p VOL --max 70 -n "PDL RComp" --id 0x0b0001f0 -o PDL_RCMP.ZD2
   ```
2. **Cross-Load Effect (`port.html`) & CLI (`port_zd2.py`)** — Adapt a `.ZD2` effect from one compatible Zoom pedal (e.g. A1X FOUR, B3n, G3Xn, G5n) to run on another (e.g. G1X FOUR or MS-50G+ / MS-60B+ / MS-70CDR+), remapping unsupported categories, avoiding Effect ID collisions, and auto-generating labeled 2,600-byte `.ZIC` icons for MS+ targets. Download the adapted file(s) or install directly over USB.
   ```sh
   python3 port_zd2.py AG_PUSL.ZD2
   python3 port_zd2.py BAGGSEQ.ZD2 --target ms50gp
   python3 port_zd2.py AG_PUSL.ZD2 --target g1xfour --group FILTER --flst FLST_SEQ.ZT2 -o AG_PUS_G.ZD2
   ```
   The CLI never overwrites the source file. If the default output name would, it writes to a subfolder named after the target (`g1xfour/AG_PUSL.ZD2`).
3. **Effect Loader / Downloader (`loader.html`)** — Connect a Zoom G1X FOUR, FOUR / n-series, or MS-50G+ / MS+ pedal over USB WebMIDI in Chrome, Edge, or Opera to inspect installed effects and sizes, back up `FLST_SEQ.ZT2`, download `.ZD2` (plus `.ZIC`/`.ZIR` on MS+) files, or install and uninstall effects right from your browser.

## Installing the Patched `.ZD2`

Install the patched `.ZD2` onto your pedal using the direct **Install to Pedal** button, the built-in **Effect Loader / Downloader (`loader.html`)**, [`zoom-zt2`](https://github.com/mungewell/zoom-zt2), or Zoom Effect Manager. Changes apply automatically when the pedal exits USB PC mode (power-cycle if a new effect doesn't appear). Always back up your pedal first.

- **Effect IDs:** When using **Install to Pedal**, the tool reads your pedal's live `FLST_SEQ.ZT2` and auto-renumbers on collision. For offline downloads, both tools auto-pick a deterministic ID from a safe custom range (`0x<grp>001000`–`0x<grp>007fff`), and you can expand the **Effect ID (for saving offline)** section to drag-and-drop a destination `FLST_SEQ.ZT2` file (or pass `--flst FLST_SEQ.ZT2` to the CLIs).
- **If an Effect ID ever collides:** Selecting a category on the pedal will show only *"Missing effect / Not found"* and *"Bypass"*. Your pedal isn't harmed — simply uninstall the `.ZD2` you just added (`zoomzt2.py -U <FILE.ZD2>` or via Zoom Effect Manager) and power-cycle the pedal to restore all effects.

## Hardware Verification Status

- **Verified on hardware (Zoom G1X FOUR):**
  - `RACKCOMP.ZD2` patched to `PDL RComp` (`0x0b0001f0`) with the expression pedal bound to `VOL` (parameter **slot 4 of 4**, range `0–100`). `VOL` sweeps cleanly while `THRSH`, `Ratio`, and `ATTCK` remain editable.
  - `LOWPASSF.ZD2` patched to `PDL LPF` (`0x0b0001c0`) with the expression pedal bound to `FREQ` (parameter **slot 1 of 4**, non-volume) and separately to `BAL` (parameter **slot 4 of 4**, including lowering `--max 30` to cap both the toe-down sweep and knob ceiling at `30`). Both sweep cleanly in audio (the LCD knob value does not animate during pedal movement).
- **Verified on hardware (Zoom MS-50G+, FW 1.40):**
  - Reading `FLST_SEQ.ZT2` + flash sizes, downloading `.ZD2` + companion `.ZIC` / `.ZIR` files, and cross-loading non-resonance A1X FOUR effects (`BAGGSEQ.ZD2` with `0x0C = 0x90` and procedurally generated 2,600-byte `BAGGSEQ.ZIC` icon) directly over WebMIDI. A1X `MDL_*` acoustic resonance models are excluded/warned on MS+ targets.
- **Confirmed G1X FOUR firmware limits & gotchas:**
  - **PEDAL category (`0x0b`) is required:** flagging a parameter in another category (tested in `0x02` `FILTER`) does not route the expression pedal.
  - **One PEDAL-category effect per patch:** the firmware enforces one `0x0b` effect per patch and silently drops a second one even if forced into a `.zptc`.
  - **One parameter per effect:** if multiple parameters have bit `0x40` set, the firmware only sweeps the first flagged parameter.
  - **Effect IDs must be unique:** colliding with an existing ID in `FLST_SEQ.ZT2` breaks the pedal's effect index until the duplicate is uninstalled.
- **Not yet tested on hardware:** other X-series pedals (B1X FOUR, A1X FOUR, G3Xn, G5n). If you test another effect or pedal, please open an Issue with what worked (or didn't).

## Tests

```sh
node --test tests/*.test.js
python3 -m unittest discover -s tests
```

The tests use synthetic `.ZD2` files and a simulated pedal. They need no Zoom binaries, and they do not replace a hardware check.

## How the Patch Works (No ELF Code or Relocation Changes)

Every `.ZD2` embeds a compiled **ELF binary** containing the TI C6000 DSP machine code and relocation tables (internal memory pointers). The patcher leaves the DSP code and memory layout untouched—so sound, CPU usage, and algorithms stay identical—and only updates metadata fields and flag bits:

1. **Header (`0x5F..0x79`):** Set group byte `0x5F = 0x0b` (`PEDAL`), assign a unique ID at `0x60` in group `0x0b` with byte 2 = `0x00`, update the 11-byte null-padded name at `0x64`, and set the 11-byte group label at `0x6F` to `PEDAL` (null-padded).
2. **`INFO` chunk:** Set the 12-byte group tag at `INFO + 12..24` to `PDLPEDAL\x00\x00\x00\x00`.
3. **ELF parameter table (`DATA`):** In the 56-byte TI C6000 ELF parameter record (documented by [Comet Flower Labs](https://github.com/Comet-Flower-Labs/comet-flower-updater/blob/master/FORMAT.md)), set bit `0x40` on the target parameter's flags byte at offset `+0x30` (e.g. `0x16` → `0x56` on `VOL`) and clear `0x40` on other parameters.
4. **In-ELF LCD display name:** Update the 12-byte null-padded effect name immediately preceding `0xFFFFFFFF`.
5. **`PRME` / `PRMJ` metadata:** Flip `"pedal": false` to `"pedal": true ` (trailing space preserves exact chunk length).
6. **CRC32 (`0x08`):** Recompute `zlib.crc32(raw[12:-16], 0) ^ 0xFFFFFFFF`.
7. **G1X FOUR target flags (`0x0C..0x1F`, optional):** Set to `07000000 01000100 00000000 80000000 00000000` (matching stock G1X FOUR `.ZD2` files, notably `0x10 = 0x01` and `0x18 = 0x80`).

## Credits & Disclosure

- **Credits:** [`mungewell/zoom-zt2`](https://github.com/mungewell/zoom-zt2) for Zoom `.ZD2` upload tooling and format research, and [Comet Flower Labs](https://github.com/Comet-Flower-Labs) for documenting the 56-byte ELF parameter table.
- **License:** Licensed under [0BSD (BSD Zero Clause)](LICENSE) — use, copy, modify, or redistribute freely without attribution.
- **AI Disclosure:** Built with **Gemini** for binary inspection and code, human hardware-tested on a Zoom G1X FOUR. Code from this repo is not intended for submission to `zoom-zt2` (see its `ai.md`).
