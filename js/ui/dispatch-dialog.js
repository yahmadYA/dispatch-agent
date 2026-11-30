/*
 * Support rep takes over a request: judge impact and urgency (the priority follows from the ITSM matrix),
 * pick what the job needs (specialty, tools, certifications, parts), and the technician.
 * Ported from DispatchDialog.java.
 */
(function () {
    "use strict";
    const DA = (window.DA = window.DA || {});
    const { el, clear, dialog, alert, priorityBadge, duration } = DA.ui;
    const { Vocabulary, Matching, Itsm } = DA;

    function checkList(id, label, values, selected, cls) {
        const boxes = values.map((v) => el("input", { type: "checkbox", value: v, checked: (selected || []).includes(v) }));
        const list = el("div", { class: "tool-list " + (cls || ""), id, role: "group", "aria-label": label },
            boxes.map((cb) => el("label", { class: cb.checked ? "on" : null }, cb, cb.value)));
        return { list, boxes, selected: () => boxes.filter((cb) => cb.checked).map((cb) => cb.value) };
    }

    DA.openDispatchDialog = function openDispatchDialog(service, request) {
        // ---- impact and urgency -> priority
        const levelSelect = (id) => el("select", { class: "input", id },
            el("option", { value: "" }, "Choose..."),
            Itsm.LEVELS.map((l) => el("option", { value: l }, l.charAt(0) + l.slice(1).toLowerCase())));
        const impact = levelSelect("dlgImpact");
        const urgency = levelSelect("dlgUrgency");
        if (request.impact) impact.value = request.impact;
        if (request.urgency) urgency.value = request.urgency;
        const readout = el("div", { class: "priority-readout", role: "status" });
        const help = el("div", { class: "level-help" });
        const currentPriority = () => (impact.value && urgency.value ? Itsm.priorityFor(impact.value, urgency.value) : null);

        // ---- what the job needs
        const specialty = el("select", { class: "input medium", id: "dlgSpecialty" },
            el("option", { value: "" }, "(none)"),
            Vocabulary.SPECIALTIES.map((s) => el("option", { value: s }, s)));
        if (request.requiredSpecialty != null) specialty.value = request.requiredSpecialty;
        const tools = checkList("dlgTools", "Required tools", Vocabulary.TOOLS, request.requiredTools);
        const skills = checkList("dlgSkills", "Required certifications", Vocabulary.SKILLS, request.requiredSkills, "short");

        // ---- parts
        let parts = (request.requestedParts || []).map((p) => ({ sku: p.sku, qty: p.qty }));
        const partSelect = el("select", { class: "input", "aria-label": "Part" },
            el("option", { value: "" }, "Add a part..."),
            Vocabulary.PARTS.map((p) => el("option", { value: p.sku }, p.sku + " - " + p.name)));
        const partQty = el("input", { class: "input", type: "number", min: "1", max: String(Vocabulary.MAX_PART_QTY), value: "1", "aria-label": "Quantity" });
        const partLines = el("div", { class: "parts-lines" });
        const addPartBtn = el("button", { class: "btn small", type: "button" }, "Add");
        const partsEditor = el("div", { class: "parts-editor", id: "dlgParts" },
            el("div", { class: "add-row" }, partSelect, partQty, addPartBtn), partLines);

        const renderParts = () => {
            clear(partLines);
            if (parts.length === 0) partLines.append(el("span", { class: "muted" }, "No parts. Parts are reserved when you dispatch and used up when the job is completed."));
            for (const p of parts) {
                const part = Vocabulary.part(p.sku);
                partLines.append(el("div", { class: "part-line" },
                    el("b", null, p.qty + " x"), el("span", { class: "mono" }, p.sku), el("span", { class: "muted" }, part ? part.name : ""),
                    el("button", {
                        class: "btn small x", type: "button", "aria-label": "Remove " + p.sku,
                        onClick: () => { parts = parts.filter((x) => x !== p); renderParts(); refreshCandidates(); }
                    }, "Remove")));
            }
        };
        addPartBtn.addEventListener("click", () => {
            if (!partSelect.value) return;
            try {
                parts = Vocabulary.requireParts([...parts, { sku: partSelect.value, qty: Number(partQty.value) }]);
            } catch (ex) {
                if (!(ex instanceof DA.DispatchError)) throw ex;
                alert("Parts", ex.message, "warning");
                return;
            }
            partSelect.value = "";
            partQty.value = "1";
            renderParts();
            refreshCandidates();
        });

        // ---- technician
        const technician = el("select", { class: "input", id: "dlgTechnician" });
        const candNote = el("div", { class: "cand-note" });
        const note = el("input", { class: "input", id: "dlgNote", type: "text", maxlength: "500" });
        if (request.dispatchNote != null) note.value = request.dispatchNote;

        let ranked = [];
        let userPicked = false;   // until the rep picks someone, follow the best match (or the agent's proposal)
        const job = () => ({
            specialty: specialty.value || null, tools: tools.selected(), skills: skills.selected(), parts,
            priority: currentPriority()
        });

        const refreshReadout = () => {
            const p = currentPriority();
            clear(readout);
            if (p == null) {
                readout.append(el("span", { class: "muted" }, "Choose impact and urgency to set the priority."));
            } else {
                const t = Itsm.SLA[p];
                readout.append(priorityBadge(p, true),
                    "Respond within " + duration(t.responseMin * 60000) + ", resolve within " + duration(t.resolutionMin * 60000) + ".",
                    p === 1 ? el("b", null, "P1: only a technician with no active jobs can take it.") : null);
            }
            clear(help);
            if (impact.value) help.append(el("div", null, el("b", null, "Impact " + impact.value + ": "), Itsm.IMPACT[impact.value]));
            if (urgency.value) help.append(el("div", null, el("b", null, "Urgency " + urgency.value + ": "), Itsm.URGENCY[urgency.value]));
        };

        const refreshCandidates = () => {
            const previous = technician.value || null;
            const loc = service.getLocation(request.locationId);
            ranked = Matching.rank(service, loc, job(), request.id);
            clear(technician);
            for (const c of ranked) technician.append(el("option", { value: c.technicianId }, Matching.label(c)));
            const want = userPicked ? previous : request.proposedTechnicianId;
            if (want && ranked.some((c) => c.technicianId === want)) technician.value = want;
            else if (ranked.length) technician.value = ranked[0].technicianId;
            updateNote();
        };

        const updateNote = () => {
            const c = ranked.find((x) => x.technicianId === technician.value);
            candNote.className = "cand-note " + (c && c.eligible ? "good" : "bad");
            if (!c) {
                candNote.textContent = "";
            } else if (!c.eligible) {
                candNote.textContent = "Not eligible: " + c.violations.join("; ");
            } else {
                candNote.textContent = "Eligible for this job." + (c.partsFrom.length
                    ? " Parts from: " + c.partsFrom.map((p) => p.qty + " x " + p.sku + " (" + (p.from === c.technicianId ? "van" : p.from) + ")").join(", ")
                    : "");
            }
        };

        for (const s of [impact, urgency]) s.addEventListener("change", () => { refreshReadout(); refreshCandidates(); });
        specialty.addEventListener("change", refreshCandidates);
        for (const cb of [...tools.boxes, ...skills.boxes]) {
            cb.addEventListener("change", () => {
                cb.parentElement.classList.toggle("on", cb.checked);
                refreshCandidates();
            });
        }
        technician.addEventListener("change", () => {
            userPicked = true;
            updateNote();
        });
        refreshReadout();
        renderParts();
        refreshCandidates();

        const row = (label, forId, field) => [el("label", { for: forId }, label), field];
        const content = el("div", { class: "form-grid dispatch-form" },
            row("Impact and urgency", "dlgImpact", el("div", null,
                el("div", { class: "level-row" },
                    el("label", null, "Impact (how much is affected)", impact),
                    el("label", null, "Urgency (how fast it hurts)", urgency)),
                help)),
            row("Priority (ITSM matrix)", "dlgImpact", readout),
            row("Required specialty", "dlgSpecialty", specialty),
            row("Required tools", "dlgTools", tools.list),
            row("Required certifications (usually none)", "dlgSkills", skills.list),
            row("Parts the job will use", "dlgParts", partsEditor),
            row("Technician (nearest eligible first)", "dlgTechnician", el("div", null, technician, candNote)),
            row("Note", "dlgNote", DA.voice.attach(note, { label: "a dispatch note", mode: "append", dictation: true })));

        return dialog({
            title: "Take over " + request.id,
            wide: true,
            content,
            cancelValue: false,
            buttons: [
                { label: "Cancel", value: false },
                {
                    label: "Dispatch", value: true, kind: "primary",
                    onClick: async () => {
                        if (!impact.value || !urgency.value) {
                            alert("Dispatch", "Choose the impact and the urgency first.", "warning");
                            return false;
                        }
                        if (!technician.value) {
                            alert("Dispatch", "Choose a technician.", "warning");
                            return false;
                        }
                        try {
                            await service.repDispatch(request.id, {
                                impact: impact.value, urgency: urgency.value, specialty: specialty.value || null,
                                tools: tools.selected(), skills: skills.selected(), parts,
                                technicianId: technician.value, note: note.value
                            });
                            return true;
                        } catch (ex) {
                            if (!(ex instanceof DA.DispatchError || ex instanceof DA.ApiError)) throw ex;
                            alert("Cannot dispatch", ex.message, "warning");
                            return false;
                        }
                    }
                }
            ]
        });
    };
})();
