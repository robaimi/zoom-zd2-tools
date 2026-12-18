# How the Patch Works

Every `.ZD2` embeds a compiled **ELF binary** containing the TI C6000 DSP machine code and relocation tables (internal memory pointers). The patcher leaves the DSP code and memory layout untouched—so sound, CPU usage, and algorithms stay identical—and only updates metadata fields and flag bits:

1. **Header (`0x5F..0x79`):** Set group byte `0x5F = 0x0b` (`PEDAL`), assign a unique ID at `0x60` in group `0x0b` with byte 2 = `0x00`, update the 11-byte null-padded name at `0x64`, and set the 11-byte group label at `0x6F` to `PEDAL` (null-padded).
2. **`INFO` chunk:** Set the 12-byte group tag at `INFO + 12..24` to `PDLPEDAL\x00\x00\x00\x00`.
3. **ELF parameter table (`DATA`):** In the 56-byte TI C6000 ELF parameter record (documented by [Comet Flower Labs](https://github.com/Comet-Flower-Labs/comet-flower-updater/blob/master/FORMAT.md)), set bit `0x40` on the target parameter's flags byte at offset `+0x30` (e.g. `0x16` → `0x56` on `VOL`) and clear `0x40` on other parameters.
4. **In-ELF LCD display name:** Update the 12-byte null-padded effect name immediately preceding `0xFFFFFFFF`.
5. **`PRME` / `PRMJ` metadata:** Flip `"pedal": false` to `"pedal": true ` (trailing space preserves exact chunk length).
6. **CRC32 (`0x08`):** Recompute `zlib.crc32(raw[12:-16], 0) ^ 0xFFFFFFFF`.
7. **G1X FOUR target flags (`0x0C..0x1F`, optional):** Set to `07000000 01000100 00000000 80000000 00000000` (matching stock G1X FOUR `.ZD2` files, notably `0x10 = 0x01` and `0x18 = 0x80`).
