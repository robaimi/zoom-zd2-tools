// Shared Zoom FOUR / n-series WebMIDI transport, Device Inquiry, FLST_SEQ.ZT2, and .ZD2 helpers.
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
    0x23: { key: "ms50gp",   label: "MS-50G+",   family: "msplus", unsupported: true },
    0x26: { key: "ms70cdrp", label: "MS-70CDR+", family: "msplus", unsupported: true },
    0x27: { key: "ms60bp",   label: "MS-60B+",   family: "msplus", unsupported: true },
  };

  const TARGET_LABELS = {};
  for (const info of Object.values(MODEL_INFO)) TARGET_LABELS[info.key] = info.label;

  const FLASH_HEADROOM_BYTES = 16384; // 16 KB safety margin for FLST_SEQ.ZT2 & FS overhead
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
    let found = clone.groups.find(g => g.group === grpId);
    if (!found) {
      found = { group: grpId, effects: [] };
      clone.groups.push(found);
    }
    found.effects = found.effects.filter(e => e.effect.toUpperCase() !== fileName.toUpperCase());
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

  function parseZd2Meta(bytes, fileName) {
    if (bytes.length < 0x80 || readCString(bytes, 0, 4) !== "ZDLF") {
      throw new Error(`${fileName}: not a valid .ZD2 (ZDLF) file.`);
    }
    const storedCrc = readU32(bytes, 8);
    const calcCrc = (crc32(bytes, 12, bytes.length - 16) ^ 0xFFFFFFFF) >>> 0;
    const version = readCString(bytes, 0x59, 4) || "1.00";
    const group = bytes[0x5F];
    const id = readU32(bytes, 0x60);
    const displayName = readCString(bytes, 0x64, 11);
    return { fileName, bytes, version, group, id, displayName, crcOk: storedCrc === calcCrc, storedCrc };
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
      unsupported: Boolean(info && info.unsupported),
      fw,
    };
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
      await this.fileClose();
      const out = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) { out.set(c, off); off += c.length; }
      return out;
    }

    async fileUpload(name, data, onProgress) {
      await this.sendFilename([0x52, 0x00, 0x6E, 0x60, 0x24], name);
      await this.sendFilename([0x52, 0x00, 0x6E, 0x60, 0x20, 0x01, 0,0,0,0,0,0,0,0,0], name);
      await this.sendAndRecv([0x52, 0x00, 0x6E, 0x60, 0x05, 0x00]);
      let sent = 0;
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
        await this.sendAndRecv(packet);
        await this.sendAndRecv([0x52, 0x00, 0x6E, 0x60, 0x05, 0x00]);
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
    const inputs = Array.from(access.inputs.values());
    const outputs = Array.from(access.outputs.values());
    const msPlus = inputs.find(p => /ZOOM\s+MS\s+Plus/i.test(p.name));
    const zIn = inputs.find(p => /^ZOOM\s/i.test(p.name) && !/MS\s+Plus/i.test(p.name));
    const zOut = outputs.find(p => /^ZOOM\s/i.test(p.name) && !/MS\s+Plus/i.test(p.name));
    if (!zIn || !zOut) {
      if (msPlus) {
        throw new Error(`Found ${msPlus.name}, which is an MS Plus pedal (requires .ZIC/.ZIR assets and is not supported here yet).`);
      }
      throw new Error("No Zoom FOUR / n-series MIDI device found. Connect via USB data cable and power on the pedal.");
    }
    return new ZoomMidiClient(zIn, zOut);
  }

  /**
   * Pre-flight verified installer for 1 or more .ZD2 files in a single USB MIDI session:
   * 1. Identifies connected pedal via Universal Device Inquiry & validates expectedTargetKey.
   * 2. Downloads live FLST_SEQ.ZT2, disk usage, and file sizes.
   * 3. Checks flash headroom (accounting for replacements + 16 KB margin).
   * 4. Checks live Effect ID collisions (auto-renumbering if autoRenumber=true).
   * 5. Uploads each .ZD2 (with optional CRC readback verification) and updates FLST_SEQ.ZT2 once.
   */
  async function installEffectsToPedal(rawItems, opts = {}) {
    if (!rawItems || !rawItems.length) throw new Error("No .ZD2 files to install.");
    const expectedTargetKey = opts.expectedTargetKey || null;
    const autoRenumber = opts.autoRenumber !== false;
    const verifyReadback = opts.verifyReadback !== false;
    const onStatus = opts.onStatus || (() => {});
    const onProgress = opts.onProgress || (() => {});
    const confirmFn = opts.confirmFn || ((m) => global.confirm(m));

    // Validate headers & CRCs locally first
    const items = rawItems.map(it => {
      const meta = parseZd2Meta(it.bytes, it.fileName);
      if (!meta.crcOk) throw new Error(`${meta.fileName}: invalid .ZD2 CRC32 checksum.`);
      return meta;
    });

    onStatus("Connecting to pedal...");
    onProgress(5);
    const client = await connectPedal();

    return await client.withSession(async (identity) => {
      if (identity && identity.unsupported) {
        throw new Error(`Connected pedal is ${identity.label}, which requires .ZIC/.ZIR assets and is not supported here.`);
      }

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
          const ok = confirmFn(
            `Could not confirm pedal model (found ${foundDesc}; expected ${expectedLabel}). Continue installing anyway?`
          );
          if (!ok) throw new Error("Install cancelled.");
        }
      }

      onStatus("Reading live FLST_SEQ.ZT2 & flash space...");
      onProgress(12);
      const du = await client.diskUsage();
      const flstExists = await client.fileCheck("FLST_SEQ.ZT2");
      if (!flstExists) throw new Error("FLST_SEQ.ZT2 not found on pedal.");
      const liveRaw = await client.fileDownload("FLST_SEQ.ZT2");
      let workingFlst = parseFlstZt2(liveRaw);
      cacheFlst(liveRaw);
      const sizes = await client.fileList();

      // Check flash space (net delta accounting for replacing existing files)
      let netBytesNeeded = 0;
      const seenNames = new Set();
      for (const it of items) {
        const upper = it.fileName.toUpperCase();
        const existingSz = (!seenNames.has(upper) && sizes.has(upper)) ? sizes.get(upper) : 0;
        seenNames.add(upper);
        netBytesNeeded += (it.bytes.length - existingSz);
      }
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
      for (const it of items) {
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
          bytes: finalBytes,
          id: finalId,
          renumberedFrom,
          replaced,
        });
      }

      // Upload each .ZD2
      const totalFiles = plan.length;
      for (let i = 0; i < totalFiles; i++) {
        const p = plan[i];
        const basePct = 18 + Math.round((i / totalFiles) * 68);
        const spanPct = Math.max(1, Math.round(68 / totalFiles));
        onStatus(`Uploading ${p.fileName} (${i + 1}/${totalFiles})...`);
        await client.fileUpload(p.fileName, p.bytes, (sent, total) => {
          onProgress(basePct + Math.round((sent / total) * spanPct * (verifyReadback ? 0.7 : 1)));
        });

        if (verifyReadback) {
          onStatus(`Verifying ${p.fileName} (${i + 1}/${totalFiles})...`);
          const rb = await client.fileDownload(p.fileName);
          if (rb.length !== p.bytes.length || crc32(rb) !== crc32(p.bytes)) {
            throw new Error(`Readback verification failed for ${p.fileName}! Flash bytes did not match.`);
          }
        }
        sizes.set(p.fileName.toUpperCase(), p.bytes.length);
        workingFlst = flstAddEffect(workingFlst, p.fileName, p.version, p.id);
      }

      onStatus("Updating FLST_SEQ.ZT2...");
      onProgress(90);
      const updatedFlstBytes = buildFlstZt2(workingFlst);
      await client.fileUpload("FLST_SEQ.ZT2", updatedFlstBytes);
      cacheFlst(updatedFlstBytes);
      const finalDu = await client.diskUsage();
      onProgress(100);

      return {
        identity,
        portName: client.input.name,
        installed: plan,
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
    parseFlstZt2,
    buildFlstZt2,
    flstEntries,
    flstAddEffect,
    flstRemoveEffect,
    parseZd2Meta,
    rewriteZd2Id,
    pickFreeId,
    parseIdentityReply,
    bytesToBase64,
    base64ToBytes,
    downloadBlob,
    cacheFlst,
    loadCachedFlst,
    ZoomMidiClient,
    connectPedal,
    installEffectsToPedal,
  };
})(typeof window !== "undefined" ? window : globalThis);
