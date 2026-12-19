// Runs the script in port.html without a browser, so its functions can be compared with port_zd2.py.
"use strict";
require("../zoom_midi.js");
const fs = require("node:fs");
const path = require("node:path");

function loadPortPage() {
  const html = fs.readFileSync(path.join(__dirname, "..", "port.html"), "utf8");
  const script = html.slice(html.lastIndexOf("<script>") + 8, html.lastIndexOf("</script>"));
  const el = () => new Proxy({ style: {}, classList: { add() {}, remove() {}, toggle() {} } },
    { get: (o, k) => (k in o ? o[k] : () => {}) });
  const store = { getItem: () => null, setItem() {}, removeItem() {} };
  return new Function("document", "localStorage", "sessionStorage", "navigator",
    `${script}\nreturn { suggestPortId, defaultTargetGroup, compatibilityWarnings, buildPortedZd2 };`)(
    { getElementById: el, createElement: el }, store, store, {});
}

// What the page writes for a file with the default settings.
function portOnPage(page, raw, fileName, targetKey, opts = {}) {
  const Z = globalThis.ZoomMidi;
  const group = raw[0x5F];
  const id = Z.readU32(raw, 0x60);
  const name = Z.readCString(raw, 0x64, 11);
  const elf = Z.findBytes(raw, new Uint8Array([0x7F, 0x45, 0x4C, 0x46]));
  const target = opts.group ?? page.defaultTargetGroup(group, targetKey);
  const sug = page.suggestPortId(id, target, targetKey, opts.used || new Set());
  const { out } = page.buildPortedZd2(raw, group, id, name, elf, targetKey, target, opts.id ?? sug.id, name);
  return { out, id: sug.id, reason: sug.reason, group: target,
    warnings: page.compatibilityWarnings(raw, fileName, targetKey, Z.describeZd2Compatibility(raw)) };
}

module.exports = { loadPortPage, portOnPage };
