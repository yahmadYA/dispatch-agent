/* Support rep view, Technicians tab: the roster with specialties, certifications, tools, workload and van stock. */
(function () {
    "use strict";
    const DA = (window.DA = window.DA || {});
    const { el, clear, download, statusBadge, priorityBadge } = DA.ui;
    const { Vocabulary, ConstraintChecker } = DA;

    /** "available" | "busy" | "full" | "p1" */
    function availability(load) {
        if (load.activeP1 > 0) return "p1";
        if (load.active === 0) return "available";
        return load.active >= ConstraintChecker.MAX_ACTIVE_JOBS ? "full" : "busy";
    }

    const AVAILABILITY_LABEL = { available: "Available", busy: "Has capacity", full: "Full", p1: "On a P1" };
    const AVAILABILITY_CLASS = { available: "sla-ok", busy: "s-IN_PROGRESS", full: "sla-at_risk", p1: "p1" };

    class TechniciansPanel {
        constructor(root, service) {
            this.root = root;
            this.service = service;
            this.selectedId = null;
            this.sort = { key: "id", dir: 1 };

            this.search = root.querySelector("#techSearch");
            DA.voice.attach(this.search, { label: "a name, city or tool to search for" });
            this.specialty = root.querySelector("#techSpecialty");
            this.region = root.querySelector("#techRegion");
            this.avail = root.querySelector("#techAvailability");
            this.summary = root.querySelector("#techSummary");
            this.thead = root.querySelector("#techTable thead");
            this.tbody = root.querySelector("#techTable tbody");
            this.empty = root.querySelector("#techEmpty");
            this.details = root.querySelector("#techDetails");

            for (const s of Vocabulary.SPECIALTIES) this.specialty.append(el("option", { value: s }, s));
            const regions = [...new Set(service.technicians().map((t) => t.region))].sort();
            for (const r of regions) this.region.append(el("option", { value: r }, r));

            this.columns = [
                { key: "id", label: "ID", value: (x) => parseInt(x.t.id.replace(/\D/g, ""), 10), cell: (x) => x.t.id, cls: "mono" },
                { key: "name", label: "Name", value: (x) => x.t.name.toLowerCase(), cell: (x) => x.t.name },
                { key: "home", label: "Home base", value: (x) => x.t.homeState + x.t.homeCity, cell: (x) => x.t.homeCity + ", " + x.t.homeState },
                { key: "region", label: "Region", value: (x) => x.t.region, cell: (x) => x.t.region },
                {
                    key: "spec", label: "Specialties", value: (x) => x.t.specialties.join(),
                    cell: (x) => el("div", { class: "chips" }, x.t.specialties.map((s) => el("span", { class: "chip spec" }, s))), cls: "wrap"
                },
                { key: "skills", label: "Certs", value: (x) => x.t.skills.length, cell: (x) => String(x.t.skills.length), cls: "num", title: (x) => x.t.skills.join(", ") },
                { key: "tools", label: "Tools", value: (x) => x.t.tools.length, cell: (x) => String(x.t.tools.length), cls: "num", title: (x) => x.t.tools.join(", ") },
                { key: "jobs", label: "Active", value: (x) => x.load.active, cell: (x) => x.load.active + " / " + ConstraintChecker.MAX_ACTIVE_JOBS, cls: "num" },
                {
                    key: "avail", label: "Availability", value: (x) => ["available", "busy", "full", "p1"].indexOf(x.av),
                    cell: (x) => el("span", { class: "badge " + AVAILABILITY_CLASS[x.av] }, AVAILABILITY_LABEL[x.av])
                }
            ];
            this.buildHeader();

            for (const c of [this.search, this.specialty, this.region, this.avail]) {
                c.addEventListener(c === this.search ? "input" : "change", () => this.refresh());
            }
            root.querySelector("#techCsvBtn").addEventListener("click", () => this.downloadCsv());
            service.addChangeListener(() => { if (!root.hidden) this.refresh(); });
        }

        buildHeader() {
            clear(this.thead);
            const tr = el("tr");
            for (const c of this.columns) {
                const active = this.sort.key === c.key;
                const th = el("th", { class: "sortable" + (c.cls === "num" ? " num" : ""), scope: "col", "aria-sort": active ? (this.sort.dir > 0 ? "ascending" : "descending") : null },
                    c.label, " ", el("span", { class: "arrow" }, active ? (this.sort.dir > 0 ? "▲" : "▼") : ""));
                th.addEventListener("click", () => {
                    this.sort = this.sort.key === c.key ? { key: c.key, dir: -this.sort.dir } : { key: c.key, dir: 1 };
                    this.buildHeader();
                    this.refresh();
                });
                tr.append(th);
            }
            this.thead.append(tr);
        }

        rows() {
            return this.service.technicians().map((t) => {
                const load = this.service.technicianLoad(t.id, null);
                return { t, load, av: availability(load) };
            });
        }

        matches(x) {
            const q = this.search.value.trim().toLowerCase();
            if (q) {
                const hay = [x.t.id, x.t.name, x.t.homeCity, x.t.homeState, x.t.homeZip, x.t.region,
                    ...x.t.specialties, ...x.t.skills, ...x.t.tools].join(" ").toLowerCase();
                if (!hay.includes(q)) return false;
            }
            if (this.specialty.value && !x.t.specialties.includes(this.specialty.value)) return false;
            if (this.region.value && x.t.region !== this.region.value) return false;
            return !this.avail.value || x.av === this.avail.value;
        }

        refresh() {
            const all = this.rows();
            const col = this.columns.find((c) => c.key === this.sort.key);
            const dir = this.sort.dir;
            const rows = all.filter((x) => this.matches(x))
                .map((x, i) => ({ x, i, v: col.value(x) }))
                .sort((a, b) => (a.v < b.v ? -dir : a.v > b.v ? dir : a.i - b.i))
                .map((y) => y.x);

            clear(this.tbody);
            for (const x of rows) {
                const tr = el("tr", { "data-id": x.t.id, class: x.t.id === this.selectedId ? "selected" : null });
                for (const c of this.columns) {
                    tr.append(el("td", { class: c.cls || null, title: c.title ? c.title(x) : null }, c.cell(x)));
                }
                tr.addEventListener("click", () => this.select(x.t.id));
                this.tbody.append(tr);
            }
            this.empty.hidden = rows.length > 0;

            const count = (av) => all.filter((x) => x.av === av).length;
            clear(this.summary);
            this.summary.append(el("b", null, String(rows.length)), " shown of ", el("b", null, String(all.length)), " technicians: ",
                el("b", null, String(count("available"))), " available, ", el("b", null, String(count("p1"))), " on a P1, ",
                el("b", null, String(count("full"))), " full");
            this.renderDetails();
        }

        select(id) {
            this.selectedId = id;
            for (const tr of this.tbody.querySelectorAll("tr[data-id]")) tr.classList.toggle("selected", tr.dataset.id === id);
            this.renderDetails();
        }

        renderDetails() {
            const d = this.details;
            clear(d);
            const t = this.selectedId ? this.service.getTechnician(this.selectedId) : null;
            if (!t) {
                d.append(el("div", { class: "placeholder muted" }, "Select a technician to see their kit, van stock and current jobs."));
                return;
            }
            const load = this.service.technicianLoad(t.id, null);
            const av = availability(load);
            const wh = this.service.getWarehouse(t.warehouseId);
            d.append(el("div", { class: "detail-head" },
                el("span", { class: "rid" }, t.id), el("b", null, t.name),
                el("span", { class: "badge " + AVAILABILITY_CLASS[av] }, AVAILABILITY_LABEL[av])));
            d.append(el("dl", { class: "kv" },
                el("dt", null, "Home base"), el("dd", null, DA.technicianHome(t) + " (" + t.region + ")"),
                el("dt", null, "Warehouse"), el("dd", null, wh ? wh.id + " " + wh.name + ", " + wh.city + ", " + wh.state : t.warehouseId),
                el("dt", null, "Specialties"), el("dd", null, el("div", { class: "chips" }, t.specialties.map((s) => el("span", { class: "chip spec" }, s)))),
                el("dt", null, "Certifications"), el("dd", null, el("div", { class: "chips" }, t.skills.map((s) => el("span", { class: "chip skill" }, s)))),
                el("dt", null, "Tools"), el("dd", null, el("div", { class: "chips" }, t.tools.map((s) => el("span", { class: "chip" }, s))))));

            const jobs = this.service.jobsFor(t.id);
            d.append(el("div", { class: "section-label" }, "Current jobs (" + load.active + " active of " + ConstraintChecker.MAX_ACTIVE_JOBS + ")"));
            if (jobs.length === 0) d.append(el("div", { class: "muted" }, "None."));
            else {
                d.append(el("table", { class: "mini-table" }, el("tbody", null, jobs.map((r) => el("tr", null,
                    el("td", { class: "mono" }, r.id), el("td", null, priorityBadge(r.priority)), el("td", null, statusBadge(r.status)),
                    el("td", { class: "mono" }, r.locationId))))));
            }

            const stock = this.service.stockAt(t.id);
            const items = Object.entries(stock).filter(([, q]) => q > 0).sort();
            d.append(el("div", { class: "section-label" }, "Van stock"));
            if (items.length === 0) d.append(el("div", { class: "muted" }, "Empty."));
            else {
                d.append(el("table", { class: "mini-table" },
                    el("thead", null, el("tr", null, el("th", null, "SKU"), el("th", null, "Part"), el("th", { class: "num" }, "Qty"))),
                    el("tbody", null, items.map(([sku, q]) => {
                        const p = Vocabulary.part(sku);
                        return el("tr", null, el("td", { class: "mono" }, sku), el("td", null, p ? p.name : ""), el("td", { class: "num" }, String(q)));
                    }))));
            }
        }

        downloadCsv() {
            const q = (v) => '"' + String(v).replace(/"/g, '""') + '"';
            const lines = [["ID", "Name", "Home city", "State", "ZIP", "Region", "Latitude", "Longitude", "Warehouse",
                "Specialties", "Certifications", "Tools", "Active jobs"].map(q).join(",")];
            for (const x of this.rows()) {
                const t = x.t;
                lines.push([t.id, t.name, t.homeCity, t.homeState, t.homeZip, t.region, t.latitude, t.longitude, t.warehouseId,
                    t.specialties.join("; "), t.skills.join("; "), t.tools.join("; "), x.load.active].map(q).join(","));
            }
            download("technicians.csv", lines.join("\n") + "\n");
        }
    }

    DA.TechniciansPanel = TechniciansPanel;
})();
