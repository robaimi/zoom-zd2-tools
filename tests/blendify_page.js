// Runs the script in blendify.html without a browser, so its functions can be compared with blendify_zd2.py.
"use strict";
require("../zoom_midi.js");
const fs = require("node:fs");
const path = require("node:path");

// crcs: [stock, patched] checksums of a synthetic effect's code, in place of the real ones.
function loadBlendifyPage(crcs) {
  const html = fs.readFileSync(path.join(__dirname, "..", "blendify.html"), "utf8");
  let script = html.slice(html.lastIndexOf("<script>") + 8, html.lastIndexOf("</script>"));
  if (crcs) {
    script = script.replace(/TEXT_CRC_STOCK = \w+/, `TEXT_CRC_STOCK = ${crcs[0]}`)
      .replace(/TEXT_CRC_BLEND = \w+/, `TEXT_CRC_BLEND = ${crcs[1]}`);
  }
  const el = () => new Proxy({ style: {}, classList: { add() {}, remove() {}, toggle() {} } },
    { get: (o, k) => (k in o ? o[k] : () => {}) });
  const store = { getItem: () => null, setItem() {}, removeItem() {} };
  return new Function("document", "localStorage", "sessionStorage", "navigator",
    `${script}\nreturn { MODELS, CODE, readModel, blendLevels, blendGroup, suggestBlendId, suggestFileName, buildBlendZd2 };`)(
    { getElementById: el, createElement: el }, store, store, {});
}

module.exports = { loadBlendifyPage };
