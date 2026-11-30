/*
 * The Supabase side: verify a sign-in token, and read/write the two tables with the SECRET key.
 * The secret key bypasses Row Level Security, so it exists only here, in the Worker, never in the website.
 */
(function () {
    "use strict";
    const DA = (window.DA = window.DA || {});
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const TIMEOUT_MS = 15000;

    class SupabaseStore {
        /** @param cfg {url, publishableKey, secretKey}  @param fetchFn optional, for tests */
        constructor(cfg, fetchFn) {
            this.url = String(cfg.url || "").replace(/\/+$/, "");
            this.publishableKey = cfg.publishableKey;
            this.secretKey = cfg.secretKey;
            this.fetch = fetchFn || ((...a) => fetch(...a));
        }

        // ------------------------------------------------------------------ sign-in token

        /** Asks Supabase Auth who owns this access token. Returns null if it is invalid or expired. */
        async getUser(token) {
            const res = await this.fetch(this.url + "/auth/v1/user", {
                headers: { apikey: this.publishableKey, authorization: "Bearer " + token },
                signal: AbortSignal.timeout(TIMEOUT_MS)
            });
            if (!res.ok) return null;
            const u = await res.json();
            if (!u || !u.id) return null;
            const meta = u.user_metadata || {};
            return {
                id: u.id,
                email: u.email || meta.email || null,
                emailVerified: meta.email_verified === true,
                name: meta.full_name || meta.name || null,
                provider: (u.app_metadata && u.app_metadata.provider) || null
            };
        }

        // ------------------------------------------------------------------ database

        headers(extra) {
            const h = { apikey: this.secretKey, "content-type": "application/json", ...extra };
            if (/^eyJ/.test(this.secretKey)) h.authorization = "Bearer " + this.secretKey;   // legacy service_role key
            return h;
        }

        async rest(path, init) {
            const res = await this.fetch(this.url + "/rest/v1/" + path, {
                ...init, headers: this.headers(init && init.headers), signal: AbortSignal.timeout(TIMEOUT_MS)
            });
            const text = await res.text();
            if (!res.ok) throw new Error("Supabase " + res.status + " on " + path.split("?")[0] + ": " + text.slice(0, 300));
            return text ? JSON.parse(text) : null;
        }

        async getProfile(id) {
            if (!UUID.test(id)) throw new Error("Bad id");
            const rows = await this.rest("profiles?id=eq." + id + "&select=*");
            return rows && rows[0] ? rows[0] : null;
        }

        async createProfile(row) {
            await this.rest("profiles", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify(row) });
            return this.getProfile(row.id);   // re-read: another request may have created it first
        }

        async touchProfile(id) {
            if (!UUID.test(id)) throw new Error("Bad id");
            await this.rest("profiles?id=eq." + id, {
                method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ last_seen_at: new Date().toISOString() })
            });
        }

        async listProfiles() {
            return this.rest("profiles?select=*&order=created_at.asc&limit=500");
        }

        /** Returns the updated row, or null if there is no such user. */
        async setRole(id, role) {
            if (!UUID.test(id)) throw new Error("Bad id");
            const rows = await this.rest("profiles?id=eq." + id, {
                method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ role })
            });
            return rows && rows[0] ? rows[0] : null;
        }

        async getVersion() {
            const rows = await this.rest("app_state?id=eq.1&select=version");
            if (!rows || !rows[0]) throw new Error("The app_state row is missing. Run supabase/schema.sql.");
            return Number(rows[0].version);
        }

        async loadState() {
            const rows = await this.rest("app_state?id=eq.1&select=version,data");
            if (!rows || !rows[0]) throw new Error("The app_state row is missing. Run supabase/schema.sql.");
            return { version: Number(rows[0].version), data: rows[0].data };
        }

        /** Saves only if nobody saved since expectedVersion. Throws DA.StoreConflict otherwise. */
        async saveState(data, expectedVersion) {
            const next = expectedVersion + 1;
            const rows = await this.rest("app_state?id=eq.1&version=eq." + expectedVersion + "&select=version", {
                method: "PATCH", headers: { Prefer: "return=representation" },
                body: JSON.stringify({ data, version: next, updated_at: new Date().toISOString() })
            });
            if (!rows || rows.length === 0) throw new DA.StoreConflict("version changed");
            return next;
        }
    }
    DA.SupabaseStore = SupabaseStore;
})();
