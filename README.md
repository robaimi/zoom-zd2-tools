# Zoom ZD2 Tools

**Turn any Zoom `.ZD2` effect into a PEDAL-category effect so your expression pedal sweeps one of its parameters—no extra patch slot needed.**

Normally, adding a volume pedal or expression control on a G1X FOUR takes one of the five effect slots. This tool converts a non-pedal `.ZD2` effect file (for example, `RACKCOMP.ZD2`) into a `PEDAL`-category effect so the expression pedal directly sweeps one of its parameters (like `VOL`) e.g. giving you a compressor **and** a volume pedal in a single slot. You can also lower the parameter's maximum value to set the toe-down ceiling.  Firmware still limits you to **one PEDAL-category effect per patch** and **one expression-controlled parameter per effect.**  

- **Use it in your browser (no install, nothing uploaded):** https://robaimi.github.io/zoom-zd2-tools/  
- **No Zoom binaries included:** You supply your own `.ZD2` files backed up from hardware you own.

## Tools Included

The CLIs need Python 3.9 or later and nothing else.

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
3. **Effect Loader / Downloader (`loader.html`)** — Connect a Zoom G1X FOUR, FOUR / n-series, or MS-50G+ / MS+ pedal over USB WebMIDI in Chrome, Edge, or Opera to inspect installed effects and sizes, back up and restore `FLST_SEQ.ZT2`, download `.ZD2` (plus `.ZIC`/`.ZIR` on MS+) files, or install and uninstall effects right from your browser.

## Back Up First

- **Effect index:** in `loader.html`, click **Backup FLST_SEQ.ZT2**. Any web install or uninstall also saves the pedal's index to your downloads before the first change in that browser tab. The filename includes the pedal model.
- **Effect files:** the index backup does not contain the effects. Download any `.ZD2` you want to keep before replacing or uninstalling it.

### Restore the Index

In `loader.html`, click **Restore FLST_SEQ.ZT2…** and choose a saved `.ZT2` file. This works even if the index on the pedal is missing or damaged.

- The file is checked before connecting. A damaged file is rejected.
- Nothing is written until you confirm. The prompt lists effects added to and removed from the index, and `.ZD2` files on the pedal that the backup does not list as installed. If the current index cannot be read, it says so.
- A backup that lists effects missing from the pedal is refused, and the missing effects are named. Restore writes the index only. It does not put effect files or patches back.
- Exception: if the pedal's index is missing or damaged, restore offers to leave the missing effects out, and names them. The backup's filename must name the connected model. Reinstall those effects afterward if you want them back.
- A backup whose filename names a different model is refused. Backups saved as plain `FLST_SEQ.ZT2` do not name a model, so the prompt warns you. Restore them only to the pedal they came from.

If categories on the pedal show only *"Missing effect / Not found"* and *"Bypass"*, two effects share an ID. Uninstall the `.ZD2` you just added and power-cycle the pedal.

## Installing the `.ZD2`

Use **Install to Pedal**, `loader.html`, [`zoom-zt2`](https://github.com/mungewell/zoom-zt2) or Zoom Effect Manager. Connect one Zoom device at a time. Changes apply when the pedal leaves USB PC mode; power-cycle if a new effect doesn't appear.

- **Installing over USB:** the web apps check Effect IDs against the pedal's live index and renumber on a clash. They ask before replacing a file already on the pedal.
- **Saving a file to install later:** Pedalize picks an ID in `0x0b001000`-`0x0b007fff`. Cross-Load keeps the original ID when the target accepts it, otherwise it picks one in `0x<grp>001000`-`0x<grp>007fff`. To check for clashes, give it the destination's `FLST_SEQ.ZT2` (the **Effect ID** section in the web apps, `--flst` in the CLIs).

## Hardware Verification Status

- **Verified on hardware (Zoom G1X FOUR):**
  - `RACKCOMP.ZD2` patched to `PDL RComp` (`0x0b0001f0`) with the expression pedal bound to `VOL` (parameter **slot 4 of 4**, range `0–100`). `VOL` sweeps cleanly while `THRSH`, `Ratio`, and `ATTCK` remain editable.
  - `LOWPASSF.ZD2` patched to `PDL LPF` (`0x0b0001c0`) with the expression pedal bound to `FREQ` (parameter **slot 1 of 4**, non-volume) and separately to `BAL` (parameter **slot 4 of 4**, including lowering `--max 30` to cap both the toe-down sweep and knob ceiling at `30`). Both sweep cleanly in audio (the LCD knob value does not animate during pedal movement).
  - Installing over USB from the web app.
- **Verified on hardware (Zoom MS-50G+, FW 1.40):**
  - Reading `FLST_SEQ.ZT2` + flash sizes, downloading `.ZD2` + companion `.ZIC` / `.ZIR` files, and cross-loading non-resonance A1X FOUR effects (`BAGGSEQ.ZD2` with `0x0C = 0x90` and procedurally generated 2,600-byte `BAGGSEQ.ZIC` icon) directly over WebMIDI. A1X `MDL_*` acoustic resonance models are flagged with a warning on MS+ targets.
  - Uninstalling an effect and reinstalling it with its `.ZIC` from the web app.
- **Confirmed G1X FOUR firmware limits & gotchas:**
  - **PEDAL category (`0x0b`) is required:** flagging a parameter in another category (tested in `0x02` `FILTER`) does not route the expression pedal.
  - **One PEDAL-category effect per patch:** the firmware enforces one `0x0b` effect per patch and silently drops a second one even if forced into a `.zptc`.
  - **One parameter per effect:** if multiple parameters have bit `0x40` set, the firmware only sweeps the first flagged parameter.
  - **Effect IDs must be unique:** colliding with an existing ID in `FLST_SEQ.ZT2` breaks the pedal's effect index until the duplicate is uninstalled.
- **Not yet tested on hardware:** G1 FOUR, B1 FOUR, B1X FOUR, A1 FOUR, A1X FOUR, G3n, G3Xn, G5n, B3n, MS-60B+, MS-70CDR+. If you test another effect or pedal, please open an Issue with what worked (or didn't).

[FORMAT.md](FORMAT.md) lists the bytes the patcher changes.

## Tests

```sh
node --test tests/*.test.js
python3 -m unittest discover -s tests
```

The tests use synthetic `.ZD2` files and a simulated pedal. They need no Zoom binaries, and they do not replace a hardware check.

## Credits & Disclosure

- **Credits:** [`mungewell/zoom-zt2`](https://github.com/mungewell/zoom-zt2) for Zoom `.ZD2` upload tooling and format research, and [Comet Flower Labs](https://github.com/Comet-Flower-Labs) for documenting the 56-byte ELF parameter table.
- **License:** Licensed under [0BSD (BSD Zero Clause)](LICENSE) — use, copy, modify, or redistribute freely without attribution.
- **AI Disclosure:** Built with **Gemini** (binary inspection and code) and **Claude** (code review, fixes and tests), human hardware-tested on a Zoom G1X FOUR and MS-50G+. Code from this repo is not intended for submission to `zoom-zt2` (see its `ai.md`).
