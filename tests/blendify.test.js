// Blendify: blendify.html against blendify_zd2.py, what it accepts, and what it changes.
// Zoom's files can't be in the repo, so this uses a made-up effect with the same layout and random "code".
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadBlendifyPage } = require("./blendify_page.js");

const Z = globalThis.ZoomMidi;
const ROOT = path.join(__dirname, "..");
const enc = new TextEncoder();
const BLOCK_WORDS = { 0x26DC: [3, 4, 5, 6], 0x28FC: [0, 1, 2, 3, 4, 5], 0x271C: [0, 1, 2, 3, 4] };

function random(seed) {
  let s = seed;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

const TEXT = (() => {
  const r = random(7), b = new Uint8Array(10656);
  for (let i = 0; i < b.length; i++) b[i] = r() * 256;
  for (const off of Object.keys(BLOCK_WORDS)) b[Number(off) + 3] |= 0xE0;
  return b;
})();

function constSection(model, seed) {
  const r = random(seed), b = new Uint8Array(6416), v = new DataView(b.buffer);
  const f = (va, vals) => vals.forEach((x, i) => v.setFloat32(va - 0x80000000 + 4 * i, x, true));
  f(0x80000000, Array.from({ length: 1024 }, (_, i) => (r() - 0.5) * Math.exp((i - 1023) / 120)));
  const c = new Array(173).fill(0);
  const set = (i, vals) => vals.forEach((x, n) => { c[i + n] = x; });
  const flat = [1, 0, 0, 0, 0];
  const low = k => [(1 - k) / 2, (1 - k) / 2, k], high = k => [(1 + k) / 2, -(1 + k) / 2, k];
  for (const i of [26, 115]) {
    set(i, [...low(0.98), ...high(0.98), ...low(0.9), ...high(0.9), ...low(0.5), ...high(0.5), 1.1, 0.9]);
  }
  c[2] = 0.75;
  set(50, [0.2, 0.65, 0.65]);
  for (const i of [54, 69]) set(i, [0.99, -1.98, 0.99, 1.98, -0.9801]);
  for (const i of [59, 74, 135, 140]) set(i, flat);
  set(145, [1.1, -1.5, 0.6, 1.4, -0.55]);
  for (const i of [80, 87]) set(i, [0.9, -1.7, 1, -1.7, 0.9, 0.2, 0.9]);
  f(0x80001000, c);
  f(0x80001724, c.slice(46, 79));
  ["OnOff", "Test", "Gain", "Bass", "MID", "Treble"].forEach((name, i) => {
    const off = 0x12B8 + 56 * i;
    Z.writeAscii(b, off, 12, name);
    Z.writeU32(b, off + 0x0C, name === "Gain" ? 48 : 100);
    Z.writeU32(b, off + 0x10, name === "Gain" ? 24 : 50);
    Z.writeU32(b, off + 0x24, 0x28A0);
  });
  return b;
}

const u32s = (...n) => { const b = new Uint8Array(4 * n.length); n.forEach((x, i) => Z.writeU32(b, 4 * i, x)); return b; };
const join = (...parts) => Uint8Array.from(parts.flatMap(p => [...p]));

function makeElf(model, seed) {
  const links = [0x100, 0x8000134C, 0x26EC, 0x26F0, 0x28A4].flatMap(o => [o, 0x505, 0]);
  const secs = [["", []], [".text", TEXT], [".const", constSection(model, seed)], [".rela.dyn", u32s(...links)],
    [".dynamic", u32s(5, 1, 8, 60, 0, 0)], [".strtab", enc.encode(`\0Fx_X\0g_firCoe_${model}\0g_MDL_X\0`)]];
  const names = enc.encode(secs.map(s => s[0]).join("\0") + "\0.shstrtab\0");
  secs.push([".shstrtab", names]);
  let off = 52;
  const heads = secs.map(([name, data], i) => {
    const h = u32s(i ? names.indexOf(0) + secs.slice(1, i).reduce((n, s) => n + s[0].length + 1, 0) + 1 : 0, 1, 0, 0, off, data.length, 0, 0, 4, 0);
    off += data.length;
    return h;
  });
  const head = new Uint8Array(52);
  head.set([0x7F, 0x45, 0x4C, 0x46]);
  Z.writeU32(head, 32, off);
  head.set([40, 0, secs.length, 0, secs.length - 1, 0], 46);
  return join(head, ...secs.map(s => s[1]), ...heads);
}

const block = (tag, data) => join(enc.encode(tag), u32s(data.length), data);
const params = (gain) => enc.encode(`{"Parameters":[{ "name":"Gain", "explanation":"${gain}", "pedal":false },{ "name":"Bass", "explanation":"x", "pedal":false }]}`);

function fakeModel({ model = "D28", seed = 1, id = 0x14400000, text = TEXT } = {}) {
  const head = new Uint8Array(0x80);
  Z.writeAscii(head, 0, 4, "ZDLF");
  Z.writeU32(head, 4, 120);
  head[0x0C] = 3;
  head[0x12] = 1;
  head[0x58] = 1;
  head[0x5F] = id >>> 24;
  Z.writeAscii(head, 0x64, 11, "D-28");
  Z.writeAscii(head, 0x6F, 11, "AG MODEL");
  const elf = makeElf(model, seed);
  elf.set(text, 52);
  const b = join(head, block("INFO", new Uint8Array(40)), block("DATA", elf), block("PRMJ", params("ゲインを調節します。")),
    block("PRME", params("Adjusts the gain.")), new Uint8Array(16));
  return Z.rewriteZd2Id(b, id);
}

const patchedText = (() => {
  const b = Uint8Array.from(TEXT);
  for (const [off, word] of loadBlendifyPage().CODE) Z.writeU32(b, off, word);
  for (const [off, words] of Object.entries(BLOCK_WORDS)) {
    let w = Z.readU32(b, Number(off));
    for (const i of words) w &= ~((1 << (21 + i)) | (3 << (2 * i)));
    Z.writeU32(b, Number(off), w >>> 0);
  }
  return b;
})();
const CRCS = [Z.crc32(TEXT), Z.crc32(patchedText)];
const page = loadBlendifyPage(CRCS);

function onPage(raw, target, opts = {}) {
  const group = page.blendGroup(target);
  return page.buildBlendZd2(raw, target, opts.id ?? page.suggestBlendId(Z.readU32(raw, 0x60), group, opts.used), opts.name);
}

// Runs blendify_zd2.py on each [raw, target, name] with the made-up code's checksums.
function inPython(t, cases) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "blendify-"));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const list = cases.map(([raw, target, name], i) => {
    fs.writeFileSync(path.join(dir, `${i}.in`), raw);
    return [target, name || null];
  });
  execFileSync("python3", ["-c", `
import json, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import blendify_zd2 as b
b.TEXT_CRC_STOCK, b.TEXT_CRC_BLEND = json.loads(sys.argv[3])
for i, (target, name) in enumerate(json.loads(sys.argv[4])):
    raw = (Path(sys.argv[2]) / f"{i}.in").read_bytes()
    (Path(sys.argv[2]) / f"{i}.out").write_bytes(b.blendify_zd2(raw, target, display_name=name)[0])
`, ROOT, dir, JSON.stringify(CRCS), JSON.stringify(list)]);
  return cases.map((_, i) => new Uint8Array(fs.readFileSync(path.join(dir, `${i}.out`))));
}

test("blendify.html and blendify_zd2.py write the same bytes for every target", (t) => {
  const cases = Object.keys(Z.TARGETS).map((target, i) =>
    [fakeModel({ model: Object.keys(page.MODELS)[i], seed: i + 1, id: 0x14400000 + 16 * i }), target, i % 2 ? "My Blend" : ""]);
  const py = inPython(t, cases);
  cases.forEach(([raw, target, name], i) => assert.deepEqual(onPage(raw, target, { name }).out, py[i], target));
});

test("the constants and the model list match in both", () => {
  const real = loadBlendifyPage();
  const out = JSON.parse(execFileSync("python3", ["-c",
    "import json, blendify_zd2 as b; print(json.dumps([b.MODELS, b.CODE, b.TEXT_CRC_STOCK, b.TEXT_CRC_BLEND, {m: b.suggest_filename(m) for m in b.MODELS}]))"],
    { cwd: ROOT }).toString());
  const html = fs.readFileSync(path.join(ROOT, "blendify.html"), "utf8");
  assert.deepEqual(out[0], real.MODELS);
  assert.deepEqual(out[1], real.CODE);
  assert.equal(Number(html.match(/TEXT_CRC_STOCK = (\w+)/)[1]), out[2]);
  assert.equal(Number(html.match(/TEXT_CRC_BLEND = (\w+)/)[1]), out[3]);
  for (const [m, file] of Object.entries(out[4])) assert.equal(real.suggestFileName(m), file);
});

test("28 models with their own valid filename and a name that fits", () => {
  const models = Object.keys(page.MODELS);
  assert.equal(models.length, 28);
  assert.equal(new Set(models.map(page.suggestFileName)).size, 28);
  for (const m of models) {
    Z.assertPedalFileName(page.suggestFileName(m));
    assert.match(page.MODELS[m][1], /^[\x20-\x7e]{1,5} Blnd$/);
  }
});

test("the copy is a new effect that passes the file check, and the source isn't touched", () => {
  const raw = fakeModel(), before = Uint8Array.from(raw);
  const { out, best } = onPage(raw, "g1xfour");
  assert.deepEqual(raw, before);
  assert.equal(Z.checkZd2(out, "D28_BLND.ZD2"), "ok");
  assert.notEqual(Z.readU32(out, 0x60), Z.readU32(raw, 0x60));
  assert.equal(out[0x5F], 0x14);
  assert.equal(Z.readCString(out, 0x64, 11), "D-28 Blnd");
  const knob = Z.findBytes(out, enc.encode("Blend\0"));
  assert.deepEqual([Z.readU32(out, knob + 0x0C), Z.readU32(out, knob + 0x10), Z.readU32(out, knob + 0x24)], [100, best, 0]);
  for (const text of ['"Gain"', "Adjusts the gain.", "ゲイン"]) assert.equal(Z.findBytes(out, enc.encode(text)), -1);
  assert.notEqual(Z.findBytes(out, enc.encode("Bass\0")), -1);
});

test("MS+ copies go to FILTER with the MS+ flag", () => {
  const { out } = onPage(fakeModel(), "ms50gp");
  assert.deepEqual([out[0x0C], out[0x5F], out[0x63]], [0x90, 0x02, 0x02]);
  assert.equal(Z.readCString(out, 0x6F, 11), "FILTER");
});

test("Blend 0 has no body, 100 has no direct sound, and the body's share only goes up", () => {
  const { fir, coeff } = page.readModel(fakeModel());
  const { levels, best } = page.blendLevels(fir, coeff);
  assert.equal(levels.length, 51);
  assert.equal(levels[0][0], 0);
  assert.equal(levels[50][1], 0);
  assert.ok(best > 0 && best < 100 && best % 2 === 0);
  const share = levels.map(([a, b]) => a / (a + b));
  for (let i = 1; i < 51; i++) assert.ok(share[i] > share[i - 1], `step ${i}`);
});

test("only stock code is accepted", () => {
  const changed = Uint8Array.from(TEXT);
  changed[100] ^= 1;
  assert.throws(() => onPage(fakeModel({ text: changed }), "g1xfour"), /isn't a stock A1X FOUR acoustic model/);
  assert.throws(() => onPage(fakeModel({ model: "OTHER" }), "g1xfour"), /isn't a stock/);
  assert.throws(() => loadBlendifyPage().readModel(fakeModel()), /isn't a stock/);
  assert.throws(() => onPage(onPage(fakeModel(), "g1xfour").out, "g1xfour"), /already has a Blend knob/);
  const other = new Uint8Array(400);
  assert.throws(() => page.readModel(other), /isn't a stock/);
});

test("nothing is saved if the patched code isn't the tested code", () => {
  const p = loadBlendifyPage([CRCS[0], 1]);
  assert.throws(() => p.buildBlendZd2(fakeModel(), "g1xfour", 0x14001234), /isn't what was tested/);
});

test("IDs are new, repeatable, in the target's category, and skip used ones", () => {
  const first = page.suggestBlendId(0x14400000, 0x14);
  assert.equal(first >>> 16, 0x1400);
  assert.ok((first & 0xFFFF) >= 0x1000 && (first & 0xFFFF) < 0x8000);
  assert.equal(page.suggestBlendId(0x14400000, 0x14), first);
  assert.equal(page.suggestBlendId(0x14400000, 0x14, new Set([first])), first === 0x14007FFF ? 0x14001000 : first + 1);
  assert.throws(() => onPage(fakeModel(), "g1xfour", { id: 0x02001234 }), /top byte/);
  assert.throws(() => onPage(fakeModel(), "g1xfour", { id: 0x14400000 }), /its own Effect ID/);
});
