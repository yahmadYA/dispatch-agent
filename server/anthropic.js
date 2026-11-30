/* Calls the Anthropic Messages API from the server. The key never leaves the Worker. */
(function () {
    "use strict";
    const DA = (window.DA = window.DA || {});

    const API_URL = "https://api.anthropic.com/v1/messages";
    const API_VERSION = "2023-06-01";
    const TIMEOUT_MS = 60000;

    class AnthropicClient {
        constructor(apiKey, fetchFn) {
            this.apiKey = apiKey;
            this.fetch = fetchFn || ((...a) => fetch(...a));
        }

        async createMessage(body) {
            let response;
            try {
                response = await this.fetch(API_URL, {
                    method: "POST",
                    headers: { "content-type": "application/json", "x-api-key": this.apiKey, "anthropic-version": API_VERSION },
                    body: JSON.stringify(body),
                    signal: AbortSignal.timeout(TIMEOUT_MS)
                });
            } catch (e) {
                throw new Error("Could not reach the Anthropic API (" + (e && e.name === "TimeoutError" ? "timed out" : "network error") + ").");
            }
            let data = null;
            try {
                data = await response.json();
            } catch (e) {
                // fall through
            }
            if (!response.ok) {
                const msg = data && data.error && data.error.message ? data.error.message : response.statusText;
                throw new Error("API error " + response.status + ": " + msg);
            }
            if (!data || !Array.isArray(data.content)) throw new Error("The Anthropic API returned an unexpected response.");
            return data;
        }
    }
    DA.AnthropicClient = AnthropicClient;
})();
