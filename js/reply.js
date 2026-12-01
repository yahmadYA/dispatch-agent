/* The technician's reply page (reply.html). Opened from the link in the offer email; no sign-in, the token in the link is the proof. */
(function () {
    "use strict";
    const config = window.DISPATCH_CONFIG || {};
    const card = document.getElementById("card");

    const el = (tag, attrs, ...kids) => {
        const n = document.createElement(tag);
        for (const [k, v] of Object.entries(attrs || {})) {
            if (v == null) continue;
            if (k === "class") n.className = v; else if (k === "text") n.textContent = v;
            else if (k.startsWith("on")) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v);
        }
        for (const c of kids) if (c != null) n.append(c);
        return n;
    };
    const show = (...nodes) => { card.replaceChildren(...nodes); };
    const message = (text, ok) => el("div", { class: "reply-msg " + (ok ? "ok" : "bad"), role: "status", text });

    async function call(op, ...args) {
        let res;
        try {
            res = await fetch(String(config.API_URL || "").trim(), {
                method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op, args })
            });
        } catch (e) {
            throw new Error("Could not reach the server. Check your internet connection and try again.");
        }
        let json = null;
        try { json = await res.json(); } catch (e) { /* not JSON */ }
        if (res.ok && json && json.ok) return json;
        throw new Error((json && json.error) || "The server answered with an error (" + res.status + ").");
    }

    const m = /^#?(REQ-\d+)\.([0-9a-f]+)$/i.exec(location.hash || "");
    if (!m) {
        show(el("h1", { text: "This link is incomplete" }),
            el("p", { class: "lead", text: "Open the reply link from the email exactly as it was sent." }));
        return;
    }
    const [, requestId, token] = m;

    function render(o) {
        const select = el("select", { id: "start", "aria-label": "Start time" });
        for (const s of o.slots) {
            const opt = el("option", { value: s.startAt, text: s.label + (s.startAt === o.proposedStart ? "  (proposed)" : "") });
            if (s.startAt === o.proposedStart) opt.selected = true;
            select.append(opt);
        }
        const note = el("textarea", { id: "note", rows: "2", maxlength: "300", placeholder: "Optional note for the support team" });
        const out = el("div");
        const accept = el("button", { class: "btn primary", type: "button", text: "Accept at the time above" });
        const decline = el("button", { class: "btn", type: "button", text: "I can't take this job" });

        async function send(action) {
            accept.disabled = decline.disabled = true;
            out.replaceChildren();
            try {
                const r = await call("offerRespond", requestId, token, action, action === "accept" ? select.value : null, note.value);
                show(el("h1", { text: r.result.result === "accepted" ? "You're confirmed" : "Thanks for letting us know" }),
                    message(r.result.message, r.result.result === "accepted"));
            } catch (e) {
                out.replaceChildren(message(e.message, false));
                accept.disabled = decline.disabled = false;
            }
        }
        accept.addEventListener("click", () => send("accept"));
        decline.addEventListener("click", () => send("decline"));

        show(
            el("h1", { text: "Can you take this job?" }),
            el("p", { class: "lead", text: "Hi " + o.technicianName.split(" ")[0] + ", please answer by " + o.expiresLabel + "." }),
            el("dl", null,
                el("dt", { text: "Request" }), el("dd", { text: o.requestId + " (" + o.priorityName + ")" }),
                el("dt", { text: "Customer" }), el("dd", { text: o.clientName }),
                el("dt", { text: "Location" }), el("dd", { text: o.location }),
                el("dt", { text: "Problem" }), el("dd", { text: o.description }),
                el("dt", { text: "Needs" }), el("dd", { text: o.needs.join("; ") || "-" })),
            el("label", { for: "start", text: "Start time (today or tomorrow, 7 AM to 6 PM Central)" }), select,
            el("label", { for: "note", text: "Note" }), note,
            el("div", { class: "reply-actions" }, accept, decline),
            out);
    }

    call("offerGet", requestId, token).then((r) => render(r.offer), (e) => {
        show(el("h1", { text: "This link can't be used" }), message(e.message, false));
    });
})();
