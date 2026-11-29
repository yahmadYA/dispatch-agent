/*
 * Site configuration. This is the only file you need to edit to connect the agent.
 *
 * Option A (recommended for anything other people use): deploy the Cloudflare Worker in /worker,
 *   then paste its URL below, e.g. "https://dispatch-agent-proxy.your-name.workers.dev".
 *   The API key stays secret inside the Worker.
 *
 * Option B (demos on your own computer): leave PROXY_URL empty. A support rep can paste an API key
 *   in Admin > Agent connection. It is saved only in that browser.
 *
 * If neither is set, the app still works: new requests go straight to the audit queue.
 */
window.DISPATCH_CONFIG = {
    PROXY_URL: "",

    // Claude model the agent uses. If you use the Worker, keep this in its ALLOWED_MODELS list.
    MODEL: "claude-sonnet-5-5",

    // Hash of the support rep password. There is no built-in password: with this empty, nobody can open the
    // rep view. To change the password, open hash.html, generate a hash for the new password, and paste the
    // full value here. (Only the hash is stored, never the password.)
    REP_PASSWORD_HASH: "pbkdf2-sha256$600000$b1585922e0401f21dbe3b411975c1c45$19f0d8f05293c7a71c8fb9fdfd388eb483e72c23978c384addabcc67c6ad1654",

    // Language for voice to text, e.g. "en-US", "es-US", "fr-FR". Leave empty to use the browser's language.
    VOICE_LANG: ""
};
