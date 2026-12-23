# Zoom ZD2 Tools

Scripts, notes and browser pages for patching Zoom `.ZD2` effect files. Tested on a G1X FOUR and an MS-50G+.

I got a used G1X FOUR as a compact rig for lap steel and found that the volume pedal takes one of the five effect slots. I also wanted A1X FOUR acoustic effects on it for a fake dobro sound. These tools came out of that:

- **Pedalize:** assign the expression pedal to one parameter of a non-pedal effect, and optionally lower its maximum. I use it to control `VOL` on `RACKCOMP`, so the compressor is also my volume pedal.
- **Cross-Load:** run an effect from one Zoom pedal on another, such as an A1X FOUR effect on a G1X FOUR.
- **Loader / Downloader:** back up, install and uninstall effects over USB.

The firmware still allows only **one PEDAL-category effect per patch** and **one expression-controlled parameter per effect**.

**Web version:** https://robaimi.github.io/zoom-zd2-tools/ (runs locally, nothing is uploaded). No Zoom binaries are included. Use `.ZD2` files from hardware you own.

## Please Copy This

If you maintain a Zoom tool, take anything useful here. I'd rather see it in an app people already use than have them juggle another standalone one. You don't need to ask or credit me ([0BSD](LICENSE)).

[FORMAT.md](FORMAT.md) explains the changes without any code, including what was tested on a pedal and what other people worked out first. The expression pedal part may be new. Loading effects across pedals isn't: `zoom-zt2` did it years ago.

The code is AI-written, so check a project's policy before contributing any of it there. `zoom-zt2`, for one, [doesn't accept AI-generated code](https://github.com/mungewell/zoom-zt2/blob/master/ai.md).

## Tools Included

The CLIs need Python 3.9 or later and nothing else.

1. **Pedalize Effect (`pedalize.html`) & CLI (`pedalize_zd2.py`)** — Convert a `.ZD2` effect to the `PEDAL` category so the expression pedal sweeps one of its parameters (with optional toe-down ceiling). Download the patched file or install it directly to your pedal over USB.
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
3. **Effect Loader / Downloader (`loader.html`)** — Connect a Zoom G1X FOUR, FOUR / n-series, or MS-50G+ / MS+ pedal over USB WebMIDI in Chrome, Edge, or Opera to inspect installed effects and sizes, back up and restore `FLST_SEQ.ZT2`, download `.ZD2` (plus `.ZIC`/`.ZIR` on MS+) files, or install and uninstall effects.

## Back Up First

- **Effect index:** in `loader.html`, click **Backup FLST_SEQ.ZT2**. Any web install or uninstall also saves the pedal's index to your downloads before the first change in that browser tab. The filename includes the pedal model.
- **Effect files:** the index backup does not contain the effects. Download any `.ZD2` you want to keep before replacing or uninstalling it.

### Restore the Index

In `loader.html`, click **Restore FLST_SEQ.ZT2…** and choose a saved `.ZT2` file. This works even if the index on the pedal is missing or damaged.

- The file is checked before connecting. A damaged file is rejected.
- Nothing is written until you confirm. The prompt lists effects added to and removed from the index, and `.ZD2` files on the pedal that the backup does not list as installed. If the current index cannot be read, it says so.
- A backup that lists effects missing from the pedal is refused, and the missing effects are named. Entries that the pedal's current index already lists without a file are kept. Restore writes the index only. It does not put effect files or patches back.
- Exception: if the pedal's index is missing or damaged, restore offers to leave the missing effects out, and names them. The backup's filename must name the connected model. Reinstall those effects afterward if you want them back.
- A backup whose filename names a different model is refused. Backups saved as plain `FLST_SEQ.ZT2` do not name a model, so the prompt warns you. Restore them only to the pedal they came from.

If categories on the pedal show only *"Missing effect / Not found"* and *"Bypass"*, two effects share an ID. Uninstall the `.ZD2` you just added and power-cycle the pedal.

## Installing the `.ZD2`

Use **Install to Pedal**, `loader.html`, [`zoom-zt2`](https://github.com/mungewell/zoom-zt2) or Zoom Effect Manager. Connect one Zoom device at a time. Changes apply when the pedal leaves USB PC mode; power-cycle if a new effect doesn't appear.

- **Installing over USB:** the web apps check Effect IDs against the pedal's live index and renumber on a clash. They ask before replacing a file already on the pedal.
- **File checks:** a `.ZD2` is refused before it is installed, pedalized or cross-loaded if its header length isn't 120, its data blocks don't end where they should, or its checksum is wrong. The error says which. Correctly built DIY effects pass.
- **Known Zoom files:** ten stock files shipped with a checksum that doesn't match. They are recognized by name, size and contents, and installed unchanged. If another unmodified Zoom file is refused, please open an issue.
- **DIY effects:** no check can tell whether an effect's code will crash. If a saved patch contains one that does, the pedal may not start. Turn autosave off and try new effects in an unsaved patch. [Stomphacks' safety notes](https://github.com/thammer/stomphacks/blob/main/SAFETY.md) explain the risks.
- **Saving a file to install later:** Pedalize picks an ID in `0x0b001000`-`0x0b007fff`. Cross-Load keeps the original ID when the target accepts it, otherwise it picks one in `0x<grp>001000`-`0x<grp>007fff`. Cross-loading an effect again can give it a different ID than an older version did. Patches saved with the old copy then show it as missing, so keep the old file if you use it in patches. To check for clashes, give it the destination's `FLST_SEQ.ZT2` (the **Effect ID** section in the web apps, `--flst` in the CLIs).

## Hardware Verification Status

- **Verified on hardware (Zoom G1X FOUR):**
  - `RACKCOMP.ZD2` patched to `PDL RComp` (`0x0b0001f0`) with the expression pedal bound to `VOL` (parameter **slot 4 of 4**, range `0–100`). `VOL` sweeps cleanly while `THRSH`, `Ratio`, and `ATTCK` remain editable.
  - `LOWPASSF.ZD2` patched to `PDL LPF` (`0x0b0001c0`) with the expression pedal bound to `FREQ` (parameter **slot 1 of 4**, non-volume) and separately to `BAL` (parameter **slot 4 of 4**, including lowering `--max 30` to cap both the toe-down sweep and knob ceiling at `30`). Both sweep cleanly in audio (the LCD knob value does not animate during pedal movement).
  - A1X FOUR `MDL_RESO` (acoustic resonance), cross-loaded into a different category.
  - A1X FOUR `PARAEQ2`, `BAGGSEQ` and `ADVNR`, installed unmodified (FW 2.00). All work and survive a power cycle.
  - A1X FOUR `MDL_J45` and `MDL_314`, installed unmodified in `AG MODEL` (FW 2.00). They change the sound subtly, because they mix their body FIR in at a low level ([details](FORMAT.md#other-things-that-differ-between-pedals)).
  - A1X FOUR `BAGGSEQ`, `MDL_J45` and `Z_TRON`, cross-loaded with their original IDs (`0x02400030`, `0x144000a0`, `0x02800020`). All are listed, work, save in a patch and survive a power cycle. `MDL_J45` stays in `AG MODEL`.
  - A1X FOUR `MDL_D28`, `MDL_RESO` and `MDL_UPBS`, cross-loaded: recorded sweeps show that each model's body FIR runs at the level its file sets.
  - Refusing a file: `TS_BOOST.ZD2` is refused before any data is sent, and the loader says so.
  - Installing over USB from the web app.
  - Downloading `.ZD2` files from the web app.
  - Restoring `FLST_SEQ.ZT2` from the web app: the pedal's own backup, removing and re-adding an effect, and leaving out an uninstalled effect when the index can't be read.
  - Uninstalling `CHRM_WAH`, a known Zoom file whose checksum doesn't match, and reinstalling it unchanged (FW 2.00). It works, saves in a patch and survives power cycles.
- **Verified on hardware (Zoom MS-50G+, FW 1.40):**
  - Reading `FLST_SEQ.ZT2` + flash sizes, downloading `.ZD2` + companion `.ZIC` / `.ZIR` files, and cross-loading non-resonance A1X FOUR effects (`BAGGSEQ.ZD2` with `0x0C = 0x90` and procedurally generated 2,600-byte `BAGGSEQ.ZIC` icon) directly over WebMIDI. A1X `MDL_*` acoustic models get a note on MS+ targets.
  - A1X FOUR `MDL_J45` and `MDL_RESO`, cross-loaded: they install and change the sound, as on the G1X FOUR. Recorded sweeps show that each one's body FIR runs here too, at about the level its file sets. `MDL_J45` was installed again with its generated `.ZIC` after the refused-upload check was added.
  - Uninstalling an effect and reinstalling it with its `.ZIC` from the web app, repeated with `EXCITER` after the file checks were added.
  - Restoring `FLST_SEQ.ZT2` from the web app: the pedal's own backup, removing and re-adding an effect, and leaving out an uninstalled effect when the index can't be read.
- **Confirmed G1X FOUR firmware limits & gotchas:**
  - **PEDAL category (`0x0b`) is required:** flagging a parameter in another category (tested in `0x02` `FILTER`) does not route the expression pedal.
  - **One PEDAL-category effect per patch:** the firmware enforces one `0x0b` effect per patch and silently drops a second one even if forced into a `.zptc`.
  - **One parameter per effect:** if multiple parameters have bit `0x40` set, the firmware only sweeps the first flagged parameter.
  - **Effect IDs must be unique:** colliding with an existing ID in `FLST_SEQ.ZT2` breaks the pedal's effect index until the duplicate is uninstalled.
- **Restore limits:** the unreadable index was simulated in the browser on both pedals. Restoring over an index that is really damaged has not been tested.
- **Not yet tested on hardware:** G1 FOUR, B1 FOUR, B1X FOUR, A1 FOUR, A1X FOUR, G3n, G3Xn, G5n, B3n, MS-60B+, MS-70CDR+. If you test another effect or pedal, please open an Issue with what worked (or didn't).

## Tests

```sh
node --test tests/*.test.js
python3 -m unittest discover -s tests
```

The tests use synthetic `.ZD2` files and a simulated pedal. They need no Zoom binaries, and they do not replace a hardware check.

## Credits & Disclosure

- **Credits:** [`mungewell/zoom-zt2`](https://github.com/mungewell/zoom-zt2) for Zoom `.ZD2` upload tooling and format research, [Comet Flower Labs](https://github.com/Comet-Flower-Labs) for documenting the 56-byte ELF parameter table, and [Stomphacks](https://github.com/thammer/stomphacks) for MS+ format documentation.
- **License:** Licensed under [0BSD (BSD Zero Clause)](LICENSE) — no attribution needed.
- **AI Disclosure:** Built with **Gemini** (binary inspection and code) and **Claude** (code review, fixes and tests), tested on a Zoom G1X FOUR and MS-50G+. I ran or approved the pedal tests and did the listening. AI tools ran the recorded sweeps.
