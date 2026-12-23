# Testing on a pedal

How to test an effect on a real pedal without losing patches or effects. Written for people, with notes for an AI agent at the end.

## Before you start

- Use the [loader](https://robaimi.github.io/zoom-zd2-tools/loader.html) in Chrome, Edge or Opera, with only one Zoom pedal connected.
- Turn autosave off on the pedal, and test in an empty patch that you don't save. If an effect crashes, a saved patch that uses it can stop the pedal from starting.
- Download a backup of `FLST_SEQ.ZT2`. The loader also saves one before its first change in a tab.
- Keep a copy of every effect you might uninstall. The index backup doesn't contain the effects.

## Making a test file

- Change one thing per file, so a result points to one cause.
- Give it a new filename and an Effect ID that isn't on the pedal. Two installed effects with the same ID break the effect list.
- Keep the checksum valid, or the loader refuses the file.
- Run `check_zd2` (in either CLI) before installing.

## Running a test

1. Install it with the loader's **Install** button. Read every prompt before confirming.
2. Check the effect is listed: find it on the pedal, or use the name check below.
3. Listen, with the settings written down. Compare against an unmodified file at the same settings.
4. For results you want to keep, also test saving the patch and power-cycling.
5. If you record, record the bypass first, right after installing, and again at the end. If the two differ in level, a volume or EQ knob probably got bumped. Write down the pedal's own volume and EQ settings too.
6. Uninstall what you don't need. Flash is small: about 27 KB per acoustic model.

Installing reloads the pedal's saved patch, so unsaved edits are lost.

## Name check

This finds an effect that the pedal stored but won't list, without scrolling through the pedal.

1. Turn editor mode on: `F0 52 00 6E 50 F7`. In PC mode, which the loader uses for file transfers, the display read returns no text.
2. Load the effect into a slot of the empty patch: `F0 52 00 6E 64 03 00 <slot> 01 <id> F7`, where `<id>` is the 32-bit Effect ID split into five 7-bit bytes, lowest first.
3. Read the display: `F0 52 00 6E 64 02 <first screen> <last screen> 00 F7`. On the G1X FOUR, ask for screens 0 to 5. It doesn't answer 0 to 9.
4. The reply (`64 01`) holds the display text: the effect's name, then its parameter names and values. `zoom-zt2`'s `decode_screens.py` decodes the full records.
5. Clear the slot by loading Effect ID `0`, then turn editor mode off: `F0 52 00 6E 51 F7`.

A listed effect returns its name. A hidden one, such as a G1X FOUR effect without bit `0x02` at `0x0C`, returns a blank name. An empty slot reads `Bypass`.

Step 2 changes the current patch, so only do this with autosave off. The command format comes from [`zoom-zt2`](https://github.com/mungewell/zoom-zt2) (`readme.md` and `decode_screens.py`).

## Known traps

- The G1X FOUR refuses to create a file named `TS_BOOST.ZD2`. The loader stops there and says the pedal refused the file. Rename it.
- A display name doesn't identify an effect. Two installed effects can both show `J-45`. The pedal goes by Effect ID.
- Some differences are too small to hear reliably. `MDL_314` is one. Test with an effect whose change is obvious.
- Hearing no difference doesn't prove that something isn't running. In #4 the J-45's body FIR was judged dead by ear, but it was only quiet. Check its level in the file first, or record a sweep through the pedal and compare.

## Notes for an AI agent

- The only way to the pedal is the browser page's WebMIDI connection. With Claude in Chrome, run JavaScript in the open `loader.html` tab: `const c = await ZoomMidi.connectPedal()`, then open `c.input` and `c.output`, listen for `midimessage`, and send with `c.output.send()`. Don't use `c.withSession()` for the name check, because it puts the pedal in PC mode. Close both ports when done, before using the loader's buttons again. The cloud workspace has no MIDI access.
- Install, uninstall and restore only with the loader's buttons, so its safety checks run. Never write `FLST_SEQ.ZT2` or an effect from a script. Scripts are for reads and the name check.
- Answer a loader prompt only for a step the person approved, and only if its text is what you told them to expect.
- You can't hear the pedal. Ask the person for every audio result, one step at a time, and don't guess.
