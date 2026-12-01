/*
 * The browser's connection to the server.
 *
 *   ApiClient      sends {op, args} to the Worker with the signed-in user's token.
 *   RemoteService  looks like BrowserDispatchService to the screens, so they read data the same way
 *                  (service.requests(), service.technicians() ...). The data is a snapshot the server sent;
 *                  every change is a call to the server, which checks the rules and who is asking, saves
 *                  the result for everyone, and sends back the new snapshot.
 */
(function () {
    "use strict";
    const DA = (window.DA = window.DA || {});

    /** The server could not be reached, or refused (not signed in, not allowed, busy, broken). */
    class ApiError extends Error {
        constructor(message, code, status) {
            super(message);
            this.name = "ApiError";
            this.code = code || "error";
            this.status = status || 0;
        }
    }
    DA.ApiError = ApiError;

    const REQUEST_TIMEOUT_MS = 30000;

    class ApiClient {
        constructor(url, auth, fetchFn) {
            this.url = String(url || "").trim();
            this.auth = auth;
            this.fetch = fetchFn || ((...a) => fetch(...a));
        }

        isConfigured() {
            return /^https?:\/\/.+/.test(this.url);
        }

        /** Resolves with the server's answer. Rule problems throw DispatchError; everything else throws ApiError. */
        async call(op, ...args) {
            let out = await this.send(op, args, await this.auth.accessToken());
            if (out.status === 401) {
                const fresh = await this.auth.refresh();   // the token may have just expired
                if (fresh) out = await this.send(op, args, fresh);
            }
            const j = out.json;
            if (out.status === 200 && j && j.ok) return j;
            const message = (j && j.error) || "The server answered with an error (" + out.status + ").";
            if (j && j.code === "rule") throw new DA.DispatchError(message);
            throw new ApiError(message, j && j.code, out.status);
        }

        async send(op, args, token) {
            if (!token) throw new ApiError("Please sign in again.", "unauthenticated", 401);
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
            let res;
            try {
                res = await this.fetch(this.url, {
                    method: "POST",
                    headers: { "content-type": "application/json", authorization: "Bearer " + token },
                    body: JSON.stringify({ op, args }),
                    signal: controller.signal
                });
            } catch (e) {
                throw new ApiError(e && e.name === "AbortError" ? "The server did not answer in time. Please try again."
                    : "Could not reach the server. Check your internet connection.", "network", 0);
            } finally {
                clearTimeout(timer);
            }
            let json = null;
            try {
                json = await res.json();
            } catch (e) { /* not JSON */ }
            return { status: res.status, json };
        }
    }
    DA.ApiClient = ApiClient;

    const EMPTY_STATE = () => ({
        version: 3, counter: 0, warehouses: [], locations: [], technicians: [], stock: {}, vanPar: {},
        requests: [], activity: [], auditLog: [], inventoryLog: [], customerRequests: [], triaging: {}, outbox: [], mailCounter: 0
    });

    const POLL_FAST_MS = 3000;     // while the agent is working on a request
    const POLL_NORMAL_MS = 10000;
    const POLL_HIDDEN_MS = 30000;  // tab in the background
    const FULL_CHECK_EVERY = 6;    // every 6th poll asks for a full check (finds interrupted agent runs)

    class RemoteService extends DA.BrowserDispatchService {
        constructor(api) {
            super({ state: EMPTY_STATE() });
            this.api = api;
            this.version = -1;
            this.me = null;          // {id, email, name, role}
            this.role = null;
            this.agent = false;      // is the AI agent switched on at the server?
            this.onRoleChange = null;
            this.polls = 0;
            this.pollTimer = null;
            this.pollHandler = null;
        }

        // ------------------------------------------------------------------ talking to the server

        applySnapshot(snap) {
            if (snap.version < this.version) return;   // an older answer arrived late
            this.version = snap.version;
            this.me = snap.me;
            this.agent = !!snap.agent;
            this.state = { ...EMPTY_STATE(), ...snap.state };
            this.fireChange();
        }

        /** Sends one operation, applies the snapshot that comes back, and returns the whole answer. */
        async call(op, ...args) {
            const out = await this.api.call(op, ...args);
            if (out.role && this.role && out.role !== this.role && this.onRoleChange) this.onRoleChange(out.role);
            if (out.role) this.role = out.role;
            if (out.snapshot) this.applySnapshot(out.snapshot);
            return out;
        }

        /** First load after sign-in. */
        async load() {
            const out = await this.call("me");
            this.role = out.role;
            return this.me;
        }

        /** Asks whether anything changed; downloads only if so. */
        async refresh(force) {
            await this.call("poll", this.version, !!force);
        }

        // ------------------------------------------------------------------ live updates

        startPolling(onError) {
            this.pollHandler = onError || null;
            const anyWorking = () => this.state.requests.some((r) => r.status === "NEW" && !r.needsAudit);
            const next = () => {
                const hidden = typeof document !== "undefined" && document.hidden;
                return hidden ? POLL_HIDDEN_MS : anyWorking() ? POLL_FAST_MS : POLL_NORMAL_MS;
            };
            const tick = async () => {
                try {
                    this.polls++;
                    // An offer whose answer time has passed changes nothing in the database until someone asks the
                    // server to check, so any open page does that.
                    const now = Date.now();
                    const overdue = this.state.requests.some((r) => {
                        const due = r.offer ? r.offer.expiresAt : r.offerExpiresAt;
                        return r.status === "AWAITING_TECHNICIAN" && due && Date.parse(due) <= now;
                    });
                    await this.refresh(overdue || this.polls % FULL_CHECK_EVERY === 0);
                } catch (e) {
                    if (this.pollHandler) this.pollHandler(e);
                }
                this.pollTimer = setTimeout(tick, next());
            };
            this.stopPolling();
            this.pollTimer = setTimeout(tick, next());
            if (typeof document !== "undefined") {
                this.onVisible = () => { if (!document.hidden) { clearTimeout(this.pollTimer); tick(); } };
                document.addEventListener("visibilitychange", this.onVisible);
            }
        }

        stopPolling() {
            clearTimeout(this.pollTimer);
            if (this.onVisible && typeof document !== "undefined") document.removeEventListener("visibilitychange", this.onVisible);
        }

        // ------------------------------------------------------------------ what the screens call

        customerRequests() {
            const me = this.me && this.me.id;
            return this.state.requests.filter((r) => r.ownerId === me).map((r) => r.id);
        }

        async submit(clientName, locationId, description) {
            return (await this.call("submit", clientName, locationId, description)).result;
        }
        async approveProposal(id) { await this.call("approveProposal", id); }
        async rejectProposal(id) { await this.call("rejectProposal", id); }
        async setStatus(id, status) { await this.call("setStatus", id, status); }
        async repDispatch(id, job) { await this.call("repDispatch", id, job); }
        async restock(wh, sku, qty, note) { await this.call("restock", wh, sku, qty, note); }
        async transfer(from, to, sku, qty, note) { await this.call("transfer", from, to, sku, qty, note); }
        async adjust(loc, sku, qty, reason) { await this.call("adjust", loc, sku, qty, reason); }
        async resetDemoData() { await this.call("resetDemoData"); }

        async downloadAuditLog() { return (await this.api.call("auditLog")).lines; }
        async listUsers() { return (await this.api.call("listUsers")).users; }
        async setRole(userId, role) { return (await this.api.call("setRole", userId, role)).user; }
    }
    DA.RemoteService = RemoteService;
})();
