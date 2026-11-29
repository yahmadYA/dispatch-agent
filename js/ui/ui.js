/*
 * Small UI helpers: safe element building, dialogs (Swing JOptionPane), split panes (JSplitPane),
 * date formats, and file download. All text is inserted with textContent, never as HTML, so customer
 * descriptions cannot inject markup.
 */
(function () {
    "use strict";
    const DA = (window.DA = window.DA || {});

    /** el("div", {class: "x", onClick: fn}, "text", childNode, [more]) */
    function el(tag, attrs, ...children) {
        const n = document.createElement(tag);
        if (attrs) {
            for (const [k, v] of Object.entries(attrs)) {
                if (v == null || v === false) continue;
                if (k === "class") n.className = v;
                else if (k === "text") n.textContent = v;
                else if (k === "dataset") Object.assign(n.dataset, v);
                else if (k.startsWith("on") && typeof v === "function") n.addEventListener(k.slice(2).toLowerCase(), v);
                else if (k === "value") n.value = v;
                else if (k === "checked" || k === "disabled" || k === "selected") n[k] = !!v;
                else if (v === true) n.setAttribute(k, "");
                else n.setAttribute(k, String(v));
            }
        }
        append(n, children);
        return n;
    }

    function append(n, children) {
        for (const c of children) {
            if (c == null || c === false) continue;
            if (Array.isArray(c)) append(n, c);
            else n.append(c instanceof Node ? c : String(c));
        }
    }

    function clear(n) {
        while (n.firstChild) n.removeChild(n.firstChild);
    }

    // ------------------------------------------------------------------ dates

    const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

    /** "Nov 24 17:49" (Java pattern MMM d HH:mm). */
    function when(iso) {
        const d = new Date(iso);
        if (isNaN(d)) return String(iso);
        const p = (n) => String(n).padStart(2, "0");
        return MONTHS[d.getMonth()] + " " + d.getDate() + " " + p(d.getHours()) + ":" + p(d.getMinutes());
    }

    // ------------------------------------------------------------------ dialogs

    const ICONS = { question: "?", warning: "!", error: "×", info: "i" };

    /**
     * Opens a modal and resolves with the clicked button's value (or cancelValue on Esc).
     * buttons: [{label, value, kind: "primary"|"danger"|undefined, onClick?: async () => false to keep open}]
     */
    function dialog({ title, kind, content, buttons, cancelValue = null, wide = false, footLeft = null }) {
        return new Promise((resolve) => {
            const body = el("div", { class: "modal-body" });
            append(body, [content]);
            const foot = el("div", { class: "modal-foot" + (footLeft ? " split-left" : "") });
            const right = el("div", { style: "display:flex;gap:8px" });
            if (footLeft) foot.append(footLeft);
            foot.append(right);

            const dlg = el("dialog", { class: "modal" + (wide ? " wide" : ""), "aria-label": title },
                el("div", { class: "modal-head" },
                    kind ? el("span", { class: "modal-icon " + kind, "aria-hidden": "true" }, ICONS[kind] || "") : null,
                    el("span", null, title)),
                body, (buttons && buttons.length === 0 && !footLeft) ? null : foot);

            let done = false;
            const close = (v) => {
                if (done) return;
                done = true;
                dlg.close();
                dlg.remove();
                resolve(v);
            };

            let primary = null;
            for (const b of buttons || [{ label: "OK", value: true, kind: "primary" }]) {
                const btn = el("button", { class: "btn" + (b.kind ? " " + b.kind : ""), type: "button" }, b.label);
                btn.addEventListener("click", async () => {
                    if (b.onClick) {
                        btn.disabled = true;
                        let keep;
                        try {
                            keep = (await b.onClick()) === false;
                        } finally {
                            btn.disabled = false;
                        }
                        if (keep) return;
                    }
                    close(b.value);
                });
                if (b.kind === "primary" || b.kind === "danger") primary = btn;
                right.append(btn);
            }

            dlg.addEventListener("cancel", (e) => {
                e.preventDefault();
                close(cancelValue);
            });
            // Enter in a single-line field presses the main button.
            dlg.addEventListener("keydown", (e) => {
                if (e.key === "Enter" && primary && e.target.tagName === "INPUT" && e.target.type !== "checkbox") {
                    e.preventDefault();
                    primary.click();
                }
            });

            document.body.append(dlg);
            dlg.showModal();
            const first = dlg.querySelector("input:not([type=checkbox]):not(:disabled), select, textarea");
            (first || primary || dlg.querySelector("button")).focus();
            dlg.closeWith = close;
        });
    }

    function paragraphs(message) {
        return String(message).split(/\n{2,}/).map((p) => el("p", null, p));
    }

    function alert(title, message, kind = "warning") {
        return dialog({ title, kind, content: paragraphs(message), buttons: [{ label: "OK", value: true, kind: "primary" }], cancelValue: true });
    }

    function confirm(title, message, okLabel = "OK", okKind = "primary") {
        return dialog({
            title, kind: "question", content: paragraphs(message),
            buttons: [{ label: "Cancel", value: false }, { label: okLabel, value: true, kind: okKind }],
            cancelValue: false
        });
    }

    /** Password prompt; resolves with the text, or null if cancelled. */
    async function promptPassword(title, label) {
        const input = el("input", { class: "input", type: "password", autocomplete: "current-password", "aria-label": label });
        const ok = await dialog({
            title, content: [el("p", null, label), input],
            buttons: [{ label: "Cancel", value: false }, { label: "OK", value: true, kind: "primary" }],
            cancelValue: false
        });
        const v = input.value;
        input.value = "";
        return ok ? v : null;
    }

    // ------------------------------------------------------------------ split panes

    /**
     * Makes a .split container resizable by dragging its .splitter. The first pane gets a percentage size
     * (initial = Swing resize weight), remembered per browser.
     */
    function makeSplit(container, initialPercent, storageKey, minPx = 140) {
        const vertical = container.classList.contains("vertical");
        const first = container.querySelector(":scope > .pane:first-of-type");
        const second = container.querySelector(":scope > .pane:last-of-type");
        const bar = container.querySelector(":scope > .splitter");
        let pct = initialPercent;
        try {
            const saved = parseFloat(localStorage.getItem(storageKey));
            if (saved > 5 && saved < 95) pct = saved;
        } catch (e) { /* ignore */ }

        const apply = () => {
            first.style.flex = "0 0 calc(" + pct + "% - 7px)";
            second.style.flex = "1 1 0";
        };
        apply();

        bar.setAttribute("role", "separator");
        bar.setAttribute("aria-orientation", vertical ? "horizontal" : "vertical");
        bar.tabIndex = 0;

        const setFromPointer = (clientX, clientY) => {
            const r = container.getBoundingClientRect();
            const size = vertical ? r.height : r.width;
            let pos = vertical ? clientY - r.top : clientX - r.left;
            pos = Math.max(minPx, Math.min(size - minPx, pos));
            pct = (pos / size) * 100;
            apply();
        };

        bar.addEventListener("pointerdown", (e) => {
            e.preventDefault();
            bar.setPointerCapture(e.pointerId);
            bar.classList.add("dragging");
            document.body.classList.add(vertical ? "resizing-row" : "resizing-col");
            const move = (ev) => setFromPointer(ev.clientX, ev.clientY);
            const up = () => {
                bar.classList.remove("dragging");
                document.body.classList.remove("resizing-row", "resizing-col");
                bar.removeEventListener("pointermove", move);
                bar.removeEventListener("pointerup", up);
                try { localStorage.setItem(storageKey, String(pct)); } catch (e2) { /* ignore */ }
            };
            bar.addEventListener("pointermove", move);
            bar.addEventListener("pointerup", up);
        });

        bar.addEventListener("keydown", (e) => {
            const dec = vertical ? "ArrowUp" : "ArrowLeft";
            const inc = vertical ? "ArrowDown" : "ArrowRight";
            if (e.key !== dec && e.key !== inc) return;
            e.preventDefault();
            pct = Math.max(10, Math.min(90, pct + (e.key === inc ? 3 : -3)));
            apply();
            try { localStorage.setItem(storageKey, String(pct)); } catch (e2) { /* ignore */ }
        });
    }

    // ------------------------------------------------------------------ download

    function download(filename, text) {
        const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = el("a", { href: url, download: filename });
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    // ------------------------------------------------------------------ badges

    function statusBadge(status) {
        return el("span", { class: "badge s-" + status }, DA.STATUS_LABELS[status] || status);
    }

    /** "P1 Critical" badge (short: "P1"). P1 is the highest priority. */
    function priorityBadge(p, long) {
        if (p == null) return el("span", { class: "muted" }, "-");
        return el("span", { class: "badge p" + p, title: DA.Itsm.priorityName(p) }, long ? DA.Itsm.priorityName(p) : "P" + p);
    }

    /** "1 h 05 min", "12 min", "2 d 3 h" */
    function duration(ms) {
        const min = Math.max(0, Math.round(Math.abs(ms) / 60000));
        if (min < 60) return min + " min";
        const h = Math.floor(min / 60);
        if (h < 48) return h + " h " + String(min % 60).padStart(2, "0") + " min";
        return Math.floor(h / 24) + " d " + (h % 24) + " h";
    }

    const SLA_WORDS = { ok: "left", at_risk: "left", breached: "overdue", met: "met", missed: "missed" };

    /** One SLA part (response or resolution) as a badge. */
    function slaBadge(part, label) {
        if (!part) return el("span", { class: "muted" }, "-");
        const text = part.state === "met" || part.state === "missed"
            ? label + " " + SLA_WORDS[part.state]
            : label + " " + duration(part.remainingMs) + " " + SLA_WORDS[part.state];
        return el("span", { class: "badge sla-" + part.state, title: label + " due " + when(part.due) }, text);
    }

    /** The SLA that matters now: response until dispatched, then resolution. */
    function currentSlaBadge(r, now) {
        const s = DA.Itsm.slaStatus(r, now);
        if (!s.response) return el("span", { class: "muted" }, "-");
        if (r.status === DA.Status.COMPLETE) return slaBadge(s.resolution, "Resolve");
        if (!r.dispatchedAt) return slaBadge(s.response, "Respond");
        return slaBadge(s.resolution, "Resolve");
    }

    DA.ui = {
        el, append, clear, when, dialog, alert, confirm, promptPassword, makeSplit, download, statusBadge, priorityBadge,
        duration, slaBadge, currentSlaBadge
    };
})();
