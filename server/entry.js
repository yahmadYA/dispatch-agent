/*
 * Cloudflare Worker entry point (the last part of the generated worker/worker.js).
 *
 * Settings (Worker > Settings > Variables and Secrets):
 *   SUPABASE_URL              Text    https://YOUR-PROJECT.supabase.co
 *   SUPABASE_PUBLISHABLE_KEY  Text    the publishable (anon) key
 *   SUPABASE_SECRET_KEY       Secret  the secret (service_role) key
 *   ANTHROPIC_API_KEY         Secret  optional; without it new requests go to the audit queue
 *   ALLOWED_ORIGINS           Text    e.g. https://your-name.github.io (comma separated)
 *   BOOTSTRAP_ADMIN_EMAILS    Text    your email: becomes admin on first sign-in (comma separated)
 *   MODEL                     Text    optional, default claude-sonnet-5-5
 *   MAX_SUBMITS_PER_HOUR      Text    optional, per customer, default 10
 *   MAX_AGENT_RUNS_PER_HOUR   Text    optional, all users together, default 60
 *   SITE_URL                  Text    the website's address, used in technician reply links
 *                                     e.g. https://your-name.github.io/dispatch-agent
 *   TECH_EMAIL                Text    every technician's email goes to this address (demo setup)
 *   MAIL_RELAY_URL            Text    the Google Apps Script web app address (mail-relay/Code.gs)
 *   MAIL_RELAY_SECRET         Secret  the shared password you put in that script
 * Without the last two (or TECH_EMAIL) emails are not sent; they are recorded and shown to reps instead.
 */
const DA = window.DA;

const MAX_BODY_BYTES = 100 * 1024;
const TOKEN_CACHE_MS = 60 * 1000;
const tokenCache = new Map();   // token -> {user, until}; lives only as long as this Worker instance

const list = (v) => String(v || "").split(",").map((s) => s.trim()).filter(Boolean);

function reply(status, body, cors) {
    return new Response(JSON.stringify(body), { status, headers: { ...cors, "content-type": "application/json" } });
}

async function authenticate(request, store) {
    const m = /^Bearer\s+(\S+)$/i.exec(request.headers.get("Authorization") || "");
    if (!m) return null;
    const token = m[1];
    const now = Date.now();
    const hit = tokenCache.get(token);
    if (hit && hit.until > now) return hit.user;
    const user = await store.getUser(token);
    if (tokenCache.size > 200) tokenCache.clear();
    if (user) tokenCache.set(token, { user, until: now + TOKEN_CACHE_MS });
    return user;
}

export default {
    async fetch(request, env, ctx) {
        const origin = request.headers.get("Origin") || "";
        const allowed = list(env.ALLOWED_ORIGINS);
        const originOk = allowed.includes(origin);
        const cors = { Vary: "Origin" };
        if (originOk) {
            cors["Access-Control-Allow-Origin"] = origin;
            cors["Access-Control-Allow-Methods"] = "POST, GET, OPTIONS";
            cors["Access-Control-Allow-Headers"] = "content-type, authorization";
            cors["Access-Control-Max-Age"] = "86400";
        }

        // Health check: open this Worker's address in a browser to see which settings are present.
        if (request.method === "GET") {
            return reply(200, {
                ok: true, service: "dispatch-api",
                configured: {
                    supabaseUrl: !!env.SUPABASE_URL, publishableKey: !!env.SUPABASE_PUBLISHABLE_KEY,
                    secretKey: !!env.SUPABASE_SECRET_KEY, anthropicKey: !!env.ANTHROPIC_API_KEY,
                    allowedOrigins: allowed.length, adminEmails: list(env.BOOTSTRAP_ADMIN_EMAILS).length,
                    siteUrl: !!env.SITE_URL, techEmail: !!env.TECH_EMAIL, mailRelay: !!(env.MAIL_RELAY_URL && env.MAIL_RELAY_SECRET)
                }
            }, cors);
        }
        if (request.method === "OPTIONS") return new Response(null, { status: originOk ? 204 : 403, headers: cors });
        if (!originOk) return reply(403, { ok: false, error: "This site is not allowed. Add " + (origin || "its address") + " to ALLOWED_ORIGINS.", code: "origin" }, cors);
        if (request.method !== "POST") return reply(405, { ok: false, error: "Use POST.", code: "bad_request" }, cors);
        if (!env.SUPABASE_URL || !env.SUPABASE_PUBLISHABLE_KEY || !env.SUPABASE_SECRET_KEY) {
            return reply(500, { ok: false, error: "The server is missing its Supabase settings.", code: "config" }, cors);
        }

        const store = new DA.SupabaseStore({
            url: env.SUPABASE_URL, publishableKey: env.SUPABASE_PUBLISHABLE_KEY, secretKey: env.SUPABASE_SECRET_KEY
        });

        let body;
        try {
            const raw = await request.text();
            if (raw.length > MAX_BODY_BYTES) return reply(413, { ok: false, error: "Request is too large.", code: "bad_request" }, cors);
            body = JSON.parse(raw);
        } catch (e) {
            return reply(400, { ok: false, error: "The request body must be JSON.", code: "bad_request" }, cors);
        }
        if (!body || typeof body !== "object" || Array.isArray(body)) {
            return reply(400, { ok: false, error: "The request body must be a JSON object.", code: "bad_request" }, cors);
        }

        const api = new DA.DispatchApi({
            store,
            claude: env.ANTHROPIC_API_KEY ? new DA.AnthropicClient(env.ANTHROPIC_API_KEY) : null,
            model: (env.MODEL || "claude-sonnet-5-5").trim(),
            bootstrapAdmins: list(env.BOOTSTRAP_ADMIN_EMAILS),
            maxSubmitsPerHour: Number(env.MAX_SUBMITS_PER_HOUR) || 10,
            maxAgentRunsPerHour: Number(env.MAX_AGENT_RUNS_PER_HOUR) || 60,
            mailer: env.MAIL_RELAY_URL && env.MAIL_RELAY_SECRET ? new DA.AppsScriptMailer(env.MAIL_RELAY_URL, env.MAIL_RELAY_SECRET) : null,
            techEmail: (env.TECH_EMAIL || "").trim(),
            siteUrl: (env.SITE_URL || "").trim()
        });

        if (api.isPublic(body.op)) {   // a technician's reply link: no account, the secret token is the proof
            const out = await api.handlePublic(body);
            if (out.background) ctx.waitUntil(out.background);
            return reply(out.status, out.json, cors);
        }

        let user;
        try {
            user = await authenticate(request, store);
        } catch (e) {
            return reply(502, { ok: false, error: "Could not reach the sign-in service.", code: "upstream" }, cors);
        }
        if (!user) return reply(401, { ok: false, error: "Please sign in again.", code: "unauthenticated" }, cors);

        const out = await api.handle(user, body);
        if (out.background) ctx.waitUntil(out.background);   // the agent keeps working after the reply is sent
        return reply(out.status, out.json, cors);
    }
};
