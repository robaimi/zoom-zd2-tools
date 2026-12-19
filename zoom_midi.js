// Shared Zoom FOUR / n-series / MS+ WebMIDI transport, Device Inquiry, FLST_SEQ.ZT2, .ZIC, and .ZD2 helpers.
// Zero external dependencies. Protocol derived from mungewell/zoom-zt2.
(function (global) {
  "use strict";

  const GROUP_NAMES = {
    0x01: "DYNAMICS", 0x02: "FILTER", 0x03: "DRIVE", 0x04: "AMP",
    0x05: "CABINET", 0x06: "MODULATION", 0x07: "SFX", 0x08: "DELAY",
    0x09: "REVERB", 0x0B: "PEDAL", 0x14: "AG MODEL", 0x1D: "ACOUSTIC",
    0x1E: "RHYTHM", 0x1F: "LOOPER",
  };

  // Model bytes from MIDI Universal Device Inquiry (F0 7E 7F 06 01 F7 -> F0 7E 00 06 02 52 6E 00 <MODEL> 00 <FW4> F7)
  // Cross-referenced with zoom-zt2 (issues #18, #71, decode_zsp.py) and zoom-explorer (issue #2).
  const MODEL_INFO = {
    0x00: { key: "g5n",      label: "G5n",       family: "n" },
    0x02: { key: "g3n",      label: "G3n",       family: "n" },
    0x03: { key: "g3xn",     label: "G3Xn",      family: "n" },
    0x04: { key: "b3n",      label: "B3n",       family: "n" },
    0x0C: { key: "g1four",   label: "G1 FOUR",   family: "four" },
    0x0D: { key: "g1xfour",  label: "G1X FOUR",  family: "four" },
    0x0E: { key: "b1four",   label: "B1 FOUR",   family: "four" },
    0x0F: { key: "b1xfour",  label: "B1X FOUR",  family: "four" },
    0x10: { key: "gce3",     label: "GCE-3",     family: "four" },
    0x15: { key: "a1four",   label: "A1 FOUR",   family: "four" },
    0x16: { key: "a1xfour",  label: "A1X FOUR",  family: "four" },
    0x23: { key: "ms50gp",   label: "MS-50G+",   family: "msplus", requiresZic: true },
    0x26: { key: "ms70cdrp", label: "MS-70CDR+", family: "msplus", requiresZic: true },
    0x27: { key: "ms60bp",   label: "MS-60B+",   family: "msplus", requiresZic: true },
  };

  const TARGET_LABELS = {};
  for (const info of Object.values(MODEL_INFO)) TARGET_LABELS[info.key] = info.label;

  const FLASH_HEADROOM_BYTES = 16384; // 16 KB safety margin for FLST_SEQ.ZT2 & FS overhead
  const FLST_NAME = "FLST_SEQ.ZT2";
  const FLST_MIN_BYTES = 8502;
  const FLST_CACHE_KEY = "zoom_zd2_flst_cache_v1";

  const CRC32_TABLE = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    CRC32_TABLE[i] = c >>> 0;
  }

  function crc32(bytes, start = 0, end = bytes.length) {
    let crc = 0xFFFFFFFF;
    for (let i = start; i < end; i++) {
      crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  const dec = new TextDecoder("utf-8", { fatal: false });
  const enc = new TextEncoder();

  function readU32(bytes, off) {
    return (bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16) | (bytes[off + 3] << 24)) >>> 0;
  }

  function writeU32(bytes, off, val) {
    bytes[off] = val & 0xFF;
    bytes[off + 1] = (val >>> 8) & 0xFF;
    bytes[off + 2] = (val >>> 16) & 0xFF;
    bytes[off + 3] = (val >>> 24) & 0xFF;
  }

  function readCString(bytes, start, maxLen) {
    let end = start;
    const limit = Math.min(bytes.length, start + maxLen);
    while (end < limit && bytes[end] !== 0) end++;
    return dec.decode(bytes.subarray(start, end));
  }

  function writeAscii(bytes, start, maxLen, str) {
    for (let i = 0; i < maxLen; i++) bytes[start + i] = 0;
    for (let i = 0; i < Math.min(maxLen, str.length); i++) {
      bytes[start + i] = str.charCodeAt(i) & 0x7F;
    }
  }

  function formatBytes(n) {
    if (n === undefined || n === null) return "—";
    return n >= 1024 ? (n / 1024).toFixed(1) + " KB" : n + " B";
  }

  function hexId(id) {
    return "0x" + (id >>> 0).toString(16).padStart(8, "0");
  }

  function hexByte(n) {
    return "0x" + n.toString(16).padStart(2, "0");
  }

  // 7-bit SysEx packing/unpacking (exact match to zoomzt2.py)
  function pack7(data) {
    const out = [];
    for (let i = 0; i < data.length; i += 7) {
      const chunkLen = Math.min(7, data.length - i);
      let hibits = 0;
      const body = [];
      for (let k = 0; k < chunkLen; k++) {
        const b = data[i + k];
        hibits += (b & 0x80) >>> (k + 1);
        body.push(b & 0x7F);
      }
      out.push(hibits, ...body);
    }
    return new Uint8Array(out);
  }

  function unpack7(packet, expectedLen) {
    const out = [];
    let loop = -1;
    let hibits = 0;
    for (let i = 0; i < packet.length; i++) {
      const b = packet[i];
      if (loop !== -1) {
        out.push((hibits & (1 << loop)) ? (128 + b) : b);
        loop--;
      } else {
        hibits = b;
        loop = 6;
      }
    }
    const u8 = new Uint8Array(out);
    return (expectedLen !== undefined && u8.length > expectedLen) ? u8.subarray(0, expectedLen) : u8;
  }

  function encodeCrc5(bytes) {
    const crc = (crc32(bytes) ^ 0xFFFFFFFF) >>> 0;
    return [
      crc & 0x7F,
      (crc >>> 7) & 0x7F,
      (crc >>> 14) & 0x7F,
      (crc >>> 21) & 0x7F,
      (crc >>> 28) & 0x0F,
    ];
  }

  function decodeCrc5(packet, offset) {
    return (
      packet[offset] +
      (packet[offset + 1] << 7) +
      (packet[offset + 2] << 14) +
      (packet[offset + 3] << 21) +
      (((packet[offset + 4] & 0x0F) << 28) >>> 0)
    ) >>> 0;
  }

  // Result code in a file-transfer reply: 52 00 6E 60 03, then a signed 32-bit number as five 7-bit bytes,
  // lowest first. 0 is OK. Seen on G1X FOUR: -6 looking up a missing file, -1 refusing to create one.
  // Other replies (60 04) carry data, not a code.
  function replyStatus(p) {
    if (p.length !== 10 || p[0] !== 0x52 || p[2] !== 0x6E || p[3] !== 0x60 || p[4] !== 0x03) return 0;
    return decodeCrc5(p, 5) | 0;
  }

  // FLST_SEQ.ZT2 parser & builder (exact 8502-byte structure matching zoomzt2.py)
  function parseFlstZt2(bytes) {
    if (bytes.length < 78 || readCString(bytes, 0, 4) !== ">>>") {
      throw new Error("Invalid FLST_SEQ.ZT2 header.");
    }
    const headerName = readCString(bytes, 26, 12);
    const groups = [];
    let off = 78;
    while (off + 26 <= bytes.length) {
      const tag = readCString(bytes, off, 4);
      if (tag !== ">>>") break;
      const grpId = bytes[off + 4];
      off += 26;
      const effects = [];
      while (off + 26 <= bytes.length) {
        const t2 = readCString(bytes, off, 4);
        if (t2 === "<<<") {
          off += 26;
          break;
        }
        const effect = readCString(bytes, off, 12);
        const version = readCString(bytes, off + 13, 4);
        const installed = bytes[off + 18];
        const id = readU32(bytes, off + 19);
        effects.push({ effect, version, installed, id });
        off += 26;
      }
      groups.push({ group: grpId, effects });
    }
    return { headerName, groups, origLength: Math.max(8502, bytes.length) };
  }

  // Strict check for an index that will be written to a pedal as-is. parseFlstZt2() tolerates
  // damage (it stops at the first bad record), so it cannot decide this. Returns the parsed index.
  // Shared Effect IDs are allowed here: a real MS-50G+ index has them. See flstSharedIds().
  function validateFlst(bytes) {
    const bad = (why) => { throw new Error(`Not a usable FLST_SEQ.ZT2: ${why}.`); };
    const tagAt = (off) => {
      const t = readCString(bytes, off, 4);
      return t === ">>>" || t === "<<<" ? t : "";
    };
    if (bytes.length < FLST_MIN_BYTES) bad(`${bytes.length} B, expected at least ${FLST_MIN_BYTES} B`);
    if (bytes.length % 26) bad(`${bytes.length} B is not a whole number of 26-byte records`);
    if (tagAt(0) !== ">>>" || tagAt(52) !== "<<<") bad("the header is wrong");

    const catName = (g) => GROUP_NAMES[g] || hexByte(g);
    const names = new Set();
    let installedCount = 0;
    let group = null; // open category
    let categories = 0;
    let off = 78;
    for (; off < bytes.length; off += 26) {
      const tag = tagAt(off);
      if (group === null) {
        if (tag !== ">>>") break;
        group = bytes[off + 4];
        categories++;
      } else if (tag === "<<<") {
        if (bytes[off + 4] !== group) bad(`category ${catName(group)} is closed as ${catName(bytes[off + 4])}`);
        group = null;
      } else if (tag === ">>>") {
        bad(`category ${catName(group)} is not closed`);
      } else {
        const name = readCString(bytes, off, 12);
        const id = readU32(bytes, off + 19);
        try { assertPedalFileName(name); } catch { bad(`category ${catName(group)} has an unreadable entry`); }
        if (id >>> 24 !== group) bad(`${name} has ID ${hexId(id)} but is listed in ${catName(group)}`);
        const upper = name.toUpperCase();
        if (names.has(upper)) bad(`${name} is listed twice`);
        names.add(upper);
        if (bytes[off + 18]) installedCount++;
      }
    }
    if (group !== null) bad(`category ${catName(group)} is not closed`);
    if (!categories) bad("it has no categories");
    for (; off < bytes.length; off += 26) {
      if (tagAt(off)) bad("a category has no start");
    }
    if (!installedCount) bad("it lists no installed effects");
    return parseFlstZt2(bytes);
  }

  function buildFlstZt2(parsed) {
    const recs = [];
    const pushRec = (fn) => {
      const r = new Uint8Array(26);
      fn(r);
      recs.push(r);
    };
    pushRec(r => writeAscii(r, 0, 4, ">>>"));
    pushRec(r => { writeAscii(r, 0, 12, parsed.headerName || "FLST_SEQ"); r[18] = 0x01; });
    pushRec(r => writeAscii(r, 0, 4, "<<<"));

    for (const g of parsed.groups) {
      pushRec(r => { writeAscii(r, 0, 4, ">>>"); r[4] = g.group & 0xFF; });
      for (const fx of g.effects) {
        pushRec(r => {
          writeAscii(r, 0, 12, fx.effect);
          writeAscii(r, 13, 4, fx.version);
          r[18] = fx.installed ? 1 : 0;
          writeU32(r, 19, fx.id >>> 0);
        });
      }
      pushRec(r => { writeAscii(r, 0, 4, "<<<"); r[4] = g.group & 0xFF; });
    }

    const totalLen = Math.max(parsed.origLength || 8502, recs.length * 26);
    const out = new Uint8Array(totalLen);
    recs.forEach((r, i) => out.set(r, i * 26));
    return out;
  }

  // Installed effects that share an Effect ID, one line per ID.
  function flstSharedIds(parsed) {
    const byId = new Map();
    for (const e of flstEntries(parsed)) {
      if (e.installed) byId.set(e.id, [...(byId.get(e.id) || []), e.effect]);
    }
    return [...byId].filter(([, names]) => names.length > 1)
      .map(([id, names]) => `${hexId(id)}: ${names.sort().join(", ")}`);
  }

  // Drop entries from a validated index. Every other record keeps its exact bytes; the end is zero-filled.
  function flstOmit(bytes, names) {
    const drop = new Set(names.map(n => n.toUpperCase()));
    const out = new Uint8Array(bytes.length);
    let to = 0;
    for (let off = 0; off < bytes.length; off += 26) {
      if (off >= 78 && drop.has(readCString(bytes, off, 12).toUpperCase())) continue;
      out.set(bytes.subarray(off, off + 26), to);
      to += 26;
    }
    return out;
  }

  function flstEntries(parsed) {
    if (!parsed) return [];
    const rows = [];
    for (const g of parsed.groups) {
      for (const fx of g.effects) rows.push({ ...fx, group: g.group });
    }
    return rows;
  }

  function flstAddEffect(parsed, fileName, version, id) {
    const grpId = (id >>> 24) & 0xFF;
    const clone = {
      headerName: parsed.headerName,
      origLength: parsed.origLength,
      groups: parsed.groups.map(g => ({ group: g.group, effects: g.effects.map(e => ({ ...e })) })),
    };
    // One flash file has one Effect ID, so drop stale entries for this filename in every category.
    for (const g of clone.groups) {
      g.effects = g.effects.filter(e => e.effect.toUpperCase() !== fileName.toUpperCase());
    }
    let found = clone.groups.find(g => g.group === grpId);
    if (!found) {
      found = { group: grpId, effects: [] };
      clone.groups.push(found);
    }
    found.effects.push({ effect: fileName, version, installed: 1, id: id >>> 0 });
    return clone;
  }

  function flstRemoveEffect(parsed, fileName) {
    return {
      headerName: parsed.headerName,
      origLength: parsed.origLength,
      groups: parsed.groups.map(g => ({
        group: g.group,
        effects: g.effects.filter(e => e.effect.toUpperCase() !== fileName.toUpperCase()).map(e => ({ ...e })),
      })),
    };
  }

  // FLST_SEQ.ZT2 stores filenames in a 12-byte field; a longer name is cut off and no longer matches the file on flash.
  function assertPedalFileName(name) {
    if (!/^[\x21-\x7E]{1,8}\.ZD2$/i.test(name) || /[\\/:*?"<>|.]/.test(name.slice(0, -4))) {
      throw new Error(`${name}: pedal filenames must be 8.3 (1-8 characters, no spaces, then .ZD2). Rename the file and try again.`);
    }
  }

  // Stock files that Zoom shipped with a checksum that doesn't match: name -> [size, CRC32 of the whole file].
  // Same list in pedalize_zd2.py and port_zd2.py.
  const KNOWN_ZOOM_FILES = {
    "CHRM_WAH.ZD2": [26525, 0x55aef39c],
    "OPTCOMP.ZD2": [14380, 0xabae4af4],
    "BG_GRID.ZD2": [20196, 0xd0c45628],
    "FDMA2X12.ZD2": [33390, 0x8a60d401],
    "MK1_1X12.ZD2": [34453, 0x07850e45],
    "MS4X12GB.ZD2": [33650, 0x55e1b685],
    "DUO_PHA.ZD2": [21071, 0xf78196d5],
    "STBGEQ1U.ZD2": [19738, 0x3f1ea3d8],
    "BASS_BB.ZD2": [17092, 0x13aebc89],
    "OUT_VP.ZD2": [4944, 0x81fa5f64],
  };

  // Tagged blocks (4-byte tag, 4-byte length, data) run from 0x80 to the 16-byte trailer.
  function zd2BlocksComplete(bytes) {
    const end = bytes.length - 16;
    let off = 0x80;
    while (off + 8 <= end) {
      if (bytes.subarray(off, off + 4).some(c => c < 0x21 || c > 0x7E)) return false;
      off += 8 + readU32(bytes, off + 4);
    }
    return off === end && end > 0x80;
  }

  // Returns "ok", or "known" for a stock file listed above. Throws if the file is damaged or built wrong.
  function checkZd2(bytes, fileName) {
    const header = readU32(bytes, 4);
    if (header !== 120) {
      throw new Error(`${fileName}: the header length at 0x04 is ${header}, not 120. The file is damaged or built wrong.`);
    }
    if (!zd2BlocksComplete(bytes)) {
      throw new Error(`${fileName}: the data blocks don't end 16 bytes before the end of the file. The file is cut short, damaged or built wrong.`);
    }
    const stored = readU32(bytes, 8);
    const expected = (crc32(bytes, 12, bytes.length - 16) ^ 0xFFFFFFFF) >>> 0;
    if (stored === expected) return "ok";
    const key = fileName.toUpperCase();
    const known = Object.hasOwn(KNOWN_ZOOM_FILES, key) && KNOWN_ZOOM_FILES[key];
    if (known && known[0] === bytes.length && known[1] === crc32(bytes)) return "known";
    throw new Error(`${fileName}: the checksum at 0x08 is ${hexId(stored)}, but the contents give ${hexId(expected)}. The file is damaged, or was edited without updating the checksum. If it is an unmodified Zoom file, please open an issue on GitHub.`);
  }

  function parseZd2Meta(bytes, fileName) {
    if (bytes.length < 0x80 || readCString(bytes, 0, 4) !== "ZDLF") {
      throw new Error(`${fileName}: not a valid .ZD2 (ZDLF) file.`);
    }
    const checksum = checkZd2(bytes, fileName);
    const version = readCString(bytes, 0x59, 4) || "1.00";
    const group = bytes[0x5F];
    const id = readU32(bytes, 0x60);
    const displayName = readCString(bytes, 0x64, 11);
    return { fileName, bytes, version, group, id, displayName, checksum };
  }

  function rewriteZd2Id(bytes, newId) {
    const out = new Uint8Array(bytes);
    writeU32(out, 0x60, newId >>> 0);
    const newCrc = (crc32(out, 12, out.length - 16) ^ 0xFFFFFFFF) >>> 0;
    writeU32(out, 8, newCrc);
    return out;
  }

  function pickFreeId(origId, group, usedIdSet) {
    const base = (((group & 0xFF) << 24) | 0x00001000) >>> 0;
    const seed = enc.encode(`${(origId >>> 0).toString(16).padStart(8, "0")}:auto:${group.toString(16).padStart(2, "0")}`);
    let slot = (crc32(seed, 0, seed.length) >>> 0) % 0x7000;
    for (let k = 0; k < 0x7000; k++) {
      const cand = (base + slot) >>> 0;
      if (!usedIdSet.has(cand)) return cand;
      slot = (slot + 1) % 0x7000;
    }
    throw new Error(`No free Effect ID left in category 0x${group.toString(16).padStart(2, "0")}.`);
  }

  function parseIdentityReply(body) {
    // Expected body (without F0/F7): 7E <dev> 06 02 52 6E 00 <model> 00 <fw0..3>
    if (!body || body.length < 9) return null;
    if (body[0] !== 0x7E || body[2] !== 0x06 || body[3] !== 0x02 || body[4] !== 0x52) return null;
    const family = (body[5] << 8) | body[6];
    const modelByte = body[7];
    const fw = body.length >= 13 ? readCString(body, 9, 4) : "";
    const info = (family === 0x6E00 && MODEL_INFO[modelByte]) ? MODEL_INFO[modelByte] : null;
    return {
      family,
      modelByte,
      key: info ? info.key : null,
      label: info ? info.label : `Unknown Zoom (0x${modelByte.toString(16).padStart(2, "0")})`,
      familyType: info ? info.family : "unknown",
      requiresZic: Boolean(info && info.requiresZic),
      unsupported: Boolean(info && info.unsupported),
      fw,
    };
  }

  function companionName(zd2Name, ext) {
    return zd2Name.replace(/\.[^.]+$/, "") + "." + ext.toUpperCase();
  }

  // Minimal 5x7 uppercase/digit/symbol pixel font (5 columns, bit 0 = top row)
  const FONT_5X7 = {
    " ": [0x00,0x00,0x00,0x00,0x00], "-": [0x08,0x08,0x08,0x08,0x08], ".": [0x00,0x60,0x60,0x00,0x00],
    "/": [0x20,0x10,0x08,0x04,0x02], "+": [0x08,0x08,0x3E,0x08,0x08], "_": [0x40,0x40,0x40,0x40,0x40],
    "0": [0x3E,0x51,0x49,0x45,0x3E], "1": [0x00,0x42,0x7F,0x40,0x00], "2": [0x42,0x61,0x51,0x49,0x46],
    "3": [0x21,0x41,0x45,0x4B,0x31], "4": [0x18,0x14,0x12,0x7F,0x10], "5": [0x27,0x45,0x45,0x45,0x39],
    "6": [0x3C,0x4A,0x49,0x49,0x30], "7": [0x01,0x71,0x09,0x05,0x03], "8": [0x36,0x49,0x49,0x49,0x36],
    "9": [0x06,0x49,0x49,0x29,0x1E], "A": [0x7E,0x11,0x11,0x11,0x7E], "B": [0x7F,0x49,0x49,0x49,0x36],
    "C": [0x3E,0x41,0x41,0x41,0x22], "D": [0x7F,0x41,0x41,0x22,0x1C], "E": [0x7F,0x49,0x49,0x49,0x41],
    "F": [0x7F,0x09,0x09,0x09,0x01], "G": [0x3E,0x41,0x49,0x49,0x7A], "H": [0x7F,0x08,0x08,0x08,0x7F],
    "I": [0x00,0x41,0x7F,0x41,0x00], "J": [0x20,0x40,0x41,0x3F,0x01], "K": [0x7F,0x08,0x14,0x22,0x41],
    "L": [0x7F,0x40,0x40,0x40,0x40], "M": [0x7F,0x02,0x0C,0x02,0x7F], "N": [0x7F,0x04,0x08,0x10,0x7F],
    "O": [0x3E,0x41,0x41,0x41,0x3E], "P": [0x7F,0x09,0x09,0x09,0x06], "Q": [0x3E,0x41,0x51,0x21,0x5E],
    "R": [0x7F,0x09,0x19,0x29,0x46], "S": [0x46,0x49,0x49,0x49,0x31], "T": [0x01,0x01,0x7F,0x01,0x01],
    "U": [0x3F,0x40,0x40,0x40,0x3F], "V": [0x1F,0x20,0x40,0x20,0x1F], "W": [0x3F,0x40,0x38,0x40,0x3F],
    "X": [0x63,0x14,0x08,0x14,0x63], "Y": [0x07,0x08,0x70,0x08,0x07], "Z": [0x61,0x51,0x49,0x45,0x43],
  };

  function renderZicIcon(w, h, label) {
    const stripes = ((h - 1) >> 3) + 1;
    const buf = new Uint8Array(w * stripes);
    const setPx = (x, y) => {
      if (x < 0 || x >= w || y < 0 || y >= h) return;
      buf[(y >> 3) * w + x] |= (1 << (y & 7));
    };
    // Rounded 2px stompbox border
    for (let x = 2; x < w - 2; x++) {
      setPx(x, 0); setPx(x, 1); setPx(x, h - 2); setPx(x, h - 1);
    }
    for (let y = 2; y < h - 2; y++) {
      setPx(0, y); setPx(1, y); setPx(w - 2, y); setPx(w - 1, y);
    }
    setPx(1, 1); setPx(2, 2); setPx(w - 2, 1); setPx(w - 3, 2);
    setPx(1, h - 2); setPx(2, h - 3); setPx(w - 2, h - 2); setPx(w - 3, h - 3);
    // Decorative top knob row & footswitch
    const ky = Math.round(h * 0.22);
    const r = Math.max(4, Math.round(w * 0.08));
    for (const cx of [Math.round(w * 0.28), Math.round(w * 0.5), Math.round(w * 0.72)]) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          const d2 = dx * dx + dy * dy;
          if (d2 <= r * r && d2 >= (r - 2) * (r - 2)) setPx(cx + dx, ky + dy);
        }
      }
      for (let dy = -r + 2; dy <= 0; dy++) setPx(cx, ky + dy);
    }
    // Footswitch box near bottom
    const fy0 = Math.round(h * 0.74), fy1 = Math.round(h * 0.88);
    const fx0 = Math.round(w * 0.22), fx1 = Math.round(w * 0.78);
    for (let x = fx0; x <= fx1; x++) { setPx(x, fy0); setPx(x, fy1); }
    for (let y = fy0; y <= fy1; y++) { setPx(fx0, y); setPx(fx1, y); }
    // Centered 1- or 2-line label
    const clean = (label || "EFFECT").toUpperCase().replace(/[^A-Z0-9 .\/+_-]/g, " ").trim() || "EFFECT";
    const scale = w >= 96 ? 2 : 1;
    const maxChars = Math.max(4, Math.floor((w - 10) / (6 * scale)));
    const lines = [];
    if (clean.length <= maxChars) {
      lines.push(clean);
    } else {
      const sp = clean.lastIndexOf(" ", maxChars);
      if (sp > 0) {
        lines.push(clean.slice(0, sp).trim());
        lines.push(clean.slice(sp + 1).trim().slice(0, maxChars));
      } else {
        lines.push(clean.slice(0, maxChars));
        lines.push(clean.slice(maxChars, maxChars * 2));
      }
    }
    const lineH = 7 * scale;
    const gap = 3 * scale;
    const totalH = lines.length * lineH + (lines.length - 1) * gap;
    const startY = Math.round(h * 0.52 - totalH / 2);
    lines.forEach((ln, li) => {
      const lw = ln.length * 6 * scale - scale;
      const startX = Math.round((w - lw) / 2);
      const y0 = startY + li * (lineH + gap);
      for (let ci = 0; ci < ln.length; ci++) {
        const glyph = FONT_5X7[ln[ci]] || FONT_5X7[" "];
        const x0 = startX + ci * 6 * scale;
        for (let col = 0; col < 5; col++) {
          const bits = glyph[col];
          for (let row = 0; row < 7; row++) {
            if (bits & (1 << row)) {
              for (let sy = 0; sy < scale; sy++) {
                for (let sx = 0; sx < scale; sx++) {
                  setPx(x0 + col * scale + sx, y0 + row * scale + sy);
                }
              }
            }
          }
        }
      }
    });
    return buf;
  }

  // Generate a standard 2,600-byte MS+ ZBMP .ZIC file (72x97 + 102x128 monochrome icons)
  function generateZic(displayName) {
    const out = new Uint8Array(2600);
    writeAscii(out, 0, 4, "ZBMP");
    writeU32(out, 4, 24); // header length
    // Icon 0: 72x97
    out[8] = 72; out[9] = 0; out[10] = 97; out[11] = 0;
    // Icon 1: 102x128
    out[12] = 102; out[13] = 0; out[14] = 128; out[15] = 0;
    out.set(renderZicIcon(72, 97, displayName), 32);
    out.set(renderZicIcon(102, 128, displayName), 968);
    return out;
  }

  // Per-model header flags (offsets from 0x0C) and categories. Keep in step with TARGETS in port_zd2.py.
  // idByte2: second Effect ID bytes the target accepts (null = any). G1X FOUR: 0x40 and 0xA0 are tested,
  // 0x80 and 0xFF are used by its stock effects. G1 FOUR is untested, so it keeps 0x00 only.
  const TARGETS = {
    g1xfour:  { label: "G1X FOUR",  orFlags: { 0x00: 0x02, 0x04: 0x01, 0x0C: 0x80 }, groups: [0x01,0x02,0x03,0x04,0x05,0x06,0x07,0x08,0x09,0x0B,0x14], idByte2: [0x00,0x40,0x80,0xA0,0xFF], singleScreen: true },
    g1four:   { label: "G1 FOUR",   orFlags: { 0x00: 0x02, 0x04: 0x01, 0x0C: 0x80 }, groups: [0x01,0x02,0x03,0x04,0x05,0x06,0x07,0x08,0x09],      idByte2: [0x00],  singleScreen: true },
    a1xfour:  { label: "A1X FOUR",  orFlags: { 0x00: 0x02, 0x06: 0x01 },             groups: [0x01,0x02,0x03,0x04,0x05,0x06,0x07,0x08,0x09,0x0B,0x14], idByte2: null, singleScreen: true },
    a1four:   { label: "A1 FOUR",   orFlags: { 0x00: 0x02, 0x06: 0x01 },             groups: [0x01,0x02,0x03,0x04,0x05,0x06,0x07,0x08,0x09,0x14], idByte2: null, singleScreen: true },
    b1xfour:  { label: "B1X FOUR",  orFlags: { 0x00: 0x02, 0x08: 0x01 },             groups: [0x01,0x02,0x03,0x04,0x05,0x06,0x07,0x08,0x09,0x0B], idByte2: null, singleScreen: true },
    b1four:   { label: "B1 FOUR",   orFlags: { 0x00: 0x02, 0x08: 0x01 },             groups: [0x01,0x02,0x03,0x04,0x05,0x06,0x07,0x08,0x09],      idByte2: null, singleScreen: true },
    g3xn:     { label: "G3Xn",      orFlags: { 0x00: 0x01, 0x04: 0x01, 0x0C: 0x80 }, groups: [0x01,0x02,0x03,0x04,0x05,0x06,0x07,0x08,0x09,0x0B], idByte2: null, singleScreen: false },
    g3n:      { label: "G3n",       orFlags: { 0x00: 0x01, 0x04: 0x01, 0x0C: 0x80 }, groups: [0x01,0x02,0x03,0x04,0x05,0x06,0x07,0x08,0x09,0x0B], idByte2: null, singleScreen: false },
    g5n:      { label: "G5n",       orFlags: { 0x00: 0x01, 0x04: 0x01, 0x0C: 0x80 }, groups: [0x01,0x02,0x03,0x04,0x05,0x06,0x07,0x08,0x09,0x0B], idByte2: null, singleScreen: false },
    b3n:      { label: "B3n",       orFlags: { 0x00: 0x01, 0x08: 0x01 },             groups: [0x01,0x02,0x03,0x04,0x05,0x06,0x07,0x08,0x09,0x0B], idByte2: null, singleScreen: false },
    ms50gp:   { label: "MS-50G+",   clearFlags: { 0x00: 0x03 }, orFlags: { 0x00: 0x90 }, groups: [0x01,0x02,0x03,0x04,0x06,0x07,0x08,0x09], idByte2: null, singleScreen: false, requiresZic: true },
    ms60bp:   { label: "MS-60B+",   clearFlags: { 0x00: 0x03 }, orFlags: { 0x00: 0x90 }, groups: [0x01,0x02,0x03,0x04,0x06,0x07,0x08,0x09], idByte2: null, singleScreen: false, requiresZic: true },
    ms70cdrp: { label: "MS-70CDR+", clearFlags: { 0x00: 0x03 }, orFlags: { 0x00: 0x90 }, groups: [0x01,0x02,0x03,0x06,0x07,0x08,0x09],      idByte2: null, singleScreen: false, requiresZic: true },
  };

  function describeZd2Compatibility(raw) {
    const b0 = raw[0x0C];
    const b1 = raw[0x0D];
    const guitar = Boolean(raw[0x10] & 0x01);
    const acoustic = Boolean(raw[0x12] & 0x01);
    const bass = Boolean(raw[0x14] & 0x01);
    const isPedalGroup = raw[0x5F] === 0x0B;
    const labels = [];

    if (b0 & 0x02) {
      let any = false;
      if (guitar) { labels.push(isPedalGroup ? "G1X FOUR" : "G1/G1X FOUR"); any = true; }
      if (acoustic) { labels.push(isPedalGroup ? "A1X FOUR" : "A1/A1X FOUR"); any = true; }
      if (bass) { labels.push(isPedalGroup ? "B1X FOUR" : "B1/B1X FOUR"); any = true; }
      if (!any) labels.push(isPedalGroup ? "FOUR X-series" : "FOUR-series");
    }
    if (b0 & 0x01) {
      let any = false;
      if (guitar) { labels.push("G3n/G3Xn/G5n"); any = true; }
      if (bass) { labels.push("B3n"); any = true; }
      if (!any) labels.push("n-series");
    }
    if (b0 & 0x04) labels.push("GCE-3");

    const newer = [];
    if (b0 & 0x08) newer.push("G6/G11/B6");
    if (b0 & 0x20) newer.push("B2 FOUR");
    if (b0 & 0x80) newer.push("MS-50G+/60B+/70CDR+");
    if (b1 & 0x01) newer.push("MS-200D+");
    if (b1 & 0x02) newer.push("MS-80IR+");

    const hasFourOrN = Boolean(b0 & 0x03);
    const incompatibleGen = newer.length > 0 && !hasFourOrN;
    const allLabels = [...labels, ...newer];
    return {
      labels: allLabels,
      summary: allLabels.length ? allLabels.join(", ") : "Unknown target flags",
      incompatibleGen,
      newer,
    };
  }

  function isAlreadyCompatible(raw, origGroup, origId, targetKey, compat) {
    const tgt = TARGETS[targetKey];
    if (tgt.requiresZic) {
      if (!(raw[0x0C] & 0x80)) return false;
      return tgt.groups.includes(origGroup);
    }
    if (compat && compat.incompatibleGen) return false;
    for (const [relStr, mask] of Object.entries(tgt.orFlags)) {
      if ((raw[0x0C + parseInt(relStr, 10)] & mask) !== mask) return false;
    }
    if (!tgt.groups.includes(origGroup)) return false;
    return idByte2Ok(origId, targetKey);
  }

  function idByte2Ok(id, targetKey) {
    const allowed = TARGETS[targetKey].idByte2;
    return !allowed || allowed.includes((id >>> 16) & 0xFF);
  }

  // Why the loader should ask before installing a file as it is: "hidden" (the G1X FOUR will probably store
  // it without listing it), "unmarked" (not marked for the pedal) or "" (no warning).
  // On the G1X FOUR only bit 0x02 at 0x0C matters (tested), not 0x10, the second ID byte or AG MODEL.
  function installWarning(raw, group, id, targetKey) {
    if (targetKey === "g1xfour") return raw[0x0C] & 0x02 ? "" : "hidden";
    return isAlreadyCompatible(raw, group, id, targetKey, describeZd2Compatibility(raw)) ? "" : "unmarked";
  }

  function findBytes(haystack, needle, start = 0) {
    outer: for (let i = start; i <= haystack.length - needle.length; i++) {
      for (let j = 0; j < needle.length; j++) {
        if (haystack[i + j] !== needle[j]) continue outer;
      }
      return i;
    }
    return -1;
  }

  function writePaddedAscii(bytes, start, len, str) {
    for (let i = 0; i < len; i++) bytes[start + i] = 0;
    for (let i = 0; i < Math.min(len - 1, str.length); i++) {
      bytes[start + i] = str.charCodeAt(i) & 0x7F;
    }
  }

  function parseFlstIds(bytes) {
    const ids = new Map();
    for (let off = 0; off + 26 <= bytes.length; off += 26) {
      let any = false;
      for (let k = 0; k < 26; k++) { if (bytes[off + k] !== 0) { any = true; break; } }
      if (!any) continue;
      const tag = readCString(bytes, off, 4);
      if (tag === ">>>" || tag === "<<<") continue;
      const name = readCString(bytes, off, 12);
      const eid = readU32(bytes, off + 19);
      if (name && eid) ids.set(eid, name);
    }
    return ids;
  }

  const USED_IDS_KEY = "zoom_zd2_used_ids_v1";

  function loadSavedIds() {
    const m = new Map();
    try {
      const raw = localStorage.getItem(USED_IDS_KEY);
      if (!raw) return m;
      const obj = JSON.parse(raw);
      for (const [hex, info] of Object.entries(obj)) {
        const n = parseInt(hex, 16) >>> 0;
        if (!Number.isNaN(n) && info && typeof info === "object") {
          m.set(n, { file: String(info.file || ""), key: String(info.key || "") });
        }
      }
    } catch {}
    return m;
  }

  function persistSavedIds(map) {
    try {
      const obj = {};
      for (const [n, info] of map.entries()) {
        obj["0x" + n.toString(16).padStart(8, "0")] = info;
      }
      localStorage.setItem(USED_IDS_KEY, JSON.stringify(obj));
    } catch {}
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  }

  function checkDisplayName(name) {
    if (!/^[\x20-\x7E]{1,10}$/.test(name)) {
      throw new Error("Display name must be 1-10 plain ASCII characters.");
    }
    return name;
  }

  // Make a click-only element work from the keyboard.
  function clickOnKey(el) {
    el.tabIndex = 0;
    el.setAttribute("role", "button");
    el.addEventListener("keydown", (e) => {
      if (e.target !== el || (e.key !== "Enter" && e.key !== " ")) return;
      e.preventDefault();
      el.click();
    });
  }

  // Save the pedal's index to disk before changing it. Skips indexes this tab already
  // saved or wrote, so a run of installs produces one backup of the original.
  const KNOWN_FLST_KEY = "zoom_zd2_known_flst_v1";
  const knownFlst = new Set();
  function isKnownFlst(raw) {
    try { JSON.parse(sessionStorage.getItem(KNOWN_FLST_KEY) || "[]").forEach(c => knownFlst.add(c)); } catch {}
    return knownFlst.has(crc32(raw));
  }
  function rememberFlst(raw) {
    isKnownFlst(raw);
    knownFlst.add(crc32(raw));
    try { sessionStorage.setItem(KNOWN_FLST_KEY, JSON.stringify([...knownFlst])); } catch {}
  }
  function flstBackupName(identity, suffix = "") {
    const d = new Date();
    const p2 = (n) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
    return `FLST_SEQ_${(identity && identity.key) || "pedal"}_${stamp}${suffix}.ZT2`;
  }
  // Model key in a name made by flstBackupName(), or null if the name does not say.
  function flstBackupModelKey(fileName) {
    const m = /^FLST_SEQ_([a-z0-9]+)_\d{8}-\d{6}/i.exec(fileName);
    const key = m && m[1].toLowerCase();
    return key && Object.hasOwn(TARGET_LABELS, key) ? key : null;
  }
  function backupFlstOnce(raw, identity, backupFn, suffix) {
    if (isKnownFlst(raw)) return null;
    const name = flstBackupName(identity, suffix);
    (backupFn || downloadBlob)(raw, name);
    rememberFlst(raw);
    return name;
  }

  function bytesToBase64(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function base64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function downloadBlob(bytes, fileName) {
    const blob = new Blob([bytes], { type: "application/octet-stream" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function cacheFlst(bytes) {
    try { sessionStorage.setItem(FLST_CACHE_KEY, bytesToBase64(bytes)); } catch {}
  }

  function loadCachedFlst() {
    try {
      const b64 = sessionStorage.getItem(FLST_CACHE_KEY);
      if (!b64) return null;
      const raw = base64ToBytes(b64);
      return { raw, parsed: parseFlstZt2(raw) };
    } catch {
      return null;
    }
  }

  let activeClient = null;
  if (typeof global.addEventListener === "function") {
    global.addEventListener("pagehide", () => {
      if (activeClient && activeClient.pcMode) {
        try { activeClient.output.send(new Uint8Array([0xF0, 0x52, 0x00, 0x6E, 0x53, 0xF7])); } catch {}
      }
    });
  }

  class ZoomMidiClient {
    constructor(input, output) {
      this.input = input;
      this.output = output;
      this.waiter = null;
      this.queue = [];
      this.pcMode = false;
      this._onMessage = (ev) => {
        const d = ev.data;
        if (!d || d.length < 2 || d[0] !== 0xF0 || d[d.length - 1] !== 0xF7) return;
        const body = d.subarray(1, d.length - 1);
        if (this.waiter) {
          const w = this.waiter;
          this.waiter = null;
          clearTimeout(w.timer);
          w.resolve(body);
        } else {
          this.queue.push(body);
        }
      };
    }

    async withSession(fn, opts = {}) {
      const wantIdentify = opts.identify !== false;
      await this.input.open();
      await this.output.open();
      this.input.addEventListener("midimessage", this._onMessage);
      activeClient = this;
      try {
        let identity = null;
        if (wantIdentify) {
          identity = await this.identify();
        }
        await this.pcModeOn();
        return await fn(identity);
      } finally {
        await this.pcModeOff();
        if (activeClient === this) activeClient = null;
        this.input.removeEventListener("midimessage", this._onMessage);
        try { await this.input.close(); } catch {}
        try { await this.output.close(); } catch {}
      }
    }

    sendAndRecv(body, timeoutMs = 5000) {
      return new Promise((resolve, reject) => {
        if (this.queue.length) this.queue.length = 0;
        const msg = new Uint8Array(body.length + 2);
        msg[0] = 0xF0;
        msg.set(body, 1);
        msg[msg.length - 1] = 0xF7;
        const timer = setTimeout(() => {
          this.waiter = null;
          reject(new Error("Timed out waiting for pedal reply. Close Zoom Guitar Lab / Effect Manager and try again."));
        }, timeoutMs);
        this.waiter = { resolve, reject, timer };
        this.output.send(msg);
      });
    }

    async identify() {
      try {
        const body = await this.sendAndRecv([0x7E, 0x7F, 0x06, 0x01], 2000);
        return parseIdentityReply(body);
      } catch {
        return null;
      }
    }

    async pcModeOn() {
      await this.sendAndRecv([0x52, 0x00, 0x6E, 0x52]);
      this.pcMode = true;
    }

    async pcModeOff() {
      if (!this.pcMode) return;
      try { await this.sendAndRecv([0x52, 0x00, 0x6E, 0x53], 2000); } catch {}
      this.pcMode = false;
    }

    async sendFilename(prefix, name) {
      const ascii = Array.from(enc.encode(name));
      return await this.sendAndRecv([...prefix, ...ascii, 0x00]);
    }

    async fileCheck(name) {
      await this.sendFilename([0x52, 0x00, 0x6E, 0x60, 0x25, 0x00, 0x00], name);
      const resp = await this.sendAndRecv([0x52, 0x00, 0x6E, 0x60, 0x05, 0x00]);
      await this.sendAndRecv([0x52, 0x00, 0x6E, 0x60, 0x27]);
      if (resp.length < 5) return false;
      for (let i = resp.length - 5; i < resp.length; i++) {
        if (resp[i] !== 0) return false;
      }
      return true;
    }

    async fileList() {
      const sizes = new Map();
      let first = true;
      while (true) {
        const prefix = first
          ? [0x52, 0x00, 0x6E, 0x60, 0x25, 0x00, 0x00]
          : [0x52, 0x00, 0x6E, 0x60, 0x26, 0x00, 0x00];
        first = false;
        const p = await this.sendFilename(prefix, "*");
        if (p.length <= 14 || p[4] !== 4) break;
        const name = readCString(p, 14, 12);
        if (!name) break;
        let sz = 0, mul = 1;
        if (p.length >= 34) {
          for (let i = 0; i < 5; i++) { sz += p[29 + i] * mul; mul *= 128; }
        }
        sizes.set(name.toUpperCase(), sz);
      }
      try { await this.sendAndRecv([0x52, 0x00, 0x6E, 0x60, 0x27], 1000); } catch {}
      return sizes;
    }

    async fileClose() {
      await this.sendAndRecv([0x52, 0x00, 0x6E, 0x60, 0x21, 0x40, 0x00, 0x00, 0x00, 0x00]);
      await this.sendAndRecv([0x52, 0x00, 0x6E, 0x60, 0x09]);
    }

    async diskUsage() {
      const p = await this.sendAndRecv([0x52, 0x00, 0x6E, 0x60, 0x29, 0x00, 0x00, 0x00, 0x00, 0x00]);
      if (p.length < 20) return null;
      let max = 0, avail = 0, mul = 1;
      for (let i = 0; i < 5; i++) {
        max += p[10 + i] * mul;
        avail += p[15 + i] * mul;
        mul *= 128;
      }
      const usedPct = (max > 0) ? ((1 - avail / max) * 100) : 0;
      return { max, avail, usedPct };
    }

    async fileDownload(name, onProgress) {
      const prefix = [0x52, 0x00, 0x6E, 0x60, 0x20, 0x02, 0,0,0,0,0,0,0,0,0];
      await this.sendFilename(prefix, name);
      await this.sendFilename(prefix, name);
      const chunks = [];
      let total = 0;
      try {
        while (true) {
          await this.sendAndRecv([0x52, 0x00, 0x6E, 0x60, 0x05, 0x00]);
          await this.sendAndRecv([0x52, 0x00, 0x6E, 0x60, 0x22, 0x14, 0x2F, 0x60, 0x00, 0x0C, 0x00, 0x04, 0x00, 0x00, 0x00]);
          const p = await this.sendAndRecv([0x52, 0x00, 0x6E, 0x60, 0x05, 0x00]);
          const len = p[9] * 128 + p[8];
          if (p[4] !== 4 || len === 0) break;
          const packedLen = len + Math.floor(len / 7) + 1;
          const block = unpack7(p.subarray(10, 10 + packedLen), len);
          const recvCrc = decodeCrc5(p, p.length - 5);
          const calcCrc = crc32(block);
          if (((recvCrc ^ 0xFFFFFFFF) >>> 0) !== calcCrc) {
            throw new Error(`Checksum mismatch while downloading ${name}.`);
          }
          chunks.push(block);
          total += block.length;
          if (onProgress) onProgress(total);
        }
      } catch (e) {
        // Leave the pedal ready for the next command in this session.
        try { await this.fileClose(); } catch {}
        throw e;
      }
      await this.fileClose();
      const out = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) { out.set(c, off); off += c.length; }
      return out;
    }

    async fileUpload(name, data, onProgress) {
      let sent = 0;
      // Stop at the first refused reply, and close the file so the session can go on.
      const accepted = async (reply) => {
        const code = replyStatus(reply);
        if (code >= 0) return;
        try { await this.fileClose(); } catch {}
        const err = new Error(sent
          ? `The pedal refused ${name} (error ${code}) after ${sent} of ${data.length} B.`
          : `The pedal refused ${name} (error ${code}) before any of it was stored.`);
        err.refused = true;
        err.sent = sent;
        throw err;
      };
      // Deletes any old copy. Not checked: it answers with an error when there is none.
      await this.sendFilename([0x52, 0x00, 0x6E, 0x60, 0x24], name);
      await accepted(await this.sendFilename([0x52, 0x00, 0x6E, 0x60, 0x20, 0x01, 0,0,0,0,0,0,0,0,0], name));
      await accepted(await this.sendAndRecv([0x52, 0x00, 0x6E, 0x60, 0x05, 0x00]));
      while (sent < data.length) {
        const len = Math.min(512, data.length - sent);
        const slice = data.subarray(sent, sent + len);
        const packed = pack7(slice);
        const crc5 = encodeCrc5(slice);
        const packet = [
          0x52, 0x00, 0x6E, 0x60, 0x23, 0x40, 0, 0, 0, 0,
          len & 0x7F, (len >>> 7) & 0x7F, 0, 0, 0,
          ...packed, ...crc5,
        ];
        await accepted(await this.sendAndRecv(packet));
        await accepted(await this.sendAndRecv([0x52, 0x00, 0x6E, 0x60, 0x05, 0x00]));
        sent += len;
        if (onProgress) onProgress(sent, data.length);
      }
      await this.fileClose();
    }

    async fileDelete(name) {
      await this.sendFilename([0x52, 0x00, 0x6E, 0x60, 0x24], name);
      await this.fileClose();
    }
  }

  async function connectPedal() {
    if (!navigator.requestMIDIAccess) {
      throw new Error("WebMIDI is not supported in this browser. Use Chrome, Edge, or Opera.");
    }
    const access = await navigator.requestMIDIAccess({ sysex: true });
    // Browsers can keep listing an unplugged port as "disconnected".
    const zoomPorts = (ports) => Array.from(ports.values())
      .filter(p => /^ZOOM\s/i.test(p.name) && p.state !== "disconnected");
    const zIns = zoomPorts(access.inputs);
    const zOuts = zoomPorts(access.outputs);
    if (zIns.length > 1 || zOuts.length > 1) {
      const names = (zIns.length > 1 ? zIns : zOuts).map(p => p.name).join(", ");
      throw new Error(`More than one Zoom MIDI device is connected (${names}). Unplug all but the pedal you want to use and try again.`);
    }
    const [zIn] = zIns;
    const [zOut] = zOuts;
    if (!zIn || !zOut) {
      throw new Error("No Zoom MIDI device found. Connect your FOUR, n-series, or MS+ pedal via USB data cable and power it on.");
    }
    return new ZoomMidiClient(zIn, zOut);
  }

  // Read the index from the connected pedal. Throws unless the whole file arrived,
  // because callers rebuild and write back whatever this returns.
  async function readLiveFlst(client, onProgress) {
    if (!(await client.fileCheck(FLST_NAME))) throw new Error("FLST_SEQ.ZT2 not found on pedal.");
    const raw = await client.fileDownload(FLST_NAME, onProgress);
    const sizes = await client.fileList();
    const listed = sizes.get(FLST_NAME);
    if (listed ? raw.length !== listed : raw.length < FLST_MIN_BYTES) {
      throw new Error(
        `Incomplete FLST_SEQ.ZT2 read (${raw.length} of ${listed || FLST_MIN_BYTES} B). Nothing was written. Reconnect the pedal and try again.`
      );
    }
    return { raw, parsed: parseFlstZt2(raw), sizes };
  }

  // Write the index and read it back; retry once before reporting failure.
  async function writeFlstVerified(client, bytes) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await client.fileUpload(FLST_NAME, bytes);
        const rb = await client.fileDownload(FLST_NAME);
        if (rb.length === bytes.length && rb.every((b, i) => b === bytes[i])) {
          rememberFlst(bytes);
          return;
        }
      } catch {}
    }
    throw new Error(
      "FLST_SEQ.ZT2 could not be verified after writing, so the pedal's effect index may be damaged. Restore your FLST_SEQ.ZT2 backup before using the pedal."
    );
  }

  // Marked installed in a working MS-50G+ index, although the pedal lists no such file.
  const NO_FILE_EFFECTS = new Map([["BPM_MDL.ZD2", 0x07000ff0]]);

  function listNames(names, max = 12) {
    const shown = names.slice(0, max).join("\n");
    return names.length > max ? `${shown}\n...and ${names.length - max} more` : shown;
  }

  /**
   * Write a saved FLST_SEQ.ZT2 back to the connected pedal, byte for byte.
   * Works when the pedal's own index is missing or damaged, so it never depends on reading it.
   * Refuses if the backup marks effects as installed that are not on the pedal, unless the pedal's
   * current index already lists them that way or they are in NO_FILE_EFFECTS. Exception: when the
   * pedal's index is unreadable, nothing can be installed or uninstalled to fix that, so it offers to
   * leave those entries out. The filename must name this model, because the refusal is also what
   * catches a backup from another model.
   */
  async function restoreFlstToPedal(fileName, bytes, opts = {}) {
    const onStatus = opts.onStatus || (() => {});
    const confirmFn = opts.confirmFn || ((m) => global.confirm(m));
    let backup = validateFlst(bytes);
    const fileKey = flstBackupModelKey(fileName);

    onStatus("Connecting to pedal...");
    const client = await connectPedal();
    return await client.withSession(async (identity) => {
      const knownKey = identity && identity.key;
      const pedalLabel = identity ? identity.label : "an unidentified Zoom pedal";
      if (fileKey && knownKey && fileKey !== knownKey) {
        throw new Error(
          `${fileName} was saved from ${TARGET_LABELS[fileKey]}, but the connected pedal is ${pedalLabel}. Nothing was written.`
        );
      }

      onStatus("Reading the pedal's current FLST_SEQ.ZT2...");
      let live = null;
      let current = null; // stays null unless the live index is intact
      let problem = "";
      try {
        live = await readLiveFlst(client);
        current = validateFlst(live.raw);
      } catch (e) {
        problem = e.message;
      }

      onStatus("Checking the backup against the files on the pedal...");
      const sizes = live ? live.sizes : await client.fileList();
      let installed = flstEntries(backup).filter(e => e.installed);
      const before = new Map((current ? flstEntries(current) : [])
        .filter(e => e.installed).map(e => [e.effect.toUpperCase(), e]));
      const keptWithoutFile = (e) => {
        const name = e.effect.toUpperCase();
        return NO_FILE_EFFECTS.get(name) === e.id || (before.has(name) && before.get(name).id === e.id);
      };
      const noFile = installed.filter(e => !sizes.has(e.effect.toUpperCase()));
      const fileless = noFile.filter(keptWithoutFile).map(e => e.effect);
      const missing = noFile.filter(e => !keptWithoutFile(e)).map(e => e.effect);
      if (missing.length) {
        const canOmit = !current && fileKey && fileKey === knownKey && noFile.length < installed.length;
        if (!canOmit) {
          const hint = !current && !(fileKey && fileKey === knownKey)
            ? " The pedal's index is unreadable, but effects can only be left out of a backup whose filename names this model."
            : "";
          throw new Error(
            `This backup lists ${missing.length} installed effect${missing.length === 1 ? "" : "s"} that ${missing.length === 1 ? "is" : "are"} not on the pedal: ${missing.join(", ")}. Nothing was written.${hint}`
          );
        }
        bytes = flstOmit(bytes, missing);
        backup = validateFlst(bytes);
        installed = flstEntries(backup).filter(e => e.installed);
      }

      const after = new Map(installed.map(e => [e.effect.toUpperCase(), e]));
      const added = [...after].filter(([n]) => !before.has(n)).map(([, e]) => e.effect);
      const removed = [...before].filter(([n]) => !after.has(n)).map(([, e]) => e.effect);
      const changed = [...after].filter(([n, e]) => before.has(n) && before.get(n).id !== e.id)
        .map(([n, e]) => `${e.effect}: ${hexId(before.get(n).id)} to ${hexId(e.id)}`);
      const unlisted = [...sizes.keys()].filter(n => n.endsWith(".ZD2") && !after.has(n));

      const msg = [`Replace the effect index on ${pedalLabel} with ${fileName} (${installed.length} installed effects)?\nThis restores the index only, not effect files or patches.`];
      if (!knownKey) {
        msg.push(`WARNING: the connected pedal's model could not be confirmed.${fileKey ? ` This backup is from ${TARGET_LABELS[fileKey]}.` : ""} Continue only if the backup was saved from this pedal.`);
      } else if (!fileKey) {
        msg.push(`WARNING: the filename does not say which model this backup came from. Continue only if it was saved from this ${pedalLabel}.`);
      }
      if (!current) {
        msg.push(`The pedal's current index is missing or damaged, so changes cannot be listed.\n(${problem})`);
      } else {
        if (added.length) msg.push(`Added to the index (${added.length}):\n${listNames(added)}`);
        if (removed.length) msg.push(`Removed from the index (${removed.length}):\n${listNames(removed)}`);
        if (changed.length) msg.push(`Effect ID changed (${changed.length}):\n${listNames(changed)}`);
        if (!added.length && !removed.length && !changed.length) msg.push("The installed effects are the same as in the current index.");
      }
      const known = new Set(current ? flstSharedIds(current) : []);
      const shared = flstSharedIds(backup).filter(s => !known.has(s));
      if (shared.length) {
        msg.push(`WARNING: effects in this backup share an Effect ID (${shared.length}):\n${listNames(shared)}\nShared IDs can hide an effect or break the effect list, depending on the pedal.`);
      }
      if (fileless.length) {
        msg.push(`Kept in the index, although the pedal lists no file for ${fileless.length === 1 ? "it" : "them"} (${fileless.length}):\n${listNames(fileless)}`);
      }
      if (missing.length) {
        msg.push(`WARNING: not on the pedal, so left out of the restored index (${missing.length}):\n${listNames(missing, 40)}\nIf these should be on the pedal, cancel, reconnect it and try again.`);
      }
      if (unlisted.length) {
        msg.push(`WARNING: on the pedal but not installed according to this backup (${unlisted.length}):\n${listNames(unlisted)}\nThe files stay on the pedal. Install them again to list them.`);
      }
      if (!(await confirmFn(msg.join("\n\n")))) throw new Error("Restore cancelled. Nothing was written.");

      // An index that arrived whole but fails validation is still saved, marked as damaged.
      const backupName = live
        ? backupFlstOnce(live.raw, identity, opts.backupFn, current ? "" : "_DAMAGED")
        : null;
      onStatus("Writing FLST_SEQ.ZT2...");
      await writeFlstVerified(client, bytes);
      cacheFlst(bytes);
      sizes.set(FLST_NAME, bytes.length);
      return {
        identity,
        portName: client.input.name,
        added,
        removed,
        changed,
        unlisted,
        omitted: missing,
        fileless,
        currentReadable: Boolean(current),
        backupName,
        flstRaw: bytes,
        flstParsed: backup,
        fileSizes: sizes,
        diskUsage: await client.diskUsage(),
      };
    });
  }

  /**
   * Uninstall one effect using the connected pedal's live index, never a cached one.
   * opts.expectedKey: model key of the pedal the caller's effect list came from.
   */
  async function uninstallEffectFromPedal(fileName, opts = {}) {
    const onStatus = opts.onStatus || (() => {});
    const upper = fileName.toUpperCase();
    const client = await connectPedal();
    return await client.withSession(async (identity) => {
      if (opts.expectedKey && identity && identity.key !== opts.expectedKey) {
        throw new Error(
          `Connected pedal is ${identity.label}, but this list was read from ${TARGET_LABELS[opts.expectedKey] || opts.expectedKey}. Click Read Pedal Effects and try again.`
        );
      }
      onStatus("Reading live FLST_SEQ.ZT2...");
      const { raw, parsed, sizes } = await readLiveFlst(client);
      const inIndex = flstEntries(parsed).some(e => e.effect.toUpperCase() === upper);
      if (!inIndex && !sizes.has(upper)) {
        throw new Error(`${fileName} is not on the connected pedal. Click Read Pedal Effects to refresh the list.`);
      }
      const backupName = backupFlstOnce(raw, identity, opts.backupFn);
      const removed = [];
      for (const name of [fileName, companionName(fileName, "ZIC"), companionName(fileName, "ZIR")]) {
        if (!sizes.has(name.toUpperCase())) continue;
        onStatus(`Removing ${name}...`);
        await client.fileDelete(name);
        sizes.delete(name.toUpperCase());
        removed.push(name);
      }
      onStatus("Updating FLST_SEQ.ZT2...");
      const flstParsed = flstRemoveEffect(parsed, fileName);
      const flstRaw = buildFlstZt2(flstParsed);
      await writeFlstVerified(client, flstRaw);
      cacheFlst(flstRaw);
      return {
        identity,
        portName: client.input.name,
        removed,
        backupName,
        flstRaw,
        flstParsed,
        fileSizes: sizes,
        diskUsage: await client.diskUsage(),
      };
    });
  }

  /**
   * Pre-flight verified installer for 1 or more .ZD2 files (+ optional .ZIC/.ZIR) in a single USB MIDI session:
   * 1. Identifies connected pedal via Universal Device Inquiry & validates expectedTargetKey.
   * 2. Downloads live FLST_SEQ.ZT2, disk usage, and file sizes.
   * 3. Checks flash headroom (accounting for replacements + companion .ZIC/.ZIR + 16 KB margin).
   * 4. Checks live Effect ID collisions (auto-renumbering if autoRenumber=true).
   * 5. Asks before renumbering a known Zoom file, which replaces its checksum.
   * 6. Uploads each .ZD2 (plus .ZIC/.ZIR on MS+ pedals, with optional CRC readback verification) and updates FLST_SEQ.ZT2 once (always read back).
   */
  async function installEffectsToPedal(rawItems, opts = {}) {
    if (!rawItems || !rawItems.length) throw new Error("No .ZD2 files to install.");
    const expectedTargetKey = opts.expectedTargetKey || null;
    const autoRenumber = opts.autoRenumber !== false;
    const verifyReadback = opts.verifyReadback !== false;
    const onStatus = opts.onStatus || (() => {});
    const onProgress = opts.onProgress || (() => {});
    const confirmFn = opts.confirmFn || ((m) => global.confirm(m));

    // Validate files locally first; parseZd2Meta() throws if one is damaged or built wrong
    const items = rawItems.map(it => {
      assertPedalFileName(it.fileName);
      const meta = parseZd2Meta(it.bytes, it.fileName);
      return { ...meta, zicBytes: it.zicBytes || null, zirBytes: it.zirBytes || null };
    });

    onStatus("Connecting to pedal...");
    onProgress(5);
    const client = await connectPedal();

    return await client.withSession(async (identity) => {
      const needZic = Boolean((identity && identity.requiresZic) || opts.includeZic);

      if (expectedTargetKey) {
        const expectedLabel = TARGET_LABELS[expectedTargetKey] || expectedTargetKey;
        if (identity && identity.key) {
          if (identity.key !== expectedTargetKey) {
            throw new Error(
              `Pedal mismatch: connected ${identity.label}${identity.fw ? " (FW " + identity.fw + ")" : ""}, ` +
              `but target is ${expectedLabel}. Switch Target Pedal or connect your ${expectedLabel}.`
            );
          }
        } else {
          const foundDesc = identity ? identity.label : "an unidentified Zoom pedal";
          const ok = await confirmFn(
            `Could not confirm pedal model (found ${foundDesc}; expected ${expectedLabel}). Continue installing anyway?`
          );
          if (!ok) throw new Error("Install cancelled.");
        }
      }

      onStatus("Reading live FLST_SEQ.ZT2 & flash space...");
      onProgress(12);
      const du = await client.diskUsage();
      const live = await readLiveFlst(client);
      let workingFlst = live.parsed;
      const sizes = live.sizes;
      cacheFlst(live.raw);

      // Resolve companion .ZIC/.ZIR bytes & check flash space (net delta accounting for replacements)
      let netBytesNeeded = 0;
      const seenNames = new Set();
      const addFileDelta = (fname, len) => {
        const u = fname.toUpperCase();
        const existingSz = (!seenNames.has(u) && sizes.has(u)) ? sizes.get(u) : 0;
        seenNames.add(u);
        netBytesNeeded += (len - existingSz);
      };
      const prepared = items.map(it => {
        const zicName = companionName(it.fileName, "ZIC");
        const zirName = companionName(it.fileName, "ZIR");
        const zicBytes = it.zicBytes || (needZic ? generateZic(it.displayName) : null);
        const zicAuto = Boolean(!it.zicBytes && needZic);
        const zirBytes = it.zirBytes || null;
        addFileDelta(it.fileName, it.bytes.length);
        if (zicBytes) addFileDelta(zicName, zicBytes.length);
        if (zirBytes) addFileDelta(zirName, zirBytes.length);
        return { ...it, zicName, zicBytes, zicAuto, zirName, zirBytes };
      });
      if (du && (du.avail - netBytesNeeded) < FLASH_HEADROOM_BYTES) {
        const needKb = Math.ceil((netBytesNeeded + FLASH_HEADROOM_BYTES) / 1024);
        const freeKb = Math.floor(du.avail / 1024);
        throw new Error(
          `Not enough flash space on pedal: need ~${needKb} KB (incl. 16 KB headroom), only ${freeKb} KB free. Uninstall an effect in Effect Loader / Downloader first.`
        );
      }

      // Resolve Effect IDs against live FLST_SEQ.ZT2 + earlier items in this batch
      const usedIdOwner = new Map(); // id -> UPPER filename
      for (const e of flstEntries(workingFlst)) {
        usedIdOwner.set(e.id >>> 0, e.effect.toUpperCase());
      }

      const plan = [];
      for (const it of prepared) {
        const upper = it.fileName.toUpperCase();
        const origId = it.id >>> 0;
        let finalId = origId;
        let finalBytes = it.bytes;
        let renumberedFrom = null;
        let replaced = sizes.has(upper);

        const owner = usedIdOwner.get(finalId);
        if (owner && owner !== upper) {
          if (!autoRenumber) {
            throw new Error(`Blocked: ${it.fileName} ID ${hexId(finalId)} collides with ${owner} on your pedal.`);
          }
          const blocked = new Set(usedIdOwner.keys());
          finalId = pickFreeId(origId, it.group, blocked);
          finalBytes = rewriteZd2Id(it.bytes, finalId);
          renumberedFrom = origId;
        }
        usedIdOwner.set(finalId, upper);
        plan.push({
          fileName: it.fileName,
          version: it.version,
          group: it.group,
          displayName: it.displayName,
          checksum: it.checksum,
          bytes: finalBytes,
          id: finalId,
          renumberedFrom,
          replaced,
          zicName: it.zicName,
          zicBytes: it.zicBytes,
          zicAuto: it.zicAuto,
          zirName: it.zirName,
          zirBytes: it.zirBytes,
        });
      }

      // Renumbering writes a new checksum. Never do that silently to a known file whose own doesn't match.
      const rewritten = plan.filter(p => p.checksum === "known" && p.renumberedFrom !== null);
      if (rewritten.length) {
        const list = rewritten.map(p => `${p.fileName}: ${hexId(p.renumberedFrom)} to ${hexId(p.id)}`).join("\n");
        if (!(await confirmFn(`Effect ID already in use, so these known Zoom files would be changed:\n${list}\n\nThe copy on the pedal would get a new ID and a new, valid checksum in place of Zoom's, which doesn't match.\n\nInstall anyway?`))) {
          throw new Error("Install cancelled. Nothing was written.");
        }
      }

      // Ask before anything on the pedal is overwritten
      if (!expectedTargetKey && identity && TARGETS[identity.key]) {
        const wrong = plan.filter(p => installWarning(p.bytes, p.group, p.id, identity.key));
        if (wrong.length) {
          const list = wrong.map(p => `${p.fileName} (built for ${describeZd2Compatibility(p.bytes).summary})`).join("\n");
          const why = identity.key === "g1xfour"
            ? `The ${identity.label} will probably store ${wrong.length === 1 ? "this effect" : "these effects"} without listing ${wrong.length === 1 ? "it" : "them"} (bit 0x02 at 0x0C is not set)`
            : `Not marked as compatible with ${identity.label}`;
          if (!(await confirmFn(`${why}:\n${list}\n\nCross-Load can adapt ${wrong.length === 1 ? "it" : "them"}. Install anyway?`))) {
            throw new Error("Install cancelled. Nothing was written.");
          }
        }
      }
      const overwrites = plan.filter(p => p.replaced);
      if (overwrites.length) {
        const list = overwrites.map(p => p.fileName).join("\n");
        if (!(await confirmFn(`Already on the pedal:\n${list}\n\nReplace? The current file will be lost unless you have downloaded a copy.`))) {
          throw new Error("Install cancelled. Nothing was written.");
        }
      }
      const backupName = backupFlstOnce(live.raw, identity, opts.backupFn);

      // Upload each .ZD2 (and companion .ZIC / .ZIR when present)
      const totalFiles = plan.length;
      const stored = []; // .ZD2 files on the pedal that the index doesn't list until the last step
      const upload = async (p, name, bytes, progress) => {
        try {
          await client.fileUpload(name, bytes, progress);
        } catch (e) {
          if (!e.refused) throw e;
          const msg = [e.message, "The effect index was not changed."];
          if (e.sent) msg.push(`An incomplete ${name} may be on the pedal.`);
          if (p.replaced) msg.push(`The old copy of ${p.fileName} was deleted or replaced first, but the index still lists it. Install a working copy, or uninstall it, before using patches that need it.`);
          else if (!e.sent && name === p.fileName) msg.push("Some filenames are refused: try renaming the file.");
          if (stored.length) msg.push(`Uploaded but not in the index: ${stored.join(", ")}. Install again to finish.`);
          throw new Error(msg.join(" "));
        }
      };
      for (let i = 0; i < totalFiles; i++) {
        const p = plan[i];
        const basePct = 18 + Math.round((i / totalFiles) * 68);
        const spanPct = Math.max(1, Math.round(68 / totalFiles));
        onStatus(`Uploading ${p.fileName} (${i + 1}/${totalFiles})...`);
        await upload(p, p.fileName, p.bytes, (sent, total) => {
          onProgress(basePct + Math.round((sent / total) * spanPct * (verifyReadback ? 0.65 : 0.85)));
        });

        if (verifyReadback) {
          onStatus(`Verifying ${p.fileName} (${i + 1}/${totalFiles})...`);
          const rb = await client.fileDownload(p.fileName);
          if (rb.length !== p.bytes.length || crc32(rb) !== crc32(p.bytes)) {
            throw new Error(`Readback verification failed for ${p.fileName}! Flash bytes did not match.`);
          }
        }
        sizes.set(p.fileName.toUpperCase(), p.bytes.length);
        stored.push(p.fileName);

        if (p.zicBytes) {
          onStatus(`Uploading ${p.zicName} (${i + 1}/${totalFiles})...`);
          await upload(p, p.zicName, p.zicBytes);
          sizes.set(p.zicName.toUpperCase(), p.zicBytes.length);
        }
        if (p.zirBytes) {
          onStatus(`Uploading ${p.zirName} (${i + 1}/${totalFiles})...`);
          await upload(p, p.zirName, p.zirBytes);
          sizes.set(p.zirName.toUpperCase(), p.zirBytes.length);
        }
        workingFlst = flstAddEffect(workingFlst, p.fileName, p.version, p.id);
      }

      onStatus("Updating FLST_SEQ.ZT2...");
      onProgress(90);
      const updatedFlstBytes = buildFlstZt2(workingFlst);
      await writeFlstVerified(client, updatedFlstBytes);
      cacheFlst(updatedFlstBytes);
      const finalDu = await client.diskUsage();
      onProgress(100);

      return {
        identity,
        portName: client.input.name,
        installed: plan,
        backupName,
        flstRaw: updatedFlstBytes,
        flstParsed: workingFlst,
        fileSizes: sizes,
        diskUsage: finalDu,
      };
    });
  }

  global.ZoomMidi = {
    GROUP_NAMES,
    MODEL_INFO,
    TARGET_LABELS,
    FLASH_HEADROOM_BYTES,
    crc32,
    readU32,
    writeU32,
    readCString,
    writeAscii,
    formatBytes,
    hexId,
    pack7,
    unpack7,
    encodeCrc5,
    decodeCrc5,
    replyStatus,
    parseFlstZt2,
    validateFlst,
    buildFlstZt2,
    flstEntries,
    flstAddEffect,
    flstRemoveEffect,
    KNOWN_ZOOM_FILES,
    checkZd2,
    parseZd2Meta,
    rewriteZd2Id,
    pickFreeId,
    parseIdentityReply,
    companionName,
    generateZic,
    bytesToBase64,
    base64ToBytes,
    downloadBlob,
    cacheFlst,
    loadCachedFlst,
    ZoomMidiClient,
    connectPedal,
    TARGETS,
    describeZd2Compatibility,
    isAlreadyCompatible,
    idByte2Ok,
    installWarning,
    findBytes,
    writePaddedAscii,
    parseFlstIds,
    USED_IDS_KEY,
    loadSavedIds,
    persistSavedIds,
    escapeHtml,
    checkDisplayName,
    clickOnKey,
    rememberFlst,
    flstBackupName,
    flstBackupModelKey,
    assertPedalFileName,
    readLiveFlst,
    writeFlstVerified,
    restoreFlstToPedal,
    uninstallEffectFromPedal,
    installEffectsToPedal,
  };
})(typeof window !== "undefined" ? window : globalThis);
