#!/usr/bin/env node
/*
 * End-to-end test of the BUILT worker (worker/worker.js) against a fake Supabase and a fake Anthropic.
 * Run:  node server/build.js && node tests/worker-test.js
 */
const fs = require("fs");
const path = require("path");
globalThis.window = globalThis;
const src = fs.readFileSync(path.join(__dirname, "../worker/worker.js"), "utf8").replace("export default", "globalThis.__worker =");
(0, eval)(src);
const worker = globalThis.__worker;

const SITE = "https://team.github.io";
const uid = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const USERS = {
    "tok-admin": { id: uid(1), email: "boss@example.com", app_metadata: { provider: "google" }, user_metadata: { full_name: "Boss", email_verified: true } },
    "tok-cust": { id: uid(2), email: "cust@example.com", app_metadata: { provider: "azure" }, user_metadata: { full_name: "Cust" } }
};

// ---- fake Supabase + Anthropic behind global fetch
const db = { profiles: [], state: { version: 0, data: {} } };
let anthropicScript = [];
let anthropicCalls = 0;
const mailRelayCalls = [];
globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const h = init.headers || {};
    const json = (status, body) => ({ ok: status < 400, status, statusText: "", text: async () => (body === undefined ? "" : JSON.stringify(body)), json: async () => body });
    if (u.host === "api.anthropic.com") {
        anthropicCalls++;
        if (h["x-api-key"] !== "sk-ant-test") return json(401, { error: { message: "bad key" } });
        return json(200, anthropicScript.shift());
    }
    if (u.host === "script.google.com") {   // the mail relay
        mailRelayCalls.push(JSON.parse(init.body));
        return json(200, { ok: mailRelayCalls[mailRelayCalls.length - 1].secret === "relay-secret" });
    }
    if (u.pathname === "/auth/v1/user") {
        const user = USERS[(h.authorization || "").replace("Bearer ", "")];
        return user ? json(200, user) : json(401, { message: "invalid" });
    }
    if (u.pathname.startsWith("/rest/v1/")) {
        if (h.apikey !== "sb_secret_test") return json(401, { message: "no secret key" });
        const table = u.pathname.split("/").pop();
        const q = u.searchParams;
        const eqv = (k) => (q.get(k) || "").replace(/^eq\./, "");
        const body = init.body ? JSON.parse(init.body) : null;
        if (table === "profiles") {
            if (init.method === "POST") { if (!db.profiles.some((p) => p.id === body.id)) db.profiles.push({ created_at: "now", last_seen_at: "now", ...body }); return json(201); }
            const rows = db.profiles.filter((p) => !q.get("id") || p.id === eqv("id"));
            if (init.method === "PATCH") { rows.forEach((r) => Object.assign(r, body)); return json(200, rows); }
            return json(200, rows);
        }
        if (table === "app_state") {
            if (init.method === "PATCH") {
                if (db.state.version !== Number(eqv("version"))) return json(200, []);
                db.state = { version: body.version, data: body.data };
                return json(200, [{ version: body.version }]);
            }
            return json(200, [q.get("select") === "version" ? { version: db.state.version } : { version: db.state.version, data: db.state.data }]);
        }
    }
    return json(404, { message: "unexpected " + url });
};

const ENV = {
    SUPABASE_URL: "https://abc.supabase.co", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", SUPABASE_SECRET_KEY: "sb_secret_test",
    ANTHROPIC_API_KEY: "sk-ant-test", ALLOWED_ORIGINS: SITE + ",http://localhost:8000", BOOTSTRAP_ADMIN_EMAILS: "boss@example.com"
};
const pending = [];
const ctx = { waitUntil: (p) => pending.push(p) };
const call = async (token, body, { origin = SITE, env = ENV } = {}) => {
    const headers = { "content-type": "application/json", Origin: origin };
    if (token) headers.Authorization = "Bearer " + token;
    const res = await worker.fetch(new Request("https://api.example.workers.dev/", { method: "POST", headers, body: JSON.stringify(body) }), env, ctx);
    return { status: res.status, json: await res.json(), headers: res.headers };
};

let failed = 0, passed = 0;
const check = (name, cond, extra) => { if (cond) passed++; else { failed++; console.log("FAIL  " + name + (extra ? "\n      " + extra : "")); } };

(async () => {
    // health check, CORS, authentication
    let r = await worker.fetch(new Request("https://api.example.workers.dev/"), ENV, ctx);
    let j = await r.json();
    check("health check works and reveals no secrets", r.status === 200 && j.configured.secretKey === true && !JSON.stringify(j).includes("sb_secret"));
    r = await worker.fetch(new Request("https://x/", { method: "OPTIONS", headers: { Origin: SITE } }), ENV, ctx);
    check("preflight from the site is allowed", r.status === 204 && r.headers.get("Access-Control-Allow-Origin") === SITE && /authorization/i.test(r.headers.get("Access-Control-Allow-Headers")));
    r = await worker.fetch(new Request("https://x/", { method: "OPTIONS", headers: { Origin: "https://evil.example" } }), ENV, ctx);
    check("preflight from another site is refused", r.status === 403 && !r.headers.get("Access-Control-Allow-Origin"));
    check("a call from another site is refused", (await call("tok-admin", { op: "me" }, { origin: "https://evil.example" })).status === 403);
    check("a call without a token is 401", (await call(null, { op: "me" })).status === 401);
    check("a call with a bad token is 401", (await call("tok-nope", { op: "me" })).status === 401);
    check("a missing server setting is reported", (await call("tok-admin", { op: "me" }, { env: { ...ENV, SUPABASE_SECRET_KEY: "" } })).status === 500);
    r = await worker.fetch(new Request("https://x/", { method: "POST", headers: { Origin: SITE, Authorization: "Bearer tok-admin" }, body: "{not json" }), ENV, ctx);
    check("bad JSON is 400", r.status === 400);

    // roles through the real HTTP path
    r = await call("tok-admin", { op: "me" });
    check("the bootstrap email becomes admin", r.status === 200 && r.json.role === "admin" && r.json.snapshot.state.technicians.length > 50, JSON.stringify(r.json).slice(0, 200));
    r = await call("tok-cust", { op: "me" });
    check("another account is a customer", r.json.role === "customer" && r.json.snapshot.state.technicians.length === 0);
    check("a customer cannot list users", (await call("tok-cust", { op: "listUsers", args: [] })).status === 403);
    check("a customer cannot restock", (await call("tok-cust", { op: "restock", args: ["WH-MW", "LAPTOP", 1] })).status === 403);

    // a customer submits; the reply is immediate and the agent finishes in the background
    const LOW = { impact: "LOW", urgency: "MEDIUM", requiredSpecialty: "NETWORKING", requiredTools: [] };
    anthropicScript = [
        { content: [{ type: "tool_use", id: "a", name: "get_request", input: { requestId: "REQ-1001" } }] },
        { content: [{ type: "tool_use", id: "b", name: "dispatch_request", input: { requestId: "REQ-1001", ...LOW, technicianId: "T-01", rationale: "one device" } }] },
        { content: [{ type: "text", text: "Dispatched T-01." }] }
    ];
    r = await call("tok-cust", { op: "submit", args: ["Acme", "STR-0101", "Card reader at register 3 is broken."] });
    check("submit replies at once with status NEW", r.status === 200 && r.json.snapshot.state.requests[0].status === "NEW", JSON.stringify(r.json).slice(0, 200));
    check("the agent run was handed to waitUntil", pending.length === 1);
    await Promise.all(pending);
    check("Claude was called 3 times", anthropicCalls === 3, String(anthropicCalls));
    r = await call("tok-cust", { op: "poll", args: [0, true] });
    const mine = r.json.snapshot.state.requests[0];
    check("after the run the customer is told a technician is being confirmed", mine.status === "AWAITING_TECHNICIAN" && mine.assignedTechnicianId === null && r.json.snapshot.state.technicians.length === 0 && !("offer" in mine), JSON.stringify(mine));
    check("an unchanged poll returns no snapshot", (await call("tok-cust", { op: "poll", args: [r.json.snapshot.version] })).json.unchanged === true);

    // admin promotes the customer; the new role works on the very next call
    r = await call("tok-admin", { op: "setRole", args: [uid(2), "rep"] });
    check("an admin can promote a customer", r.status === 200 && r.json.user.role === "rep");
    r = await call("tok-cust", { op: "auditLog", args: [] });
    check("the promoted user can now read the audit log", r.status === 200 && r.json.lines.length === 2, JSON.stringify(r.json).slice(0, 200));
    check("but is still not an admin", (await call("tok-cust", { op: "listUsers", args: [] })).status === 403);

    // the agent is off when no Anthropic key is set
    pending.length = 0;
    r = await call("tok-cust", { op: "submit", args: ["Acme", "STR-0101", "Printer jam"] }, { env: { ...ENV, ANTHROPIC_API_KEY: "" } });
    check("without an Anthropic key the request is flagged for a rep", pending.length === 0 && r.json.snapshot.state.requests.some((x) => x.id === "REQ-1002" && x.needsAudit));

    // ---- technician email offers through the real HTTP path (with a fake mail relay)
    const MAILENV = { ...ENV, SITE_URL: SITE + "/dispatch", TECH_EMAIL: "demo.tech@gmail.com", MAIL_RELAY_URL: "https://script.google.com/macros/s/abc/exec", MAIL_RELAY_SECRET: "relay-secret" };
    pending.length = 0;
    anthropicScript = [
        { content: [{ type: "tool_use", id: "a", name: "get_request", input: { requestId: "REQ-1003" } }] },
        { content: [{ type: "tool_use", id: "b", name: "dispatch_request", input: { requestId: "REQ-1003", ...LOW, technicianId: "T-35", rationale: "nearest free" } }] },
        { content: [{ type: "text", text: "Offered T-35." }] }
    ];
    r = await call("tok-cust", { op: "submit", args: ["Acme", "STR-0101", "Card reader at register 3 is broken."] }, { env: MAILENV });
    await Promise.all(pending);
    check("an offer email went through the relay to the shared address", mailRelayCalls.length === 1 && mailRelayCalls[0].to === "demo.tech@gmail.com" && mailRelayCalls[0].subject.includes("REQ-1003"), JSON.stringify(mailRelayCalls).slice(0, 300));
    const link = /reply\.html#(REQ-1003)\.([0-9a-f]{32})/.exec(mailRelayCalls[0].body || "");
    check("the email has a reply link on the site", !!link && mailRelayCalls[0].body.includes(SITE + "/dispatch/reply.html"));
    const noAuth = (body, origin = SITE) => call(null, body, { origin, env: MAILENV });
    check("the reply page needs no sign-in", (await noAuth({ op: "offerGet", args: ["REQ-1003", link[2]] })).json.offer.requestId === "REQ-1003");
    check("a wrong token is refused", (await noAuth({ op: "offerGet", args: ["REQ-1003", "f".repeat(32)] })).status === 400);
    check("the reply page is still blocked from other sites", (await noAuth({ op: "offerGet", args: ["REQ-1003", link[2]] }, "https://evil.example")).status === 403);
    check("other operations still need a sign-in", (await noAuth({ op: "poll", args: [0, true] })).status === 401);
    const offer = (await noAuth({ op: "offerGet", args: ["REQ-1003", link[2]] })).json.offer;
    pending.length = 0;
    r = await noAuth({ op: "offerRespond", args: ["REQ-1003", link[2], "accept", offer.proposedStart, "on my way"] });
    await Promise.all(pending);
    check("accepting confirms the job", r.status === 200 && r.json.result.result === "accepted", JSON.stringify(r.json));
    check("a confirmation email followed", mailRelayCalls.length === 2 && mailRelayCalls[1].subject.includes("confirmed"));
    r = await call("tok-cust", { op: "poll", args: [0, true] }, { env: MAILENV });
    const done = r.json.snapshot.state.requests.find((x) => x.id === "REQ-1003");
    check("the customer sees the confirmed technician and start time", done.status === "IN_PROGRESS" && done.assignedTechnicianId === "T-35" && !!done.scheduledStart && done.customerMessage.includes("confirmed"), JSON.stringify(done));

    console.log(passed + " passed, " + failed + " failed (worker end-to-end)");
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
