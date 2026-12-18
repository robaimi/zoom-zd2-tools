"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { Z, makeIndex, makePedal, fakeZd2 } = require("./pedal_sim.js");

const FLST = "FLST_SEQ.ZT2";
const A = ["AG_PUSL.ZD2", 0x02000010];
const B = ["OTHER.ZD2", 0x02000020];
const C = ["DELAY1.ZD2", 0x08000030];
const G1X = "FLST_SEQ_g1xfour_20261218-090000.ZT2";
const MS50 = "FLST_SEQ_ms50gp_20261218-090000.ZT2";
const REC = 26;
const FIRST = 78; // first category record

// Restore with a recorded prompt and recorded downloads.
async function restore(bytes, { name = G1X, yes = true } = {}) {
  const log = { prompts: [], saved: [] };
  const run = Z.restoreFlstToPedal(name, bytes, {
    confirmFn: (m) => { log.prompts.push(m); return yes; },
    backupFn: (raw, file) => log.saved.push({ raw, file }),
  });
  log.result = await run.catch(e => { log.error = e; });
  return log;
}
const edit = (bytes, fn) => { const out = Uint8Array.from(bytes); fn(out); return out; };

test("restore writes the backup byte for byte and reports the changes", async () => {
  const backup = makeIndex([A, B]);
  const p = makePedal([A, C]).connect();
  p.files.set(B[0], fakeZd2(B[1]));
  const before = p.files.get(FLST);
  const r = await restore(backup);
  assert.equal(r.error, undefined);
  assert.deepEqual(p.files.get(FLST), backup);
  assert.deepEqual(r.result.added, [B[0]]);
  assert.deepEqual(r.result.removed, [C[0]]);
  assert.equal(r.prompts.length, 1);
  assert.match(r.prompts[0], /Added to the index \(1\):\nOTHER\.ZD2/);
  assert.match(r.prompts[0], /Removed from the index \(1\):\nDELAY1\.ZD2/);
  assert.match(r.prompts[0], /WARNING: on the pedal but not installed according to this backup \(1\):\nDELAY1\.ZD2/);
  assert.doesNotMatch(r.prompts[0], /model/);
  assert.deepEqual(r.saved.map(s => s.raw), [before]);
  assert.match(r.saved[0].file, /^FLST_SEQ_g1xfour_\d{8}-\d{6}\.ZT2$/);
  assert.deepEqual(p.writes.filter(w => !w.endsWith(FLST)), []);
});

test("restore reports a changed Effect ID", async () => {
  makePedal([A]).connect();
  const r = await restore(makeIndex([[A[0], 0x02000099]]));
  assert.match(r.prompts[0], /AG_PUSL\.ZD2: 0x02000010 to 0x02000099/);
});

test("restoring the same index says nothing changes", async () => {
  makePedal([A, B]).connect();
  const r = await restore(makeIndex([A, B]));
  assert.equal(r.error, undefined);
  assert.match(r.prompts[0], /same as in the current index/);
  assert.doesNotMatch(r.prompts[0], /WARNING/);
});

test("restore works when the current index is missing, damaged or incomplete", async () => {
  const unclosed = edit(makeIndex([A, B, ["D1.ZD2", 0x02000041]]), b => b.fill(0, FIRST + REC * 4, FIRST + REC * 5));
  const cases = {
    missing: { hit: p => p.files.delete(FLST) },
    empty: { hit: p => p.files.set(FLST, new Uint8Array(0)) },
    short: { hit: p => p.files.set(FLST, p.files.get(FLST).slice(0, 1024)), saved: 1 },
    garbage: { hit: p => p.files.set(FLST, new Uint8Array(8502).fill(0xA5)) },
    unclosed: { hit: p => p.files.set(FLST, unclosed), saved: 1 },
    "read stops early": { hit: p => { p.truncate = FLST; }, stuck: true },
    "read checksum error": { hit: p => { p.badCrc = FLST; }, stuck: true },
  };
  for (const [label, c] of Object.entries(cases)) {
    const backup = makeIndex([A, B]);
    const p = makePedal([A, B]).connect();
    c.hit(p);
    if (c.stuck) { // The fault clears once the index is rewritten.
      const { receive } = p;
      p.receive = function (m) {
        if (m[5] === 0x24) this.truncate = this.badCrc = null;
        return receive.call(this, m);
      };
    }
    const r = await restore(backup);
    assert.equal(r.error, undefined, label);
    assert.deepEqual(p.files.get(FLST), backup, label);
    assert.match(r.prompts[0], /missing or damaged, so changes cannot be listed/, label);
    assert.equal(r.saved.length, c.saved || 0, label);
    for (const s of r.saved) assert.match(s.file, /_DAMAGED\.ZT2$/, label);
    assert.equal(r.result.currentReadable, false, label);
  }
});

test("a failed download closes the file on the pedal", async () => {
  const p = makePedal([A]).connect();
  p.badCrc = FLST;
  const client = await Z.connectPedal();
  await client.withSession(async () => {
    await assert.rejects(client.fileDownload(FLST), /Checksum mismatch/);
    assert.equal(p.open, null);
  });
});

test("restore refuses a backup whose effects are not on the pedal and names them", async () => {
  const p = makePedal([A]).connect();
  const r = await restore(makeIndex([A, B, C]));
  assert.match(r.error.message, /2 installed effects that are not on the pedal: OTHER\.ZD2, DELAY1\.ZD2\. Nothing was written\.$/);
  assert.deepEqual([r.prompts, r.saved, p.writes], [[], [], []]);
});

test("entries the current index already lists without a file are kept", async () => {
  const p = makePedal([A, B]).connect();
  p.files.delete(B[0]);
  const same = makeIndex([A, B]);
  const r = await restore(same);
  assert.equal(r.error, undefined);
  assert.match(r.prompts[0], /Kept in the index, although the pedal lists no file for it \(1\):\nOTHER\.ZD2/);
  assert.deepEqual(p.files.get(FLST), same);
  // Not covered by that: another effect with no file, or the same name with another ID.
  for (const bad of [[A, B, C], [A, [B[0], 0x02000099]]]) {
    p.writes = [];
    const refused = await restore(makeIndex(bad));
    assert.match(refused.error.message, /lists 1 installed effect that is not on the pedal/);
    assert.deepEqual(p.writes, []);
  }
});

test("BPM_MDL is kept without a file even when the index is unreadable", async () => {
  const bpm = ["BPM_MDL.ZD2", 0x07000ff0];
  const p = makePedal([A], 0x23).connect();
  p.files.delete(FLST);
  const r = await restore(makeIndex([A, B, bpm]), { name: MS50 });
  assert.equal(r.error, undefined);
  assert.deepEqual(r.result.omitted, [B[0]]);
  assert.deepEqual(r.result.fileless, [bpm[0]]);
  assert.deepEqual(p.index().map(e => e.effect).sort(), [A[0], bpm[0]]);
});

test("with an unreadable index, missing effects are named and left out", async () => {
  const marked = edit(makeIndex([A, B, C]), b => { b[FIRST + REC + 24] = 0x5A; }); // byte the parser ignores
  const expected = edit(makeIndex([A, C]), b => { b[FIRST + REC + 24] = 0x5A; });
  for (const yes of [false, true]) {
    const p = makePedal([A, C]).connect();
    p.files.delete(FLST);
    const r = await restore(marked, { yes });
    assert.match(r.prompts[0], /\(2 installed effects\)/);
    assert.match(r.prompts[0], /left out of the restored index \(1\):\nOTHER\.ZD2/);
    if (!yes) {
      assert.match(r.error.message, /Nothing was written/);
      assert.deepEqual(p.writes, []);
      continue;
    }
    assert.equal(r.error, undefined);
    assert.deepEqual(r.result.omitted, [B[0]]);
    assert.deepEqual(p.files.get(FLST), expected); // other records keep their exact bytes
  }
});

test("effects are not left out when the model is unconfirmed or nothing would remain", async () => {
  const cases = [
    [[A], 0x0D, "FLST_SEQ.ZT2", /filename names this model/],
    [[A], 0x7F, G1X, /filename names this model/],
    [[C], 0x0D, G1X, /AG_PUSL\.ZD2, OTHER\.ZD2\. Nothing was written\.$/],
  ];
  for (const [onPedal, model, name, why] of cases) {
    const p = makePedal(onPedal, model).connect();
    p.files.delete(FLST);
    const r = await restore(makeIndex([A, B]), { name });
    assert.match(r.error.message, why);
    assert.deepEqual([r.prompts, p.writes], [[], []]);
  }
});

test("a failed uninstall can be recovered, and the effect installed again", async () => {
  const p = makePedal([A, ["GONE.ZD2", 0x07000888]]).connect();
  const saved = [];
  p.corrupt = FLST;
  await assert.rejects(Z.uninstallEffectFromPedal("GONE.ZD2", { backupFn: (raw, name) => saved.push({ raw, name }) }), /could not be verified/);
  p.corrupt = null;
  assert.equal(p.files.has("GONE.ZD2"), false);
  const r = await restore(saved[0].raw, { name: saved[0].name });
  assert.equal(r.error, undefined);
  assert.deepEqual(r.result.omitted, ["GONE.ZD2"]);
  await Z.installEffectsToPedal([{ fileName: "GONE.ZD2", bytes: fakeZd2(0x07000888) }], { confirmFn: () => true, backupFn: () => {} });
  assert.deepEqual(p.index().map(e => e.effect).sort(), ["AG_PUSL.ZD2", "GONE.ZD2"]);
});

test("effects the backup marks as not installed need no file, and are flagged if one is there", async () => {
  const backup = edit(makeIndex([A, B, C]), b => {
    for (let o = 0; o < b.length; o += REC) {
      if ([B[0], C[0]].includes(Z.readCString(b, o, 12))) b[o + 18] = 0;
    }
  });
  makePedal([A, B]).connect();
  const r = await restore(backup);
  assert.equal(r.error, undefined);
  assert.match(r.prompts[0], /not installed according to this backup \(1\):\nOTHER\.ZD2/);
});

test("an invalid backup is rejected before connecting", async () => {
  const good = makeIndex([A, B, C]);
  Z.validateFlst(good);
  // Records after the header: 0 open, 1 A, 2 B, 3 close, 4 open, 5 C, 6 close
  const at = (n) => FIRST + REC * n;
  const bad = {
    "not an index": [new Uint8Array(8502).fill(0x41), /header/],
    empty: [new Uint8Array(0), /0 B/],
    short: [good.slice(0, 4096), /4096 B/],
    "partial record": [Uint8Array.from([...good, 0]), /26-byte/],
    "header not closed": [edit(good, b => { b[52] = 0; }), /header/],
    "category not closed": [edit(good, b => b.copyWithin(at(3), at(4), at(8))), /not closed/],
    "last category cut off": [edit(good, b => b.fill(0, at(6))), /unreadable entry/],
    "closed as another category": [edit(good, b => { b[at(3) + 4] = 9; }), /closed as/],
    "category start lost": [edit(good, b => b.fill(0, at(4), at(5))), /no start/],
    "bad filename": [edit(good, b => { b[at(1)] = 0x01; }), /unreadable entry/],
    "ID in wrong category": [edit(good, b => { b[at(1) + 22] = 7; }), /listed in FILTER/],
    "same file twice": [edit(good, b => b.copyWithin(at(2), at(1), at(2))), /listed twice/],
    "no effects": [makeIndex([]), /no categories/],
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { requestMIDIAccess: () => assert.fail("must not connect") },
  });
  for (const [label, [bytes, why]] of Object.entries(bad)) {
    const r = await restore(bytes);
    assert.match(r.error && r.error.message, why, label);
    assert.match(r.error.message, /Not a usable FLST_SEQ\.ZT2/, label);
  }
});

test("cancelling a restore writes nothing and saves nothing", async () => {
  for (const damage of [false, true]) {
    const p = makePedal([A, C]).connect();
    if (damage) p.files.delete(FLST);
    const before = new Map(p.files);
    const r = await restore(makeIndex([A]), { yes: false });
    assert.match(r.error.message, /cancelled\. Nothing was written/);
    assert.equal(r.prompts.length, 1);
    assert.deepEqual([r.saved, p.writes], [[], []]);
    assert.deepEqual(p.files, before);
  }
});

test("a shared Effect ID is accepted, with a warning unless the pedal already has it", async () => {
  const dup = [["GLAMCOMP.ZD2", 0x01000060], ["LMT1176.ZD2", 0x01000060]];
  const warning = /share an Effect ID \(1\):\n0x01000060: GLAMCOMP\.ZD2, LMT1176\.ZD2/;
  const backup = makeIndex(dup);
  for (const state of ["same", "fixed", "missing"]) {
    const p = makePedal(dup, 0x23).connect();
    if (state === "fixed") p.files.set(FLST, makeIndex([dup[0], [dup[1][0], 0x01000061]]));
    if (state === "missing") p.files.delete(FLST);
    const r = await restore(backup, { name: MS50 });
    assert.equal(r.error, undefined, state);
    assert.deepEqual(p.files.get(FLST), backup, state);
    if (state === "same") assert.doesNotMatch(r.prompts[0], /WARNING/);
    else assert.match(r.prompts[0], warning, state);
  }
});

test("a backup named for another model is refused", async () => {
  const p = makePedal([A], 0x23).connect();
  const r = await restore(makeIndex([A]), { name: G1X });
  assert.match(r.error.message, /saved from G1X FOUR, but the connected pedal is MS-50G\+/);
  assert.deepEqual([r.prompts, p.writes], [[], []]);
  assert.equal((await restore(makeIndex([A]), { name: MS50 })).error, undefined);
});

test("an unknown backup or pedal model is called out in the prompt", async () => {
  makePedal([A], 0x23).connect();
  const unnamed = await restore(makeIndex([A]), { name: "FLST_SEQ.ZT2" });
  assert.match(unnamed.prompts[0], /does not say which model.*saved from this MS-50G\+/);
  makePedal([A], 0x7F).connect();
  const unknown = await restore(makeIndex([A]), { name: G1X });
  assert.match(unknown.prompts[0], /could not be confirmed\. This backup is from G1X FOUR/);
});

test("backup names carry the model, including browser duplicate names", () => {
  const name = Z.flstBackupName({ key: "ms50gp" });
  assert.equal(Z.flstBackupModelKey(name), "ms50gp");
  assert.equal(Z.flstBackupModelKey(name.replace(".ZT2", " (1).ZT2")), "ms50gp");
  for (const n of [Z.flstBackupName(null), "FLST_SEQ.ZT2", "FLST_SEQ (1).ZT2", "FLST_SEQ_constructor_20261218-090000.ZT2"]) {
    assert.equal(Z.flstBackupModelKey(n), null, n);
  }
});

test("a restore that cannot be verified is an error", async () => {
  const p = makePedal([A]).connect();
  p.corrupt = FLST;
  const r = await restore(makeIndex([A]));
  assert.match(r.error.message, /could not be verified/);
});

test("a backup saved by an install can be restored after the index is damaged", async () => {
  const p = makePedal([A, ["KEEP.ZD2", 0x07000777]]).connect();
  const saved = [];
  p.corrupt = FLST;
  await assert.rejects(Z.installEffectsToPedal([{ fileName: "NEW.ZD2", bytes: fakeZd2(0x07001234) }], {
    confirmFn: () => true, backupFn: (raw, name) => saved.push({ raw, name }),
  }), /Restore your FLST_SEQ\.ZT2 backup/);
  p.corrupt = null;
  const r = await restore(saved[0].raw, { name: saved[0].name });
  assert.equal(r.error, undefined);
  assert.deepEqual(p.files.get(FLST), saved[0].raw);
  assert.deepEqual(r.result.unlisted, ["NEW.ZD2"]);
});

// The loader answers prompts from an in-page dialog, so confirmFn may return a promise.
test("restore waits for an asynchronous confirm and honours yes and no", async () => {
  const later = (v) => new Promise(r => setTimeout(() => r(v), 5));
  for (const yes of [true, false]) {
    const p = makePedal([A, C]).connect();
    const backup = makeIndex([A, B]);
    p.files.set(B[0], fakeZd2(B[1]));
    const run = Z.restoreFlstToPedal(G1X, backup, { confirmFn: () => later(yes), backupFn: () => {} });
    if (yes) {
      await run;
      assert.deepEqual(p.files.get(FLST), backup);
    } else {
      await assert.rejects(run, /cancelled\. Nothing was written/);
      assert.deepEqual(p.writes, []);
    }
  }
});

test("the loader no longer uses the browser's native confirm()", () => {
  const fs = require("node:fs");
  const loader = fs.readFileSync(__dirname + "/../loader.html", "utf8");
  assert.doesNotMatch(loader, /(^|[^\w.])confirm\(/m);
  const lib = fs.readFileSync(__dirname + "/../zoom_midi.js", "utf8");
  const bare = lib.split("\n").filter(l => /confirmFn\(/.test(l) && !/await confirmFn\(|const confirmFn =/.test(l));
  assert.deepEqual(bare, [], "every confirmFn call must be awaited");
});
