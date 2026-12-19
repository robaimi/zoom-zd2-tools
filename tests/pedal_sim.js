// Simulated Zoom pedal: the SysEx subset zoom_midi.js uses, plus fault injection.
// Not a model of real firmware. Contains no Zoom data.
"use strict";
require("../zoom_midi.js");
const Z = globalThis.ZoomMidi;
const HEAD = [0x52, 0x00, 0x6E, 0x60];
const OK = [...HEAD, 4, 0, 0, 0, 0, 0];
const REFUSED = [...HEAD, 4, 0x7F, 0x7F, 0x7F, 0x7F, 0x0F]; // -1. The G1X FOUR's code is known, the rest of its reply isn't.
const b128 = (n) => [0, 1, 2, 3, 4].map(i => Math.floor(n / 128 ** i) % 128);

class PedalSim {
  constructor(files, model = 0x0D) {
    this.files = new Map(Object.entries(files));
    this.model = model;
    this.writes = []; // "PUT name" / "DEL name"
    this.truncate = null; // filename whose reads stop after 512 bytes
    this.badCrc = null; // filename whose reads arrive with a wrong checksum
    this.open = null; // file left open by the last open command
    this.corrupt = null; // filename whose writes get a flipped bit
    this.corruptTimes = Infinity;
    // { name, at, via }: refuse writes of this file once `at` bytes are stored (0 = refuse to create it).
    // via "result" puts the code only in the reply to the following 0x05, not in the direct reply.
    this.refuse = null;
    this.blocks = 0; // write blocks received
    const self = this;
    this.output = { name: "ZOOM SIM", open() {}, close() {}, send: (m) => self.receive(m) };
    this.input = {
      name: "ZOOM SIM", open() {}, close() {},
      addEventListener(_t, f) { self.listener = f; },
      removeEventListener() { self.listener = null; },
    };
  }

  // Pass other sims to connect them at the same time.
  connect(...others) {
    const sims = [this, ...others];
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        requestMIDIAccess: async () => ({
          inputs: new Map(sims.map((s, i) => [`i${i}`, s.input])),
          outputs: new Map(sims.map((s, i) => [`o${i}`, s.output])),
        }),
      },
    });
    return this;
  }

  index() {
    return Z.flstEntries(Z.parseFlstZt2(this.files.get("FLST_SEQ.ZT2")));
  }

  reply(body) {
    const f = this.listener;
    queueMicrotask(() => f && f({ data: Uint8Array.from([0xF0, ...body, 0xF7]) }));
  }

  refused(stored) {
    return Boolean(this.refuse && this.refuse.name === this.cur && stored >= this.refuse.at);
  }

  replyRefused() {
    this.refusing = true;
    return this.reply(this.refuse.via === "result" ? OK : REFUSED);
  }

  receive(msg) {
    const b = Array.from(msg).slice(1, -1);
    const name = (off) => Z.readCString(Uint8Array.from(b), off, 64);
    if (b[0] === 0x7E) {
      return this.reply([0x7E, 0, 6, 2, 0x52, 0x6E, 0, this.model, 0, 0x31, 0x2E, 0x30, 0x30]);
    }
    if (b[3] !== 0x60) return this.reply(OK); // PC mode on/off
    switch (b[4]) {
      case 0x29: // disk usage
        return this.reply([...OK, ...b128(4e6), ...b128(3e6)]);
      case 0x25: // find first / file check
      case 0x26: { // find next
        if (name(7) !== "*") {
          this.mode = "check";
          this.found = this.files.has(name(7));
          return this.reply(OK);
        }
        if (b[4] === 0x25) this.listing = [...this.files.keys()];
        const next = this.listing.shift();
        if (!next) return this.reply([...HEAD, 1]);
        const p = new Uint8Array(34);
        p.set([...HEAD, 4]);
        Z.writeAscii(p, 14, 12, next);
        p.set(b128(this.files.get(next).length), 29);
        return this.reply(p);
      }
      case 0x24: // delete
        if (!this.files.delete(name(5))) return this.reply(REFUSED); // nothing to delete, as on the G1X FOUR
        this.writes.push("DEL " + name(5));
        return this.reply(OK);
      case 0x20: // open
        this.cur = this.open = name(15);
        if (b[5] === 2) {
          this.mode = "read"; this.pos = 0; this.armed = false;
        } else {
          this.mode = "write";
          this.refusing = false;
          if (this.refused(0)) return this.replyRefused();
          this.files.set(this.cur, new Uint8Array(0));
          this.writes.push("PUT " + this.cur);
          this.flip = this.corrupt === this.cur && this.corruptTimes-- > 0;
        }
        return this.reply(OK);
      case 0x23: { // write block
        this.blocks++;
        if (this.refusing || this.refused(this.files.get(this.cur).length)) return this.replyRefused();
        const block = Z.unpack7(Uint8Array.from(b.slice(15, -5)), b[10] + (b[11] << 7));
        const old = this.files.get(this.cur);
        const out = new Uint8Array(old.length + block.length);
        out.set(old);
        out.set(block, old.length);
        if (this.flip) { out[old.length] ^= 1; this.flip = false; }
        this.files.set(this.cur, out);
        return this.reply(OK);
      }
      case 0x21: // close
        this.open = null;
        return this.reply(OK);
      case 0x22: // request read block
        this.armed = true;
        return this.reply(OK);
      case 0x05: // fetch result
        if (this.mode === "check") {
          return this.reply([...HEAD, 4, 0, ...Array(5).fill(this.found ? 0 : 1)]);
        }
        if (this.mode === "read" && this.armed) {
          this.armed = false;
          let data = this.files.get(this.cur);
          if (this.truncate === this.cur) data = data.subarray(0, 512);
          const c = data.subarray(this.pos, this.pos + 512);
          this.pos += c.length;
          const crc = Z.encodeCrc5(c);
          if (this.badCrc === this.cur) crc[0] ^= 1;
          return this.reply([...HEAD, 4, 0, 0, 0, c.length & 127, c.length >> 7, ...Z.pack7(c), ...crc]);
        }
        return this.reply(this.mode === "write" && this.refusing ? REFUSED : OK);
      default:
        return this.reply(OK);
    }
  }
}

// Minimal .ZD2-shaped file: valid header, one data block, trailer and CRC. No DSP code.
function fakeZd2(id, displayName = "TestFX") {
  const b = new Uint8Array(1200).fill(0xA5);
  b.fill(0, 0, 0x80);
  Z.writeU32(b, 4, 120);
  Z.writeAscii(b, 0x80, 4, "DATA");
  Z.writeU32(b, 0x84, b.length - 16 - 0x88);
  Z.writeAscii(b, 0, 4, "ZDLF");
  Z.writeAscii(b, 0x59, 4, "1.00");
  b[0x0C] = 0x87; b[0x10] = 0x01; b[0x18] = 0x80; // marked for G1X FOUR and MS+
  b[0x5F] = id >>> 24;
  Z.writeAscii(b, 0x64, 10, displayName);
  return Z.rewriteZd2Id(b, id);
}

function makeIndex(entries) {
  let parsed = { headerName: "FLST_SEQ", origLength: 8502, groups: [] };
  for (const [name, id] of entries) parsed = Z.flstAddEffect(parsed, name, "1.00", id);
  return Z.buildFlstZt2(parsed);
}

function makePedal(entries, model) {
  const files = { "FLST_SEQ.ZT2": makeIndex(entries) };
  for (const [name, id] of entries) files[name] = fakeZd2(id);
  return new PedalSim(files, model);
}

module.exports = { Z, PedalSim, fakeZd2, makeIndex, makePedal };
