// Cross-Load: Effect ID, category and warning rules, and port.html against port_zd2.py.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const { Z } = require("./pedal_sim.js");
const { loadPortPage, portOnPage } = require("./port_page.js");

const page = loadPortPage();

// A1X FOUR-style file: FOUR bit and acoustic flag only, with an INFO block.
function a1xZd2(id, b0 = 0x02) {
  const b = new Uint8Array(400);
  Z.writeAscii(b, 0, 4, "ZDLF");
  Z.writeU32(b, 4, 120);
  b[0x0C] = b0;
  b[0x12] = 1;
  b[0x5F] = id >>> 24;
  Z.writeAscii(b, 0x64, 10, "TestFX");
  Z.writeAscii(b, 0x80, 4, "INFO");
  Z.writeU32(b, 0x84, b.length - 16 - 0x88);
  return Z.rewriteZd2Id(b, id);
}
const port = (id, target, opts) => portOnPage(page, a1xZd2(id), "X.ZD2", target, opts);

test("G1X FOUR keeps original IDs with a tested or stock second byte", () => {
  for (const id of [0x02000071, 0x02400030, 0x01a01000, 0x02800010, 0x02ff0010]) {
    const r = port(id, "g1xfour");
    assert.equal(r.id, id);
    assert.equal(Z.readU32(r.out, 0x60), id);
  }
});

test("G1X FOUR renumbers other second bytes, and auto-picked IDs stay in the 0x00 range", () => {
  const auto = (id, group) => id >>> 16 === group << 8 && (id & 0xFFFF) >= 0x1000 && (id & 0xFFFF) < 0x8000;
  for (const id of [0x02080010, 0x02090010, 0x02890010]) assert.ok(auto(port(id, "g1xfour").id, 0x02));
  assert.ok(auto(port(0x02400030, "g1xfour", { used: new Set([0x02400030]) }).id, 0x02)); // collision
  assert.ok(auto(port(0x02400030, "g1xfour", { group: 0x07 }).id, 0x07)); // moved
  assert.throws(() => port(0x02000010, "g1xfour", { id: 0x02080010 }), /Byte 2/);
});

test("G1 FOUR still requires a zero second byte", () => {
  for (const id of [0x02400030, 0x01a01000]) assert.equal((port(id, "g1four").id >>> 16) & 0xFF, 0);
  assert.throws(() => port(0x02400030, "g1four", { id: 0x02400030 }), /must be 0x00 for G1 FOUR/);
});

test("AG MODEL effects keep their category and ID on G1X FOUR only", () => {
  const g1x = port(0x144000a0, "g1xfour");
  assert.deepEqual([g1x.group, g1x.id, g1x.out[0x5F]], [0x14, 0x144000a0, 0x14]);
  for (const t of ["g1four", "ms50gp"]) assert.equal(port(0x144000a0, t).group, 0x02);
});

test("moving an AG MODEL effect to FILTER by hand gives the same ID as before", () => {
  // crc32("144000a0:port:02") % 0x7000 + 0x02001000, as earlier versions picked by default.
  const seed = new TextEncoder().encode("144000a0:port:02");
  assert.equal(port(0x144000a0, "g1xfour", { group: 0x02 }).id, 0x02001000 + Z.crc32(seed) % 0x7000);
});

test("the stock flag pattern is still written for G1X FOUR", () => {
  const { out } = port(0x02400030, "g1xfour");
  assert.deepEqual([out[0x0C] & 0x02, out[0x10], out[0x18]], [0x02, 1, 0x80]);
});

test("the MDL_* warning on MS+ gives the tested result", () => {
  for (const [t, untested] of [["ms50gp", false], ["ms60bp", true], ["ms70cdrp", true]]) {
    const [w, ...rest] = port(0x144000a0, t).warnings;
    assert.equal(rest.length, 0);
    assert.match(w, /work on the MS-50G\+, including their body FIR\. Most mix it in below the direct sound/);
    assert.equal(/Not tested on/.test(w), untested);
  }
  assert.deepEqual(port(0x144000a0, "g1xfour").warnings, []);
});

test("the knob screen warning goes by 0x58, not the filename, in port.html and port_zd2.py", () => {
  const file = (knobs, screens) => {
    const text = JSON.stringify({ Parameters: Array.from({ length: knobs }, (_, i) => ({ name: `K${i}` })) });
    const b = new Uint8Array(0x88 + text.length + 16);
    b.set(a1xZd2(0x02000071).subarray(0, 0x80));
    b[0x58] = screens;
    Z.writeAscii(b, 0x80, 4, "PRME");
    Z.writeU32(b, 0x84, text.length);
    Z.writeAscii(b, 0x88, text.length, text);
    return b;
  };
  // knobs, screens, filename, target, warns
  const cases = [[4, 1, "X.ZD2", "g1xfour", false], [8, 2, "X.ZD2", "g1xfour", false], [12, 3, "X.ZD2", "g1xfour", false],
    [8, 1, "X.ZD2", "g1xfour", true], [8, 1, "X1U.ZD2", "g1xfour", true], [9, 2, "X.ZD2", "g1xfour", true],
    [12, 1, "X.ZD2", "ms50gp", false]];
  const js = cases.map(([k, s, name, t]) => page.compatibilityWarnings(file(k, s), name, t, null));
  cases.forEach((c, i) => assert.equal(js[i].some(w => /0x58/.test(w)), c[4], c.join()));
  const py = `import base64, json, sys, port_zd2 as p
print(json.dumps([p.compatibility_warnings(base64.b64decode(b), n, t) for b, n, t in json.load(sys.stdin)]))`;
  const input = JSON.stringify(cases.map(([k, s, name, t]) => [Buffer.from(file(k, s)).toString("base64"), name, t]));
  assert.deepEqual(js, JSON.parse(execFileSync("python3", ["-B", "-c", py], { cwd: path.join(__dirname, ".."), input })));
});

test("port.html and port_zd2.py write the same bytes and pick the same ID, reason and MDL_* warning", () => {
  const cases = [];
  for (const id of [0x02000071, 0x02400030, 0x01a01000, 0x02080010, 0x144000a0, 0x0b400010]) {
    for (const t of Object.keys(Z.TARGETS)) cases.push([id, t]);
  }
  const js = cases.map(([id, t]) => {
    const r = port(id, t);
    return [Buffer.from(r.out).toString("base64"), r.id, r.reason, r.warnings.filter(w => /body FIR/.test(w))];
  });
  const py = `import base64, json, sys, port_zd2 as p
out = []
for raw, t in json.load(sys.stdin):
    raw = base64.b64decode(raw)
    b, m = p.port_zd2(raw, t)
    out.append([base64.b64encode(b).decode(), m["new_id"], m["id_reason"],
                [w for w in p.compatibility_warnings(raw, "X.ZD2", t) if "body FIR" in w]])
print(json.dumps(out))`;
  const input = JSON.stringify(cases.map(([id, t]) => [Buffer.from(a1xZd2(id)).toString("base64"), t]));
  const res = JSON.parse(execFileSync("python3", ["-B", "-c", py], { cwd: path.join(__dirname, ".."), input }));
  assert.deepEqual(js, res);
});
