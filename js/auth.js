/*
 * Sign-in with Google or Microsoft through Supabase Auth (the "implicit" browser flow, no library needed).
 *
 *   signIn("google" | "azure")  -> sends the browser to Supabase, which sends it to Google/Microsoft
 *   init()                      -> on return, reads the tokens from the address, saves them, cleans the address
 *   accessToken()               -> a valid token for the API; refreshes it shortly before it expires
 *   signOut()
 *
 * The tokens live in this browser's localStorage. They only prove WHO you are; what you may do is decided
 * by the server (see server/api.js), so editing anything here cannot give an account more access.
 */
(function () {
    "use strict";
    const DA = (window.DA = window.DA || {});

    const SESSION_KEY = "dispatch-agent-session";
    const REFRESH_MARGIN_S = 60;
    const PROVIDERS = { google: "Google", azure: "Microsoft" };

    class Auth {
        /**
         * @param config  window.DISPATCH_CONFIG
         * @param env     {storage, location, history, fetch, now} - injectable for tests
         */
        constructor(config, env = {}) {
            this.url = String((config && config.SUPABASE_URL) || "").trim().replace(/\/+$/, "");
            this.key = String((config && config.SUPABASE_PUBLISHABLE_KEY) || "").trim();
            this.storage = env.storage !== undefined ? env.storage : safeStorage();
            this.loc = env.location || window.location;
            this.hist = env.history || window.history;
            this.fetch = env.fetch || ((...a) => fetch(...a));
            this.now = env.now || (() => Math.floor(Date.now() / 1000));
            this.error = null;        // a message to show on the sign-in screen
            this.refreshing = null;
            this.session = this.readSession();
        }

        isConfigured() {
            return /^https:\/\/.+/.test(this.url) && this.key.length > 10;
        }

        readSession() {
            try {
                const s = JSON.parse(this.storage.getItem(SESSION_KEY));
                return s && s.access_token && s.refresh_token ? s : null;
            } catch (e) {
                return null;
            }
        }

        writeSession(s) {
            this.session = s;
            try {
                if (s) this.storage.setItem(SESSION_KEY, JSON.stringify(s));
                else this.storage.removeItem(SESSION_KEY);
            } catch (e) {
                console.warn("Could not save the sign-in in this browser.", e);
            }
        }

        /** Where Supabase sends the browser back to: this page, without any query or hash. */
        returnUrl() {
            return this.loc.origin + this.loc.pathname;
        }

        providerLabel(p) {
            return PROVIDERS[p] || p;
        }

        signIn(provider) {
            if (!PROVIDERS[provider]) throw new Error("Unknown sign-in provider.");
            let url = this.url + "/auth/v1/authorize?provider=" + encodeURIComponent(provider)
                + "&redirect_to=" + encodeURIComponent(this.returnUrl());
            if (provider === "azure") url += "&scopes=" + encodeURIComponent("email");   // Microsoft needs this to share the email
            this.loc.assign(url);
        }

        /** Call once at startup. Picks up a sign-in that just finished, then returns the session or null. */
        async init() {
            const hash = new URLSearchParams((this.loc.hash || "").replace(/^#/, ""));
            const query = new URLSearchParams((this.loc.search || "").replace(/^\?/, ""));
            const err = hash.get("error_description") || query.get("error_description") || hash.get("error") || query.get("error");
            const access = hash.get("access_token");
            const refresh = hash.get("refresh_token");

            if (err || access) this.cleanAddress();
            if (err) {
                this.error = "Sign-in did not finish: " + err.replace(/\+/g, " ");
                return this.session;
            }
            if (access && refresh) {
                const expiresIn = Number(hash.get("expires_in")) || 3600;
                this.writeSession({
                    access_token: access, refresh_token: refresh,
                    expires_at: Number(hash.get("expires_at")) || this.now() + expiresIn
                });
            }
            return this.session;
        }

        cleanAddress() {
            try {
                this.hist.replaceState(null, "", this.returnUrl());
            } catch (e) { /* not important */ }
        }

        /** A token that is valid now, or null if the person must sign in again. */
        async accessToken() {
            const s = this.session || this.readSession();
            if (!s) return null;
            if (s.expires_at - this.now() > REFRESH_MARGIN_S) return s.access_token;
            return this.refresh();
        }

        /** Gets a new token with the refresh token. Several callers at once share one request. */
        refresh() {
            if (this.refreshing) return this.refreshing;
            const s = this.session || this.readSession();
            if (!s) return Promise.resolve(null);
            this.refreshing = (async () => {
                try {
                    const res = await this.fetch(this.url + "/auth/v1/token?grant_type=refresh_token", {
                        method: "POST",
                        headers: { apikey: this.key, "content-type": "application/json" },
                        body: JSON.stringify({ refresh_token: s.refresh_token })
                    });
                    if (res.status === 400 || res.status === 401 || res.status === 403) {
                        // Another tab may have refreshed already: use its tokens if they are newer.
                        const other = this.readSession();
                        if (other && other.refresh_token !== s.refresh_token) {
                            this.session = other;
                            return other.access_token;
                        }
                        this.writeSession(null);
                        return null;
                    }
                    if (!res.ok) throw new Error("The sign-in service answered " + res.status + ".");
                    const d = await res.json();
                    this.writeSession({
                        access_token: d.access_token, refresh_token: d.refresh_token,
                        expires_at: d.expires_at || this.now() + (d.expires_in || 3600)
                    });
                    return d.access_token;
                } finally {
                    this.refreshing = null;
                }
            })();
            return this.refreshing;
        }

        async signOut() {
            const s = this.session || this.readSession();
            this.writeSession(null);
            if (!s) return;
            try {
                await this.fetch(this.url + "/auth/v1/logout", {
                    method: "POST", headers: { apikey: this.key, authorization: "Bearer " + s.access_token }
                });
            } catch (e) { /* signed out here either way */ }
        }
    }

    function safeStorage() {
        try {
            localStorage.setItem("dispatch-agent-probe", "1");
            localStorage.removeItem("dispatch-agent-probe");
            return localStorage;
        } catch (e) {
            const m = new Map();   // private mode: works until the page is closed
            return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
        }
    }

    DA.Auth = Auth;
})();
