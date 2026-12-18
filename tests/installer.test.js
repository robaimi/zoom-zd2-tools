"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { Z, fakeZd2, makePedal } = require("./pedal_sim.js");

const FLST = "FLST_SEQ.ZT2";
const STOCK = [["AG_PUSL.ZD2", 0x02000010], ["OTHER.ZD2", 0x02000020]];
const names = (p) => p.index().map(e => e.effect).sort();
const quiet = { confirmFn: () => true, backupFn: () => {} };
const install = (fileName, id, opts) =>
  Z.installEffectsToPedal([{ fileName, bytes: fakeZd2(id) }], { ...quiet, ...opts });
const uninstall = (name, opts) => Z.uninstallEffectFromPedal(name, { ...quiet, ...opts });

test("install adds one entry and keeps the rest", async () => {
  const p = makePedal(STOCK).connect();
  await install("NEW.ZD2", 0x07001234);
  assert.deepEqual(names(p), ["AG_PUSL.ZD2", "NEW.ZD2", "OTHER.ZD2"]);
  assert.deepEqual(p.files.get("NEW.ZD2"), fakeZd2(0x07001234));
});

test("install renumbers a colliding Effect ID", async () => {
  const p = makePedal(STOCK).connect();
  const res = await install("NEW.ZD2", 0x02000010);
  assert.equal(res.installed[0].renumberedFrom, 0x02000010);
  assert.equal(new Set(p.index().map(e => e.id)).size, 3);
});

test("same filename in a new category leaves one entry", async () => {
  const p = makePedal(STOCK).connect();
  await install("AG_PUSL.ZD2", 0x07001234);
  const hits = p.index().filter(e => e.effect === "AG_PUSL.ZD2");
  assert.deepEqual(hits.map(e => [e.group, e.id]), [[7, 0x07001234]]);
});

test("names that do not fit 8.3 are rejected before any write", async () => {
  for (const bad of ["PDL_RCMP (1).ZD2", "A B.ZD2", "NINECHARS.ZD2", "FX", "A.B.ZD2"]) {
    const p = makePedal(STOCK).connect();
    await assert.rejects(install(bad, 0x07001234), /8\.3/);
    assert.deepEqual(p.writes, []);
  }
  for (const ok of ["PDL_RCMP.ZD2", "ag_pusl.zd2", "A-1+.ZD2"]) Z.assertPedalFileName(ok);
});

test("incomplete index read blocks install and uninstall", async () => {
  const many = Array.from({ length: 60 }, (_, i) => [`FX${i}.ZD2`, 0x02000100 + i]);
  for (const act of [() => install("NEW.ZD2", 0x07001234), () => uninstall("FX1.ZD2")]) {
    const p = makePedal(many).connect();
    p.truncate = FLST;
    await assert.rejects(act(), /Incomplete FLST_SEQ\.ZT2 read/);
    assert.deepEqual(p.writes, []);
    assert.equal(p.index().length, 60);
  }
});

test("a bad index write is retried once", async () => {
  const p = makePedal(STOCK).connect();
  p.corrupt = FLST;
  p.corruptTimes = 1;
  await install("NEW.ZD2", 0x07001234);
  assert.equal(p.writes.filter(w => w === "PUT " + FLST).length, 2);
  assert.equal(p.index().length, 3);
});

test("an index write that stays bad is an error, even with file readback off", async () => {
  const p = makePedal(STOCK).connect();
  p.corrupt = FLST;
  await assert.rejects(install("NEW.ZD2", 0x07001234, { verifyReadback: false }), /could not be verified/);
});

test("uninstall uses the connected pedal's index", async () => {
  // Same model, different contents: the caller's list came from another unit.
  const p = makePedal([["AG_PUSL.ZD2", 0x02000010], ["BASSFX.ZD2", 0x07000001]]).connect();
  await uninstall("AG_PUSL.ZD2", { expectedKey: "g1xfour" });
  assert.deepEqual(names(p), ["BASSFX.ZD2"]);
  assert.equal(p.files.has("AG_PUSL.ZD2"), false);
});

test("uninstall refuses a different model or a missing effect", async () => {
  const b1x = makePedal(STOCK, 0x0F).connect();
  await assert.rejects(uninstall("OTHER.ZD2", { expectedKey: "g1xfour" }), /B1X FOUR/);
  assert.deepEqual(b1x.writes, []);
  const g1x = makePedal(STOCK).connect();
  await assert.rejects(uninstall("NOPE.ZD2"), /not on the connected pedal/);
  assert.deepEqual(g1x.writes, []);
});

test("MS+ uninstall removes the generated icon", async () => {
  const p = makePedal(STOCK, 0x23).connect();
  await install("NEW.ZD2", 0x07001234);
  assert.ok(p.files.has("NEW.ZIC"));
  const res = await uninstall("NEW.ZD2", { expectedKey: "ms50gp" });
  assert.deepEqual(res.removed, ["NEW.ZD2", "NEW.ZIC"]);
  assert.deepEqual(names(p), ["AG_PUSL.ZD2", "OTHER.ZD2"]);
});

test("two connected pedals are refused before any message is sent", async () => {
  const a = makePedal(STOCK);
  const b = makePedal(STOCK, 0x23);
  let sent = 0;
  for (const p of [a, b]) p.output.send = () => { sent++; };
  a.connect(b);
  await assert.rejects(install("NEW.ZD2", 0x07001234), /More than one Zoom MIDI device/);
  await assert.rejects(uninstall("OTHER.ZD2"), /More than one Zoom MIDI device/);
  await assert.rejects(Z.connectPedal(), /More than one Zoom MIDI device/);
  assert.equal(sent, 0);
});

test("an unplugged port still listed by the browser is ignored", async () => {
  const gone = makePedal(STOCK, 0x23);
  gone.input.state = gone.output.state = "disconnected";
  const p = makePedal(STOCK);
  gone.connect(p);
  await install("NEW.ZD2", 0x07001234);
  assert.equal(p.index().length, 3);
  assert.deepEqual(gone.writes, []);
});

test("replacing a file asks first, and No writes nothing", async () => {
  const p = makePedal(STOCK).connect();
  const asked = [];
  await assert.rejects(
    install("AG_PUSL.ZD2", 0x02000010, { confirmFn: (m) => { asked.push(m); return false; } }), /Nothing was written/);
  assert.equal(asked.length, 1);
  assert.match(asked[0], /AG_PUSL\.ZD2/);
  assert.deepEqual(p.writes, []);
  await install("NEW.ZD2", 0x07001234, { confirmFn: () => assert.fail("no prompt for a new file") });
});

test("an effect not marked for the connected pedal asks first", async () => {
  const p = makePedal(STOCK, 0x0F).connect(); // B1X FOUR
  let msg = "";
  const opts = { confirmFn: (m) => { msg = m; return false; } };
  await assert.rejects(install("NEW.ZD2", 0x07001234, opts), /Nothing was written/);
  assert.match(msg, /B1X FOUR/);
  assert.deepEqual(p.writes, []);
});

test("the original index is saved once, before the first write", async () => {
  const p = makePedal([["UNIQUE.ZD2", 0x02000777]]).connect();
  const original = p.files.get(FLST);
  const saved = [];
  const backupFn = (raw, name) => { saved.push({ raw, name }); assert.deepEqual(p.writes, []); };
  await install("ONE.ZD2", 0x07001111, { backupFn });
  await install("TWO.ZD2", 0x07001112, { backupFn });
  await uninstall("ONE.ZD2", { backupFn });
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0].raw, original);
  assert.match(saved[0].name, /^FLST_SEQ_g1xfour_\d{8}-\d{6}\.ZT2$/);
});

test("escapeHtml neutralises markup", () => {
  assert.doesNotMatch(Z.escapeHtml(`<img src=x onerror="a('&')">`), /[<>"']/);
});

test("TARGETS matches port_zd2.py", () => {
  const py = `import json, port_zd2 as p
print(json.dumps({k: [t["label"], t.get("clear_flags", {}), t["or_flags"], t["groups"], t["require_b2_zero"],
  t["single_screen"], t.get("requires_zic", False)] for k, t in p.TARGETS.items()}))`;
  const out = require("node:child_process").execFileSync(
    "python3", ["-B", "-c", py], { cwd: require("node:path").join(__dirname, "..") });
  const js = Object.fromEntries(Object.entries(Z.TARGETS).map(([k, t]) => [k,
    [t.label, t.clearFlags || {}, t.orFlags, t.groups, t.requireB2Zero, t.singleScreen, Boolean(t.requiresZic)]]));
  assert.deepEqual(JSON.parse(JSON.stringify(js)), JSON.parse(out));
});

test("install waits for an asynchronous confirm before replacing a file", async () => {
  const later = (v) => new Promise(r => setTimeout(() => r(v), 5));
  const p = makePedal(STOCK).connect();
  const before = new Map(p.files);
  await assert.rejects(
    install("AG_PUSL.ZD2", 0x02000010, { confirmFn: () => later(false) }), /Nothing was written/);
  assert.deepEqual(p.files, before);
  await install("AG_PUSL.ZD2", 0x02000010, { confirmFn: () => later(true) });
  assert.deepEqual(p.files.get("AG_PUSL.ZD2"), fakeZd2(0x02000010));
});
