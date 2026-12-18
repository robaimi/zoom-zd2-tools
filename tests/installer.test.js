"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { Z, fakeZd2, makePedal } = require("./pedal_sim.js");

const FLST = "FLST_SEQ.ZT2";
const STOCK = [["AG_PUSL.ZD2", 0x02000010], ["OTHER.ZD2", 0x02000020]];
const names = (p) => p.index().map(e => e.effect).sort();
const install = (fileName, id, opts) =>
  Z.installEffectsToPedal([{ fileName, bytes: fakeZd2(id) }], opts);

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
  for (const act of [() => install("NEW.ZD2", 0x07001234), () => Z.uninstallEffectFromPedal("FX1.ZD2")]) {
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
  await Z.uninstallEffectFromPedal("AG_PUSL.ZD2", { expectedKey: "g1xfour" });
  assert.deepEqual(names(p), ["BASSFX.ZD2"]);
  assert.equal(p.files.has("AG_PUSL.ZD2"), false);
});

test("uninstall refuses a different model or a missing effect", async () => {
  const b1x = makePedal(STOCK, 0x0F).connect();
  await assert.rejects(Z.uninstallEffectFromPedal("OTHER.ZD2", { expectedKey: "g1xfour" }), /B1X FOUR/);
  assert.deepEqual(b1x.writes, []);
  const g1x = makePedal(STOCK).connect();
  await assert.rejects(Z.uninstallEffectFromPedal("NOPE.ZD2"), /not on the connected pedal/);
  assert.deepEqual(g1x.writes, []);
});

test("MS+ uninstall removes the generated icon", async () => {
  const p = makePedal(STOCK, 0x23).connect();
  await install("NEW.ZD2", 0x07001234);
  assert.ok(p.files.has("NEW.ZIC"));
  const res = await Z.uninstallEffectFromPedal("NEW.ZD2", { expectedKey: "ms50gp" });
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
  await assert.rejects(Z.uninstallEffectFromPedal("OTHER.ZD2"), /More than one Zoom MIDI device/);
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
