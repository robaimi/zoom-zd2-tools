# AGENTS.md

Technical context and invariants for AI coding assistants working on `zoom-zd2-tools`.

## Repository Overview

- `pedalize.html` / `pedalize_zd2.py` — Expression-pedal patcher (browser + stdlib-only Python CLI), with direct WebMIDI **Install to Pedal** via `zoom_midi.js` and a collapsible `Effect ID (for saving offline)` disclosure supporting explicit drag-and-drop `FLST_SEQ.ZT2` checks.
- `port.html` / `port_zd2.py` — Cross-loader for porting `.ZD2` effects between compatible Zoom pedals including MS-50G+ / MS-60B+ / MS-70CDR+ (browser + stdlib-only Python CLI), with `Built for:` compatibility readout from `0x0C..0x1F`, MS+ `.ZIC` icon generation (`2,600 B` `ZBMP`), incompatible DSP and A1X `MDL_*` warnings, collapsible offline `Effect ID` / `FLST_SEQ.ZT2` check (recognizing same-filename replacements), and direct WebMIDI **Install to Pedal**.
- `zoom_midi.js` — Shared zero-dependency browser WebMIDI transport, MIDI Universal Device Inquiry model table (`F0 7E 7F 06 01 F7` -> `52 6E 00 <model> 00 <fw>`, including MS+ `0x23`/`0x26`/`0x27`), procedural `generateZic()` (`72×97` + `102×128` monochrome `ZBMP`), `FLST_SEQ.ZT2` parser/builder, `fileList()` size reader, and pre-flight verified `installEffectsToPedal()` batch installer with `.ZIC`/`.ZIR` support.
- `loader.html` — Browser WebMIDI **Effect Loader / Downloader** (Chrome/Edge/Opera) for FOUR, n-series, and MS+ pedals: inspect installed effects + sortable sizes, manual `FLST_SEQ.ZT2` backup and restore, download (bundling `.ZIC`/`.ZIR` on MS+), **Pedalize →** handoff (hidden on MS+), uninstall (removing `.ZIC`/`.ZIR` on MS+), and confirmed multi-file `.ZD2` + `.ZIC`/`.ZIR` install queue.
- `index.html` — Script-free redirect to `pedalize.html` (`<meta http-equiv="refresh">` plus a plain link), kept so existing links work and to become a landing page later.
- **Theming:** All web pages respect OS dark/light mode via `@media (prefers-color-scheme: light)` CSS variables.
- Must remain 100% client-side with no external scripts/CDNs and no bundled Zoom binaries.
- **Parity invariant:** Each browser page (`pedalize.html`, `port.html`) and its companion Python CLI (`pedalize_zd2.py`, `port_zd2.py`) must produce **byte-identical** `.ZD2` output and identical auto-generated Effect IDs for identical inputs; `zoom_midi.js`'s `pack7`/`unpack7`, 5-byte CRC32, and `FLST_SEQ.ZT2` builder must stay byte-identical to `zoom-zt2/zoomzt2.py`.

## Hardware-Verified Zoom G1X FOUR `.ZD2` Rules

All rules below were verified on a physical Zoom G1X FOUR (2026-12):

- **`PEDAL` category (`0x0b`) is required:** Setting bit `0x40` on a parameter in another group (tested in `0x02` `FILTER`) does not route the expression pedal. Patched effects must set header `0x5F = 0x0b`, group label `0x6F..0x79 = "PEDAL\0..."`, and `INFO+12..24 = "PDLPEDAL\0\0\0\0"`.
- **One `PEDAL` effect per patch:** Firmware enforces a hard limit of one `0x0b` effect per patch and silently drops a second one even if forced into a `.zptc`.
- **One expression parameter per effect:** In the 56-byte TI C6000 ELF parameter table, firmware binds only the **first** parameter with bit `0x40` set at offset `+0x30`. Both slot 1 (e.g. `FREQ`, `0x00 -> 0x40`) and slot 4 (e.g. `VOL`/`BAL`, `0x16 -> 0x56`) sweep smoothly in audio (the LCD knob does not animate during pedal movement).
- **Lowering `max` (`+0x0C`):** Lowering `+0x0C` (`max`) and clamping `+0x10` (`default`) and `+0x14` safely caps both the knob ceiling and toe-down expression sweep (verified on `LOWPASSF.ZD2` `BAL` capped at `30`). **Never raise `max` above `native_max`** — DSP lookup and display-string tables are fixed-size.
- **No curve/min/invert metadata fields:** All stock G1X FOUR `0x0b` effects use flags `0x50` with `+0x20/+0x28/+0x2C/+0x34 = 0`; `PDL_VOL`'s Min/Max/Curve are implemented in C6000 DSP code.
- **Header target flags (`0x0C..0x1F`):** G1X FOUR needs `0x0C` bit `0x02`. `PARAEQ2` with `0x0C = 0x01` is stored and indexed but not listed, and shows as missing in a saved patch. `0x10 = 0x01` is not required: unmodified A1X FOUR `PARAEQ2` and `BAGGSEQ` (`0x0C = 0x02`, `0x10 = 0`, `0x12 = 1`, `0x18 = 0x80`) work. `0x18 = 0` also works (unmodified A1X FOUR `ADVNR`). G3n `TS_BOOST` (as `TSBOOST2.ZD2`) is hidden with `0x0C = 0x05` and listed with `0x07`. The tools still write the stock pattern `07000000 01000100 00000000 80000000 00000000`. Keep optional (`--keep-flags` / unchecked in UI) for other pedals (B1X FOUR, A1X FOUR, G3Xn, G5n).
- **`PRME`/`PRMJ` `"pedal"` text:** Not needed for pedal routing. `RACKCOMP` `VOL` sweeps normally with `false` in both. Keep writing `true` to match stock files.
- **Tempo-synced values:** On `TREMOLO` `Rate` (`+0x0C` = 110, `+0x14` = 100), the pedal sweeps 0-100 and never reaches the note values. Lowering only `+0x14` to 50 changes neither the pedal nor the knob range. What sets the limit is unknown.
- **`TS_BOOST.ZD2` filename (G3n):** The pedal refuses the create-file step for this name, whatever the flags. The reply carries error -1. `fileUpload()` stops there and the index is left alone. The same bytes install as `TSBOOST2.ZD2`. Cause unknown. With `0x0C = 0x07` it takes 2 slots, all knobs work, and its icon is wider than the slot.
- **`AG MODEL` (`0x14`):** Unmodified A1X FOUR `MDL_*` effects install, are listed under `AG MODEL`, and change the sound (`MDL_J45`, `0x144000a0`, with no FILTER copy installed). Cross-Load's `g1xfour` target keeps that category. Copies moved to FILTER also work. The change is subtle and sounds like EQ, possibly with compression, against bypass (`MDL_J45`). The file has a `SUB_FourBandComp` symbol; whether it runs is untested. Don't call it boomy or a body resonance: earlier notes did, after leading questions.
- **`MDL_*` body FIR (G1X FOUR and MS-50G+):** Each model has a 1,024-tap `g_firCoe_*` table, referenced by the code, plus biquad tables (`g_MDL_<model>_Coe`, `Fx_AgModel_Coe_<shape>`). Replacing `g_firCoe_J45` with one impulse at tap 0 (about 21 ms off the stock peak at tap 1005) sounds identical to stock on both pedals; at tap 1005 it also sounds identical on MS-50G+ (not tried on G1X FOUR). Don't describe these effects as running the body FIR or the full A1X model. Not compared with an A1X FOUR.
- **MS-50G+ / MS+ rules (hardware-verified on MS-50G+ FW 1.40):** Same TI C6000 ELF DSP (`e_machine = 0x8C`), same `F0 52 00 6E` SysEx protocol, and same 8,502-byte `FLST_SEQ.ZT2`. Cross-loading non-resonance A1X/A1 FOUR effects clears FOUR/n bits (`0x03`) at `0x0C`, sets `0x90`, and pairs `<STEM>.ZD2` with a 2,600-byte `ZBMP` `<STEM>.ZIC` (`72×97` + `102×128`, 8-px vertical stripes, bit 0 = top, 1 = lit). Non-zero ID byte 2 (e.g. `0x02400030`) works on MS-50G+. Neither MS-50G+ nor G1X FOUR requires a power-cycle after uploading (exiting PC mode re-indexes `FLST_SEQ.ZT2`). Cross-loaded A1X `MDL_J45` and `MDL_RESO` install and change the sound on MS-50G+, the same as on G1X FOUR, and on both pedals their body FIR has no audible effect. Cross-Load's MS+ warning says this.
- **Checksum (`0x08`):** Inverted CRC32 over `raw[12:-16]`: `crc32(out[12:-16]) ^ 0xFFFFFFFF`. Ten stock files don't match (`KNOWN_ZOOM_FILES`). G1X FOUR FW 2.00 accepted `CHRM_WAH` with its wrong checksum: uploaded, saved in a patch, power-cycled. Other files and pedals are untested.
- **Blocks:** Tagged blocks run from `0x80` and end exactly 16 bytes before the end of the file in all 1,361 distinct stock files. The length field at `0x04` covers only the header (120 in all of them), so it can't detect a cut-short file.

## Effect IDs & Collision Avoidance

- **Collision symptom & recovery:** Duplicate Effect IDs in `FLST_SEQ.ZT2` break the pedal's effect index (categories show only *"Missing effect / Not found"* and *"Bypass"*). Uninstalling the duplicate `.ZD2` and power-cycling restores all effects.
- **Shared IDs in a real index:** An MS-50G+ backup (2026-12) marks both `LMT1176.ZD2` and `GLAMCOMP.ZD2` installed with ID `0x01000060`. The effect list did not break as on the G1X FOUR: the pedal showed `LMT1176`, listed first in the index, twice and `GLAMCOMP` not at all. `validateFlst()` must accept shared IDs; restore warns about them only when the pedal's current index does not already have them.
- **Installed without a file:** The same MS-50G+ index marks `BPM_MDL.ZD2` (`0x07000ff0`) installed, but neither `fileList()` nor `fileCheck()` finds it. The reason is unknown. Do not treat a missing file alone as damage, and do not drop this entry.
- **Auto-ID algorithm:** `suggest_effect_id` / `suggestEffectId` hashes `f"{orig_id:08x}:{norm_name(param)}"` with CRC32 into `0x<group>001000`–`0x<group>007fff` (28,672 slots; byte 2 = `0x00`; below `0x8000`), linearly probing past any IDs in optional `FLST_SEQ.ZT2` or browser `localStorage` (`zoom_zd2_used_ids_v1`).
- **Effect ID byte 2:** `0x40` and `0xa0` are listed normally on G1X FOUR (unmodified `BAGGSEQ`, `0x02400030`, and `ADVNR`, `0x01a01000`), and so is `0x80` (cross-loaded `Z_TRON`, `0x02800020`). `TARGETS` holds the accepted values (`idByte2` / `id_byte2`): for `g1xfour` also `0xff`, which is only known from the stock `OUT_VP`. `0x08`, `0x09` and `0x89` (G6, G11, B6, n-series) are untested and get a new ID. `g1four` is untested and accepts only `0x00`. Auto-picked IDs always use `0x00`, and Pedalize accepts only `0x00`.
- **Why hashing instead of bit-packing:** Across 1,300 stock `.ZD2` files from 8 Zoom devices (`A1FOUR`, `A1XFOUR`, `B3n`, `G1FOUR`, `G1XFOUR`, `G3Xn`, `G3n`, `G5n`), zero stock `0x0b` IDs fall in `0x0b001000`–`0x0b007fff`. However, 69 stock effects share `(group, lo16)` across different byte-2 planes (`0x00`, `0x40`, `0x80`, `0xa0`, `0xff`) and `lo16` reaches `0xfff0`, so bit-packing `(group, lo16, param)` into 15 bits collides.
- **Hardware status of auto-ID range:** End-to-end browser download (`pedalize.html`) -> `PDL_LOWP.ZD2` with an auto-generated `0x0b00xxxx` ID has been verified on a physical G1X FOUR.
- **Shared `localStorage` key & FLST isolation:** `pedalize.html` and `port.html` share `zoom_zd2_used_ids_v1` for downloaded ID history, but **must not** silently auto-load `sessionStorage`'s `zoom_zd2_flst_cache_v1` from `loader.html` (in cross-load workflows, the last pedal read in `loader.html` is often the source pedal, not the destination pedal).

## Known `.ZD2` Corpus Edge Cases (Do Not Regress)

1. **Trailing commas in stock `PRME` JSON** (e.g. `AG_PUSL`, `DRYPLATE`, `FISH_EQ`): strip `,\s*([}\]])` before JSON parsing.
2. **`PRME` vs. ELF parameter order/casing mismatches** (e.g. `DUOPHA1U`, `DUALDIGD`, `KICKFLNG`): normalize names (`strip whitespace + lowercase`) and map `PRME`/`PRMJ` indices separately from ELF table slot indices.
3. **Re-patching existing `PEDAL`/`WAH` files (`true` -> `false`):** Replacing 4-byte `true` with 5-byte `false` grows `PRME`/`PRMJ`; always resize the chunk and update its 4-byte little-endian length header.

## Pedal Write Rules

- Never write a `FLST_SEQ.ZT2` built from cached data. Read it with `readLiveFlst()` (rejects incomplete reads) in the same session as the write. The one exception is `restoreFlstToPedal()`, which writes a user-chosen backup unchanged: it must pass `validateFlst()`, every effect it marks installed must be in `fileList()` (or already be listed that way in the live index, or be in `NO_FILE_EFFECTS`), and the user must confirm. Only when the live index is unreadable and the backup's filename names the connected model may it leave missing effects out (`flstOmit()`), and the prompt must name them. It must keep working when `readLiveFlst()` fails.
- Write the index only with `writeFlstVerified()` (reads back, retries once).
- `.ZD2` names sent to a pedal must pass `assertPedalFileName()`; the index filename field is 12 bytes.
- A filename may appear in only one category of the index.
- `connectPedal()` must refuse to run with more than one Zoom MIDI device connected; there is no pedal picker.
- Before the first write, call `backupFlstOnce()`, and ask before replacing a file already on the pedal.
- `checkZd2()` (`check_zd2()` in the CLIs) must pass every `.ZD2` before it is installed, patched or ported. It refuses a file if `0x04` isn't 120, the blocks don't end 16 bytes before the end, or the checksum is wrong, and the error says which. Do not soften these to warnings: Stomphacks reports two pedals that never booted again after uploads of a file with a wrong `0x04` hung (cause not proven).
- The one exception is `"known"`: a wrong checksum on a file whose name, size and whole-file CRC32 are in `KNOWN_ZOOM_FILES`. It installs unchanged. A correct checksum is accepted under any name.
- Never correct a checksum silently. Renumbering a known file asks first. Pedalizing or cross-loading one says that the new file gets a valid checksum.
- Escape anything from a file or pedal with `escapeHtml()` before putting it in `innerHTML`.
- Ask for confirmation through `confirmFn`, always with `await` (it may return a promise). `loader.html` answers it from an in-page `<dialog id="confirmDlg">` (`askConfirm()`), never the native `confirm()`, so the prompt can be read and answered on the page. A test checks both.
- When `zoom_midi.js` changes, bump the `?v=` on its script tag in all three pages so cached copies don't mix with new pages.
- `TARGETS` lives in `zoom_midi.js` and `port_zd2.py`; a test checks they match. Default filenames (`suggestFileName` / `suggest_filename`) must also match. `KNOWN_ZOOM_FILES` lives in `zoom_midi.js` and both CLIs; a test checks they match.

- `fileUpload()` must stop at the first refused reply: a reply to the create, data or `0x05` step of `52 00 6E 60 03` plus five 7-bit bytes (lowest first) is a signed 32-bit code, and a negative one is a refusal (`replyStatus()`). Seen on G1X FOUR FW 2.00, and all but -1 on create also on MS-50G+ FW 1.40: 0 for OK, -6 for looking up or deleting a missing file, -1 for refusing to create `TS_BOOST.ZD2`, -8 at the end of a download. `60 04` replies carry data, so don't read a code from them. Don't check the delete step, which answers with an error when there is no old copy.
- `installWarning()` decides when the loader asks about compatibility. On the G1X FOUR only a missing bit `0x02` at `0x0C` counts. Don't add `0x10`, the second ID byte or `AG MODEL`.

## Testing & Repo Hygiene

- **Hardware tests:** follow `TESTING.md`. Install, uninstall and restore only with the loader's buttons, never from a script. The name check's `64 03` changes the pedal's current patch, and every install reloads the saved patch, so test with autosave off in an empty, unsaved patch.
- Run `node --test tests/*.test.js` and `python3 -m unittest discover -s tests`. `tests/port_page.js` runs the script in `port.html`, so `tests/port.test.js` can compare it with `port_zd2.py`. `tests/pedal_sim.js` models only the SysEx subset `zoom_midi.js` uses; passing is not hardware verification.
- Verify `pedalize.html` JS syntax and 0-byte parity against `pedalize_zd2.py` using Node or macOS JavaScriptCore (`/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc`).
- Never commit copyrighted Zoom binaries (`.ZD2`, `.ZT2`), backups, or `__pycache__/`.
- Licensed under 0BSD (BSD Zero Clause). Code from this repo is not intended for submission to `mungewell/zoom-zt2` (respect its `ai.md`).
