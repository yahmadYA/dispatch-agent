/* Loads the browser scripts into Node so the same code can be tested without a browser. */
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const root = path.join(__dirname, "..");

globalThis.window = globalThis;
// Just enough of a page for voice.js to load; the tests never touch the DOM.
globalThis.document = globalThis.document || { addEventListener() {}, querySelectorAll: () => [], hidden: false };
if (!globalThis.performance) globalThis.performance = require("perf_hooks").performance;

function load(files) {
    for (const f of files) vm.runInThisContext(fs.readFileSync(path.join(root, f), "utf8"), { filename: f });
}
module.exports = { load, root };
