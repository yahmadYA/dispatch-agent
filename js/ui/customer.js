/* Customer view: submit a request and follow its status. Ported from CustomerPanel.java. */
(function () {
    "use strict";
    const DA = (window.DA = window.DA || {});
    const { el, clear, alert, statusBadge } = DA.ui;

    class CustomerPanel {
        constructor(root, service) {
            this.root = root;
            this.service = service;
            this.submitBtn = root.querySelector("#submitBtn");

            this.clientName = root.querySelector("#clientName");
            this.locationId = root.querySelector("#locationId");
            this.description = root.querySelector("#description");
            this.message = root.querySelector("#submitMessage");
            this.tbody = root.querySelector("#customerTable tbody");
            this.empty = root.querySelector("#customerEmpty");

            // All known locations, searchable by ID or city in the Location ID field. Unknown IDs are still
            // accepted, so a typo goes to the audit queue like before.
            const list = root.querySelector("#locationList");
            clear(list);
            for (const l of service.locations()) {
                list.append(el("option", { value: l.id }, l.id + " - " + l.name + " (" + l.city + ", " + l.state + ")"));
            }
            const hint = root.querySelector("#locationHint");
            clear(hint);
            hint.append(service.locations().length + " locations nationwide. Start typing an ID or city, or try ",
                el("code", { tabindex: "0", onClick: () => { this.locationId.value = "STR-0101"; this.locationId.focus(); } }, "STR-0101"),
                ". An unknown ID goes to the audit queue.");

            // Voice to text (microphone buttons appear only in browsers that support it)
            DA.voice.attach(this.clientName, { label: "the client name" });
            DA.voice.attach(this.locationId, {
                label: "the location ID or city",
                transform: (heard) => DA.voice.locationIdFromSpeech(heard, service.locations())
            });
            DA.voice.attach(this.description, {
                label: "the description", mode: "append", dictation: true, continuous: true
            });

            root.querySelector("#requestForm").addEventListener("submit", (e) => {
                e.preventDefault();
                DA.voice.stopAll();
                this.onSubmit();
            });

            service.addChangeListener(() => this.refresh());
            this.refresh();
        }

        async onSubmit() {
            if (this.busy) return;
            this.busy = true;
            this.submitBtn.disabled = true;
            this.message.textContent = "Submitting...";
            let r;
            try {
                r = await this.service.submit(this.clientName.value, this.locationId.value, this.description.value);
            } catch (ex) {
                this.message.textContent = "";
                if (ex instanceof DA.DispatchError) {
                    alert("Please check your request", ex.message, "warning");
                } else if (ex instanceof DA.ApiError) {
                    alert("Could not submit your request", ex.message, "error");
                } else {
                    throw ex;
                }
                return;
            } finally {
                this.busy = false;
                this.submitBtn.disabled = false;
            }
            this.description.value = "";
            this.message.textContent = "Submitted as " + r.id + ". Our system is reviewing it now.";
        }

        refresh() {
            clear(this.tbody);
            const ids = this.service.customerRequests();
            let shown = 0;
            for (const id of [...ids].reverse()) {   // newest first
                const r = this.service.getRequest(id);
                if (!r) continue;
                shown++;
                const t = r.assignedTechnicianId ? this.service.getTechnician(r.assignedTechnicianId) : null;
                this.tbody.append(el("tr", null,
                    el("td", { class: "mono" }, r.id),
                    el("td", { class: "mono" }, r.locationId),
                    el("td", null, statusBadge(r.status)),
                    el("td", null, t ? t.name : el("span", { class: "muted" }, "-")),
                    el("td", { class: "wrap" }, r.customerMessage)));
            }
            this.empty.hidden = shown > 0;
        }
    }

    DA.CustomerPanel = CustomerPanel;
})();
