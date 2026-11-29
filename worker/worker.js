/*
 * Cloudflare Worker: a small proxy that keeps the Anthropic API key secret.
 *
 * The website sends Messages API request bodies here; the Worker adds the key and forwards them to Anthropic.
 *
 * Settings (Cloudflare dashboard > your Worker > Settings > Variables and Secrets):
 *   ANTHROPIC_API_KEY  (Secret)     your key from console.anthropic.com
 *   ALLOWED_ORIGINS    (Text)       comma-separated site origins allowed to call this Worker,
 *                                   e.g. "https://your-name.github.io,http://localhost:8000"
 *   ALLOWED_MODELS     (Text, opt.) comma-separated models the site may use (default: claude-sonnet-5-5)
 *   MAX_TOKENS_CAP     (Text, opt.) upper limit for max_tokens per call (default: 4096)
 *
 * Note: the Origin check stops other websites from using your Worker from a visitor's browser. It does not
 * stop someone calling the Worker from a script, because scripts can fake the Origin header. The model and
 * token caps limit what such a caller can do; for public use, also add a Cloudflare rate-limiting rule and
 * set a monthly spend limit in the Anthropic Console.
 */

const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";
const MAX_BODY_BYTES = 200 * 1024;

function list(value, fallback) {
    const items = String(value || "").split(",").map((s) => s.trim()).filter(Boolean);
    return items.length ? items : fallback;
}

function json(status, message, headers) {
    return new Response(JSON.stringify({ type: "error", error: { type: "proxy_error", message } }), {
        status,
        headers: { ...headers, "content-type": "application/json" }
    });
}

export default {
    async fetch(request, env) {
        const origin = request.headers.get("Origin") || "";
        const allowedOrigins = list(env.ALLOWED_ORIGINS, []);
        const originOk = allowedOrigins.includes(origin);

        const cors = { Vary: "Origin" };
        if (originOk) {
            cors["Access-Control-Allow-Origin"] = origin;
            cors["Access-Control-Allow-Methods"] = "POST, OPTIONS";
            cors["Access-Control-Allow-Headers"] = "content-type";
            cors["Access-Control-Max-Age"] = "86400";
        }

        if (request.method === "OPTIONS") {
            return new Response(null, { status: originOk ? 204 : 403, headers: cors });
        }
        if (!originOk) {
            return json(403, "This origin is not allowed. Add it to the Worker's ALLOWED_ORIGINS setting: " + (origin || "(none)"), cors);
        }
        if (request.method !== "POST") {
            return json(405, "Use POST.", cors);
        }
        if (!env.ANTHROPIC_API_KEY) {
            return json(500, "The Worker has no ANTHROPIC_API_KEY secret configured.", cors);
        }

        const length = Number(request.headers.get("content-length") || 0);
        if (length > MAX_BODY_BYTES) {
            return json(413, "Request body is too large.", cors);
        }

        let body;
        try {
            const raw = await request.text();
            if (raw.length > MAX_BODY_BYTES) return json(413, "Request body is too large.", cors);
            body = JSON.parse(raw);
        } catch (e) {
            return json(400, "The request body must be JSON.", cors);
        }
        if (!body || typeof body !== "object" || Array.isArray(body)) {
            return json(400, "The request body must be a JSON object.", cors);
        }

        const allowedModels = list(env.ALLOWED_MODELS, ["claude-sonnet-5-5"]);
        if (!allowedModels.includes(body.model)) {
            return json(400, "Model '" + body.model + "' is not allowed. Allowed: " + allowedModels.join(", "), cors);
        }
        const cap = Number(env.MAX_TOKENS_CAP) || 4096;
        body.max_tokens = Math.max(1, Math.min(Number(body.max_tokens) || 1024, cap));
        delete body.stream;   // the site does not stream

        let upstream;
        try {
            upstream = await fetch(ANTHROPIC_URL, {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    "x-api-key": env.ANTHROPIC_API_KEY,
                    "anthropic-version": ANTHROPIC_VERSION
                },
                body: JSON.stringify(body)
            });
        } catch (e) {
            return json(502, "Could not reach the Anthropic API.", cors);
        }

        return new Response(upstream.body, {
            status: upstream.status,
            headers: { ...cors, "content-type": upstream.headers.get("content-type") || "application/json" }
        });
    }
};
