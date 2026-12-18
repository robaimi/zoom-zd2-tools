# Zoom ZD2 Tools

**Turn any Zoom `.ZD2` effect into a PEDAL-category effect so your expression pedal sweeps one of its parameters—no extra patch slot needed.**

Normally, adding a volume pedal or expression control on a G1X FOUR takes one of the five effect slots. This tool converts a non-pedal `.ZD2` effect file (for example, `RACKCOMP.ZD2`) into a **PEDAL-category** effect so the expression pedal directly sweeps one of its parameters (like `VOL`) e.g. giving you a compressor **and** a volume pedal in a single slot. You can also lower the parameter's maximum value to set the toe-down ceiling.  Firmware still limits you to **one PEDAL-category effect per patch** and **one expression-controlled parameter per effect.**  

- **Try it in your browser (no install, nothing uploaded):** open `index.html` via GitHub Pages (link in the repo About box) or locally in any browser.
- **No Zoom binaries included:** You supply your own `.ZD2` files backed up from hardware you own.

## Tools Included

1. **Expression-Pedal Browser Patcher (`index.html`)** — Drag in a `.ZD2` file, pick the parameter to bind to the expression pedal, edit the display name/ID if desired, and download the patched `.ZD2`. Runs 100% locally in JavaScript.
2. **Expression-Pedal Python CLI (`pedalize_zd2.py`)** — Standalone, stdlib-only (zero dependencies). Run with just a `.ZD2` file for interactive prompts (shows parameters and ranges), or pass flags for non-interactive use:
   ```sh
   python3 pedalize_zd2.py RACKCOMP.ZD2
   python3 pedalize_zd2.py RACKCOMP.ZD2 --list
   python3 pedalize_zd2.py RACKCOMP.ZD2 -p VOL -n "PDL RComp" --id 0x0b0001f0 -o PDL_RCMP.ZD2
   python3 pedalize_zd2.py RACKCOMP.ZD2 -p VOL --max 70 -n "PDL RComp" --id 0x0b0001f0 -o PDL_RCMP.ZD2
   ```
3. **Cross-Loader Browser Tool (`port.html`) & CLI (`port_zd2.py`)** — Adapt a `.ZD2` effect from one Zoom pedal (e.g. A1X FOUR, B3n, G3Xn, G5n) to run on another (e.g. G1X FOUR) by OR-ing the target pedal's header flags (`0x0C..0x1F`), remapping unsupported categories (such as A1X `AG MODEL` `0x14` → `FILTER`), avoiding Effect ID collisions, and recomputing the CRC32. Displays a **Built for:** compatibility readout from `0x0C..0x1F`, notes when a file is already compatible with the selected target, and warns on incompatible DSP generations (MS+, B2 FOUR, G6/G11/B6) or `PEDAL`-group effects targeted at non-pedal FOUR models. Shares `localStorage` ID history with `index.html`.
   ```sh
   python3 port_zd2.py AG_PUSL.ZD2
   python3 port_zd2.py AG_PUSL.ZD2 --target g1xfour --group FILTER --flst FLST_SEQ.ZT2 -o AG_PUSL.ZD2
   ```
4. **Browser WebMIDI Effect Loader / Downloader (`loader.html`) & Shared Transport (`zoom_midi.js`)** — Connect a Zoom G1X FOUR (or compatible FOUR / n-series pedal) directly from Chrome, Edge, or Opera over USB WebMIDI to inspect installed effects with sortable file sizes (hiding uninstalled `FLST_SEQ.ZT2` catalog placeholders by default behind a toggle), back up `FLST_SEQ.ZT2`, download `.ZD2` files, hand off an effect to **Pedalize Effect**, queue multiple `.ZD2` files for confirmed batch install (skipping `.ZD2.json`/`.ZD2.BMP` sidecars), or uninstall effects. `index.html` and `port.html` also include direct **Install to Pedal** buttons powered by `zoom_midi.js`, verifying the connected pedal model via MIDI Universal Device Inquiry (`F0 7E 7F 06 01 F7`), checking flash headroom, auto-renumbering live ID collisions, and verifying readback CRC. All web pages automatically follow your OS dark/light theme.

## Installing the Patched `.ZD2`

Install the patched `.ZD2` onto your pedal using the direct **Install to Pedal** button, the built-in **Effect Loader / Downloader (`loader.html`)**, [`zoom-zt2`](https://github.com/mungewell/zoom-zt2), or Zoom Effect Manager, then **power-cycle the pedal** so it indexes the new effect. Always back up your pedal first.

- **Effect IDs:** When using **Install to Pedal**, the tool reads your pedal's live `FLST_SEQ.ZT2` and auto-renumbers on collision. For offline downloads, both tools auto-pick a deterministic ID from a safe custom range (`0x<grp>001000`–`0x<grp>007fff`), and you can expand the **Effect ID (for saving offline)** section to drag-and-drop a destination `FLST_SEQ.ZT2` file (or pass `--flst FLST_SEQ.ZT2` to the CLIs).
- **If an Effect ID ever collides:** Selecting a category on the pedal will show only *"Missing effect / Not found"* and *"Bypass"*. Your pedal isn't harmed — simply uninstall the `.ZD2` you just added (`zoomzt2.py -U <FILE.ZD2>` or via Zoom Effect Manager) and power-cycle the pedal to restore all effects.

## Hardware Verification Status

- **Verified on hardware (Zoom G1X FOUR):**
  - `RACKCOMP.ZD2` patched to `PDL RComp` (`0x0b0001f0`) with the expression pedal bound to `VOL` (parameter **slot 4 of 4**, range `0–100`). `VOL` sweeps cleanly while `THRSH`, `Ratio`, and `ATTCK` remain editable.
  - `LOWPASSF.ZD2` patched to `PDL LPF` (`0x0b0001c0`) with the expression pedal bound to `FREQ` (parameter **slot 1 of 4**, non-volume) and separately to `BAL` (parameter **slot 4 of 4**, including lowering `--max 30` to cap both the toe-down sweep and knob ceiling at `30`). Both sweep cleanly in audio (the LCD knob value does not animate during pedal movement).
- **Confirmed G1X FOUR firmware limits & gotchas:**
  - **PEDAL category (`0x0b`) is required:** flagging a parameter in another category (tested in `0x02` `FILTER`) does not route the expression pedal.
  - **One PEDAL-category effect per patch:** the firmware enforces one `0x0b` effect per patch and silently drops a second one even if forced into a `.zptc`.
  - **One parameter per effect:** if multiple parameters have bit `0x40` set, the firmware only sweeps the first flagged parameter.
  - **Effect IDs must be unique:** colliding with an existing ID in `FLST_SEQ.ZT2` breaks the pedal's effect index until the duplicate is uninstalled.
- **Not yet tested on hardware:** other X-series pedals (B1X FOUR, A1X FOUR, G3Xn, G5n). If you test another effect or pedal, please open an Issue with what worked (or didn't).

## How the Patch Works (No ELF Code or Relocation Changes)

1. **Header (`0x5F..0x79`):** Set group byte `0x5F = 0x0b` (`PEDAL`), assign a unique ID at `0x60` in group `0x0b` with byte 2 = `0x00`, update the 11-byte null-padded name at `0x64`, and set the 11-byte group label at `0x6F` to `PEDAL` (null-padded).
2. **`INFO` chunk:** Set the 12-byte group tag at `INFO + 12..24` to `PDLPEDAL\x00\x00\x00\x00`.
3. **ELF parameter table (`DATA`):** In the 56-byte TI C6000 ELF parameter record (documented by [Comet Flower Labs](https://github.com/Comet-Flower-Labs/comet-flower-updater/blob/master/FORMAT.md)), set bit `0x40` on the target parameter's flags byte at offset `+0x30` (e.g. `0x16` → `0x56` on `VOL`) and clear `0x40` on other parameters.
4. **In-ELF LCD display name:** Update the 12-byte null-padded effect name immediately preceding `0xFFFFFFFF`.
5. **`PRME` / `PRMJ` metadata:** Flip `"pedal": false` to `"pedal": true ` (trailing space preserves exact chunk length).
6. **CRC32 (`0x08`):** Recompute `zlib.crc32(raw[12:-16], 0) ^ 0xFFFFFFFF`.
7. **G1X FOUR target flags (`0x0C..0x1F`, optional):** Set to `07000000 01000100 00000000 80000000 00000000` (matching stock G1X FOUR `.ZD2` files, notably `0x10 = 0x01` and `0x18 = 0x80`).

## Credits & Disclosure

- **Credits:** [`mungewell/zoom-zt2`](https://github.com/mungewell/zoom-zt2) for Zoom `.ZD2` upload tooling and format research, and [Comet Flower Labs](https://github.com/Comet-Flower-Labs) for documenting the 56-byte ELF parameter table.
- **License:** Released into the public domain under [The Unlicense](LICENSE).
- **AI Disclosure:** Built with **Gemini** for binary inspection and code, human hardware-tested on a Zoom G1X FOUR. Code from this repo is not intended for submission to `zoom-zt2` (see its `ai.md`).
