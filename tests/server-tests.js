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
            eq("AWAITING_TECHNICIAN", r.status, "P3: the technician has to confirm by email first");
            eq(null, r.assignedTechnicianId);
            eq("T-01", r.offer.technicianId);
            eq(3, r.priority);
            eq(undefined, s.store.state.data.triaging["REQ-1001"]);
            eq(4, claude.sent.length);
            yes(claude.sent[0].system.includes("untrusted text"));
            yes(s.store.state.data.auditLog.length === 3, "one audit line per tool call");
            const mine = (await s.call(ALICE, "me")).json.snapshot.state;
            eq(0, mine.technicians.length, "the customer is not told who until they confirm");
            yes(mine.requests[0].customerMessage.includes("waiting for their confirmation"));
            eq(undefined, mine.requests[0].offer, "customers never get the offer or its token");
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
            eq("AWAITING_TECHNICIAN", d.requests[0].status, "the agent's offer was replayed on the newer state");
            eq(1, d.outbox.length, "one email, not two");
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


    // ================================================================== technician offers by email

    {
        const G = "Technician offers";
        const MINUTE = 60000;

        /** An API with a controllable clock and a fake mail relay; request REQ-1001 is submitted and offered to T-01. */
        async function offered(opts) {
            const clock = { t: Date.now() };
            const sent = [];
            const mailer = { send: async (m) => { if (opts && opts.mailFails) throw new Error("relay down"); sent.push(m); } };
            const script = opts && opts.script ? opts.script : dispatchScript("REQ-1001");
            const claude = opts && opts.noAgent ? null : fakeClaude(script);
            const s = setup({
                claude, now: () => clock.t, siteUrl: "https://team.github.io/dispatch",
                ...(opts && opts.simulate ? {} : { mailer, techEmail: "demo.tech@gmail.com" })
            });
            await withStaff(s);
            await s.call(ALICE, "submit", ...submitArgs);
            s.clock = clock; s.sent = sent; s.claude = claude;
            s.req = () => s.store.state.data.requests.find((r) => r.id === "REQ-1001");
            s.pub = async (op, ...args) => { const o = await s.api.handlePublic({ op, args }); if (o.background) await o.background; return o; };
            return s;
        }
        /** A second agent run after a decline: look at the request, pick the given technician. */
        const nextTech = (id, tech) => [
            toolUse("n1", "get_request", { requestId: id }),
            toolUse("n2", "find_candidate_technicians", { requestId: id, ...LOW_NET, limit: 6 }),
            toolUse("n3", "dispatch_request", { requestId: id, ...LOW_NET, technicianId: tech, rationale: "next best" }),
            final("Offered to " + tech + ".")
        ];

        test(G, "anOfferEmailIsSentThroughTheRelayToTheSharedDemoAddress", async () => {
            const s = await offered();
            eq(1, s.sent.length);
            eq("demo.tech@gmail.com", s.sent[0].to);
            yes(s.sent[0].subject.includes("REQ-1001") && s.sent[0].subject.includes("P3 Low"));
            const link = /https:\/\/team\.github\.io\/dispatch\/reply\.html#REQ-1001\.([0-9a-f]{32})/.exec(s.sent[0].body);
            yes(link, "the body has the reply link");
            eq(s.req().offer.token, link[1]);
            yes(s.sent[0].body.includes("Proposed start:") && /CST|CDT/.test(s.sent[0].body), "times are shown in Central time");
            eq("sent", s.store.state.data.outbox[0].status);
        });

        test(G, "withoutARelayTheEmailIsRecordedAsSimulatedAndRepsCanReadIt", async () => {
            const s = await offered({ simulate: true });
            eq(0, s.sent.length);
            eq("simulated", s.store.state.data.outbox[0].status);
            const rep = (await s.call(REP, "me")).json.snapshot.state;
            yes(rep.outbox[0].body.includes("reply.html#REQ-1001."));
            eq(undefined, rep.requests[0].offer.token, "the token is only in the email");
        });

        test(G, "aFailedSendIsRecordedAndDoesNotLoseTheOffer", async () => {
            const quiet = console.error; console.error = () => {};
            try {
                const s = await offered({ mailFails: true });
                eq("failed", s.store.state.data.outbox[0].status);
                yes(s.store.state.data.outbox[0].error.includes("relay down"));
                eq("AWAITING_TECHNICIAN", s.req().status);
            } finally { console.error = quiet; }
        });

        test(G, "theReplyPageShowsTheOfferOnlyForTheRightToken", async () => {
            const s = await offered();
            const ok1 = await s.pub("offerGet", "REQ-1001", s.req().offer.token);
            eq(200, ok1.status);
            eq("REQ-1001", ok1.json.offer.requestId);
            yes(ok1.json.offer.slots.length >= 12 && ok1.json.offer.slots.length <= 21);
            yes(ok1.json.offer.slots.some((x) => x.startAt === ok1.json.offer.proposedStart));
            eq(400, (await s.pub("offerGet", "REQ-1001", "0".repeat(32))).status);
            eq(400, (await s.pub("offerGet", "REQ-1001", "")).status);
            eq(400, (await s.pub("offerGet", "REQ-9999", s.req().offer.token)).status);
            eq(400, (await s.api.handlePublic({ op: "offerGet", args: [1, 2] })).status, "non-text arguments are refused");
        });

        test(G, "acceptingTheProposedTimeConfirmsTheJob", async () => {
            const s = await offered();
            const o = s.req().offer;
            const out = await s.pub("offerRespond", "REQ-1001", o.token, "accept", o.proposedStart, "");
            eq(200, out.status);
            eq("accepted", out.json.result.result);
            const r = s.req();
            eq("IN_PROGRESS", r.status);
            eq("T-01", r.assignedTechnicianId);
            eq(new Date(o.proposedStart).toISOString(), r.scheduledStart);
            eq(null, r.offer);
            yes(r.customerMessage.includes("confirmed"));
            eq("Technician confirmed by email", r.dispatchedBy);
            eq(2, s.sent.length);
            yes(s.sent[1].subject.includes("confirmed"));
            const mine = (await s.call(ALICE, "me")).json.snapshot.state;
            yes(mine.requests[0].scheduledStart);
            eq("T-01", mine.technicians[0].id);
            eq(400, (await s.pub("offerRespond", "REQ-1001", o.token, "accept", o.proposedStart)).status, "the link works once");
        });

        test(G, "aTechnicianCanNegotiateAnotherTimeTodayOrTomorrowOnly", async () => {
            const s = await offered();
            const o = s.req().offer;
            const slots = DA.Offers.slots(Date.parse(o.sentAt), s.clock.t);
            const later = new Date(slots[slots.length - 1]).toISOString();   // tomorrow's last slot
            const bad = [
                new Date(slots[slots.length - 1] + 24 * 60 * MINUTE).toISOString(),   // the day after tomorrow
                new Date(slots[0] + 30 * MINUTE).toISOString(),                      // not on the hour
                new Date(slots[0] - 24 * 60 * MINUTE).toISOString(),                 // yesterday
                "not a date", ""
            ];
            for (const b of bad) eq(400, (await s.pub("offerRespond", "REQ-1001", o.token, "accept", b)).status, b);
            eq("AWAITING_TECHNICIAN", s.req().status, "bad times change nothing");
            const out = await s.pub("offerRespond", "REQ-1001", o.token, "accept", later, "Can only do the late slot");
            eq(200, out.status);
            eq(later, s.req().scheduledStart);
            yes(s.req().offerHistory.some((h) => h.event === "accepted_new_time" && h.note.includes("late slot")));
        });

        test(G, "aDeclineMakesTheAgentOfferTheJobToTheNextBestTechnician", async () => {
            const s = await offered({ script: [...dispatchScript("REQ-1001"), ...nextTech("REQ-1001", "T-35")] });
            const o = s.req().offer;
            const out = await s.pub("offerRespond", "REQ-1001", o.token, "decline", null, "On another job");
            eq("declined", out.json.result.result);
            const r = s.req();
            eq("AWAITING_TECHNICIAN", r.status);
            eq("T-35", r.offer.technicianId, "the next technician was offered the job");
            eq("T-01", r.declinedTechnicianIds[0]);
            eq(2, r.offerHistory.filter((h) => h.event === "offered").length);
            const find = s.claude.sent.flatMap((b) => b.messages).flatMap((m) => Array.isArray(m.content) ? m.content : [])
                .filter((c) => c.type === "tool_result" && c.content.includes("candidates"));
            yes(find.length >= 2 && !find[find.length - 1].content.includes('"technicianId":"T-01"'), "the agent is not shown technicians who declined");
            eq(2, s.sent.filter((m) => m.subject.includes("please confirm")).length);
            yes(s.sent[s.sent.length - 1].body.includes(r.offer.token), "a new link for the new technician");
            eq(400, (await s.pub("offerGet", "REQ-1001", o.token)).status, "the first link is dead");
        });

        test(G, "theAgentCannotOfferTheJobBackToATechnicianWhoDeclined", async () => {
            const s = await offered({ script: [...dispatchScript("REQ-1001"), ...nextTech("REQ-1001", "T-01"),
                toolUse("x", "send_to_audit_queue", { requestId: "REQ-1001", reason: "nobody" })] });
            // the second run tries T-01 again, is refused, and the script's last tool call is not reached: the run ends in audit
            const quiet = console.error; console.error = () => {};
            try { await s.pub("offerRespond", "REQ-1001", s.req().offer.token, "decline", null, ""); } finally { console.error = quiet; }
            const r = s.req();
            yes(r.status !== "AWAITING_TECHNICIAN" || r.offer.technicianId !== "T-01", "never re-offered to T-01");
            yes(s.store.state.data.auditLog.some((l) => l.includes("already declined or did not answer")), "the rule refused it");
        });

        test(G, "noAnswerInTimeIsTreatedAsADecline_P3WaitsFourHours", async () => {
            const s = await offered({ script: [...dispatchScript("REQ-1001"), ...nextTech("REQ-1001", "T-35")] });
            const o = s.req().offer;
            eq(4 * 60 * MINUTE, Date.parse(o.expiresAt) - Date.parse(o.sentAt));
            s.clock.t += 3 * 60 * MINUTE + 59 * MINUTE;
            let out = await s.call(REP, "poll", 0, true);
            eq("T-01", s.req().offer.technicianId, "still waiting after 3h59m");
            s.clock.t += 2 * MINUTE;
            out = await s.call(REP, "poll", 0, true);   // any page asking triggers the check
            eq("T-35", s.req().offer.technicianId, "offered to the next technician after 4 hours");
            yes(s.req().offerHistory.some((h) => h.event === "timeout" && h.technicianId === "T-01"));
            yes(s.sent.some((m) => m.subject.includes("offer expired")));
        });

        test(G, "aP2WaitsOnlyOneHour", async () => {
            const P2 = { impact: "MEDIUM", urgency: "MEDIUM", requiredSpecialty: "NETWORKING", requiredTools: [] };
            const s = await offered({ script: [toolUse("a", "get_request", { requestId: "REQ-1001" }),
                toolUse("c", "dispatch_request", { requestId: "REQ-1001", ...P2, technicianId: "T-01", rationale: "x" }), final("ok"),
                ...nextTech("REQ-1001", "T-35")] });
            eq(2, s.req().priority);
            eq(60 * MINUTE, Date.parse(s.req().offer.expiresAt) - Date.parse(s.req().offer.sentAt));
        });

        test(G, "afterThreeTechniciansTheRequestGoesToTheAuditQueue", async () => {
            const s = await offered({ script: [...dispatchScript("REQ-1001"), ...nextTech("REQ-1001", "T-35"), ...nextTech("REQ-1001", "T-39")] });
            await s.pub("offerRespond", "REQ-1001", s.req().offer.token, "decline");
            await s.pub("offerRespond", "REQ-1001", s.req().offer.token, "decline");
            eq(3, s.req().offerHistory.filter((h) => h.event === "offered").length);
            await s.pub("offerRespond", "REQ-1001", s.req().offer.token, "decline");
            const r = s.req();
            yes(r.needsAudit, "a rep takes over");
            yes(r.auditReason.includes("3 technicians were tried"));
            eq("NEW", r.status);
            eq(null, r.offer);
        });

        test(G, "withoutAnAgentADeclineGoesStraightToTheAuditQueue", async () => {
            const s = await offered({ simulate: true });
            // same data, but the agent is switched off when the technician declines
            const api2 = new DA.DispatchApi({ store: s.store, claude: null, now: () => s.clock.t });
            const o = await api2.handlePublic({ op: "offerRespond", args: ["REQ-1001", s.req().offer.token, "decline", null, "busy"] });
            eq(200, o.status);
            const r = s.req();
            yes(r.needsAudit, "no agent to choose again: a rep takes over");
            yes(r.auditReason.includes("agent is not available"));
            eq("NEW", r.status);
        });

        test(G, "aRepTakingOverCancelsTheOfferAndTellsTheTechnician", async () => {
            const s = await offered();
            const job = { impact: "LOW", urgency: "MEDIUM", specialty: "NETWORKING", tools: [], skills: [], parts: [], technicianId: "T-03", note: "mine" };
            eq(200, (await s.call(REP, "repDispatch", "REQ-1001", job)).status);
            const r = s.req();
            eq("IN_PROGRESS", r.status);
            eq("T-03", r.assignedTechnicianId);
            eq(null, r.offer);
            yes(s.sent.some((m) => m.subject.includes("offer cancelled")));
            eq(null, r.scheduledStart);
        });

        test(G, "repsCannotSetAStatusWhileAnOfferIsOpenButCanSendItToAudit", async () => {
            const s = await offered();
            const out = await s.call(REP, "setStatus", "REQ-1001", "ON_HOLD");
            eq(400, out.status);
            yes(out.json.error.includes("Take over"));
        });

        test(G, "p1IsStillHeldForARepAndNeverEmailsAnyone", async () => {
            const P1 = { impact: "HIGH", urgency: "HIGH", requiredSpecialty: "NETWORKING", requiredTools: [] };
            const s = await offered({ script: [toolUse("a", "get_request", { requestId: "REQ-1001" }),
                toolUse("c", "dispatch_request", { requestId: "REQ-1001", ...P1, technicianId: "T-06", rationale: "x" }), final("held")] });
            eq(0, s.sent.length, "no email for a P1");
            eq(0, s.store.state.data.outbox.length);
            const r = s.req();
            eq("NEW", r.status);
            eq("T-06", r.proposedTechnicianId);
            eq(200, (await s.call(REP, "approveProposal", "REQ-1001")).status);
            eq("IN_PROGRESS", s.req().status);
            eq(0, s.sent.length, "approving a P1 sends nothing either");
        });

        test(G, "aPendingOfferCountsTowardTheThreeJobLimit", async () => {
            const s = await offered();
            const svc = new DA.BrowserDispatchService({ state: clone(s.store.state.data) });
            eq(1, svc.technicianLoad("T-01").active);
            eq(0, svc.technicianLoad("T-01", "REQ-1001").active, "not counted against its own request");
        });

        test(G, "ifTheTechnicianNoLongerQualifiesAtReplyTimeTheJobMovesOn", async () => {
            const s = await offered({ script: [...dispatchScript("REQ-1001"), ...nextTech("REQ-1001", "T-35")] });
            const o = s.req().offer;
            // three P3 jobs fill the technician's schedule before they answer
            const d = clone(s.store.state.data);
            for (let i = 0; i < 3; i++) d.requests.push({ ...clone(d.requests[0]), id: "REQ-90" + i, status: "IN_PROGRESS", assignedTechnicianId: "T-01", offer: null, priority: 3 });
            s.store.state.data = d;
            const out = await s.pub("offerRespond", "REQ-1001", o.token, "accept", o.proposedStart);
            eq("unavailable", out.json.result.result);
            yes(s.req().declinedTechnicianIds.includes("T-01"));
            eq("T-35", s.req().offer.technicianId);
        });

        test(G, "olderSavedDataIsUpgradedToTheNewVersion", async () => {
            const s = setup({ claude: null });
            await withStaff(s);
            const d = clone(s.store.state.data);
            d.version = 2; delete d.outbox; delete d.mailCounter;
            s.store.state.data = d;
            const me = await s.call(REP, "me");
            eq(200, me.status);
            eq(3, s.store.state.data.version);
            yes(Array.isArray(s.store.state.data.outbox));
        });
    }

    // ================================================================== Central time slots

    {
        const G = "Central time";
        test(G, "slotsAreTodayAndTomorrowOnTheHourBetweenSevenAndSixCentral", async () => {
            const at = Date.parse("2026-12-01T16:10:00Z");   // 10:10 AM CST on Tue Dec 1
            const slots = DA.Offers.slots(at, at);
            eq(DA.Central.toMs(2026, 12, 1, 11), slots[0], "first slot is 11:00 (10:10 + 15 minutes rounds up)");
            eq(DA.Central.toMs(2026, 12, 2, 18), slots[slots.length - 1], "last slot is tomorrow 6 PM");
            eq(8 + 12, slots.length);
            eq("Tue, Dec 1, 11:00 AM CST", DA.Central.label(slots[0]));
            yes(slots.every((ms) => { const p = DA.Central.parts(ms); return p.min === 0 && p.h >= 7 && p.h <= 18; }));
        });
        test(G, "afterSixPMTheOfferProposesTomorrowMorning", async () => {
            const at = Date.parse("2026-12-01T01:30:00Z");   // 7:30 PM CST on Mon Nov 30
            eq("Tue, Dec 1, 7:00 AM CST", DA.Central.label(DA.Offers.proposedStart(at)));
        });
        test(G, "summerUsesDaylightTime", async () => {
            eq("Wed, Jul 1, 9:00 AM CDT", DA.Central.label(DA.Central.toMs(2026, 7, 1, 9)));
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
