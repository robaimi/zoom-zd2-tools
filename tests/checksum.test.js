// Files whose header checksum doesn't match: known stock files, unknown files and cut-short files.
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
  assert.equal(Z.checkZd2(bytes, "RENAMED.ZD2"), "mismatch");
  assert.equal(Z.checkZd2(bytes, "constructor"), "mismatch");
  const damaged = bytes.slice();
  damaged[600] ^= 1;
  assert.equal(Z.checkZd2(damaged, "STALE.ZD2"), "mismatch");
  const trailer = bytes.slice();
  trailer[trailer.length - 1] ^= 1;
  assert.equal(Z.checkZd2(trailer, "STALE.ZD2"), "mismatch");
});

test("an unknown mismatch asks first, and Cancel writes nothing", async () => {
  const p = makePedal(STOCK).connect();
  const { asked, done } = install("STALE.ZD2", staleZd2(), false);
  await assert.rejects(done, /Nothing was written/);
  assert.equal(asked.length, 1);
  assert.match(asked[0], /STALE\.ZD2/);
  assert.match(asked[0], /may be damaged/);
  assert.deepEqual(p.writes, []);
});

test("an unknown mismatch installs unchanged after OK", async () => {
  const p = makePedal(STOCK).connect();
  const bytes = staleZd2();
  await install("STALE.ZD2", bytes, true).done;
  assert.deepEqual(p.files.get("STALE.ZD2"), bytes);
});

test("one bad file in a batch is named, and Cancel installs none of them", async () => {
  const p = makePedal(STOCK).connect();
  const asked = [];
  await assert.rejects(Z.installEffectsToPedal(
    [{ fileName: "GOOD.ZD2", bytes: fakeZd2(0x07001111) }, { fileName: "STALE.ZD2", bytes: staleZd2() }],
    { backupFn: () => {}, confirmFn: (m) => { asked.push(m); return false; } }), /Nothing was written/);
  assert.match(asked[0], /STALE/);
  assert.doesNotMatch(asked[0], /GOOD/);
  assert.deepEqual(p.writes, []);
});

test("renumbering never corrects a checksum without asking, even for a known file", async (t) => {
  const bytes = staleZd2(0x02000010); // same ID as AG_PUSL
  for (const known of [false, true]) {
    if (known) listAsKnown(t, "STALE.ZD2", bytes);
    const p = makePedal(STOCK).connect();
    const no = install("STALE.ZD2", bytes, false);
    await assert.rejects(no.done, /Nothing was written/);
    assert.match(no.asked[0], /new, valid checksum/);
    assert.equal(/may be damaged/.test(no.asked[0]), !known);
    assert.deepEqual(p.writes, []);
    await install("STALE.ZD2", bytes, true).done;
    assert.equal(Z.checkZd2(p.files.get("STALE.ZD2"), "STALE.ZD2"), "ok");
  }
});

test("a good file that is renumbered does not mention checksums", async () => {
  makePedal(STOCK).connect();
  const { asked, done } = install("NEW.ZD2", fakeZd2(0x02000010), true);
  await done;
  assert.deepEqual(asked, []);
});

test("a cut-short file is refused at every length, before connecting", async () => {
  const bytes = fakeZd2(NEW_ID);
  for (let n = 0; n < bytes.length; n++) {
    assert.throws(() => Z.parseZd2Meta(bytes.subarray(0, n), "CUT.ZD2"), /cut short|not a valid/);
  }
  const p = makePedal(STOCK).connect();
  p.output.send = () => assert.fail("pedal contacted");
  const { asked, done } = install("CUT.ZD2", bytes.slice(0, 1000), true);
  await assert.rejects(done, /cut short/);
  assert.deepEqual(asked, []);
});

test("a cut-short file is refused even if its checksum was recomputed", () => {
  const cut = Z.rewriteZd2Id(fakeZd2(NEW_ID).slice(0, 1000), NEW_ID);
  assert.throws(() => Z.checkZd2(cut, "CUT.ZD2"), /cut short/);
});

test("Pedalize and Cross-Load ask only about an unknown mismatch", () => {
  const asked = [];
  const no = (m) => { asked.push(m); return false; };
  assert.equal(Z.confirmSourceChecksum("A.ZD2", "ok", no), true);
  assert.equal(Z.confirmSourceChecksum("A.ZD2", "known", no), true);
  assert.equal(Z.confirmSourceChecksum("A.ZD2", "mismatch", no), false);
  assert.equal(asked.length, 1);
});

test("the known-file list and checks match both CLIs", () => {
  const good = fakeZd2(NEW_ID);
  const badTag = good.slice();
  badTag[0x80] = 0;
  const cases = [good, staleZd2(), good.slice(0, 1000), good.slice(0, 0x90), good.slice(0, 0x80), badTag];
  const js = cases.map(b => { try { return Z.checkZd2(b, "X.ZD2"); } catch { return "refused"; } });
  assert.deepEqual(js, ["ok", "mismatch", "refused", "refused", "refused", "refused"]);
  const py = `import base64, json, sys
import pedalize_zd2, port_zd2
cases = [base64.b64decode(c) for c in json.load(sys.stdin)]
def check(m, raw):
    try:
        return m.check_zd2(raw, "X.ZD2")
    except ValueError:
        return "refused"
out = [[m.KNOWN_ZOOM_FILES, [check(m, c) for c in cases]] for m in (pedalize_zd2, port_zd2)]
print(json.dumps(out))`;
  const input = JSON.stringify(cases.map(b => Buffer.from(b).toString("base64")));
  const res = JSON.parse(execFileSync("python3", ["-B", "-c", py], { cwd: ROOT, input }));
  assert.equal(Object.keys(Z.KNOWN_ZOOM_FILES).length, 9);
  for (const [list, got] of res) {
    assert.deepEqual(list, Z.KNOWN_ZOOM_FILES);
    assert.deepEqual(got, js);
  }
});

test("all three pages load the same zoom_midi.js version", () => {
  const versions = ["index.html", "port.html", "loader.html"].map(f =>
    /zoom_midi\.js\?v=(\w+)/.exec(fs.readFileSync(path.join(ROOT, f), "utf8"))[1]);
  assert.equal(new Set(versions).size, 1);
});
