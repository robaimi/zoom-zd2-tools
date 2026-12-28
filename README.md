# Zoom ZD2 Tools

Scripts, notes and browser pages for patching Zoom `.ZD2` effect files. Tested on a G1X FOUR and an MS-50G+.

I got a used G1X FOUR as a compact rig for lap steel and found that the volume pedal takes one of the five effect slots. I also wanted A1X FOUR acoustic effects on it for a fake dobro sound. These tools came out of that:

- **Pedalize:** assign the expression pedal to one parameter of a non-pedal effect, and optionally lower its maximum. I use it to control `VOL` on `RACKCOMP`, so the compressor is also my volume pedal.
- **Cross-Load:** run an effect from one Zoom pedal on another, such as an A1X FOUR effect on a G1X FOUR.
- **Blendify:** make a copy of an A1X FOUR acoustic model (`MDL_*`) with a Blend knob in place of Gain, from the direct sound to the body only.
- **Loader / Downloader:** back up, install and uninstall effects over USB.

The firmware still allows only **one PEDAL-category effect per patch** and **one expression-controlled parameter per effect**.

**Web version:** https://robaimi.github.io/zoom-zd2-tools/ (runs locally, nothing is uploaded). No Zoom binaries are included. Use `.ZD2` files from hardware you own.

## Please Copy This

If you maintain a Zoom tool, take anything useful here. I'd rather see it in an app people already use than have them juggle another standalone one. You don't need to ask or credit me ([0BSD](LICENSE)).

[FORMAT.md](FORMAT.md) explains the changes without any code, including what was tested on a pedal and what other people worked out first. The expression pedal part may be new. Loading effects across pedals isn't: `zoom-zt2` did it years ago.

The code is AI-written, so check a project's policy before contributing any of it there. `zoom-zt2`, for one, [doesn't accept AI-generated code](https://github.com/mungewell/zoom-zt2/blob/master/ai.md).

## Tools

The command-line versions need Python 3.9 or later and nothing else. The browser versions can save the new file or install it over USB.

### Pedalize (`pedalize.html`, `pedalize_zd2.py`)

Moves an effect to the `PEDAL` category and puts one parameter on the expression pedal.

```sh
python3 pedalize_zd2.py RACKCOMP.ZD2
python3 pedalize_zd2.py RACKCOMP.ZD2 --list
python3 pedalize_zd2.py RACKCOMP.ZD2 -p VOL --max 70 -n "PDL RComp" --id 0x0b0001f0 -o PDL_RCMP.ZD2
```

### Cross-Load (`port.html`, `port_zd2.py`)

Sets the target pedal's flags, moves the effect if that pedal doesn't have its category, and picks a new Effect ID if needed. For MS+ pedals it also makes the `.ZIC` icon.

```sh
python3 port_zd2.py AG_PUSL.ZD2
python3 port_zd2.py BAGGSEQ.ZD2 --target ms50gp
python3 port_zd2.py AG_PUSL.ZD2 --target g1xfour --group FILTER --flst FLST_SEQ.ZT2 -o AG_PUS_G.ZD2
```

The command-line version never overwrites the source file. If the default output name would, it writes to a subfolder named after the target (`g1xfour/AG_PUSL.ZD2`).

### Blendify (`blendify.html`, `blendify_zd2.py`)

Zoom's acoustic models mix in most guitar bodies quietly, and have no knob for it. Blendify makes a copy with **Blend** (0-100) where Gain was: 0 is the direct sound, 100 is the body only, and the volume stays close to bypass. It starts at the setting closest to Zoom's mix. All 28 models work.

```sh
python3 blendify_zd2.py MDL_D28.ZD2
python3 blendify_zd2.py MDL_RESO.ZD2 --target ms50gp
```

It always makes a new effect with its own name, filename and ID. Patches save knob positions by number, so swapping the knob in the original would turn a saved Gain of 24 into Blend 24. Each copy takes about 27 KB.

This writes a small piece of new code into the effect, which the other tools don't do. It refuses any file whose code isn't exactly Zoom's. `blendify_zd2.py` needs `port_zd2.py` next to it. [How it works](FORMAT.md#blend-knob-on-the-acoustic-models).

### Loader / Downloader (`loader.html`)

Lists the effects on the pedal and their sizes, installs, downloads and uninstalls them, and backs up and restores the effect index (`FLST_SEQ.ZT2`). Needs Chrome, Edge or Opera.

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
- **Saving a file to install later:** Pedalize picks an ID in `0x0b001000`-`0x0b007fff`. Cross-Load keeps the original ID if the target accepts it, otherwise it picks one in `0x<grp>001000`-`0x<grp>007fff`. To check for clashes, give it the destination's `FLST_SEQ.ZT2` (**Effect ID** in the web apps, `--flst` on the command line).
- **Cross-loading an effect again:** a newer version of the tool can give it a different ID. Patches saved with the old copy then show it as missing, so keep the old file if you use it in patches.

## Tested on Hardware

[FORMAT.md](FORMAT.md) has the details, including the [expression pedal limits](FORMAT.md#firmware-limits).

**G1X FOUR** (FW 2.00 where noted)

- **Pedalize:** `RACKCOMP` `VOL`, and `LOWPASSF` `FREQ` and `BAL`, including `BAL` with its maximum lowered to 30. All sweep smoothly. The other `RACKCOMP` knobs still work.
- **Unmodified A1X FOUR effects (FW 2.00):** `PARAEQ2`, `BAGGSEQ` and `ADVNR` work and survive a power cycle. `MDL_J45` and `MDL_314` work in `AG MODEL`, but the change is subtle ([why](FORMAT.md#other-things-that-differ-between-pedals)).
- **Cross-loaded A1X FOUR effects:** `BAGGSEQ`, `MDL_J45` and `Z_TRON` with their original IDs work, save in a patch and survive a power cycle. `MDL_RESO` works in another category.
- **Acoustic models:** recorded sweeps through `MDL_D28`, `MDL_RESO` and `MDL_UPBS` show each body FIR running at the level its file sets.
- **Blendify:** all 28 models recorded at Blend 0, the default and 100. The volume stays within 0.1 dB of bypass, except `MDL_J160` at 100 (-2.2 dB). Not tested: saving in a patch, power cycling, and installing from the page.
- **Loader:** installing, downloading, and uninstalling and reinstalling `CHRM_WAH`, a known Zoom file with a wrong checksum (FW 2.00). The pedal refuses the filename `TS_BOOST.ZD2`, and the loader stops and says so.

**MS-50G+ (FW 1.40)**

- **Cross-loaded A1X FOUR effects:** `BAGGSEQ`, `MDL_J45` and `MDL_RESO` with generated icons.
- **Acoustic models:** recorded sweeps through `MDL_J45` and `MDL_RESO` show each body FIR running at about the level its file sets.
- **Blendify:** an earlier build with the same code and slightly different levels, all 28 models.
- **Loader:** reading the index and sizes, downloading `.ZD2`, `.ZIC` and `.ZIR` files, and uninstalling and reinstalling an effect with its icon.

**Restoring the index, both pedals:** the pedal's own backup, removing and re-adding an effect, and leaving out an uninstalled effect when the index can't be read. The unreadable index was simulated in the browser. A really damaged one hasn't been tested.

**Not tested:** G1 FOUR, B1 FOUR, B1X FOUR, A1 FOUR, A1X FOUR, G3n, G3Xn, G5n, B3n, MS-60B+, MS-70CDR+. If you try another effect or pedal, please open an issue with what worked and what didn't.

## Tests

```sh
node --test tests/*.test.js
python3 -m unittest discover -s tests
```

The tests use synthetic `.ZD2` files and a simulated pedal. They need no Zoom binaries, and they do not replace a hardware check.

## Credits

- [`mungewell/zoom-zt2`](https://github.com/mungewell/zoom-zt2): format research and USB transfer
- [Comet Flower Labs](https://github.com/Comet-Flower-Labs): the 56-byte parameter table
- [Stomphacks](https://github.com/thammer/stomphacks): MS+ format

**How it was made:** Gemini inspected the files and wrote code. Claude reviewed and fixed code and wrote tests. I ran or approved the pedal tests and did the listening. AI tools ran the recorded sweeps.

**License:** [0BSD](LICENSE), no attribution needed.
