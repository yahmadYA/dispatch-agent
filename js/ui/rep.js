/* Support rep view: all requests, filters, the audit queue, and takeover/approval actions. Ported from RepPanel.java. */
(function () {
    "use strict";
    const DA = (window.DA = window.DA || {});
    const { el, clear, alert, when, statusBadge, priorityBadge, slaBadge, currentSlaBadge } = DA.ui;
    const { Itsm } = DA;
    const { Status, STATUS_ORDER, STATUS_LABELS } = DA;

    /** Sort open requests by time left on their current SLA (overdue first); finished and untriaged last. */
    function slaSortKey(r) {
        const st = Itsm.slaStatus(r);
        const part = !st.response ? null : r.status === Status.COMPLETE ? null : !r.dispatchedAt ? st.response : st.resolution;
        return part ? part.remainingMs : Number.MAX_SAFE_INTEGER;
    }

    function slaTitle(r) {
        if (!r.respondBy) return "No priority yet";
        return "Respond by " + when(r.respondBy) + ", resolve by " + when(r.resolveBy);
    }

    const auditFlag = (r) => (!r.needsAudit ? "" : r.proposedTechnicianId != null ? "APPROVE" : "AUDIT");

    class RepPanel {
        constructor(root, service) {
            this.root = root;
            this.service = service;
            this.selectedId = null;
            this.sort = null;   // {key, dir}; null = newest first

            this.statusFilter = root.querySelector("#statusFilter");
            this.auditOnly = root.querySelector("#auditOnly");
            this.summary = root.querySelector("#repSummary");
            this.thead = root.querySelector("#repTable thead");
            this.tbody = root.querySelector("#repTable tbody");
            this.empty = root.querySelector("#repEmpty");
            this.details = root.querySelector("#details");
            this.activity = root.querySelector("#activity");
            this.approve = root.querySelector("#approveBtn");
            this.reject = root.querySelector("#rejectBtn");
            this.takeOver = root.querySelector("#takeOverBtn");
            this.statusChoice = root.querySelector("#statusChoice");
            this.setStatusBtn = root.querySelector("#setStatusBtn");

            for (const s of STATUS_ORDER) {
                this.statusFilter.append(el("option", { value: s }, STATUS_LABELS[s]));
                // "Confirming technician" is set by the system when an offer is sent, not picked by hand.
                if (s !== Status.AWAITING_TECHNICIAN) this.statusChoice.append(el("option", { value: s }, STATUS_LABELS[s]));
            }

            const tech = (r) => {
                if (!r.assignedTechnicianId) return "";
                const t = service.getTechnician(r.assignedTechnicianId);
                return t ? t.name : r.assignedTechnicianId;
            };
            this.columns = [
                { key: "id", label: "ID", value: (r) => parseInt(r.id.replace(/\D/g, ""), 10) || 0, cell: (r) => r.id, cls: "mono" },
                { key: "created", label: "Created", value: (r) => r.createdAt, cell: (r) => when(r.createdAt) },
                { key: "client", label: "Client", value: (r) => r.clientName.toLowerCase(), cell: (r) => r.clientName },
                { key: "location", label: "Location", value: (r) => r.locationId, cell: (r) => r.locationId, cls: "mono" },
                { key: "priority", label: "Priority", value: (r) => r.priority || 9, cell: (r) => priorityBadge(r.priority) },
                {
                    key: "sla", label: "SLA", value: (r) => slaSortKey(r),
                    cell: (r) => currentSlaBadge(r), title: (r) => slaTitle(r)
                },
                { key: "status", label: "Status", value: (r) => STATUS_ORDER.indexOf(r.status), cell: (r) => statusBadge(r.status) },
                {
                    key: "audit", label: "Audit", value: (r) => auditFlag(r),
                    cell: (r) => {
                        const a = auditFlag(r);
                        return a ? el("span", { class: "badge " + a.toLowerCase() }, a) : "";
                    }
                },
                { key: "tech", label: "Technician", value: (r) => tech(r).toLowerCase(), cell: (r) => tech(r) || el("span", { class: "muted" }, "-") },
                { key: "desc", label: "Description", value: (r) => r.description.toLowerCase(), cell: (r) => r.description.replace(/\s+/g, " "), cls: "ellipsis", title: (r) => r.description }
            ];
            this.buildHeader();

            this.statusFilter.addEventListener("change", () => this.refresh());
            this.auditOnly.addEventListener("change", () => this.refresh());
            this.approve.addEventListener("click", () => this.act(() => service.approveProposal(this.selectedId), "Cannot approve"));
            this.reject.addEventListener("click", () => this.act(() => service.rejectProposal(this.selectedId), "Cannot reject"));
            this.takeOver.addEventListener("click", () => this.openTakeOver());
            this.setStatusBtn.addEventListener("click", () =>
                this.act(() => service.setStatus(this.selectedId, this.statusChoice.value), "Cannot change status"));

            // keyboard: up/down moves the selection
            this.tbody.parentElement.parentElement.addEventListener("keydown", (e) => {
                if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
                const rows = [...this.tbody.querySelectorAll("tr[data-id]")];
                if (rows.length === 0) return;
                e.preventDefault();
                let i = rows.findIndex((tr) => tr.dataset.id === this.selectedId);
                i = e.key === "ArrowDown" ? Math.min(rows.length - 1, i + 1) : Math.max(0, i - 1);
                this.select(rows[i].dataset.id);
                rows[i].scrollIntoView({ block: "nearest" });
            });

            service.addChangeListener(() => this.refresh());
            // SLA countdowns: redraw every 30 seconds while the page is visible.
            setInterval(() => { if (!root.hidden && !document.hidden) this.refresh(); }, 30000);
            this.refresh();
        }

        // ------------------------------------------------------------------ actions

        async act(action, errorTitle) {
            if (this.selectedId == null) return;
            try {
                await action();
            } catch (ex) {
                if (!(ex instanceof DA.DispatchError || ex instanceof DA.ApiError)) throw ex;
                alert(errorTitle, ex.message, "warning");
            }
            this.refresh(true);
        }

        async openTakeOver() {
            const r = this.selectedId && this.service.getRequest(this.selectedId);
            if (!r) return;
            await DA.openDispatchDialog(this.service, r);
            this.refresh(true);
        }

        select(id) {
            if (this.selectedId === id) return;
            this.selectedId = id;
            for (const tr of this.tbody.querySelectorAll("tr[data-id]")) {
                tr.classList.toggle("selected", tr.dataset.id === id);
                tr.setAttribute("aria-selected", tr.dataset.id === id ? "true" : "false");
            }
            this.updateDetails(true);
        }

        // ------------------------------------------------------------------ display

        buildHeader() {
            clear(this.thead);
            const tr = el("tr");
            for (const c of this.columns) {
                const active = this.sort && this.sort.key === c.key;
                const th = el("th", { class: "sortable", scope: "col", "aria-sort": active ? (this.sort.dir > 0 ? "ascending" : "descending") : null },
                    c.label, " ", el("span", { class: "arrow" }, active ? (this.sort.dir > 0 ? "\u25B2" : "\u25BC") : ""));
                th.addEventListener("click", () => {
                    // click cycles ascending -> descending -> default order (newest first)
                    if (!this.sort || this.sort.key !== c.key) this.sort = { key: c.key, dir: 1 };
                    else if (this.sort.dir === 1) this.sort.dir = -1;
                    else this.sort = null;
                    this.buildHeader();
                    this.refresh();
                });
                tr.append(th);
            }
            this.thead.append(tr);
        }

        matches(r) {
            const want = this.statusFilter.value;
            if (want && r.status !== want) return false;
            return !this.auditOnly.checked || r.needsAudit;
        }

        /** @param statusChanged true after an action, so the status drop-down follows the request */
        refresh(statusChanged = false) {
            const all = this.service.requests().reverse();   // newest first
            const awaiting = all.filter((r) => r.needsAudit).length;
            let rows = all.filter((r) => this.matches(r));
            if (this.sort) {
                const col = this.columns.find((c) => c.key === this.sort.key);
                const dir = this.sort.dir;
                rows = rows.map((r, i) => ({ r, i, v: col.value(r) }))
                    .sort((a, b) => (a.v < b.v ? -dir : a.v > b.v ? dir : a.i - b.i))
                    .map((x) => x.r);
            }

            clear(this.tbody);
            for (const r of rows) {
                const tr = el("tr", {
                    "data-id": r.id,
                    class: (r.needsAudit ? "flagged" : "") + (r.id === this.selectedId ? " selected" : ""),
                    "aria-selected": r.id === this.selectedId ? "true" : "false"
                });
                for (const c of this.columns) {
                    tr.append(el("td", { class: c.cls || null, title: c.title ? c.title(r) : null }, c.cell(r)));
                }
                tr.addEventListener("click", () => this.select(r.id));
                this.tbody.append(tr);
            }
            this.empty.hidden = rows.length > 0;
            if (this.empty.hidden === false) {
                this.empty.textContent = all.length === 0 ? "No requests yet. Submit one from the Customer view."
                    : "No requests match the current filters.";
            }

            clear(this.summary);
            this.summary.append(el("b", null, String(rows.length)), " shown of ", el("b", null, String(all.length)),
                " requests, ", el("span", { class: awaiting ? "waiting" : null }, el("b", null, String(awaiting)), " waiting for a rep"));

            this.renderActivity();
            this.updateDetails(statusChanged);
        }

        renderActivity() {
            const box = this.activity;
            const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
            clear(box);
            const lines = this.service.activity();
            if (lines.length === 0) {
                box.append(el("span", { class: "t" }, "No activity yet."));
            }
            for (const line of lines) {
                const m = /^(\d\d:\d\d:\d\d)  (.*)$/.exec(line);
                const time = m ? m[1] : "";
                const rest = m ? m[2] : line;
                let cls = null;
                if (/\[step \d+\]/.test(rest)) cls = "step";
                else if (/failed|rejected|audit queue|interrupted/i.test(rest)) cls = "bad";
                else if (/ dispatched to /.test(rest)) cls = "good";
                box.append(el("span", { class: "t" }, time), time ? "  " : "", el("span", { class: cls }, rest), "\n");
            }
            if (nearBottom || this.firstActivityRender !== false) box.scrollTop = box.scrollHeight;
            this.firstActivityRender = false;
        }

        updateDetails(selectionChanged) {
            const r = this.selectedId ? this.service.getRequest(this.selectedId) : null;
            if (this.selectedId && !r) this.selectedId = null;   // e.g. after a reset
            const has = r != null;
            const open = has && r.status !== Status.COMPLETE;
            const proposal = has && r.needsAudit && r.proposedTechnicianId != null;
            this.approve.disabled = !proposal;
            this.reject.disabled = !proposal;
            this.takeOver.disabled = !open;
            this.setStatusBtn.disabled = !open;
            this.statusChoice.disabled = !open;
            if (has && (selectionChanged || !open)) this.statusChoice.value = r.status;

            const d = this.details;
            const keepScroll = d.scrollTop;
            clear(d);
            if (!has) {
                d.append(el("div", { class: "placeholder" }, "Select a request to see its details."));
                return;
            }

            const loc = this.service.getLocation(r.locationId);
            d.append(el("div", { class: "detail-head" },
                el("span", { class: "rid" }, r.id),
                statusBadge(r.status),
                r.priority == null ? el("span", { class: "badge p3" }, "Priority not set") : priorityBadge(r.priority, true)));

            d.append(el("dl", { class: "kv" },
                el("dt", null, "Client"), el("dd", null, r.clientName),
                el("dt", null, "Location"),
                el("dd", { class: loc ? null : "warn" }, r.locationId + " - "
                    + (loc ? loc.name + ", " + DA.locationFullAddress(loc) : "NOT FOUND in the location table")),
                el("dt", null, "Submitted"), el("dd", null, when(r.createdAt))));

            d.append(el("div", { class: "section-label" }, "Description"), el("div", { class: "desc-block" }, r.description));

            if (r.needsAudit) {
                d.append(el("div", { class: "callout" },
                    el("strong", null, "Needs rep action"),
                    r.auditReason,
                    r.proposedTechnicianId != null
                        ? el("div", { class: "proposal" }, el("b", null, "Agent proposes: "), this.techLabel(r.proposedTechnicianId))
                        : null));
            }

            const kv = el("dl", { class: "kv" });
            if (r.priority != null) {
                const st = Itsm.slaStatus(r);
                kv.append(el("dt", null, "Impact / urgency"),
                    el("dd", null, r.impact + " impact, " + r.urgency + " urgency  \u2192  " + Itsm.priorityName(r.priority)),
                    el("dt", null, "SLA"),
                    el("dd", null, slaBadge(st.response, "Respond"), " ", slaBadge(st.resolution, "Resolve"),
                        el("div", { class: "muted" }, "Respond by " + when(r.respondBy) + ", resolve by " + when(r.resolveBy))));
            }
            if (r.requiredSpecialty != null) kv.append(el("dt", null, "Needs specialty"), el("dd", null, r.requiredSpecialty));
            if ((r.requiredTools || []).length > 0) kv.append(el("dt", null, "Tools"), el("dd", null, r.requiredTools.join(", ")));
            if ((r.requiredSkills || []).length > 0) kv.append(el("dt", null, "Certifications"), el("dd", null, r.requiredSkills.join(", ")));
            if ((r.reservedParts || []).length > 0) {
                kv.append(el("dt", null, r.partsStatus === "CONSUMED" ? "Parts used" : "Parts reserved"),
                    el("dd", null, r.reservedParts.map((p) => p.qty + " x " + p.sku + " from " + p.from).join(", ")));
            } else if ((r.requestedParts || []).length > 0) {
                kv.append(el("dt", null, "Parts needed"),
                    el("dd", null, r.requestedParts.map((p) => p.qty + " x " + p.sku).join(", ")
                        + (r.assignedTechnicianId ? "" : "  (reserved when dispatched)")));
            }
            if (r.offer) {
                kv.append(el("dt", null, "Offer sent to"),
                    el("dd", null, this.techLabel(r.offer.technicianId),
                        el("div", { class: "muted" }, "Offer " + r.offer.number + " of " + DA.Offers.MAX_OFFERS + ". Answer due "
                            + DA.Central.label(r.offer.expiresAt) + ". Proposed start " + DA.Central.label(r.offer.proposedStart) + ".")));
            }
            if (r.scheduledStart) kv.append(el("dt", null, "Confirmed start"), el("dd", null, DA.Central.label(r.scheduledStart)));
            if ((r.offerHistory || []).length > 0) {
                const names = { offered: "offered to", declined: "declined by", timeout: "no answer from", unavailable: "could not take it:",
                    accepted: "accepted by", accepted_new_time: "accepted by (new time)", cancelled: "cancelled for" };
                kv.append(el("dt", null, "Offer history"), el("dd", null, ...r.offerHistory.map((h) =>
                    el("div", null, when(h.at) + "  " + (names[h.event] || h.event) + " " + h.technicianId
                        + (h.startAt ? " for " + DA.Central.label(h.startAt) : "") + (h.note ? " (" + h.note + ")" : "")))));
            }
            if (r.assignedTechnicianId != null) {
                kv.append(el("dt", null, "Assigned"),
                    el("dd", null, this.techLabel(r.assignedTechnicianId), el("span", { class: "muted" }, "   (dispatched by " + r.dispatchedBy + ")")));
            }
            if (r.dispatchNote != null) kv.append(el("dt", null, "Dispatch note"), el("dd", null, r.dispatchNote));
            if (kv.childNodes.length) d.append(kv);

            const mails = (this.service.state.outbox || []).filter((m) => m.requestId === r.id);
            if (mails.length > 0) {
                d.append(el("div", { class: "section-label" }, "Emails to technicians"));
                for (const m of [...mails].reverse()) {
                    d.append(el("details", { class: "mail" },
                        el("summary", null, when(m.at) + "  " + m.technicianId + "  " + m.kind + "  ", el("span", { class: "mail-" + m.status }, m.status)),
                        el("div", { class: "mail-subject" }, m.subject),
                        el("pre", { class: "mailbody" }, m.body),
                        m.error ? el("div", { class: "warn" }, m.error) : null));
                }
            }
            d.append(el("div", { class: "section-label" }, "Customer sees"), el("div", { class: "customer-sees" }, r.customerMessage));
            d.scrollTop = selectionChanged ? 0 : keepScroll;
        }

        techLabel(technicianId) {
            const t = this.service.getTechnician(technicianId);
            return t ? t.id + " " + t.name + " (" + DA.technicianHome(t) + "; " + [...t.specialties].sort().join(", ") + ")"
                : technicianId;
        }
    }

    DA.RepPanel = RepPanel;
})();
