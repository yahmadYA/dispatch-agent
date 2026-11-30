/*
 * Site configuration. Fill in these three values after setting up Supabase and the Worker (see README.md).
 * None of them is secret: the publishable key is designed to be public. The secret keys live in the Worker.
 */
window.DISPATCH_CONFIG = {
    // Supabase > Project Settings > API: the Project URL, e.g. "https://abcdefgh.supabase.co"
    SUPABASE_URL: "https://hkhkutfuwqurvcwdufmn.supabase.co",

    // Supabase > Project Settings > API Keys: the "publishable" key (starts with sb_publishable_), NOT the secret key.
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_FelfYPZCjUKigxVd_SowGg_zu4uoq8g",

    // The address of your deployed Cloudflare Worker, e.g. "https://dispatch-api.your-name.workers.dev"
    API_URL: "https://dispatch-api.yustuff98.workers.dev",

    // Which sign-in buttons to show: "google", "azure" (Microsoft), or both. Microsoft needs the Azure setup in README.md.
    SIGN_IN_PROVIDERS: ["google"],

    // Language for voice to text, e.g. "en-US", "es-US", "fr-FR". Leave empty to use the browser's language.
    VOICE_LANG: ""
};
