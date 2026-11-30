/*
 * Support rep view, Inventory tab: stock in every warehouse and technician van, low-stock warnings,
 * restock / transfer / adjust, and the history of every stock movement.
 */
(function () {
    "use strict";
    const DA = (window.DA = window.DA || {});
    const { el, clear, dialog, alert, when } = DA.ui;
    const { Vocabulary } = DA;

    const OVERVIEW = "";

    class InventoryPanel {
        constructor(root, service) {
            this.root = root;
            this.service = service;

            this.location = root.querySelector("#invLocation");
            this.search = root.querySelector("#invSearch");
            this.lowOnly = root.querySelector("#invLowOnly");
            this.summary = root.querySelector("#invSummary");
            this.thead = root.querySelector("#invTable thead");
            this.tbody = root.querySelector("#invTable tbody");
            this.empty = root.querySelector("#invEmpty");
            this.history = root.querySelector("#invHistory");

            this.buildLocationOptions();
            this.location.addEventListener("change", () => this.refresh());
            this.search.addEventListener("input", () => this.refresh());
            DA.voice.attach(this.search, { label: "a part or SKU to search for" });
            this.lowOnly.addEventListener("change", () => this.refresh());
            root.querySelector("#invRestockBtn").addEventListener("click", () => this.openRestock());
            root.querySelector("#invTransferBtn").addEventListener("click", () => this.openTransfer());
            root.querySelector("#invAdjustBtn").addEventListener("click", () => this.openAdjust());
            service.addChangeListener(() => { if (!root.hidden) this.refresh(); });
        }

        locationOptions(select, includeOverview, onlyWarehouses) {
            clear(select);
            if (includeOverview) select.append(el("option", { value: OVERVIEW }, "All warehouses (overview)"));
            const locs = this.service.stockLocations();
            select.append(el("optgroup", { label: "Warehouses" },
                locs.filter((l) => l.kind === "warehouse").map((l) => el("option", { value: l.id }, l.id + " - " + l.name))));
            if (!onlyWarehouses) {
                select.append(el("optgroup", { label: "Technician vans" },
                    locs.filter((l) => l.kind === "van").map((l) => el("option", { value: l.id }, l.id + " - " + l.name))));
            }
        }

        buildLocationOptions() {
            const keep = this.location.value;
            this.locationOptions(this.location, true, false);
            this.location.value = keep || OVERVIEW;
        }

        partMatches(p) {
            const q = this.search.value.trim().toLowerCase();
            return !q || (p.sku + " " + p.name + " " + p.category).toLowerCase().includes(q);
        }

        refresh() {
            if (this.location.options.length === 0) this.buildLocationOptions();
            if (this.location.value === OVERVIEW) this.renderOverview();
            else this.renderLocation(this.location.value);
            this.renderSummary();
            this.renderHistory();
        }

        header(cols) {
            clear(this.thead);
            this.thead.append(el("tr", null, cols.map((c) => el("th", { class: c.num ? "num" : null, scope: "col", title: c.title || null }, c.label))));
        }

        renderOverview() {
            const svc = this.service;
            const whs = svc.warehouses();
            const vans = svc.technicians().map((t) => t.id);
            this.header([
                { label: "SKU" }, { label: "Part" },
                ...whs.map((w) => ({ label: w.id.replace("WH-", ""), num: true, title: w.name })),
                { label: "In vans", num: true }, { label: "Reserved", num: true, title: "Taken for open jobs, not yet used" },
                { label: "Total", num: true }
            ]);
            const reserved = {};
            for (const loc of [...whs.map((w) => w.id), ...vans]) {
                for (const [sku, q] of Object.entries(svc.reservedAt(loc))) reserved[sku] = (reserved[sku] || 0) + q;
            }
            clear(this.tbody);
            let shown = 0;
            for (const p of Vocabulary.PARTS) {
                if (!this.partMatches(p)) continue;
                const perWh = whs.map((w) => svc.onHand(w.id, p.sku));
                const anyLow = perWh.some((q) => q < p.reorderPoint);
                if (this.lowOnly.checked && !anyLow) continue;
                const inVans = vans.reduce((n, id) => n + svc.onHand(id, p.sku), 0);
                const total = perWh.reduce((a, b) => a + b, 0) + inVans;
                shown++;
                this.tbody.append(el("tr", { class: anyLow ? "low" : null },
                    el("td", { class: "mono" }, p.sku),
                    el("td", null, p.name),
                    perWh.map((q, i) => el("td", { class: "num", title: whs[i].name + ": reorder point " + p.reorderPoint },
                        q < p.reorderPoint ? el("span", { class: "badge low" }, String(q)) : String(q))),
                    el("td", { class: "num" }, String(inVans)),
                    el("td", { class: "num" }, String(reserved[p.sku] || 0)),
                    el("td", { class: "num" }, el("b", null, String(total)))));
            }
            this.empty.hidden = shown > 0;
        }

        renderLocation(id) {
            const svc = this.service;
            const isWh = svc.warehouses().some((w) => w.id === id);
            this.header([
                { label: "SKU" }, { label: "Part" }, { label: "Category" },
                { label: "On hand", num: true }, { label: "Reserved", num: true, title: "Taken from here for open jobs" },
                { label: isWh ? "Reorder point" : "Par level", num: true, title: isWh ? "Below this the warehouse should reorder" : "What this van normally carries; low below half" }, { label: "Status" }
            ]);
            const reserved = svc.reservedAt(id);
            const par = isWh ? null : svc.vanPar(id);
            clear(this.tbody);
            let shown = 0;
            for (const p of Vocabulary.PARTS) {
                if (!this.partMatches(p)) continue;
                const qty = svc.onHand(id, p.sku);
                const threshold = svc.lowThreshold(id, p.sku);
                const normal = isWh ? p.reorderPoint : (par[p.sku] || 0);
                const low = threshold > 0 && qty < threshold;
                if (this.lowOnly.checked && !low) continue;
                if (!isWh && !this.lowOnly.checked && qty === 0 && !reserved[p.sku] && !par[p.sku] && !this.search.value) continue;   // vans: only what they carry
                shown++;
                this.tbody.append(el("tr", { class: low ? "low" : null },
                    el("td", { class: "mono" }, p.sku),
                    el("td", null, p.name),
                    el("td", null, p.category),
                    el("td", { class: "num" }, el("b", null, String(qty))),
                    el("td", { class: "num" }, String(reserved[p.sku] || 0)),
                    el("td", { class: "num" }, normal > 0 ? String(normal) : el("span", { class: "muted" }, "-")),
                    el("td", null, low ? el("span", { class: "badge low" }, isWh ? "Low: reorder" : "Low: refill van") : el("span", { class: "muted" }, "OK"))));
            }
            this.empty.hidden = shown > 0;
        }

        renderSummary() {
            const low = this.service.lowStock();
            const wh = low.filter((x) => x.kind === "warehouse").length;
            const van = low.filter((x) => x.kind === "van").length;
            clear(this.summary);
            this.summary.append(el("span", { class: wh ? "waiting" : null }, el("b", null, String(wh)), " low in warehouses"),
                ", ", el("b", null, String(van)), " low in vans");
        }

        renderHistory() {
            const box = this.history;
            clear(box);
            const log = this.service.inventoryLog().reverse().slice(0, 300);
            if (log.length === 0) box.append(el("span", { class: "t" }, "No stock movements yet. Dispatches reserve parts; completing a job uses them up."));
            for (const e of log) {
                const route = e.type === "RESTOCK" ? "supplier → " + e.to
                    : e.type === "RESERVE" ? e.from + " → " + e.requestId
                        : e.type === "RELEASE" ? e.requestId + " → " + e.to
                            : e.type === "CONSUME" ? "used on " + e.requestId
                                : e.type === "ADJUST" ? "count at " + e.to
                                    : e.from + " → " + e.to;
                const cls = e.type === "CONSUME" || (e.type === "ADJUST" && e.qty < 0) ? "bad"
                    : e.type === "RESTOCK" || e.type === "RELEASE" ? "good" : e.type === "RESERVE" ? "step" : null;
                const qty = e.type === "ADJUST" ? (e.qty > 0 ? "+" : "") + e.qty : String(e.qty);
                box.append(el("span", { class: "t" }, when(e.at)), "  ", el("span", { class: cls }, e.type.padEnd(8)),
                    " ", qty + " x " + e.sku + "  " + route + (e.note ? "  (" + e.note + ")" : ""), "\n");
            }
        }

        // ------------------------------------------------------------------ dialogs

        partSelect() {
            return el("select", { class: "input" }, Vocabulary.PARTS.map((p) => el("option", { value: p.sku }, p.sku + " - " + p.name)));
        }

        /** Runs action; on a rule problem shows it and keeps the dialog open. */
        async attempt(action) {
            try {
                await action();
                return true;
            } catch (ex) {
                if (!(ex instanceof DA.DispatchError || ex instanceof DA.ApiError)) throw ex;
                alert("Inventory", ex.message, "warning");
                return false;
            }
        }

        selectedOr(fallbackWarehouse) {
            const v = this.location.value;
            if (v) return v;
            return fallbackWarehouse ? this.service.warehouses()[0].id : null;
        }

        openRestock() {
            const wh = el("select", { class: "input" });
            this.locationOptions(wh, false, true);
            const cur = this.location.value;
            if (cur && this.service.warehouses().some((w) => w.id === cur)) wh.value = cur;
            const part = this.partSelect();
            const qty = el("input", { class: "input short", type: "number", min: "1", value: "10" });
            const note = el("input", { class: "input", type: "text", maxlength: "200", placeholder: "e.g. PO number" });
            const onHand = el("div", { class: "muted" });
            const upd = () => { onHand.textContent = "Currently on hand: " + this.service.onHand(wh.value, part.value); };
            wh.addEventListener("change", upd);
            part.addEventListener("change", upd);
            upd();
            return dialog({
                title: "Restock a warehouse", wide: true, cancelValue: false,
                content: el("div", { class: "form-grid dispatch-form" },
                    el("label", null, "Warehouse"), wh, el("label", null, "Part"), el("div", null, part, onHand),
                    el("label", null, "Quantity received"), qty, el("label", null, "Note"), DA.voice.attach(note, { label: "a note", mode: "append", dictation: true })),
                buttons: [{ label: "Cancel", value: false },
                    { label: "Restock", value: true, kind: "primary", onClick: () => this.attempt(() => this.service.restock(wh.value, part.value, Number(qty.value), note.value)) }]
            });
        }

        openTransfer() {
            const from = el("select", { class: "input" });
            const to = el("select", { class: "input" });
            this.locationOptions(from, false, false);
            this.locationOptions(to, false, false);
            const cur = this.selectedOr(true);
            from.value = cur;
            // default destination: a van's own warehouse, or the first van for a warehouse
            const t = this.service.getTechnician(cur);
            to.value = t ? t.warehouseId : (this.service.technicians().find((x) => x.warehouseId === cur) || {}).id || "";
            const part = this.partSelect();
            const qty = el("input", { class: "input short", type: "number", min: "1", value: "1" });
            const note = el("input", { class: "input", type: "text", maxlength: "200" });
            const onHand = el("div", { class: "muted" });
            const upd = () => {
                onHand.textContent = "On hand: " + this.service.onHand(from.value, part.value) + " at " + from.value
                    + ", " + this.service.onHand(to.value, part.value) + " at " + to.value;
            };
            for (const s of [from, to, part]) s.addEventListener("change", upd);
            upd();
            return dialog({
                title: "Transfer stock", wide: true, cancelValue: false,
                content: el("div", { class: "form-grid dispatch-form" },
                    el("label", null, "From"), from, el("label", null, "To"), to,
                    el("label", null, "Part"), el("div", null, part, onHand),
                    el("label", null, "Quantity"), qty, el("label", null, "Note"), DA.voice.attach(note, { label: "a note", mode: "append", dictation: true })),
                buttons: [{ label: "Cancel", value: false },
                    { label: "Transfer", value: true, kind: "primary", onClick: () => this.attempt(() => this.service.transfer(from.value, to.value, part.value, Number(qty.value), note.value)) }]
            });
        }

        openAdjust() {
            const loc = el("select", { class: "input" });
            this.locationOptions(loc, false, false);
            loc.value = this.selectedOr(true);
            const part = this.partSelect();
            const qty = el("input", { class: "input short", type: "number", min: "0" });
            const reason = el("input", { class: "input", type: "text", maxlength: "200", placeholder: "e.g. cycle count, damaged, found" });
            const upd = () => { qty.value = String(this.service.onHand(loc.value, part.value)); };
            loc.addEventListener("change", upd);
            part.addEventListener("change", upd);
            upd();
            return dialog({
                title: "Adjust count", wide: true, cancelValue: false,
                content: el("div", { class: "form-grid dispatch-form" },
                    el("label", null, "Stock location"), loc, el("label", null, "Part"), part,
                    el("label", null, "Counted quantity"), qty, el("label", null, "Reason (required)"), DA.voice.attach(reason, { label: "the reason", mode: "append", dictation: true })),
                buttons: [{ label: "Cancel", value: false },
                    { label: "Save count", value: true, kind: "primary", onClick: () => this.attempt(() => this.service.adjust(loc.value, part.value, Number(qty.value), reason.value)) }]
            });
        }
    }

    DA.InventoryPanel = InventoryPanel;
})();
