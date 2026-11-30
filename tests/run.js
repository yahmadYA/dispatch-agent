#!/usr/bin/env node
/* Runs every test in Node:  node tests/run.js   (browser-free; no network, no keys) */
const { load } = require("./load");
load(["js/rules.js", "js/data/seed-data.js", "js/service.js", "js/auth.js", "js/remote.js", "js/tools.js", "js/agent.js", "js/ui/voice.js", "js/tests.js",
    "server/api.js", "server/anthropic.js", "server/supabase.js", "tests/server-tests.js"]);

(async () => {
    const results = [...await window.DispatchTests.runAll({}), ...await window.ServerTests.runAll()];
    let failed = 0;
    for (const r of results) if (!r.ok) { failed++; console.log("FAIL  " + r.group + " > " + r.name + "\n      " + r.error); }
    console.log((results.length - failed) + " passed, " + failed + " failed, " + results.length + " total");
    // The built Worker is tested in its own process: it loads its own copy of every module.
    try {
        require("child_process").execFileSync(process.execPath, [require("path").join(__dirname, "..", "server", "build.js")], { stdio: "ignore" });
        console.log(require("child_process").execFileSync(process.execPath, [require("path").join(__dirname, "worker-test.js")]).toString().trim());
    } catch (e) {
        failed++;
        console.log((e.stdout ? e.stdout.toString() : "") + "\nFAIL  worker end-to-end test");
    }
    process.exit(failed ? 1 : 0);
})();
