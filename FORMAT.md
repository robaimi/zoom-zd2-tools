# Format and firmware notes

Notes on `.ZD2` effects, with no code. Hopefully useful to real people. Offsets are from the start of the file unless noted.

How I know each thing:

- **Tested:** done on a real pedal. The pedals are a G1X FOUR and an MS-50G+ (firmware 1.40).
- **Stock files:** a pattern seen in Zoom's own files, not tested separately on a pedal.

Gemini did most of the file inspection, and Claude helped check files and helped me draft this page. I did the pedal tests by hand.

## Existing work

A ton of work exists for Zoom pedal hacking, and I want to properly credit where I can. Please open an issue if you notice anything I missed.

| Result | Already exists? |
| --- | --- |
| Putting the expression pedal on a non-pedal effect | Didn't find |
| Lowering a parameter's maximum to limit the pedal's range | Didn't find |
| `0x10`, `0x12` and `0x14` look like guitar, acoustic and bass flags | [Stomphacks](https://github.com/thammer/stomphacks/blob/main/docs/zd2-format.md) documents the fields, lists their purpose as unknown |
| Loading A1X FOUR effects on a G1X FOUR | Yes, [`zoom-zt2`](https://github.com/mungewell/zoom-zt2/issues/21) did this in 2020, including the `MDL_` models |
| Loading FOUR effects on MS+ pedals by changing the target to `0x90` | Yes, in [`zoom-zt2` issue 71](https://github.com/mungewell/zoom-zt2/issues/71) |
| Writing `.ZIC` icons | Yes, `zoom-zt2` and Stomphacks both do this |

## Expression pedal on a non-pedal effect

Tested on the G1X FOUR with `RACKCOMP` (`VOL`) and `LOWPASSF` (`FREQ`, and separately `BAL`).

An effect's `DATA` block holds an ELF file with a table of 56-byte parameter records. Each record starts with the parameter's name. These offsets are from the start of a record:

| Offset | Field |
| --- | --- |
| `+0x0C` | Maximum |
| `+0x10` | Default |
| `+0x14` | Unknown. I keep it at or below the maximum |
| `+0x30` | Flags. Bit `0x40` means the expression pedal controls it |

To convert an effect:

1. Set bit `0x40` in the flags of the one parameter you want to control, keeping the other bits, and clear it on the others. On `RACKCOMP`, `VOL` goes from `0x16` to `0x56` (`0x16 | 0x40`).
2. Move the effect to the `PEDAL` category:
   - `0x5F`: `0x0B`
   - `0x6F`: `PEDAL`, padded with `0x00` to 11 bytes
   - 12 bytes after the start of the `INFO` tag: `PDLPEDAL`, padded with `0x00` to 12 bytes
3. Give it an unused effect ID at `0x60` (4 bytes, little-endian) in the form `0x0B00xxxx`.
4. `PRME` and `PRMJ` hold the English and Japanese parameter descriptions as JSON. In both, find the parameter you chose and overwrite `false` with `true` plus one space in its `"pedal"` setting. The space keeps the block the same length.
5. Recompute the checksum (below).

Steps 1 and 2 are both needed: the flag did nothing on an effect left in `FILTER`. I haven't tested whether step 4 is needed.

To limit the pedal's range, lower the maximum at `+0x0C`, and lower `+0x10` and `+0x14` if they are now above it. Tested with `LOWPASSF` `BAL` capped at 30. Don't raise the maximum: the effect's lookup tables are a fixed size.

### Firmware limits

Tested on the G1X FOUR:

- Only one `PEDAL` effect per patch. A second one is dropped, even if it is written into the patch file.
- Only one pedal parameter per effect. If several have bit `0x40`, only the first one is controlled.
- The knob / slider on the screen doesn't move with the pedal. If you then turn the knob, the value jumps to what's on the screen.

## Loading effects on another pedal

### Which pedals is an effect marked for?

Zoom's files mark this in the header. Stock files, except where noted:

| Offset | Value | Set in files for |
| --- | --- | --- |
| `0x0C` | bit `0x01` | G3n, G3Xn, G5n, B3n |
| `0x0C` | bit `0x02` | G1, B1 and A1 FOUR, and the X versions |
| `0x0C` | `0x90` | MS-50G+, MS-60B+, MS-70CDR+. Tested on the MS-50G+ with bits `0x01` and `0x02` cleared |
| `0x10` | `1` | G1 FOUR, G1X FOUR, G3n, G3Xn, G5n |
| `0x12` | `1` | A1 FOUR, A1X FOUR |
| `0x14` | `1` | B1 FOUR, B1X FOUR, B3n |

An effect can have more than one of these set. I checked the stock files for the G1, G1X, A1 and A1X FOUR, G3n, G3Xn, G5n and B3n, plus about 40% of those for the B1 and B1X FOUR, and found no exceptions. The MS+ row comes from other sources and my MS-50G+ test. I don't know whether the G1X FOUR needs these flags ([issue #4](https://github.com/robaimi/zoom-zd2-tools/issues/4)).

### Other things that differ between pedals

- **Category:** the G1X FOUR has no `AG MODEL` category (`0x14`), which the A1X FOUR `MDL_` effects use. The guitar body models and the resonator (`MDL_RESO`) work on it after moving to another category (tested).
- **Resonance models:** the same `MDL_` effects haven't worked on MS+ (tested on the MS-50G+).
- **Effect ID:** for the G1X FOUR I keep the second pair of digits at zero, as in `0x0200xxxx`. The MS-50G+ accepted `0x02400030` (tested).
- **Icon:** MS+ pedals need a `.ZIC` file with the same name as the effect.
- **Delay and reverb memory:** FOUR versions of long delays have `3S` in the filename. [The larger pedals' versions may not run.](https://github.com/mungewell/zoom-zt2/issues/39)

## Effect IDs

Give every effect its own ID. What happens when two share one depends on the pedal:

- **G1X FOUR:** the effect list breaks. Categories show only "Missing effect / Not found" and "Bypass". Removing the newer effect and power-cycling fixes it (tested).
- **MS-50G+:** the list still works, but one effect is hidden. With `LMT1176` and `GLAMCOMP` both on `0x01000060`, the pedal showed `LMT1176` twice and no `GLAMCOMP` (seen with one pair).

## Checksum

`0x08` holds a CRC32 of everything from `0x0C` up to the last 16 bytes of the file, with the bits inverted (XOR `0xFFFFFFFF`), little-endian. Already documented by `zoom-zt2`.

## Sources

- [`mungewell/zoom-zt2`](https://github.com/mungewell/zoom-zt2): file format, checksum and USB transfer
- [Stomphacks](https://github.com/thammer/stomphacks): MS+ format and effect internals
- [Comet Flower Labs](https://github.com/Comet-Flower-Labs/comet-flower-updater/blob/master/FORMAT.md): G1X FOUR format and the parameter table
