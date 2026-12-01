/*
 * Sends email through a tiny Google Apps Script web app (mail-relay/Code.gs) that runs under your own Gmail
 * account, so no email service or domain is needed. The Worker posts {secret, to, subject, body}; the script
 * checks the secret and sends the message with MailApp.
 */
(function () {
    "use strict";
    const DA = (window.DA = window.DA || {});

    class AppsScriptMailer {
        constructor(url, secret, fetchFn) {
            this.url = url;
            this.secret = secret;
            this.fetch = fetchFn || ((...a) => fetch(...a));
        }

        async send(mail) {
            const res = await this.fetch(this.url, {
                method: "POST",
                redirect: "follow",   // Apps Script answers through a redirect
                headers: { "content-type": "text/plain;charset=utf-8" },
                body: JSON.stringify({ secret: this.secret, to: mail.to, subject: mail.subject, body: mail.body })
            });
            let json = null;
            try {
                json = JSON.parse(await res.text());
            } catch (e) { /* not JSON: probably a Google sign-in or error page */ }
            if (!res.ok || !json || json.ok !== true) {
                throw new Error("The mail relay refused the message" + (json && json.error ? ": " + json.error : " (HTTP " + res.status + "; check MAIL_RELAY_URL and that the script is deployed for Anyone)"));
            }
        }
    }
    DA.AppsScriptMailer = AppsScriptMailer;
})();
