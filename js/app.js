/*
 * The app shell. Sign in with Google or Microsoft, then show what the account's role allows:
 *   customer  -> the Customer view only
 *   rep       -> Customer view and Support Rep view
 *   admin     -> both views, plus Users and roles, and Reset demo data
 * The role comes from the server on every request; hiding a menu here is only a courtesy, the server enforces it.
 */
(function () {
    "use strict";
    const DA = (window.DA = window.DA || {});
    const { el, clear, dialog, alert, confirm, makeSplit, download } = DA.ui;

    const config = window.DISPATCH_CONFIG || {};
    const auth = new DA.Auth(config);
    const api = new DA.ApiClient(config.API_URL, auth);

    const $ = (id) => document.getElementById(id);
    const signInScreen = $("signIn");
    const bootScreen = $("bootScreen");
    const appRoot = $("appRoot");

    // ------------------------------------------------------------------ sign-in screen

    function showSignIn(message) {
        bootScreen.hidden = true;
        appRoot.hidden = true;
        signInScreen.hidden = false;
        document.title = "Sign in - Field Service Dispatch";
        const err = $("signInError");
        err.hidden = !message;
        err.textContent = message || "";
        const ready = auth.isConfigured() && api.isConfigured();
        const enabled = Array.isArray(config.SIGN_IN_PROVIDERS) && config.SIGN_IN_PROVIDERS.length ? config.SIGN_IN_PROVIDERS : ["google", "azure"];
        $("signInGoogle").hidden = !enabled.includes("google");
        $("signInMicrosoft").hidden = !enabled.includes("azure");
        const names = [enabled.includes("google") && "Google", enabled.includes("azure") && "Microsoft"].filter(Boolean);
        $("signInLead").textContent = "Use your " + names.join(" or ") + " account. Your requests are saved to your account, so you see the same thing on any computer.";
        $("signInButtons").hidden = !ready;
        const setup = $("signInSetup");
        setup.hidden = ready;
        if (!ready) {
            clear(setup);
            setup.append(el("b", null, "This site is not connected to its server yet."),
                el("p", null, "Fill in SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY and API_URL in ",
                    el("code", null, "js/config.js"), ". The README has the step-by-step setup."));
        }
    }

    function wireSignInButtons() {
        for (const [id, provider] of [["signInGoogle", "google"], ["signInMicrosoft", "azure"]]) {
            $(id).addEventListener("click", () => {
                $("signInGoogle").disabled = $("signInMicrosoft").disabled = true;
                auth.signIn(provider);
            });
        }
        // Coming back with the browser's Back button can show this page from memory with the buttons still greyed out.
        window.addEventListener("pageshow", () => { $("signInGoogle").disabled = $("signInMicrosoft").disabled = false; });
    }

    // ------------------------------------------------------------------ boot

    async function boot() {
        wireSignInButtons();
        const session = await auth.init();
        if (!session) {
            showSignIn(auth.error);
            return;
        }
        const service = new DA.RemoteService(api);
        try {
            await service.load();
        } catch (e) {
            if (e instanceof DA.ApiError && e.code === "unauthenticated") {
                await auth.signOut();
                showSignIn("Your sign-in expired. Please sign in again.");
            } else {
                showLoadError(e);
            }
            return;
        }
        start(service);
    }

    function showLoadError(e) {
        bootScreen.hidden = true;
        appRoot.hidden = true;
        signInScreen.hidden = false;
        $("signInButtons").hidden = true;
        $("signInError").hidden = false;
        $("signInError").textContent = "Could not load the dispatch queue: " + (e && e.message ? e.message : e);
        const retry = el("button", { class: "provider-btn", type: "button", onClick: () => location.reload() }, "Try again");
        const setup = $("signInSetup");
        setup.hidden = false;
        clear(setup);
        setup.append(retry);
    }

    // ------------------------------------------------------------------ the signed-in app

    function start(service) {
        bootScreen.hidden = true;
        signInScreen.hidden = true;
        appRoot.hidden = false;
        let current = null;
        const role = () => service.role;
        const isRep = () => role() === "rep" || role() === "admin";

        // A promotion or demotion takes effect at the next server call: reload so the menus match.
        service.onRoleChange = () => location.reload();

        const customerView = $("customerView");
        const repView = $("repView");
        const viewName = $("viewName");
        const adminMenu = $("adminMenu");

        new DA.CustomerPanel(customerView, service);
        // The staff screens are built only for staff accounts (a customer's snapshot has no technicians or stock).
        let repPanel = null, techPanel = null, invPanel = null;
        if (isRep()) {
            makeSplit($("repSplit"), 50, "dispatch-split-main");
            makeSplit($("repBottomSplit"), 60, "dispatch-split-bottom", 260);
            repPanel = new DA.RepPanel(repView, service);
            techPanel = new DA.TechniciansPanel(repView, service);
            invPanel = new DA.InventoryPanel(repView, service);
        }

        // ---- account chip
        $("userChip").hidden = false;
        $("userName").textContent = service.me.name || service.me.email || "Signed in";
        $("userName").title = service.me.email || "";
        const tag = $("userRole");
        tag.textContent = { customer: "Customer", rep: "Support rep", admin: "Admin" }[role()] || role();
        tag.className = "role-tag " + role();
        $("signOutBtn").addEventListener("click", async () => {
            service.stopPolling();
            await auth.signOut();
            location.reload();
        });

        // ---- menus only for staff; customers see just their own view
        $("menubar").hidden = !isRep();
        viewName.hidden = !isRep();
        $("menuUsers").hidden = role() !== "admin";
        $("menuReset").hidden = role() !== "admin";
        const sep = adminMenu.querySelector(".menu-sep");
        if (sep) sep.hidden = role() !== "admin";

        // ---- rep view tabs
        const TABS = !isRep() ? [] : [
            { btn: "tabBtnRequests", panel: "tabRequests", refresh: () => repPanel.refresh() },
            { btn: "tabBtnTechnicians", panel: "tabTechnicians", refresh: () => techPanel.refresh() },
            { btn: "tabBtnInventory", panel: "tabInventory", refresh: () => invPanel.refresh() }
        ];

        function showTab(btnId) {
            for (const t of TABS) {
                const on = t.btn === btnId;
                $(t.btn).setAttribute("aria-selected", on ? "true" : "false");
                $(t.btn).tabIndex = on ? 0 : -1;
                $(t.panel).hidden = !on;
                if (on) t.refresh();
            }
        }

        TABS.forEach((t, i) => {
            const btn = $(t.btn);
            btn.addEventListener("click", () => showTab(t.btn));
            btn.addEventListener("keydown", (e) => {
                if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
                const next = TABS[(i + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length];
                showTab(next.btn);
                $(next.btn).focus();
            });
        });

        /** Badges on the tabs: requests waiting for a rep, and warehouse parts below their reorder point. */
        function updateTabCounts() {
            if (!isRep()) return;
            const waiting = service.requests().filter((r) => r.needsAudit).length;
            const low = service.lowStock().filter((x) => x.kind === "warehouse").length;
            const set = (id, n, title) => {
                const b = $(id);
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

        function showRep() {
            if (!isRep()) return false;
            DA.voice.stopAll();
            current = "rep";
            customerView.hidden = true;
            repView.hidden = false;
            adminMenu.hidden = false;
            viewName.textContent = "Support Rep";
            document.title = "Field Service Dispatch - Support Rep";
            updateViewChecks();
            const openTab = TABS.find((t) => !$(t.panel).hidden) || TABS[0];
            showTab(openTab.btn);
            return true;
        }

        function updateViewChecks() {
            document.querySelector("#menuCustomer .check").textContent = current === "customer" ? "✓" : "";
            document.querySelector("#menuRep .check").textContent = current === "rep" ? "✓" : "";
        }

        // ---- menus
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
                    const first = menu.querySelector(".menu-item:not([hidden])");
                    if (first) first.focus();
                }
            });
            btn.addEventListener("mouseenter", () => {
                if (document.querySelector(".menu.open") && !menu.classList.contains("open")) btn.click();
            });
            menu.addEventListener("keydown", (e) => {
                const items = [...menu.querySelectorAll(".menu-item:not([hidden])")];
                const i = items.indexOf(document.activeElement);
                if (e.key === "ArrowDown") { e.preventDefault(); items[(i + 1) % items.length].focus(); }
                if (e.key === "ArrowUp") { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
                if (e.key === "Escape") { closeMenus(); btn.focus(); }
            });
        }
        document.addEventListener("click", closeMenus);

        const onMenu = (id, fn) => $(id).addEventListener("click", () => { closeMenus(); fn(); });
        onMenu("menuCustomer", showCustomer);
        onMenu("menuRep", showRep);
        onMenu("menuUsers", openUsers);
        onMenu("menuAuditLog", downloadAuditLog);
        onMenu("menuReset", resetDemo);

        // ---- agent status
        const pill = $("agentStatus");
        let offline = false;

        function updateAgentStatus() {
            clear(pill);
            const state = offline ? "off" : service.agent ? "on" : "off";
            pill.className = "agent-pill " + state;
            pill.append(el("span", { class: "dot", "aria-hidden": "true" }),
                offline ? "Connection lost - retrying"
                    : service.agent ? "Agent: on" : "Agent: off - new requests go to the audit queue");
            pill.title = offline ? "Could not reach the server. Your changes are not lost; this page keeps trying."
                : service.agent ? "New requests are triaged and dispatched by the AI agent."
                    : "The server has no Anthropic key, so new requests wait in the audit queue for a support rep.";
        }
        service.addChangeListener(updateAgentStatus);
        updateAgentStatus();

        // ---- Admin menu actions
        async function downloadAuditLog() {
            try {
                const lines = await service.downloadAuditLog();
                if (lines.length === 0) {
                    alert("Audit log", "The audit log is empty. It records every tool call the agent makes.", "info");
                    return;
                }
                download("audit.log", lines.join("\n") + "\n");
            } catch (e) {
                alert("Audit log", e.message, "error");
            }
        }

        async function resetDemo() {
            const ok = await confirm("Reset demo data",
                "This deletes ALL requests for ALL users, the activity log, the audit log and the inventory history, and "
                + "restores the demo technicians, locations and stock levels.\n\nThis cannot be undone.",
                "Reset", "danger");
            if (!ok) return;
            try {
                await service.resetDemoData();
            } catch (e) {
                alert("Reset demo data", e.message, "error");
                return;
            }
            repPanel.selectedId = null;
            techPanel.selectedId = null;
            $("submitMessage").textContent = "";
            repPanel.refresh(true);
            techPanel.refresh();
            invPanel.refresh();
        }

        async function openUsers() {
            const tbody = el("tbody");
            const message = el("div", { class: "users-msg", role: "status" });
            const table = el("table", { class: "data users-table" },
                el("thead", null, el("tr", null, el("th", null, "Name"), el("th", null, "Email"), el("th", null, "Signed in with"), el("th", null, "Role"))),
                tbody);
            const say = (text, bad) => { message.textContent = text; message.style.color = bad ? "var(--danger)" : "var(--ok)"; };
            const PROVIDER = { google: "Google", azure: "Microsoft" };

            async function load() {
                try {
                    const users = await service.listUsers();
                    clear(tbody);
                    for (const u of users) {
                        const me = u.id === service.me.id;
                        const select = el("select", { class: "input", "aria-label": "Role for " + (u.email || u.id), disabled: me },
                            [["customer", "Customer"], ["rep", "Support rep"], ["admin", "Admin"]].map(([v, label]) =>
                                el("option", { value: v, selected: u.role === v }, label)));
                        select.addEventListener("change", async () => {
                            select.disabled = true;
                            try {
                                await service.setRole(u.id, select.value);
                                u.role = select.value;
                                say((u.email || "User") + " is now " + select.options[select.selectedIndex].text + ". It applies at their next click.");
                            } catch (e) {
                                select.value = u.role;
                                say(e.message, true);
                            } finally {
                                select.disabled = false;
                            }
                        });
                        tbody.append(el("tr", null,
                            el("td", null, (u.name || "-") + (me ? " (you)" : "")),
                            el("td", null, u.email || "-"),
                            el("td", null, PROVIDER[u.provider] || u.provider || "-"),
                            el("td", null, select)));
                    }
                } catch (e) {
                    say(e.message, true);
                }
            }

            dialog({
                title: "Users and roles", wide: true, cancelValue: null,
                content: [
                    el("p", { class: "users-note" },
                        "Everyone who signs in starts as a Customer (Customer view only). Support rep adds the Support Rep view. "
                        + "Admin also manages this list. You cannot change your own role."),
                    el("div", { class: "table-wrap", style: "max-height:50vh" }, table),
                    message
                ],
                footLeft: el("button", { class: "btn", type: "button", onClick: load }, "Refresh"),
                buttons: [{ label: "Close", value: null }]
            });
            load();
        }

        // ---- live updates from other computers and other users
        service.startPolling((e) => {
            if (e instanceof DA.ApiError && e.code === "unauthenticated") {
                service.stopPolling();
                auth.signOut().then(() => { showSignIn("Your sign-in expired. Please sign in again."); });
                return;
            }
            if (!offline) { offline = true; updateAgentStatus(); }
        });
        service.addChangeListener(() => { if (offline) { offline = false; updateAgentStatus(); } });

        // ---- startup view
        showCustomer();
        if (isRep()) {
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
                                el("b", null, "Support rep"), el("span", null, "Audit queue, dispatch, technicians, inventory.")))
                    ],
                    buttons: [],
                    cancelValue: "customer"
                });
                if (choice === "rep") showRep();
            })();
        }

        DA.app = { service, auth, showCustomer, showRep };
    }

    boot().catch((e) => {
        console.error(e);
        showLoadError(e);
    });
})();
