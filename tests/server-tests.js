/* Tests for server/*.js: roles, ownership, the shared queue, the agent run, and the Supabase/Anthropic wrappers. */
(function () {
    "use strict";
    const DA = window.DA;
    const tests = [];
    const test = (group, name, fn) => tests.push({ group, name, fn });
    const fail = (m) => { throw new Error(m); };
    const eq = (e, a, m) => { if (e !== a) fail((m ? m + ": " : "") + "expected " + JSON.stringify(e) + " but was " + JSON.stringify(a)); };
    const yes = (v, m) => { if (!v) fail(m || "expected true"); };
    const no = (v, m) => { if (v) fail(m || "expected false"); };
    const clone = (v) => JSON.parse(JSON.stringify(v));

    // ------------------------------------------------------------------ fixtures

    const uid = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
    const user = (n, extra) => ({ id: uid(n), email: "user" + n + "@example.com", emailVerified: true, name: "User " + n, provider: "google", ...extra });
    const ALICE = user(1), BOB = user(2), REP = user(3), ADMIN = user(4);

    class MemStore {
        constructor() { this.profiles = new Map(); this.state = { version: 0, data: {} }; this.saves = 0; }
        async getProfile(id) { return this.profiles.get(id) || null; }
        async createProfile(row) { if (!this.profiles.has(row.id)) this.profiles.set(row.id, { created_at: "2026-01-01", last_seen_at: "2026-01-01", ...row }); return this.profiles.get(row.id); }
        async touchProfile() {}
        async listProfiles() { return [...this.profiles.values()]; }
        async setRole(id, role) { const p = this.profiles.get(id); if (!p) return null; p.role = role; return p; }
        async getVersion() { return this.state.version; }
        async loadState() { return { version: this.state.version, data: clone(this.state.data) }; }
        async saveState(data, expected) {
            if (expected !== this.state.version) throw new DA.StoreConflict("version");
            this.saves++;
            this.state = { version: expected + 1, data: clone(data) };
            return expected + 1;
        }
    }

    const toolUse = (id, name, input) => ({ content: [{ type: "tool_use", id, name, input }], stop_reason: "tool_use" });
    const final = (text) => ({ content: [{ type: "text", text }], stop_reason: "end_turn" });
    /** script items: a response, an Error, or an async function(body) returning a response. */
    const fakeClaude = (script) => ({
        sent: [],
        async createMessage(body) {
            this.sent.push(clone(body));
            let next = script.shift();
            if (!next) throw new Error("script exhausted");
            if (typeof next === "function") next = await next(body);
            if (next instanceof Error) throw next;
            return next;
        }
    });

    function setup(opts) {
        const store = new MemStore();
        const o = { store, claude: null, bootstrapAdmins: [ADMIN.email], ...(opts || {}) };
        const api = new DA.DispatchApi(o);
        const call = async (u, op, ...args) => {
            const out = await api.handle(u, { op, args });
            if (out.background) await out.background;
            return out;
        };
        return { store, api, call };
    }
    /** Makes REP a rep and ADMIN an admin (ADMIN is a bootstrap admin). */
    async function withStaff(s) {
        await s.call(ADMIN, "me");
        await s.call(REP, "me");
        await s.call(ADMIN, "setRole", REP.id, "rep");
    }
    const submitArgs = ["Acme Co", "STR-0101", "Card reader at register 3 is broken, the other registers work."];
    const LOW_NET = { impact: "LOW", urgency: "MEDIUM", requiredSpecialty: "NETWORKING", requiredTools: [] };
    const dispatchScript = (id) => [
        toolUse("a", "get_request", { requestId: id }),
        toolUse("b", "find_candidate_technicians", { requestId: id, ...LOW_NET }),
        toolUse("c", "dispatch_request", { requestId: id, ...LOW_NET, technicianId: "T-01", rationale: "single device" }),
        final("Dispatched T-01.")
    ];

    // ================================================================== accounts and roles

    {
        const G = "Accounts and roles";

        test(G, "rejectsUnknownOperationsAndBadArgs", async () => {
            const s = setup();
            eq(400, (await s.api.handle(ALICE, { op: "dropTables", args: [] })).status);
            eq(400, (await s.api.handle(ALICE, { op: "__proto__", args: [] })).status);
            eq(400, (await s.api.handle(ALICE, { op: "me", args: "x" })).status);
            eq(400, (await s.api.handle(ALICE, null)).status);
        });

        test(G, "firstSignInCreatesACustomerAccount", async () => {
            const s = setup();
            const out = await s.call(ALICE, "me");
            eq(200, out.status);
            eq("customer", out.json.me.role);
            eq("customer", s.store.profiles.get(ALICE.id).role);
        });

        test(G, "bootstrapAdminNeedsAVerifiedEmail", async () => {
            const s = setup();
            eq("customer", (await s.call({ ...ADMIN, emailVerified: false }, "me")).json.role, "unverified email is not trusted");
            const s2 = setup();
            eq("admin", (await s2.call({ ...ADMIN, email: ADMIN.email.toUpperCase() }, "me")).json.role, "case is ignored");
        });

        test(G, "aMalformedUserIdIsRefused", async () => {
            const s = setup();
            const quiet = console.error;
            console.error = () => {};
            try {
                eq(500, (await s.api.handle({ id: "1; drop table", email: "x@y.z" }, { op: "me" })).status);
            } finally {
                console.error = quiet;
            }
        });

        test(G, "customersCannotUseRepOrAdminOperations", async () => {
            const s = setup();
            await s.call(ALICE, "me");
            for (const [op, args] of [["approveProposal", ["REQ-1001"]], ["setStatus", ["REQ-1001", "COMPLETE"]], ["restock", ["WH-MW", "LAPTOP", 1]],
                ["auditLog", []], ["listUsers", []], ["setRole", [BOB.id, "rep"]], ["resetDemoData", []]]) {
                const out = await s.call(ALICE, op, ...args);
                eq(403, out.status, op);
                eq("forbidden", out.json.code, op);
            }
        });

        test(G, "repsCannotUseAdminOperations", async () => {
            const s = setup();
            await withStaff(s);
            for (const [op, args] of [["listUsers", []], ["setRole", [BOB.id, "rep"]], ["resetDemoData", []]]) {
                eq(403, (await s.call(REP, op, ...args)).status, op);
            }
            eq(200, (await s.call(REP, "auditLog")).status);
        });

        test(G, "adminsManageRoles", async () => {
            const s = setup();
            await withStaff(s);
            await s.call(BOB, "me");
            eq(403, (await s.call(BOB, "auditLog")).status);
            eq(200, (await s.call(ADMIN, "setRole", BOB.id, "rep")).status);
            eq(200, (await s.call(BOB, "auditLog")).status, "the new role applies at once");
            eq(200, (await s.call(ADMIN, "setRole", BOB.id, "customer")).status);
            eq(403, (await s.call(BOB, "auditLog")).status, "and so does removing it");
            const list = await s.call(ADMIN, "listUsers");
            eq(3, list.json.users.length);
            yes(list.json.users.some((u) => u.email === BOB.email && u.role === "customer"));
        });

        test(G, "roleChangesAreValidated", async () => {
            const s = setup();
            await withStaff(s);
            eq(400, (await s.call(ADMIN, "setRole", ADMIN.id, "customer")).status, "no changing your own role");
            eq(400, (await s.call(ADMIN, "setRole", REP.id, "superuser")).status);
            eq(400, (await s.call(ADMIN, "setRole", "not-a-uuid", "rep")).status);
            eq(400, (await s.call(ADMIN, "setRole", uid(99), "rep")).status, "unknown user");
            eq("rep", s.store.profiles.get(REP.id).role);
        });
    }

    // ================================================================== the shared queue

    {
        const G = "Shared queue";

        test(G, "withoutAnAgentANewRequestGoesToTheAuditQueue", async () => {
            const s = setup();
            const out = await s.call(ALICE, "submit", ...submitArgs);
            eq(200, out.status);
            const r = s.store.state.data.requests[0];
            eq("REQ-1001", out.json.result.id);
            yes(r.needsAudit);
            yes(r.auditReason.includes("unavailable"));
            eq(ALICE.id, r.ownerId);
            eq(ALICE.email, r.ownerEmail);
        });

        test(G, "everyUserSubmitsIntoTheSameQueue", async () => {
            const s = setup();
            await withStaff(s);
            await s.call(ALICE, "submit", "A", "STR-0101", "one");
            await s.call(BOB, "submit", "B", "STR-0101", "two");
            await s.call(REP, "submit", "R", "STR-0101", "three");
            eq("REQ-1001,REQ-1002,REQ-1003", s.store.state.data.requests.map((r) => r.id).join(","));
            const seen = (await s.call(REP, "me")).json.snapshot.state.requests;
            eq(3, seen.length, "a rep sees all of them");
        });

        test(G, "customersSeeOnlyTheirOwnRequestsAndNoInternals", async () => {
            const s = setup();
            await s.call(ALICE, "submit", "A", "STR-0101", "alice problem");
            await s.call(BOB, "submit", "B", "STR-0101", "bob problem");
            const snap = (await s.call(ALICE, "me")).json.snapshot;
            eq(1, snap.state.requests.length);
            eq("alice problem", snap.state.requests[0].description);
            for (const k of ["auditReason", "dispatchNote", "proposedTechnicianId", "reservedParts", "ownerEmail"]) {
                no(k in snap.state.requests[0], k + " must not reach a customer");
            }
            eq(0, snap.state.warehouses.length);
            eq(0, Object.keys(snap.state.stock).length);
            eq(0, snap.state.activity.length);
            eq(0, snap.state.auditLog.length);
            yes(snap.state.locations.length > 40, "locations are needed for the form");
            eq(0, snap.state.technicians.length, "no technician is assigned yet");
        });

        test(G, "aCustomerSeesTheNameOfTheirOwnTechnicianOnly", async () => {
            const s = setup();
            await withStaff(s);
            await s.call(ALICE, "submit", ...submitArgs);
            await s.call(BOB, "submit", "B", "STR-0101", "bob");
            const job = { impact: "LOW", urgency: "MEDIUM", specialty: "NETWORKING", tools: [], skills: [], parts: [], technicianId: "T-01", note: "" };
            eq(200, (await s.call(REP, "repDispatch", "REQ-1001", job)).status);
            eq(200, (await s.call(REP, "repDispatch", "REQ-1002", { ...job, technicianId: "T-03" })).status);
            const snap = (await s.call(ALICE, "me")).json.snapshot;
            eq(1, snap.state.technicians.length, "Bob's technician is not revealed");
            eq("T-01", snap.state.technicians[0].id);
            eq(2, Object.keys(snap.state.technicians[0]).length, "id and name only");
        });

        test(G, "customersAreRateLimitedButRepsAreNot", async () => {
            const s = setup({ maxSubmitsPerHour: 2 });
            await withStaff(s);
            eq(200, (await s.call(ALICE, "submit", "A", "STR-0101", "1")).status);
            eq(200, (await s.call(ALICE, "submit", "A", "STR-0101", "2")).status);
            const third = await s.call(ALICE, "submit", "A", "STR-0101", "3");
            eq(400, third.status);
            yes(third.json.error.includes("limit of 2"));
            eq(200, (await s.call(BOB, "submit", "B", "STR-0101", "other user is unaffected")).status);
            for (let i = 0; i < 4; i++) eq(200, (await s.call(REP, "submit", "R", "STR-0101", "rep " + i)).status);
        });

        test(G, "submitValidatesItsFields", async () => {
            const s = setup();
            const out = await s.call(ALICE, "submit", "", "STR-0101", "x");
            eq(400, out.status);
            eq("rule", out.json.code);
            eq(0, (s.store.state.data.requests || []).length);
        });

        test(G, "pollIsCheapWhenNothingChanged", async () => {
            const s = setup();
            const me = await s.call(ALICE, "me");
            const v = me.json.snapshot.version;
            const same = await s.call(ALICE, "poll", v);
            yes(same.json.unchanged);
            no("snapshot" in same.json);
            await s.call(BOB, "submit", "B", "STR-0101", "x");
            const changed = await s.call(ALICE, "poll", v);
            no(changed.json.unchanged);
            yes(changed.json.snapshot.version > v);
            yes((await s.call(ALICE, "poll", changed.json.snapshot.version, true)).json.snapshot, "a forced check always loads");
        });

        test(G, "aStuckAgentRunIsFlaggedForARep", async () => {
            const s = setup();
            await s.call(ALICE, "submit", ...submitArgs);   // no agent: already flagged
            const data = s.store.state.data;
            data.requests[0].needsAudit = false;
            data.requests[0].auditReason = null;
            data.triaging = { "REQ-1001": Date.now() - 10 * 60 * 1000 };
            const out = await s.call(ALICE, "poll", s.store.state.version, true);
            yes(out.json.snapshot.state.requests[0].needsAudit);
            yes(s.store.state.data.requests[0].auditReason.includes("interrupted"), "and the fix was saved");
        });

        test(G, "repsActOnTheQueueAndTheirNameIsLogged", async () => {
            const s = setup();
            await withStaff(s);
            await s.call(ALICE, "submit", ...submitArgs);
            const job = { impact: "LOW", urgency: "MEDIUM", specialty: "NETWORKING", tools: [], skills: [], parts: [], technicianId: "T-01", note: "" };
            const out = await s.call(REP, "repDispatch", "REQ-1001", job);
            eq(200, out.status);
            eq("IN_PROGRESS", out.json.snapshot.state.requests[0].status);
            yes(out.json.snapshot.state.activity.some((l) => l.includes("manual dispatch by " + REP.email)));
            const bad = await s.call(REP, "repDispatch", "REQ-1001", { ...job, technicianId: "T-9999" });
            eq(400, bad.status);
            yes(bad.json.error.includes("No such technician"));
            eq(400, (await s.call(REP, "approveProposal", "REQ-1001")).status, "nothing to approve");
        });

        test(G, "repsRestockInventoryAndAdminsResetTheDemo", async () => {
            const s = setup();
            await withStaff(s);
            const before = (await s.call(REP, "me")).json.snapshot.state;
            const wh = before.warehouses[0].id;
            const n = before.stock[wh].LAPTOP;
            const out = await s.call(REP, "restock", wh, "LAPTOP", 5, "test");
            eq(n + 5, out.json.snapshot.state.stock[wh].LAPTOP);
            await s.call(ALICE, "submit", ...submitArgs);
            const reset = await s.call(ADMIN, "resetDemoData");
            eq(0, reset.json.snapshot.state.requests.length);
            eq(n, reset.json.snapshot.state.stock[wh].LAPTOP);
        });

    }

    // ================================================================== the agent run

    {
        const G = "Agent run (fake Claude)";

        test(G, "theAgentDispatchesARequestAndTheResultIsSaved", async () => {
            const claude = fakeClaude(dispatchScript("REQ-1001"));
            const s = setup({ claude });
            await withStaff(s);
            const out = await s.api.handle(ALICE, { op: "submit", args: submitArgs });
            const immediate = out.json.snapshot.state.requests[0];
            eq("NEW", immediate.status, "the reply does not wait for the agent");
            yes(s.store.state.data.triaging["REQ-1001"], "marked as being worked on");
            await out.background;
            const r = s.store.state.data.requests[0];
            eq("IN_PROGRESS", r.status);
            eq("T-01", r.assignedTechnicianId);
            eq(3, r.priority);
            eq(undefined, s.store.state.data.triaging["REQ-1001"]);
            eq(4, claude.sent.length);
            yes(claude.sent[0].system.includes("untrusted text"));
            yes(s.store.state.data.auditLog.length === 3, "one audit line per tool call");
            const mine = (await s.call(ALICE, "me")).json.snapshot.state;
            eq("T-01", mine.technicians[0].id);
            yes(mine.requests[0].customerMessage.includes("dispatched"));
        });

        test(G, "aFailingAgentSendsTheRequestToTheAuditQueue", async () => {
            const s = setup({ claude: fakeClaude([new Error("API error 401: invalid x-api-key")]) });
            await s.call(ALICE, "submit", ...submitArgs);
            const r = s.store.state.data.requests[0];
            yes(r.needsAudit);
            yes(r.auditReason.includes("Automatic triage failed: API error 401"));
            eq(undefined, s.store.state.data.triaging["REQ-1001"]);
        });

        test(G, "anAgentThatDoesNothingIsFlagged", async () => {
            const s = setup({ claude: fakeClaude([final("I am not sure what to do.")]) });
            await s.call(ALICE, "submit", ...submitArgs);
            yes(s.store.state.data.requests[0].auditReason.includes("finished without dispatching"));
        });

        test(G, "p1StaysAProposalUntilARepApproves", async () => {
            const P1 = { impact: "HIGH", urgency: "HIGH", requiredSpecialty: "NETWORKING", requiredTools: [] };
            const claude = fakeClaude([
                toolUse("c", "dispatch_request", { requestId: "REQ-1001", ...P1, technicianId: "T-01", rationale: "store is down" }),
                final("Proposed T-01 for P1.")
            ]);
            const s = setup({ claude });
            await withStaff(s);
            await s.call(ALICE, "submit", ...submitArgs);
            const r = s.store.state.data.requests[0];
            eq("NEW", r.status);
            yes(r.needsAudit);
            eq("T-01", r.proposedTechnicianId);
            const out = await s.call(REP, "approveProposal", "REQ-1001");
            eq("IN_PROGRESS", out.json.snapshot.state.requests[0].status);
        });

        test(G, "aSaveByAnotherUserDuringTheRunDoesNotLoseEitherChange", async () => {
            let s;
            const script = dispatchScript("REQ-1001");
            // While Claude is "thinking" at step 2, a rep restocks a warehouse: the version changes under the agent.
            script[1] = async () => {
                await s.call(REP, "restock", "WH-MW", "LAPTOP", 7, "during the run");
                return toolUse("b", "find_candidate_technicians", { requestId: "REQ-1001", ...LOW_NET });
            };
            s = setup({ claude: fakeClaude(script) });
            await withStaff(s);
            const before = (await s.call(REP, "me")).json.snapshot.state.stock["WH-MW"].LAPTOP;
            await s.call(ALICE, "submit", ...submitArgs);
            const d = s.store.state.data;
            eq("IN_PROGRESS", d.requests[0].status, "the agent's dispatch was replayed on the newer state");
            eq(before + 7, d.stock["WH-MW"].LAPTOP, "the restock was kept");
            eq(undefined, d.triaging["REQ-1001"]);
            yes(d.activity.some((l) => l.includes("during the run") || l.includes("restock")));
        });

        test(G, "ifARepTakesOverDuringTheRunTheRepWins", async () => {
            let s;
            const script = dispatchScript("REQ-1001");
            script[1] = async () => {
                const t = await s.call(REP, "repDispatch", "REQ-1001", { impact: "LOW", urgency: "MEDIUM", specialty: "NETWORKING", tools: [], skills: [], parts: [], technicianId: "T-03", note: "mine" });
                eq(200, t.status, "the rep's dispatch itself must succeed: " + JSON.stringify(t.json));
                return toolUse("b", "find_candidate_technicians", { requestId: "REQ-1001", ...LOW_NET });
            };
            s = setup({ claude: fakeClaude(script) });
            await withStaff(s);
            await s.call(ALICE, "submit", ...submitArgs);
            const r = s.store.state.data.requests[0];
            eq("IN_PROGRESS", r.status);
            eq("T-03", r.assignedTechnicianId, "the rep's choice was not overwritten");
            eq(undefined, s.store.state.data.triaging["REQ-1001"]);
        });

        test(G, "theAuditLogIsDownloadedOnDemandNotSentInSnapshots", async () => {
            const s = setup({ claude: fakeClaude(dispatchScript("REQ-1001")) });
            await withStaff(s);
            await s.call(ALICE, "submit", ...submitArgs);
            eq(0, (await s.call(REP, "me")).json.snapshot.state.auditLog.length);
            const lines = (await s.call(REP, "auditLog")).json.lines;
            eq(3, lines.length);
            yes(lines[2].includes("| dispatch_request |"));
        });

        test(G, "thereIsAnHourlyCapOnAgentRuns", async () => {
            const s = setup({ claude: fakeClaude([final("x"), final("x")]), maxAgentRunsPerHour: 1 });
            await s.call(ALICE, "submit", "A", "STR-0101", "first");
            await s.call(BOB, "submit", "B", "STR-0101", "second");
            const second = s.store.state.data.requests[1];
            yes(second.auditReason.includes("hourly agent limit"));
            eq(1, s.api.claude.sent.length, "Claude was called once only");
        });
    }

    // ================================================================== Supabase and Anthropic wrappers

    {
        const G = "Supabase and Anthropic wrappers";
        const recorder = (responder) => {
            const calls = [];
            const fn = async (url, init) => {
                calls.push({ url, init });
                const r = responder(url, init);
                const body = r.body === undefined ? "" : JSON.stringify(r.body);
                return { ok: (r.status || 200) < 400, status: r.status || 200, statusText: "x", text: async () => body, json: async () => JSON.parse(body) };
            };
            fn.calls = calls;
            return fn;
        };
        const cfg = { url: "https://abc.supabase.co/", publishableKey: "sb_publishable_x", secretKey: "sb_secret_y" };

        test(G, "saveStateIsConditionalOnTheVersion", async () => {
            const f = recorder(() => ({ body: [{ version: 8 }] }));
            const st = new DA.SupabaseStore(cfg, f);
            eq(8, await st.saveState({ a: 1 }, 7));
            const c = f.calls[0];
            eq("https://abc.supabase.co/rest/v1/app_state?id=eq.1&version=eq.7&select=version", c.url);
            eq("PATCH", c.init.method);
            eq("sb_secret_y", c.init.headers.apikey);
            no("authorization" in c.init.headers, "new-style keys go in apikey only");
            eq(8, JSON.parse(c.init.body).version);
        });

        test(G, "anEmptyResultMeansSomeoneElseSavedFirst", async () => {
            const st = new DA.SupabaseStore(cfg, recorder(() => ({ body: [] })));
            let caught = null;
            try { await st.saveState({}, 3); } catch (e) { caught = e; }
            yes(caught instanceof DA.StoreConflict);
        });

        test(G, "legacyJwtKeysAlsoGoInTheAuthorizationHeader", async () => {
            const f = recorder(() => ({ body: [{ version: 1 }] }));
            await new DA.SupabaseStore({ ...cfg, secretKey: "eyJhbGciOi.x.y" }, f).getVersion();
            eq("Bearer eyJhbGciOi.x.y", f.calls[0].init.headers.authorization);
        });

        test(G, "getUserUsesThePublishableKeyAndTheUsersToken", async () => {
            const f = recorder(() => ({ body: { id: uid(1), email: "a@b.c", app_metadata: { provider: "azure" }, user_metadata: { full_name: "Ann", email_verified: true } } }));
            const u = await new DA.SupabaseStore(cfg, f).getUser("tok123");
            eq("https://abc.supabase.co/auth/v1/user", f.calls[0].url);
            eq("sb_publishable_x", f.calls[0].init.headers.apikey);
            eq("Bearer tok123", f.calls[0].init.headers.authorization);
            eq("azure", u.provider);
            eq("Ann", u.name);
            yes(u.emailVerified);
            eq(null, await new DA.SupabaseStore(cfg, recorder(() => ({ status: 401, body: {} }))).getUser("bad"));
        });

        test(G, "idsAreCheckedBeforeTheyReachAUrl", async () => {
            const f = recorder(() => ({ body: [] }));
            const st = new DA.SupabaseStore(cfg, f);
            for (const fn of [() => st.getProfile("1&role=eq.admin"), () => st.setRole("x", "admin"), () => st.touchProfile("../")]) {
                let caught = null;
                try { await fn(); } catch (e) { caught = e; }
                yes(caught, "should have refused");
            }
            eq(0, f.calls.length);
        });

        test(G, "databaseErrorsSurfaceWithoutHidingThem", async () => {
            const st = new DA.SupabaseStore(cfg, recorder(() => ({ status: 500, body: { message: "boom" } })));
            let msg = "";
            try { await st.getVersion(); } catch (e) { msg = e.message; }
            yes(msg.includes("Supabase 500"));
        });

        test(G, "anthropicClientSendsTheKeyAndReportsErrors", async () => {
            const f = recorder(() => ({ body: { content: [{ type: "text", text: "hi" }] } }));
            const c = new DA.AnthropicClient("sk-ant-test", f);
            const r = await c.createMessage({ model: "m" });
            eq("hi", r.content[0].text);
            eq("sk-ant-test", f.calls[0].init.headers["x-api-key"]);
            const bad = new DA.AnthropicClient("k", recorder(() => ({ status: 429, body: { error: { message: "slow down" } } })));
            let msg = "";
            try { await bad.createMessage({}); } catch (e) { msg = e.message; }
            eq("API error 429: slow down", msg);
        });
    }

    async function runAll() {
        const results = [];
        for (const t of tests) {
            try { await t.fn(); results.push({ group: t.group, name: t.name, ok: true }); }
            catch (e) { results.push({ group: t.group, name: t.name, ok: false, error: e && e.stack ? e.stack.split("\n").slice(0, 3).join(" | ") : String(e) }); }
        }
        return results;
    }
    window.ServerTests = { runAll };
})();
