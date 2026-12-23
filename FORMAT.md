# Format and firmware notes

Notes on `.ZD2` effects, with no code. Hopefully useful to real people. Offsets are from the start of the file unless noted.

How I know each thing:

- **Tested:** done on a real pedal. The pedals are a G1X FOUR and an MS-50G+ (firmware 1.40).
- **Stock files:** a pattern seen in Zoom's own files, not tested separately on a pedal.

Gemini did most of the file inspection, and Claude helped check files and helped me draft this page. I ran or approved the pedal tests and did the listening. AI tools ran the recorded sweeps.

## Existing work

A ton of work exists for Zoom pedal hacking, and I want to properly credit where I can. Please open an issue if you notice anything I missed.

| Result | Already exists? |
| --- | --- |
| Putting the expression pedal on a non-pedal effect | Didn't find |
| Lowering a parameter's maximum to limit the pedal's range | Didn't find |
| Bit `0x40` in a parameter's flags marks the expression pedal parameter | Didn't find |
| `0x10`, `0x12` and `0x14` look like guitar, acoustic and bass flags | [Stomphacks](https://github.com/thammer/stomphacks/blob/main/docs/zd2-format.md) documents the fields, lists their purpose as unknown |
| Loading A1X FOUR effects on a G1X FOUR | Yes, [`zoom-zt2`](https://github.com/mungewell/zoom-zt2/issues/21) did this in 2020, including the `MDL_` models |
| Loading FOUR effects on MS+ pedals by changing the target to `0x90` | Yes, in [`zoom-zt2` issue 71](https://github.com/mungewell/zoom-zt2/issues/71) |
| `0x58` sets the number of knob screens | [Stomphacks](https://github.com/thammer/stomphacks/blob/main/docs/zd2-format.md) documents the byte, lists its meaning as unknown |
| Writing `.ZIC` icons | Yes, `zoom-zt2` and Stomphacks both do this |
| Finding an effect the pedal stored but won't list, over USB | Didn't find. It uses `zoom-zt2`'s display read: a hidden effect shows a blank name. See [TESTING.md](TESTING.md#name-check) |

## Expression pedal on a non-pedal effect

Tested on the G1X FOUR with `RACKCOMP` (`VOL`) and `LOWPASSF` (`FREQ`, and separately `BAL`).

An effect's `DATA` block holds an ELF file with a table of 56-byte parameter records. Each record starts with the parameter's name. These offsets are from the start of a record:

| Offset | Field |
| --- | --- |
| `+0x0C` | Maximum |
| `+0x10` | Default |
| `+0x14` | Unknown. I keep it at or below the maximum. On `Rate`, `Speed` and `Time` it is usually 28 or 15 below the maximum in stock files. On `TREMOLO` `Rate` it is 100, where the knob changes to note values. Lowering it to 50 didn't change the knob or pedal range (tested) |
| `+0x30` | Flags. Bit `0x40` means the expression pedal controls it |

In stock files, bit `0x40` matches the `"pedal"` setting in Zoom's own parameter text on all 6,197 parameters I could read, across 24 models. No stock effect has it on more than one parameter.

To convert an effect:

1. Set bit `0x40` in the flags of the one parameter you want to control, keeping the other bits, and clear it on the others. On `RACKCOMP`, `VOL` goes from `0x16` to `0x56` (`0x16 | 0x40`).
2. Move the effect to the `PEDAL` category:
   - `0x5F`: `0x0B`
   - `0x6F`: `PEDAL`, padded with `0x00` to 11 bytes
   - 12 bytes after the start of the `INFO` tag: `PDLPEDAL`, padded with `0x00` to 12 bytes
3. Give it an unused effect ID at `0x60` (4 bytes, little-endian) in the form `0x0B00xxxx`.
4. `PRME` and `PRMJ` hold the English and Japanese parameter descriptions as JSON. In both, find the parameter you chose and overwrite `false` with `true` plus one space in its `"pedal"` setting. The space keeps the block the same length.
5. Recompute the checksum (below).

No stock `PEDAL` effect uses an ID from `0x0B001000` to `0x0B007FFF`, so that range is safe from clashes with them.

Steps 1 and 2 are both needed: the flag did nothing on an effect left in `FILTER`. Step 4 isn't needed on the G1X FOUR: `RACKCOMP` `VOL` worked the same with `false` in both. I still set it to match Zoom's files.

To limit the pedal's range, lower the maximum at `+0x0C`, and lower `+0x10` and `+0x14` if they are now above it. Tested with `LOWPASSF` `BAL` capped at 30. Don't raise the maximum: the effect's lookup tables are a fixed size.

### Firmware limits

Tested on the G1X FOUR:

- Only one `PEDAL` effect per patch. A second one is dropped, even if it is written into the patch file.
- Only one pedal parameter per effect. If several have bit `0x40`, only the first one is controlled.
- The knob / slider on the screen doesn't move with the pedal. If you then turn the knob, the value jumps to what's on the screen.
- On `TREMOLO` `Rate`, the pedal covers 0 to 100 but not the note values above that. The knob reaches both.

## Loading effects on another pedal

### Which pedals is an effect marked for?

Zoom's files mark this in the header. Stock files, except where noted:

| Offset | Value | Set in files for |
| --- | --- | --- |
| `0x0C` | bit `0x01` | G3n, G3Xn, G5n, B3n |
| `0x0C` | bit `0x02` | G1, B1 and A1 FOUR, and the X versions, H8, R12, R20 |
| `0x0C` | bit `0x04` | G6, G11 |
| `0x0C` | bit `0x08` | B6 |
| `0x0C` | bit `0x10` | G2 FOUR, G2X FOUR |
| `0x0C` | bit `0x20` | B2 FOUR |
| `0x0C` | bit `0x80` | MS-50G+, MS-60B+, MS-70CDR+ |
| `0x0D` | bit `0x01` | MS-200D+ |
| `0x0D` | bit `0x02` | MS-80IR+ |
| `0x10` | `1` | G1 FOUR, G1X FOUR, G2 FOUR, G2X FOUR, G3n, G3Xn, G5n, G6 |
| `0x12` | `1` | A1 FOUR, A1X FOUR |
| `0x14` | `1` | B1 FOUR, B1X FOUR, B2 FOUR, B3n, B6 |

This is true of every stock file for those pedals. I checked 1,361 different effects from 24 models. An effect can have more than one of these set. `zoom-zt2` already named some of the `0x0C` bits.

`0x10` is also set on every MS-50G+, MS-70CDR+, MS-80IR+ and MS-200D+ effect, and `0x14` on every MS-60B+ effect.

Many MS+ effects have `0x90` at `0x0C`, which is the MS+ bit plus the G2 FOUR bit. On the MS-50G+ I tested `0x90` with bits `0x01` and `0x02` cleared.

The G1X FOUR needs bit `0x02` at `0x0C`. `PARAEQ2` from the A1X FOUR works unmodified with `0x02`, but with `0x01` the pedal stores it and doesn't list it. It doesn't need `0x10` or `0x18`: `PARAEQ2`, `BAGGSEQ` and `ADVNR` have 0 at `0x10`, `ADVNR` has 0 at `0x18`, and all three work (tested, [issue #4](https://github.com/robaimi/zoom-zd2-tools/issues/4)).

### Knob screens

`0x58` is the number of knob screens, with 4 knobs each.

- **Stock files:** I checked 332 different FOUR and n-series effects. It is 2 on every one with more than 4 knobs and 1 on the rest.
- **G1X FOUR (tested):** an 8-knob effect shows only its first 4 knobs with 1 there, and all 8 with 2. With 3 it shows 12 knobs, as 4 pages of 3. With 4 the pedal says `PROCESS OVERFLOW`. Extra screens don't use up effect slots.
- **MS-50G+ (tested):** the byte doesn't limit the knobs. A 12-knob effect with 1 there shows all 12.
- **`1U` in the filename** doesn't change the number of screens (tested on the G1X FOUR). `zoom-zt2` [explains the naming](https://github.com/mungewell/zoom-zt2#readme).

### Other things that differ between pedals

- **Category:** the A1X FOUR `MDL_` effects use the `AG MODEL` category (`0x14`). On the G1X FOUR they install unmodified, are listed under `AG MODEL` and change the sound (tested on `MDL_J45` and `MDL_314`). The J-45's change is subtle and sounds like EQ when switched against bypass. Copies moved to another category also work (tested on `MDL_RESO` and `MDL_J45`).
- **Acoustic models on MS+:** cross-loaded `MDL_J45` and `MDL_RESO` install on the MS-50G+ and change the sound, and `MDL_J45` sounds the same as on the G1X FOUR (tested).
- **Body filter:** each `MDL_` effect has a 1,024-tap FIR table (`g_firCoe_*`) plus tables of ordinary (IIR) filter coefficients. An earlier version of this page said the FIR has no effect on these pedals. That was wrong: it runs on both.
  - **G1X FOUR:** recorded sweeps through `MDL_D28`, `MDL_RESO` and `MDL_UPBS` each contain that model's own FIR, and not the others', at the level its file sets (tested).
  - **MS-50G+:** recorded sweeps through `MDL_J45` and `MDL_RESO`, stock and with the direct path turned off, contain that model's own FIR and not the other's, at about the level its file sets (tested).
  - **Why it's easy to miss:** the output is `0.2 x a x FIR + b x the direct path`, with `a` and `b` stored in each file. From the files, 27 of the 28 models mix the FIR below the direct path between 500 and 4,000 Hz. The J-45 is the quietest, about 10 dB below. I had replaced the J-45's FIR with a single impulse, heard no difference, and took that to mean it wasn't running.
  - **Not tested:** how these effects compare with an A1X FOUR.
- **Effect ID:** the second pair of digits doesn't have to be zero. `0x02400030` works on the G1X FOUR and the MS-50G+ (tested). A few stock G1X FOUR effects use `80` or `ff` there. `a0` works too: A1X FOUR `ADVNR` (`0x01a01000`) is listed and works on the G1X FOUR (tested). So does `80`: cross-loaded A1X FOUR `Z_TRON` (`0x02800020`) is listed, works and survives a power cycle (tested).
- **Icon:** MS+ pedals need a `.ZIC` file with the same name as the effect.
- **Delay and reverb memory:** FOUR versions of long delays have `3S` in the filename. [The larger pedals' versions may not run.](https://github.com/mungewell/zoom-zt2/issues/39)
- **Filename:** the G1X FOUR refuses to create a file named `TS_BOOST.ZD2` (from the G3n). The same bytes install as `TSBOOST2.ZD2`, and work once bit `0x02` is added (tested). I don't know why the name is refused.

## Effect IDs

Give every effect its own ID. What happens when two share one depends on the pedal:

- **G1X FOUR:** the effect list breaks. Categories show only "Missing effect / Not found" and "Bypass". Removing the newer effect and power-cycling fixes it (tested).
- **MS-50G+:** the list still works, but one effect is hidden. With `LMT1176` and `GLAMCOMP` both on `0x01000060`, the pedal showed `LMT1176` twice and no `GLAMCOMP` (seen with one pair).

## Checksum

`0x08` holds a CRC32 of everything from `0x0C` up to the last 16 bytes of the file, with the bits inverted (XOR `0xFFFFFFFF`), little-endian. Already documented by `zoom-zt2`.

Ten stock files have a checksum that doesn't match. Nine are among the 1,361 files above. The tenth is an older `OUT_VP`, and the newer one is correct.

| File | What Zoom changed without updating the checksum |
| --- | --- |
| `CHRM_WAH` | Version 1.40 to 1.50, target bit |
| `OPTCOMP` | Version 1.30 to 1.50, target bit |
| `BG_GRID`, `FDMA2X12`, `MK1_1X12`, `MS4X12GB`, `OUT_VP` | Version 1.20 to 1.30, target bit |
| `DUO_PHA`, `STBGEQ1U` | Version 1.00 to 1.10, target bit |
| `BASS_BB` (MS-60B+) | The name inside the effect code, `Bass BB` to `BBB Pre` |

The target bit is at `0x0C`: `0x04` for G6/G11 or `0x80` for MS+. In each case the checksum matches again if you undo the change.

**Tested:** the G1X FOUR (firmware 2.00) accepts `CHRM_WAH` with its wrong checksum. The pedal's own copy had it, and after uninstalling and reinstalling the same file it worked, saved in a patch and survived power cycles. I haven't tested other files or a deliberately wrong checksum.

### Telling if a file is cut short

From `0x80`, the file is a series of blocks: a 4-byte tag, a 4-byte little-endian length, then the data. In all 1,361 stock files the last block ends exactly 16 bytes before the end of the file. The length at `0x04` covers only the header and is 120 in all of them, so it doesn't help.

## Sources

- [`mungewell/zoom-zt2`](https://github.com/mungewell/zoom-zt2): file format, checksum and USB transfer
- [Stomphacks](https://github.com/thammer/stomphacks): MS+ format and effect internals
- [Comet Flower Labs](https://github.com/Comet-Flower-Labs/comet-flower-updater/blob/master/FORMAT.md): G1X FOUR format and the parameter table
