/*
 * One app, two views. The customer view is open; the support rep view needs a password.
 * Ported from DispatchApp.java, plus the web-only pieces: agent connection settings, reset, audit.log download.
 */
(function () {
    "use strict";
    const DA = (window.DA = window.DA || {});
    const { el, clear, dialog, alert, confirm, promptPassword, makeSplit, download } = DA.ui;

    const MAX_PASSWORD_ATTEMPTS = 3;
    const TRIAGE_STALE_MS = 3 * 60 * 1000;   // a run with no heartbeat for this long was interrupted

    const config = window.DISPATCH_CONFIG || {};
    const model = (config.MODEL || "claude-sonnet-5-5").trim();

    let storage = null;
    try {
        localStorage.setItem("dispatch-agent-probe", "1");
        localStorage.removeItem("dispatch-agent-probe");
        storage = localStorage;
    } catch (e) {
        console.warn("Browser storage is unavailable; data will not be saved between visits.");
    }

    const service = new DA.BrowserDispatchService({ storage });   // swap for a backend-backed service later
    const auth = DA.AuthService.fromConfig(config);
    const client = new DA.AgentClient(config, storage);
    const executor = new DA.ToolExecutor(service, (line) => service.appendAuditLine(line));

    const getAgent = () => {
        if (!client.isConfigured()) return null;
        const agent = new DA.DispatchAgent(client, executor, model);
        agent.setActivityListener((line) => service.logActivity(line));
        return agent;
    };
    const coordinator = new DA.TriageCoordinator(service, getAgent);

    let current = null;

    // ------------------------------------------------------------------ views

    const customerView = document.getElementById("customerView");
    const repView = document.getElementById("repView");
    const viewName = document.getElementById("viewName");
    const adminMenu = document.getElementById("adminMenu");

    new DA.CustomerPanel(customerView, service, coordinator);
    makeSplit(document.getElementById("repSplit"), 50, "dispatch-split-main");
    makeSplit(document.getElementById("repBottomSplit"), 60, "dispatch-split-bottom", 260);
    const repPanel = new DA.RepPanel(repView, service);
    const techPanel = new DA.TechniciansPanel(repView, service);
    const invPanel = new DA.InventoryPanel(repView, service);

    // ------------------------------------------------------------------ rep view tabs

    const TABS = [
        { btn: "tabBtnRequests", panel: "tabRequests", refresh: () => repPanel.refresh() },
        { btn: "tabBtnTechnicians", panel: "tabTechnicians", refresh: () => techPanel.refresh() },
        { btn: "tabBtnInventory", panel: "tabInventory", refresh: () => invPanel.refresh() }
    ];

    function showTab(btnId) {
        for (const t of TABS) {
            const on = t.btn === btnId;
            document.getElementById(t.btn).setAttribute("aria-selected", on ? "true" : "false");
            document.getElementById(t.btn).tabIndex = on ? 0 : -1;
            document.getElementById(t.panel).hidden = !on;
            if (on) t.refresh();
        }
    }

    TABS.forEach((t, i) => {
        const btn = document.getElementById(t.btn);
        btn.addEventListener("click", () => showTab(t.btn));
        btn.addEventListener("keydown", (e) => {
            if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
            const next = TABS[(i + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length];
            showTab(next.btn);
            document.getElementById(next.btn).focus();
        });
    });

    /** Badges on the tabs: requests waiting for a rep, and warehouse parts below their reorder point. */
    function updateTabCounts() {
        const waiting = service.requests().filter((r) => r.needsAudit).length;
        const low = service.lowStock().filter((x) => x.kind === "warehouse").length;
        const set = (id, n, title) => {
            const b = document.getElementById(id);
            b.hidden = n === 0;
            b.textContent = String(n);
            b.title = title;
        };
        set("tabCountRequests", waiting, waiting + " waiting for a rep");
        set("tabCountInventory", low, low + " warehouse items below the reorder point");
    }
    service.addChangeListener(updateTabCounts);
    updateTabCounts();

    function showCustomer() {
        DA.voice.stopAll();
        current = "customer";
        customerView.hidden = false;
        repView.hidden = true;
        adminMenu.hidden = true;
        viewName.textContent = "Customer";
        document.title = "Field Service Dispatch - Customer";
        updateViewChecks();
    }

    /** Asks for the password every time the rep view is opened. Returns true if the view was opened. */
    async function showRep() {
        if (!(await authenticate())) return false;
        DA.voice.stopAll();
        current = "rep";
        customerView.hidden = true;
        repView.hidden = false;
        adminMenu.hidden = false;
        viewName.textContent = "Support Rep";
        document.title = "Field Service Dispatch - Support Rep";
        updateViewChecks();
        const openTab = TABS.find((t) => !document.getElementById(t.panel).hidden) || TABS[0];
        showTab(openTab.btn);
        return true;
    }

    async function authenticate() {
        if (!auth.isConfigured()) {
            await alert("Support rep login", "No support rep password is set up yet. Open hash.html, generate a hash for your password, "
                + "and paste it into REP_PASSWORD_HASH in js/config.js.", "error");
            return false;
        }
        for (let attempt = 1; attempt <= MAX_PASSWORD_ATTEMPTS; attempt++) {
            const password = await promptPassword("Support rep login", "Enter the support rep password:");
            if (password == null) return false;
            if (await auth.verify(password)) return true;
            await alert("Support rep login", "Incorrect password (attempt " + attempt + " of " + MAX_PASSWORD_ATTEMPTS + ").", "error");
        }
        return false;
    }

    function updateViewChecks() {
        document.querySelector("#menuCustomer .check").textContent = current === "customer" ? "✓" : "";
        document.querySelector("#menuRep .check").textContent = current === "rep" ? "✓" : "";
    }

    // ------------------------------------------------------------------ menus

    function closeMenus() {
        for (const m of document.querySelectorAll(".menu.open")) {
            m.classList.remove("open");
            m.querySelector(".menu-btn").setAttribute("aria-expanded", "false");
        }
    }

    for (const menu of document.querySelectorAll(".menu")) {
        const btn = menu.querySelector(".menu-btn");
        btn.addEventListener("click", (e) => {
            e.stopPropagation();
            const wasOpen = menu.classList.contains("open");
            closeMenus();
            if (!wasOpen) {
                menu.classList.add("open");
                btn.setAttribute("aria-expanded", "true");
                const first = menu.querySelector(".menu-item");
                if (first) first.focus();
            }
        });
        // moving across the bar while a menu is open (desktop menu feel)
        btn.addEventListener("mouseenter", () => {
            if (document.querySelector(".menu.open") && !menu.classList.contains("open")) btn.click();
        });
        menu.addEventListener("keydown", (e) => {
            const items = [...menu.querySelectorAll(".menu-item")];
            const i = items.indexOf(document.activeElement);
            if (e.key === "ArrowDown") { e.preventDefault(); items[(i + 1) % items.length].focus(); }
            if (e.key === "ArrowUp") { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
            if (e.key === "Escape") { closeMenus(); btn.focus(); }
        });
    }
    document.addEventListener("click", closeMenus);

    const onMenu = (id, fn) => document.getElementById(id).addEventListener("click", () => { closeMenus(); fn(); });
    onMenu("menuCustomer", showCustomer);
    onMenu("menuRep", showRep);
    onMenu("menuConnection", openConnectionSettings);
    onMenu("menuAuditLog", downloadAuditLog);
    onMenu("menuReset", resetDemo);

    // ------------------------------------------------------------------ agent status

    const pill = document.getElementById("agentStatus");

    function updateAgentStatus() {
        const mode = client.mode();
        clear(pill);
        pill.className = "agent-pill " + (mode === "none" ? "off" : "on");
        pill.append(el("span", { class: "dot", "aria-hidden": "true" }),
            mode === "proxy" ? "Agent: connected via proxy"
                : mode === "browser" ? "Agent: browser key"
                    : "Agent: off - new requests go to the audit queue");
        pill.title = mode === "proxy" ? "Requests go to " + client.proxyUrl()
            : mode === "browser" ? "Using the API key saved in this browser (Admin > Agent connection)"
                : "Set PROXY_URL in js/config.js, or a support rep can add a key in Admin > Agent connection";
    }

    // ------------------------------------------------------------------ Admin menu (rep view only)

    function openConnectionSettings() {
        const mode = client.mode();
        const proxy = client.proxyUrl();
        const result = el("div", { class: "test-result", role: "status" });
        const keyInput = el("input", {
            class: "input", type: "password", placeholder: "sk-ant-...", autocomplete: "off",
            "aria-label": "Anthropic API key", disabled: !!proxy
        });
        const masked = (k) => (k.length > 12 ? k.slice(0, 7) + "..." + k.slice(-4) : "saved");

        const statusBox = el("div", { class: "status-box" });
        const renderStatus = () => {
            const m = client.mode();
            clear(statusBox);
            statusBox.className = "status-box " + (m === "none" ? "off" : "on");
            if (m === "proxy") {
                statusBox.append(el("b", null, "Connected through your proxy. "),
                    "Requests go to ", el("code", { class: "inline" }, proxy),
                    ". The API key is stored in the Cloudflare Worker, not in this site.");
            } else if (m === "browser") {
                statusBox.append(el("b", null, "Using a key saved in this browser "),
                    "(", el("code", { class: "inline" }, masked(client.browserKey())), ").");
            } else {
                statusBox.append(el("b", null, "Not connected. "),
                    "New requests go straight to the audit queue for manual handling.");
            }
            updateAgentStatus();
        };
        renderStatus();

        const saveBtn = el("button", { class: "btn primary", type: "button", disabled: !!proxy }, "Save key");
        const removeBtn = el("button", { class: "btn", type: "button", disabled: !!proxy || !client.browserKey() }, "Remove");
        saveBtn.addEventListener("click", () => {
            const k = keyInput.value.trim();
            if (!k) {
                result.className = "test-result bad";
                result.textContent = "Paste a key first.";
                return;
            }
            client.setBrowserKey(k);
            keyInput.value = "";
            removeBtn.disabled = false;
            result.className = "test-result good";
            result.textContent = "Key saved in this browser.";
            service.logActivity("Agent connection: API key saved in this browser");
            renderStatus();
        });
        removeBtn.addEventListener("click", () => {
            client.setBrowserKey("");
            removeBtn.disabled = true;
            result.className = "test-result";
            result.textContent = "Key removed from this browser.";
            service.logActivity("Agent connection: browser API key removed");
            renderStatus();
        });

        const testBtn = el("button", { class: "btn", type: "button" }, "Test connection");
        testBtn.addEventListener("click", async () => {
            if (!client.isConfigured()) {
                result.className = "test-result bad";
                result.textContent = "Nothing to test yet: set PROXY_URL in js/config.js or save a key.";
                return;
            }
            testBtn.disabled = true;
            result.className = "test-result";
            result.textContent = "Testing with " + model + "...";
            try {
                const r = await client.createMessage({
                    model, max_tokens: 16, messages: [{ role: "user", content: "Reply with the single word OK." }]
                });
                const text = r.content.filter((b) => b.type === "text").map((b) => b.text).join("").trim();
                result.className = "test-result good";
                result.textContent = "Connected. " + model + " replied: " + (text || "(empty reply)");
            } catch (e) {
                result.className = "test-result bad";
                result.textContent = e.message;
            } finally {
                testBtn.disabled = false;
            }
        });

        const content = [
            statusBox,
            el("div", { class: "section-label" }, "Option A: proxy (recommended)"),
            el("p", null, proxy
                ? "PROXY_URL is set in js/config.js, so the proxy is used and the key field below is turned off."
                : "Deploy the Cloudflare Worker in the worker folder, then set PROXY_URL in js/config.js. See README.md."),
            el("div", { class: "section-label", style: "margin-top:14px" }, "Option B: API key in this browser (demos)"),
            el("div", { class: "field-row" }, keyInput, saveBtn, removeBtn),
            el("div", { class: "note warn" },
                "The key is kept only in this browser's storage and sent straight to Anthropic. Anyone using this "
                + "browser can read it, so use this for your own demos, not on a shared or public computer."),
            result
        ];

        dialog({
            title: "Agent connection", wide: true, content, cancelValue: null,
            footLeft: testBtn,
            buttons: [{ label: "Close", value: null }]
        });
    }

    function downloadAuditLog() {
        const lines = service.auditLog();
        if (lines.length === 0) {
            alert("Audit log", "The audit log is empty. It records every tool call the agent makes.", "info");
            return;
        }
        download("audit.log", lines.join("\n") + "\n");
    }

    async function resetDemo() {
        const ok = await confirm("Reset demo data",
            "This deletes all requests, the activity log, the audit log and the inventory history saved in this "
            + "browser, and restores the demo technicians, locations and stock levels.\n\nThe agent connection "
            + "setting is kept. This cannot be undone.",
            "Reset", "danger");
        if (!ok) return;
        service.resetDemoData();
        repPanel.selectedId = null;
        techPanel.selectedId = null;
        document.getElementById("submitMessage").textContent = "";
        repPanel.refresh(true);
        techPanel.refresh();
        invPanel.refresh();
    }

    // ------------------------------------------------------------------ other tabs, interrupted runs

    window.addEventListener("storage", (e) => {
        if (e.key === service.storageKey) service.reloadFromStorage();
        if (e.key === "dispatch-agent-api-key" || e.key === null) updateAgentStatus();
    });

    service.recoverInterruptedTriage(TRIAGE_STALE_MS);
    setInterval(() => service.recoverInterruptedTriage(TRIAGE_STALE_MS), 60 * 1000);

    // ------------------------------------------------------------------ startup

    updateAgentStatus();
    showCustomer();

    (async function chooseView() {
        const choice = await dialog({
            title: "Field Service Dispatch",
            kind: "question",
            content: [
                el("p", null, "Which view do you want to open?"),
                el("div", { class: "choice-grid" },
                    el("button", { class: "choice", type: "button", id: "chooseCustomer", onClick: (e) => e.currentTarget.closest("dialog").closeWith("customer") },
                        el("b", null, "Customer"), el("span", null, "Submit a request and follow its status.")),
                    el("button", { class: "choice", type: "button", id: "chooseRep", onClick: (e) => e.currentTarget.closest("dialog").closeWith("rep") },
                        el("b", null, "Support rep"), el("span", null, "Password protected. Audit queue and dispatch.")))
            ],
            buttons: [],
            cancelValue: "customer"
        });
        if (choice === "rep") await showRep();   // stays on the customer view if the password is wrong or cancelled
    })();

    DA.app = { service, client, coordinator, showCustomer, showRep };
})();
