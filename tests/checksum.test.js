// File checks: header length, block layout, checksum, and the stock files known to have a wrong one.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { Z, fakeZd2, makePedal } = require("./pedal_sim.js");

const ROOT = path.join(__dirname, "..");
const STOCK = [["AG_PUSL.ZD2", 0x02000010], ["OTHER.ZD2", 0x02000020]];
const NEW_ID = 0x07001234;

// Same change Zoom made: a later version number, old checksum.
function staleZd2(id = NEW_ID) {
  const b = fakeZd2(id);
  Z.writeAscii(b, 0x59, 4, "1.10");
  return b;
}

// Real stock files can't be in the repo, so list a synthetic one for the length of a test.
function listAsKnown(t, name, bytes) {
  Z.KNOWN_ZOOM_FILES[name] = [bytes.length, Z.crc32(bytes)];
  t.after(() => { delete Z.KNOWN_ZOOM_FILES[name]; });
}

function install(fileName, bytes, answer, opts) {
  const asked = [];
  const confirmFn = (m) => { asked.push(m); return answer; };
  const done = Z.installEffectsToPedal([{ fileName, bytes }], { backupFn: () => {}, confirmFn, ...opts });
  return { asked, done };
}

test("a known Zoom file installs unchanged, without a prompt", async (t) => {
  const bytes = staleZd2();
  listAsKnown(t, "STALE.ZD2", bytes);
  const p = makePedal(STOCK).connect();
  const { asked, done } = install("STALE.ZD2", bytes, false);
  const res = await done;
  assert.equal(res.installed[0].checksum, "known");
  assert.deepEqual(asked, []);
  assert.deepEqual(p.files.get("STALE.ZD2"), bytes);
  assert.equal(p.index().length, 3);
});

test("a known Zoom file can be uninstalled and reinstalled", async (t) => {
  const bytes = staleZd2();
  listAsKnown(t, "STALE.ZD2", bytes);
  const p = makePedal([...STOCK, ["STALE.ZD2", NEW_ID]]);
  p.files.set("STALE.ZD2", bytes);
  p.connect();
  const before = p.files.get("FLST_SEQ.ZT2");
  await Z.uninstallEffectFromPedal("STALE.ZD2", { backupFn: () => {}, confirmFn: () => true });
  assert.equal(p.files.has("STALE.ZD2"), false);
  await install("STALE.ZD2", bytes, false).done;
  assert.deepEqual(p.files.get("STALE.ZD2"), bytes);
  assert.equal(p.index().length, Z.flstEntries(Z.parseFlstZt2(before)).length);
});

test("name, size and contents must all match the list", (t) => {
  const bytes = staleZd2();
  listAsKnown(t, "STALE.ZD2", bytes);
  assert.equal(Z.checkZd2(bytes, "stale.zd2"), "known");
  const body = bytes.slice();
  body[600] ^= 1;
  const trailer = bytes.slice();
  trailer[trailer.length - 1] ^= 1;
  for (const [b, name] of [[bytes, "RENAMED.ZD2"], [bytes, "constructor"], [body, "STALE.ZD2"], [trailer, "STALE.ZD2"]]) {
    assert.throws(() => Z.checkZd2(b, name), /checksum at 0x08/);
  }
});

test("a listed name with a correct checksum is an ordinary good file", (t) => {
  listAsKnown(t, "STALE.ZD2", staleZd2());
  assert.equal(Z.checkZd2(Z.rewriteZd2Id(staleZd2(), NEW_ID), "STALE.ZD2"), "ok");
});

test("bad files are refused before connecting, and the error says why", async () => {
  const header = fakeZd2(NEW_ID);
  Z.writeU32(header, 4, 1285);
  const recut = Z.rewriteZd2Id(fakeZd2(NEW_ID).slice(0, 1000), NEW_ID);
  const cases = [
    [header, /header length at 0x04 is 1285/],
    [fakeZd2(NEW_ID).slice(0, 1000), /data blocks don't end/],
    [recut, /data blocks don't end/], // even with a valid checksum
    [staleZd2(), /checksum at 0x08 is 0x[0-9a-f]{8}, but the contents give 0x[0-9a-f]{8}/],
  ];
  for (const [bytes, why] of cases) {
    const p = makePedal(STOCK).connect();
    p.output.send = () => assert.fail("pedal contacted");
    const { asked, done } = install("BAD.ZD2", bytes, true);
    await assert.rejects(done, why);
    assert.deepEqual(asked, []);
  }
});

test("one bad file in a batch stops the whole batch", async () => {
  const p = makePedal(STOCK).connect();
  await assert.rejects(Z.installEffectsToPedal(
    [{ fileName: "GOOD.ZD2", bytes: fakeZd2(0x07001111) }, { fileName: "STALE.ZD2", bytes: staleZd2() }],
    { backupFn: () => {}, confirmFn: () => true }), /^Error: STALE/);
  assert.deepEqual(p.writes, []);
});

test("renumbering a known file asks before replacing its checksum", async (t) => {
  const bytes = staleZd2(0x02000010); // same ID as AG_PUSL
  listAsKnown(t, "STALE.ZD2", bytes);
  const p = makePedal(STOCK).connect();
  const no = install("STALE.ZD2", bytes, false);
  await assert.rejects(no.done, /Nothing was written/);
  assert.match(no.asked[0], /new, valid checksum/);
  assert.deepEqual(p.writes, []);
  await install("STALE.ZD2", bytes, true).done;
  assert.equal(Z.checkZd2(p.files.get("STALE.ZD2"), "STALE.ZD2"), "ok");
});

test("a good file that is renumbered does not mention checksums", async () => {
  makePedal(STOCK).connect();
  const { asked, done } = install("NEW.ZD2", fakeZd2(0x02000010), true);
  await done;
  assert.deepEqual(asked, []);
});

test("a cut-short file is refused at every length", () => {
  const bytes = fakeZd2(NEW_ID);
  for (let n = 0; n < bytes.length; n++) {
    assert.throws(() => Z.parseZd2Meta(bytes.subarray(0, n), "CUT.ZD2"), /data blocks don't end|not a valid/);
  }
});

test("the known-file list, checks and error messages match both CLIs", () => {
  const good = fakeZd2(NEW_ID);
  const badTag = good.slice();
  badTag[0x80] = 0;
  const badHeader = good.slice();
  badHeader[4] = 121;
  const cases = [good, badHeader, staleZd2(), good.slice(0, 1000), good.slice(0, 0x90), good.slice(0, 0x80), badTag];
  const js = cases.map(b => { try { return Z.checkZd2(b, "X.ZD2"); } catch (e) { return e.message; } });
  assert.equal(js[0], "ok");
  assert.ok(js.slice(1).every(m => m.startsWith("X.ZD2: ")), js.join("\n"));
  const py = `import base64, json, sys
import pedalize_zd2, port_zd2
cases = [base64.b64decode(c) for c in json.load(sys.stdin)]
def check(m, raw):
    try:
        return m.check_zd2(raw, "X.ZD2")
    except ValueError as e:
        return str(e)
out = [[m.KNOWN_ZOOM_FILES, [check(m, c) for c in cases]] for m in (pedalize_zd2, port_zd2)]
print(json.dumps(out))`;
  const input = JSON.stringify(cases.map(b => Buffer.from(b).toString("base64")));
  const res = JSON.parse(execFileSync("python3", ["-B", "-c", py], { cwd: ROOT, input }));
  assert.equal(Object.keys(Z.KNOWN_ZOOM_FILES).length, 10);
  for (const [list, got] of res) {
    assert.deepEqual(list, Z.KNOWN_ZOOM_FILES);
    assert.deepEqual(got, js);
  }
});

test("all three pages load the same zoom_midi.js version", () => {
  const versions = ["pedalize.html", "port.html", "loader.html"].map(f =>
    /zoom_midi\.js\?v=(\w+)/.exec(fs.readFileSync(path.join(ROOT, f), "utf8"))[1]);
  assert.equal(new Set(versions).size, 1);
});
