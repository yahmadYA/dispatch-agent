/*
 * The dispatch API. This is where every rule is enforced, on the server, after the caller has been
 * identified. The browser only sends "please do X"; it never decides who may do what.
 *
 * Request:  { op: "submit", args: [clientName, locationId, description] }   (args are positional)
 * Response: { ok: true, role, result?, snapshot?, ... }  or  { ok: false, error, code }
 *
 * The API is storage-agnostic. It talks to a "store" with these methods (server/supabase.js is the real
 * one; the tests use an in-memory one):
 *   getProfile(id), createProfile(row), touchProfile(id, fields), listProfiles(), setRole(id, role)
 *   getVersion(), loadState() -> {version, data}, saveState(data, expectedVersion) -> newVersion
 *   (saveState throws DA.StoreConflict when someone else saved first.)
 */
(function () {
    "use strict";
    const DA = (window.DA = window.DA || {});
    const { DispatchError, Status } = DA;

    class StoreConflict extends Error {}
    DA.StoreConflict = StoreConflict;

    const STATE_VERSION = 2;                       // must match service.js
    const TRIAGE_STALE_MS = 3 * 60 * 1000;         // an agent run silent for this long was interrupted
    const RANK = { customer: 1, rep: 2, admin: 3 };
    const ROLES = Object.keys(RANK);
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    /** The role each operation needs at least. */
    const OPS = {
        me: "customer", poll: "customer", submit: "customer",
        approveProposal: "rep", rejectProposal: "rep", setStatus: "rep", repDispatch: "rep",
        restock: "rep", transfer: "rep", adjust: "rep", auditLog: "rep",
        listUsers: "admin", setRole: "admin", resetDemoData: "admin"
    };

    const oneLine = (s) => {
        const t = s == null ? "" : String(s).replace(/\s+/g, " ").trim();
        return t.length > 300 ? t.substring(0, 297) + "..." : t;
    };
    const trimLine = (s) => (s.length > 700 ? s.substring(0, 697) + "..." : s);
    const ok = (body, background) => ({ status: 200, json: { ok: true, ...body }, background: background || null });
    const fail = (status, error, code) => ({ status, json: { ok: false, error, code }, background: null });

    class DispatchApi {
        /**
         * @param opts.store               see above
         * @param opts.claude              object with createMessage(body), or null when the agent is off
         * @param opts.model               Claude model name
         * @param opts.bootstrapAdmins     lower-case emails that become admin on their first sign-in
         * @param opts.maxSubmitsPerHour   per customer account
         * @param opts.maxAgentRunsPerHour for everyone together (cost guard)
         */
        constructor(opts) {
            this.store = opts.store;
            this.claude = opts.claude || null;
            this.model = opts.model || "claude-sonnet-5-5";
            this.bootstrapAdmins = (opts.bootstrapAdmins || []).map((e) => e.toLowerCase());
            this.maxSubmitsPerHour = opts.maxSubmitsPerHour || 10;
            this.maxAgentRunsPerHour = opts.maxAgentRunsPerHour || 60;
            this.now = opts.now || (() => Date.now());
        }

        // ------------------------------------------------------------------ entry point

        /** @param user {id, email, emailVerified, name, provider} - already verified by the caller */
        async handle(user, body) {
            const op = body && body.op;
            if (typeof op !== "string" || !Object.prototype.hasOwnProperty.call(OPS, op)) {
                return fail(400, "Unknown operation.", "bad_request");
            }
            const args = body.args === undefined ? [] : body.args;
            if (!Array.isArray(args) || args.length > 8) return fail(400, "args must be a short array.", "bad_request");

            try {
                const profile = await this.ensureProfile(user);
                if (RANK[profile.role] < RANK[OPS[op]]) {
                    return fail(403, "Your account does not have access to this action.", "forbidden");
                }
                const out = await this["op_" + op](profile, args);
                if (out.json.ok) out.json.role = profile.role;   // the browser notices role changes from this
                return out;
            } catch (e) {
                if (e instanceof DispatchError) return fail(400, e.message, "rule");
                if (e instanceof StoreConflict) return fail(409, "The queue is busy right now. Please try again.", "busy");
                console.error("API error in " + op + ":", e && e.stack ? e.stack : e);
                return fail(500, "Something went wrong on the server. Please try again.", "server");
            }
        }

        // ------------------------------------------------------------------ accounts

        async ensureProfile(user) {
            if (!user || !UUID.test(user.id || "")) throw new Error("Bad user id");
            let p = await this.store.getProfile(user.id);
            if (!p) {
                const email = user.email ? String(user.email).toLowerCase() : null;
                const boot = email && user.emailVerified && this.bootstrapAdmins.includes(email);
                p = await this.store.createProfile({
                    id: user.id, email, display_name: user.name || null, provider: user.provider || null,
                    role: boot ? "admin" : "customer"
                });
            }
            return p;
        }

        publicProfile(p) {
            return { id: p.id, email: p.email, name: p.display_name || p.email, role: p.role };
        }

        // ------------------------------------------------------------------ state access

        /** Loads the shared state into a service. Interrupted agent runs are flagged for a rep. */
        async load(persist) {
            const row = await this.store.loadState();
            const data = row.data;
            const valid = data && data.version === STATE_VERSION && Array.isArray(data.requests);
            const svc = new DA.BrowserDispatchService(valid ? { state: data } : {});
            let version = row.version;
            const recovered = svc.recoverInterruptedTriage(TRIAGE_STALE_MS);
            const dirty = !valid || recovered.length > 0;
            if (dirty && persist) {
                try {
                    version = await this.store.saveState(svc.state, version);
                } catch (e) {
                    if (!(e instanceof StoreConflict)) throw e;
                    return this.load(persist);   // someone else saved first: start again
                }
            }
            return { svc, version, dirty };
        }

        /** Runs fn on the latest state and saves. If someone else saved first, it runs again on their state. */
        async mutate(fn) {
            for (let attempt = 0; attempt < 5; attempt++) {
                const { svc, version } = await this.load(false);
                const result = fn(svc);
                try {
                    const newVersion = await this.store.saveState(svc.state, version);
                    return { svc, result, version: newVersion };
                } catch (e) {
                    if (!(e instanceof StoreConflict)) throw e;
                }
            }
            throw new StoreConflict("too many conflicting saves");
        }

        // ------------------------------------------------------------------ what each role may see

        snapshot(profile, svc, version) {
            const s = svc.state;
            let state;
            if (RANK[profile.role] >= RANK.rep) {
                // Everything except the audit log, which is large and downloaded on request.
                state = { ...s, auditLog: [], customerRequests: [] };
            } else {
                const mine = s.requests.filter((r) => r.ownerId === profile.id).map((r) => ({
                    id: r.id, clientName: r.clientName, locationId: r.locationId, description: r.description,
                    createdAt: r.createdAt, status: r.status, priority: r.priority, needsAudit: r.needsAudit,
                    assignedTechnicianId: r.assignedTechnicianId, customerMessage: r.customerMessage,
                    ownerId: r.ownerId
                }));
                const techIds = new Set(mine.map((r) => r.assignedTechnicianId).filter(Boolean));
                state = {
                    version: s.version, counter: 0, warehouses: [], locations: s.locations,
                    technicians: s.technicians.filter((t) => techIds.has(t.id)).map((t) => ({ id: t.id, name: t.name })),
                    stock: {}, vanPar: {}, requests: mine, activity: [], auditLog: [], inventoryLog: [],
                    customerRequests: [], triaging: {}
                };
            }
            return { version, state, me: this.publicProfile(profile), agent: !!this.claude };
        }

        // ------------------------------------------------------------------ everyone

        async op_me(profile) {
            await this.store.touchProfile(profile.id);
            const { svc, version } = await this.load(true);
            return ok({ me: this.publicProfile(profile), snapshot: this.snapshot(profile, svc, version) }, null);
        }

        /** args: [sinceVersion, forceFullCheck]. Cheap when nothing changed (reads one number). */
        async op_poll(profile, args) {
            const since = Number(args[0]);
            const force = !!args[1];
            if (!force && Number.isFinite(since)) {
                const v = await this.store.getVersion();
                if (v === since) return ok({ unchanged: true, version: v });
            }
            const { svc, version } = await this.load(true);
            return ok({ snapshot: this.snapshot(profile, svc, version) });
        }

        /** args: [clientName, locationId, description] */
        async op_submit(profile, args) {
            const agentOn = !!this.claude;
            let reason = null;
            const { svc, result, version } = await this.mutate((svc) => {
                const hourAgo = this.now() - 3600 * 1000;
                const recent = svc.state.requests.filter((r) => Date.parse(r.createdAt) > hourAgo);
                if (profile.role === "customer") {
                    const mine = recent.filter((r) => r.ownerId === profile.id).length;
                    if (mine >= this.maxSubmitsPerHour) {
                        throw new DispatchError("You have reached the limit of " + this.maxSubmitsPerHour
                            + " requests per hour. Please try again later, or call your support team.");
                    }
                }
                const created = svc.submit(args[0], args[1], args[2]);
                const live = svc.findRequest(created.id);
                live.ownerId = profile.id;
                live.ownerEmail = profile.email;
                reason = null;
                if (!agentOn) reason = "Automatic triage is unavailable (the agent is not configured on the server). Needs manual handling.";
                else if (recent.length >= this.maxAgentRunsPerHour) reason = "Automatic triage is paused: the hourly agent limit was reached. Needs manual handling.";
                if (reason) svc.sendToAudit(created.id, reason);
                else {
                    svc.markTriage(created.id);
                    svc.logActivity(created.id + " agent triage started");
                }
                return created.id;
            });
            const background = reason ? null : this.triage(result);
            return ok({ result: { id: result }, snapshot: this.snapshot(profile, svc, version) }, background);
        }

        // ------------------------------------------------------------------ the agent

        /**
         * Runs Claude on one request. The run works on a private copy of the state; at the end it is saved in
         * one step. If someone else saved in the meantime, the agent's tool calls are replayed on the latest
         * state, where every rule is checked again, so the result is always valid.
         */
        async triage(requestId) {
            const rec = [];
            let first;
            try {
                first = await this.load(false);
            } catch (e) {
                console.error("Triage could not load the state:", e);
                return;
            }
            const { svc } = first;
            const inner = new DA.ToolExecutor(svc, (line) => svc.appendAuditLine(trimLine(line)));
            const executor = { execute: (name, input) => { rec.push({ k: "tool", name, input }); return inner.execute(name, input); } };
            const agent = new DA.DispatchAgent(this.claude, executor, this.model);
            agent.setActivityListener((line) => { rec.push({ k: "act", line }); svc.logActivity(line); });

            let summary = null;
            let error = null;
            try {
                summary = await agent.run("Triage and dispatch service request " + requestId + ".", () => svc.markTriage(requestId));
            } catch (e) {
                error = e;
            }
            try {
                await this.finishTriage(requestId, rec, first, summary, error);
            } catch (e) {
                console.error("Triage result could not be saved:", e);   // the stale-run recovery will flag the request
            }
        }

        async finishTriage(id, rec, first, summary, error) {
            const finish = (svc) => {
                if (error) {
                    try {
                        svc.sendToAudit(id, "Automatic triage failed: " + (error.message || error));
                    } catch (e) {
                        svc.logActivity(id + " triage failed and could not be flagged: " + oneLine(error.message));
                    }
                } else {
                    svc.logActivity(id + " agent finished: " + oneLine(summary));
                    const r = svc.getRequest(id);
                    if (r && r.status === Status.NEW && !r.needsAudit) {
                        svc.sendToAudit(id, "The agent finished without dispatching or flagging this request. Its last message: " + oneLine(summary));
                    }
                }
                svc.clearTriage(id);
            };

            let cur = first;
            finish(cur.svc);
            for (let attempt = 0; attempt < 6; attempt++) {
                try {
                    await this.store.saveState(cur.svc.state, cur.version);
                    return;
                } catch (e) {
                    if (!(e instanceof StoreConflict)) throw e;
                }
                cur = await this.load(false);
                this.replay(cur.svc, rec);
                finish(cur.svc);
            }
            throw new StoreConflict("could not save the triage result");
        }

        replay(svc, rec) {
            const exec = new DA.ToolExecutor(svc, (line) => svc.appendAuditLine(trimLine(line)));
            for (const ev of rec) {
                if (ev.k === "act") svc.logActivity(ev.line);
                else exec.execute(ev.name, ev.input);
            }
        }

        // ------------------------------------------------------------------ support reps

        async rep(profile, requestId, fn, what) {
            const { svc, version } = await this.mutate((svc) => {
                const r = fn(svc);
                svc.logActivity((requestId ? requestId + ": " : "") + what + " by " + (profile.email || profile.id));
                return r;
            });
            return ok({ snapshot: this.snapshot(profile, svc, version) });
        }

        op_approveProposal(p, a) { return this.rep(p, a[0], (s) => s.approveProposal(a[0]), "proposal approved"); }
        op_rejectProposal(p, a) { return this.rep(p, a[0], (s) => s.rejectProposal(a[0]), "proposal rejected"); }
        op_setStatus(p, a) { return this.rep(p, a[0], (s) => s.setStatus(a[0], a[1]), "status set to " + a[1]); }
        op_repDispatch(p, a) { return this.rep(p, a[0], (s) => s.repDispatch(a[0], a[1] || {}), "manual dispatch"); }
        op_restock(p, a) { return this.rep(p, null, (s) => s.restock(a[0], a[1], a[2], a[3]), "restock " + a[1] + " at " + a[0]); }
        op_transfer(p, a) { return this.rep(p, null, (s) => s.transfer(a[0], a[1], a[2], a[3], a[4]), "transfer " + a[2] + " " + a[0] + " to " + a[1]); }
        op_adjust(p, a) { return this.rep(p, null, (s) => s.adjust(a[0], a[1], a[2], a[3]), "count adjusted for " + a[1] + " at " + a[0]); }

        async op_auditLog() {
            const { svc } = await this.load(false);
            return ok({ lines: svc.auditLog() });
        }

        // ------------------------------------------------------------------ admins

        async op_listUsers() {
            const rows = await this.store.listProfiles();
            return ok({ users: rows.map((p) => ({
                id: p.id, email: p.email, name: p.display_name, provider: p.provider, role: p.role,
                createdAt: p.created_at, lastSeenAt: p.last_seen_at
            })) });
        }

        /** args: [userId, role] */
        async op_setRole(profile, args) {
            const [userId, role] = args;
            if (typeof userId !== "string" || !UUID.test(userId)) throw new DispatchError("Unknown user.");
            if (!ROLES.includes(role)) throw new DispatchError("Role must be one of: " + ROLES.join(", ") + ".");
            if (userId === profile.id) throw new DispatchError("You cannot change your own role. Ask another admin.");
            const updated = await this.store.setRole(userId, role);
            if (!updated) throw new DispatchError("That user no longer exists.");
            return ok({ user: { id: updated.id, email: updated.email, role: updated.role } });
        }

        async op_resetDemoData(profile) {
            const { svc, version } = await this.mutate((svc) => {
                svc.resetDemoData();
                svc.logActivity("Demo data reset by " + (profile.email || profile.id));
            });
            return ok({ snapshot: this.snapshot(profile, svc, version) });
        }
    }

    DA.DispatchApi = DispatchApi;
})();
