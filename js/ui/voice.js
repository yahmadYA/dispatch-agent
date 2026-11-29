/*
 * Voice to text. Adds a microphone button to text fields, using the browser's built-in speech
 * recognition (Web Speech API). No API key and no extra cost.
 *
 * Browser support: Chrome, Edge, Safari, and most Chromium browsers. Firefox does not support it, so
 * the microphone buttons simply don't appear there and the fields work as before.
 * Privacy: Chrome and Edge send the audio to their own speech service (Google / Microsoft) to turn it
 * into text; Safari uses Apple's service or on-device recognition. Nothing goes to Anthropic.
 * The microphone needs the site to be opened from a web address (https, or http://localhost); browsers
 * block it for files opened by double-click.
 */
(function () {
    "use strict";
    const DA = (window.DA = window.DA || {});

    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition || null;
    let active = null;   // the one listening session at a time

    // ------------------------------------------------------------------ text processing (pure, tested)

    /** Spoken punctuation for dictation, the same words phone and desktop dictation use. */
    const COMMANDS = [
        [/\s*\bnew paragraph\b\s*/gi, "\n\n"],
        [/\s*\bnew line\b\s*/gi, "\n"],
        [/\s*\b(?:period|full stop)\b/gi, "."],
        [/\s*\bcomma\b/gi, ","],
        [/\s*\bquestion mark\b/gi, "?"],
        [/\s*\bexclamation (?:point|mark)\b/gi, "!"],
        [/\s*\bcolon\b/gi, ":"]
    ];

    /**
     * Turns a dictation transcript into text: applies spoken punctuation and capitalizes sentences.
     * @param text        what was heard
     * @param startsSentence  true when the text begins a sentence (empty field, or after . ? ! or a line break)
     */
    function dictation(text, startsSentence) {
        let t = String(text || "").replace(/\s+/g, " ").trim();
        for (const [re, rep] of COMMANDS) t = t.replace(re, rep);
        t = t.replace(/[ \t]+([.,?!:])/g, "$1")                 // no space before punctuation
            .replace(/([.,?!:])(?=[A-Za-z0-9])/g, "$1 ")         // one space after it
            .replace(/ *\n */g, "\n")
            .replace(/^\s+|[ \t]+$/g, "");
        // capitalize the first letter of each sentence
        t = t.replace(/([.?!]\s+|\n\s*)([a-z])/g, (m, p, c) => p + c.toUpperCase());
        if (startsSentence) t = t.replace(/^([a-z])/, (c) => c.toUpperCase());
        return t;
    }

    /** Appends new text to existing field text with sensible spacing. */
    function join(existing, addition) {
        if (!addition) return existing;
        if (!existing) return addition;
        if (/\s$/.test(existing) || /^[\n.,?!:]/.test(addition)) return existing + addition;
        return existing + " " + addition;
    }

    function startsSentence(existing) {
        return !existing || /([.?!]\s*|\n\s*)$/.test(existing) || existing.trim() === "";
    }

    const DIGITS = {
        ZERO: "0", OH: "0", O: "0", ONE: "1", WON: "1", TWO: "2", TO: "2", TOO: "2", THREE: "3",
        FOUR: "4", FOR: "4", FIVE: "5", SIX: "6", SEVEN: "7", EIGHT: "8", ATE: "8", NINE: "9"
    };

    /**
     * Turns speech like "S T R dash zero one zero one", "store 101" or "STR 0101" into a location ID
     * such as STR-0101. A spoken city with exactly one location becomes that location's ID; otherwise
     * the city text is kept, so the field's suggestion list can narrow it down.
     * @returns {{value: string, note: string|null}}
     */
    function locationIdFromSpeech(text, locations) {
        const raw = String(text || "").trim();
        if (!raw) return { value: "", note: null };
        const ids = new Set(locations.map((l) => l.id));

        const words = { STORE: "STR", DEPARTMENT: "DEPT", DEPT: "DEPT" };
        const tokens = raw.toUpperCase().replace(/[.,]/g, " ").replace(/\b(DASH|HYPHEN|MINUS)\b/g, "-")
            .split(/\s+/).filter(Boolean);
        let seenLetters = false;
        const mapped = tokens.map((tok) => {
            if (words[tok]) { seenLetters = true; return words[tok]; }
            // digit words only after the letter prefix, so "O" in a prefix is never turned into 0
            if (seenLetters && DIGITS[tok] != null) return DIGITS[tok];
            if (/^[A-Z]+$/.test(tok)) seenLetters = true;
            return tok;
        });
        const compact = mapped.join("").replace(/-+/g, "-");
        const m = /^([A-Z]{1,6})-?(\d{1,6})$/.exec(compact);
        if (m) {
            const exact = m[1] + "-" + m[2];
            if (ids.has(exact)) return { value: exact, note: null };
            // "store one oh one" is often heard as 101: try with leading zeros
            for (const width of [4, 5, 3]) {
                const padded = m[1] + "-" + m[2].padStart(width, "0");
                if (ids.has(padded)) return { value: padded, note: null };
            }
            return { value: exact, note: null };   // unknown IDs are allowed; they go to the audit queue
        }

        const city = raw.replace(/[.,]$/, "").trim().toLowerCase();
        const inCity = locations.filter((l) => l.city.toLowerCase() === city);
        if (inCity.length === 1) {
            return { value: inCity[0].id, note: inCity[0].id + " is the location in " + inCity[0].city + "." };
        }
        const title = raw.replace(/\b\w/g, (c) => c.toUpperCase());
        if (inCity.length > 1) {
            return { value: title, note: inCity.length + " locations in " + inCity[0].city + ": "
                + inCity.map((l) => l.id).join(", ") + ". Pick one from the list." };
        }
        return { value: title, note: null };
    }

    // ------------------------------------------------------------------ UI

    const MIC_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15a3.5 3.5 0 0 0 3.5-3.5v-6a3.5 3.5 0 1 0-7 0v6A3.5 3.5 0 0 0 12 15Z" fill="currentColor"/><path d="M18.5 11.5a6.5 6.5 0 0 1-13 0M12 18v3m-3.5 0h7" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round"/></svg>';

    function micIcon() {
        const span = document.createElement("span");
        span.className = "mic-icon";
        span.innerHTML = MIC_SVG;   // static markup defined above, no user content
        return span;
    }

    function language() {
        const cfg = window.DISPATCH_CONFIG || {};
        return (cfg.VOICE_LANG || "").trim() || navigator.language || "en-US";
    }

    function errorMessage(code) {
        const fromFile = location.protocol === "file:";
        switch (code) {
            case "not-allowed":
            case "service-not-allowed":
                return fromFile
                    ? "Browsers block the microphone for pages opened by double-clicking a file. Open the site from its web address (GitHub Pages), or run a local server and use http://localhost."
                    : "The microphone is blocked for this site. Click the lock or site-settings icon in the address bar, allow the microphone, then try again.";
            case "audio-capture":
                return "No microphone was found. Check that one is connected and not in use by another app.";
            case "network":
                return "Voice input couldn't reach the browser's speech service. Check your internet connection and try again.";
            case "language-not-supported":
                return "Voice input doesn't support the language " + language() + " in this browser. Change VOICE_LANG in js/config.js.";
            default:
                return "Voice input stopped unexpectedly (" + code + "). Try again, or type instead.";
        }
    }

    /**
     * Adds a microphone button to a text field. Returns the wrapper element; when the field is not on the
     * page yet (dialogs), put the returned wrapper where the field would have gone.
     *
     * options:
     *   label       what the field is, for the button's tooltip ("description")
     *   mode        "append" (dictate more text) or "replace" (say the whole value). Default "replace".
     *   dictation   true to apply spoken punctuation and sentence capitals
     *   continuous  true to keep listening through pauses until the button is clicked again
     *   transform   function(finalText) -> {value, note} or string, applied when listening ends
     */
    function attach(field, options = {}) {
        const opts = Object.assign({ label: "this field", mode: "replace", dictation: false, continuous: false }, options);
        const wrap = document.createElement("span");
        wrap.className = "voice-field" + (field.tagName === "TEXTAREA" ? " multiline" : "");
        for (const c of ["short", "medium", "search"]) if (field.classList.contains(c)) wrap.classList.add(c);
        if (field.parentNode) field.parentNode.insertBefore(wrap, field);
        wrap.append(field);
        if (!Recognition) return wrap;   // unsupported browser: the field works exactly as before

        field.classList.add("has-mic");
        const button = document.createElement("button");
        button.type = "button";
        button.className = "mic-btn";
        button.setAttribute("aria-pressed", "false");
        button.append(micIcon());
        const idle = "Speak " + opts.label;
        button.title = idle;
        button.setAttribute("aria-label", idle);

        const status = document.createElement("span");
        status.className = "voice-status";
        status.setAttribute("role", "status");
        status.setAttribute("aria-live", "polite");
        wrap.append(button, status);

        let statusTimer = null;
        const showStatus = (text, kind, ms) => {
            clearTimeout(statusTimer);
            status.textContent = text || "";
            status.className = "voice-status" + (text ? " show" : "") + (kind ? " " + kind : "");
            if (ms) statusTimer = setTimeout(() => showStatus(""), ms);
        };

        button.addEventListener("mousedown", (e) => e.preventDefault());   // keep the caret in the field
        button.addEventListener("click", () => {
            if (active && active.field === field) active.stop();
            else start();
        });

        function start() {
            if (active) active.abort();
            hideOtherNotes(wrap);
            const rec = new Recognition();
            rec.lang = language();
            rec.interimResults = true;
            rec.continuous = !!opts.continuous;
            rec.maxAlternatives = 1;

            const base = opts.mode === "append" ? field.value : "";
            const sentence = startsSentence(base);
            let heard = "";
            let failed = null;
            let finished = false;

            const render = (text) => {
                const piece = opts.dictation ? dictation(text, sentence) : text.trim();
                field.value = opts.mode === "append" ? join(base, piece) : piece;
                field.dispatchEvent(new Event("input", { bubbles: true }));
                if (field.tagName === "TEXTAREA") field.scrollTop = field.scrollHeight;
            };

            const session = {
                field,
                stop: () => { try { rec.stop(); } catch (e) { finish(); } },
                abort: () => { try { rec.abort(); } catch (e) { /* ignore */ } finish(); }
            };
            active = session;

            const onKey = () => session.stop();   // typing takes over from the microphone
            field.addEventListener("keydown", onKey);

            function finish() {
                if (finished) return;
                finished = true;
                field.removeEventListener("keydown", onKey);
                if (active === session) active = null;
                wrap.classList.remove("listening");
                button.setAttribute("aria-pressed", "false");
                button.title = idle;
                button.setAttribute("aria-label", idle);
                if (!field.isConnected) return;

                if (failed) {
                    if (failed === "no-speech") showStatus("Didn't hear anything. Click the mic and try again.", "warn", 4000);
                    else if (failed !== "aborted") {
                        showStatus("");
                        DA.ui.alert("Voice input", errorMessage(failed), "warning");
                    }
                    if (!heard) {
                        field.value = opts.mode === "append" ? base : field.value;
                        return;
                    }
                }
                if (!heard.trim()) {
                    if (!failed) showStatus("Didn't catch that. Click the mic and try again.", "warn", 4000);
                    return;
                }
                let note = null;
                if (opts.transform) {
                    const out = opts.transform(heard.trim());
                    const value = typeof out === "string" ? out : out.value;
                    note = typeof out === "string" ? null : out.note;
                    field.value = opts.mode === "append" ? join(base, value) : value;
                } else {
                    render(heard);
                }
                field.dispatchEvent(new Event("input", { bubbles: true }));
                field.dispatchEvent(new Event("change", { bubbles: true }));
                if (note) showStatus(note, "info", 6000);
                else showStatus("");
            }

            rec.onstart = () => {
                wrap.classList.add("listening");
                button.setAttribute("aria-pressed", "true");
                button.title = "Stop listening";
                button.setAttribute("aria-label", "Stop listening");
                showStatus(opts.dictation
                    ? (opts.continuous ? "Listening. Say \"period\", \"comma\" or \"new line\" for punctuation. Click the mic to stop."
                        : "Listening. Say \"period\" or \"comma\" for punctuation.")
                    : "Listening...", "live");
            };
            rec.onresult = (e) => {
                if (!field.isConnected) { session.abort(); return; }   // e.g. the dialog was closed
                const parts = [];
                for (let i = 0; i < e.results.length; i++) parts.push(String(e.results[i][0].transcript).trim());
                heard = parts.filter(Boolean).join(" ");
                render(heard);
            };
            rec.onerror = (e) => { failed = e.error || "unknown"; };
            rec.onend = finish;

            try {
                rec.start();
            } catch (e) {
                failed = "start-failed";
                finish();
            }
        }

        return wrap;
    }

    /** Stops listening (used when submitting a form or leaving a view). */
    function stopAll() {
        if (active) active.stop();
    }

    /** Hides floating voice notes outside one field so they never cover the field being used. */
    function hideOtherNotes(keep) {
        for (const s of document.querySelectorAll(".voice-status.show")) {
            if (!keep || !keep.contains(s)) s.className = "voice-status";
        }
    }

    document.addEventListener("focusin", (e) => {
        const wrap = e.target.closest ? e.target.closest(".voice-field") : null;
        hideOtherNotes(wrap);
    });
    document.addEventListener("visibilitychange", () => { if (document.hidden && active) active.stop(); });

    DA.voice = { supported: !!Recognition, attach, stopAll, dictation, join, locationIdFromSpeech, errorMessage };
})();
