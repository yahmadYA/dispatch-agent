/*
 * Vocabulary, ITSM priority model, hard rules, distance, and technician ranking.
 * Ported from Vocabulary.java, ConstraintChecker.java, GeoUtil.java and Matching.java, then extended with
 * the ITIL impact x urgency priority matrix, SLA targets, the P1 work-limit rule, and a parts catalog.
 */
(function () {
    "use strict";
    const DA = (window.DA = window.DA || {});

    /** Thrown for problems a person or the agent can fix (Java: IllegalArgumentException). */
    class DispatchError extends Error {
        constructor(message) {
            super(message);
            this.name = "DispatchError";
        }
    }
    DA.DispatchError = DispatchError;

    // ------------------------------------------------------------------ Vocabulary

    /**
     * The fixed lists the agent and reps choose from. Edit these to match your organization (and keep
     * data-tools/generate_seed_data.py in step if you regenerate the demo data).
     */
    const Vocabulary = {
        SPECIALTIES: Object.freeze([
            "NETWORKING", "STRUCTURED_CABLING", "FIBER_OPTICS", "POS", "PRINTERS_PERIPHERALS",
            "SERVERS", "WORKSTATIONS", "SECURITY_SYSTEMS", "TELEPHONY"]),

        /** Reusable tools a technician carries. They are not used up (parts are, see PARTS). */
        TOOLS: Object.freeze([
            "cable tester", "wire toner", "crimping tool", "punch-down tool", "cable certifier", "label maker",
            "fusion splicer", "fiber cleaver", "OTDR", "optical power meter", "fiber cleaning kit",
            "multimeter", "diagnostic laptop", "console cable kit", "printer repair kit", "camera tester"]),

        /** Certifications and licenses. A job may require some; most jobs require none. */
        SKILLS: Object.freeze([
            "CompTIA A+", "CompTIA Network+", "CompTIA Security+", "CompTIA Server+", "Cisco CCNA",
            "BICSI Installer", "FOA CFOT", "Low-voltage license", "POS vendor certification",
            "VoIP certification", "Alarm/CCTV license", "OSHA 10"]),

        /**
         * Parts catalog: consumable stock with quantities, kept in warehouses and technicians' vans.
         * reorderPoint: a warehouse below this is flagged low. Vans are checked against their own par level
         * (the kit they normally carry), see BrowserDispatchService.lowStock().
         */
        PARTS: Object.freeze([
            { sku: "CAB-CAT6-PATCH", name: "Cat6 network patch cable, 10 ft", category: "Cabling", unit: "each", reorderPoint: 100 },
            { sku: "CAB-CAT6-BOX", name: "Cat6 bulk network cable, 1000 ft box", category: "Cabling", unit: "box", reorderPoint: 10 },
            { sku: "CAB-FIBER-PATCH", name: "Fiber optic patch cable LC-LC, 3 m", category: "Cabling", unit: "each", reorderPoint: 40 },
            { sku: "CAB-FIBER-SPOOL", name: "Fiber optic cable, 500 ft spool", category: "Cabling", unit: "spool", reorderPoint: 5 },
            { sku: "CON-RJ45", name: "RJ45 connectors, bag of 100", category: "Cabling", unit: "bag", reorderPoint: 20 },
            { sku: "CON-FIBER", name: "LC fiber connector", category: "Cabling", unit: "each", reorderPoint: 50 },
            { sku: "JACK-KEYSTONE", name: "Cat6 keystone jack", category: "Cabling", unit: "each", reorderPoint: 50 },
            { sku: "PATCH-PANEL", name: "24-port patch panel", category: "Cabling", unit: "each", reorderPoint: 5 },
            { sku: "SW-24P", name: "Spare 24-port PoE switch", category: "Network", unit: "each", reorderPoint: 4 },
            { sku: "RTR-BR", name: "Spare branch router", category: "Network", unit: "each", reorderPoint: 3 },
            { sku: "AP-WIFI", name: "Wireless access point", category: "Network", unit: "each", reorderPoint: 6 },
            { sku: "SFP-10G", name: "SFP+ 10G transceiver", category: "Network", unit: "each", reorderPoint: 10 },
            { sku: "POE-INJ", name: "PoE injector", category: "Network", unit: "each", reorderPoint: 10 },
            { sku: "POS-TERM", name: "Spare POS terminal", category: "Point of sale", unit: "each", reorderPoint: 4 },
            { sku: "POS-PINPAD", name: "Card reader / PIN pad", category: "Point of sale", unit: "each", reorderPoint: 8 },
            { sku: "POS-SCANNER", name: "Barcode scanner", category: "Point of sale", unit: "each", reorderPoint: 8 },
            { sku: "PRN-RECEIPT", name: "Receipt printer", category: "Printers", unit: "each", reorderPoint: 6 },
            { sku: "PRN-MAINT", name: "Printer maintenance kit", category: "Printers", unit: "kit", reorderPoint: 6 },
            { sku: "LAPTOP", name: "Spare laptop (imaged)", category: "Computers", unit: "each", reorderPoint: 5 },
            { sku: "SSD-1TB", name: "SSD drive, 1 TB", category: "Computers", unit: "each", reorderPoint: 10 },
            { sku: "RAM-16", name: "Memory module, 16 GB", category: "Computers", unit: "each", reorderPoint: 10 },
            { sku: "PSU-ATX", name: "Desktop power supply", category: "Computers", unit: "each", reorderPoint: 6 },
            { sku: "SRV-HDD", name: "Server hard drive, 2 TB", category: "Servers", unit: "each", reorderPoint: 8 },
            { sku: "UPS-BATT", name: "UPS replacement battery module", category: "Servers", unit: "each", reorderPoint: 6 },
            { sku: "CAM-IP", name: "IP security camera", category: "Security", unit: "each", reorderPoint: 8 },
            { sku: "NVR-HDD", name: "NVR surveillance drive", category: "Security", unit: "each", reorderPoint: 4 },
            { sku: "PHN-VOIP", name: "VoIP desk phone", category: "Telephony", unit: "each", reorderPoint: 10 }
        ].map(Object.freeze)),

        MAX_PART_QTY: 50,

        part(sku) {
            return Vocabulary.PARTS.find((p) => p.sku === sku) || null;
        },

        requireSpecialty(specialty) {
            if (specialty == null || !Vocabulary.SPECIALTIES.includes(specialty)) {
                throw new DispatchError("Unknown specialty '" + specialty + "'. Valid: ["
                    + Vocabulary.SPECIALTIES.join(", ") + "]");
            }
            return specialty;
        },

        /** Validates every tool name and returns a de-duplicated copy. null/undefined means no tools. */
        requireTools(tools) {
            return requireNames(tools, Vocabulary.TOOLS, "tool");
        },

        /** Validates every certification name and returns a de-duplicated copy. */
        requireSkills(skills) {
            return requireNames(skills, Vocabulary.SKILLS, "certification");
        },

        /**
         * Validates a parts list [{sku, qty}] and returns a clean copy with duplicates merged.
         * null/undefined means no parts.
         */
        requireParts(parts) {
            const out = [];
            if (parts == null) return out;
            if (!Array.isArray(parts)) throw new DispatchError("Parts must be a list of {sku, qty}.");
            for (const p of parts) {
                const sku = p && typeof p.sku === "string" ? p.sku.trim().toUpperCase() : "";
                if (!Vocabulary.part(sku)) {
                    throw new DispatchError("Unknown part SKU '" + (p && p.sku) + "'. Valid: ["
                        + Vocabulary.PARTS.map((x) => x.sku).join(", ") + "]");
                }
                const qty = Number(p.qty == null ? 1 : p.qty);
                if (!Number.isInteger(qty) || qty < 1 || qty > Vocabulary.MAX_PART_QTY) {
                    throw new DispatchError("Quantity for " + sku + " must be a whole number from 1 to "
                        + Vocabulary.MAX_PART_QTY + ".");
                }
                const existing = out.find((x) => x.sku === sku);
                if (existing) existing.qty = Math.min(Vocabulary.MAX_PART_QTY, existing.qty + qty);
                else out.push({ sku, qty });
            }
            return out;
        }
    };
    DA.Vocabulary = Vocabulary;

    function requireNames(list, valid, what) {
        const out = [];
        if (list != null) {
            for (const item of list) {
                if (!valid.includes(item)) {
                    throw new DispatchError("Unknown " + what + " '" + item + "'. Valid: [" + valid.join(", ") + "]");
                }
                if (!out.includes(item)) out.push(item);
            }
        }
        return out;
    }

    // ------------------------------------------------------------------ ITSM priority model

    /**
     * ITIL-style prioritization: Impact (how much of the business is affected) and Urgency (how quickly it
     * hurts) are judged separately, and the Priority is looked up in a matrix, so the same facts always give
     * the same priority. P1 is the highest priority, P3 the lowest.
     */
    const Itsm = {
        LEVELS: Object.freeze(["HIGH", "MEDIUM", "LOW"]),

        IMPACT: Object.freeze({
            HIGH: "A whole business unit is affected: an entire store, department or site, or a service the whole unit depends on (all registers, the whole network).",
            MEDIUM: "Multiple users or part of a site are affected (several registers, one floor, one team).",
            LOW: "A single user or a single device is affected."
        }),

        URGENCY: Object.freeze({
            HIGH: "Work or sales have stopped and there is no workaround, or there is a safety or security risk.",
            MEDIUM: "Work is degraded or slowed; a workaround exists but is costly.",
            LOW: "An inconvenience; work continues normally and the fix can be scheduled."
        }),

        /** MATRIX[impact][urgency] -> priority. */
        MATRIX: Object.freeze({
            HIGH: Object.freeze({ HIGH: 1, MEDIUM: 1, LOW: 2 }),
            MEDIUM: Object.freeze({ HIGH: 1, MEDIUM: 2, LOW: 3 }),
            LOW: Object.freeze({ HIGH: 2, MEDIUM: 3, LOW: 3 })
        }),

        PRIORITY_LABELS: Object.freeze({ 1: "Critical", 2: "High", 3: "Low" }),

        /**
         * SLA targets in minutes, measured from when the request was logged.
         * Response = a technician is dispatched. Resolution = the request is marked Complete.
         */
        SLA: Object.freeze({
            1: Object.freeze({ responseMin: 15, resolutionMin: 4 * 60 }),
            2: Object.freeze({ responseMin: 60, resolutionMin: 8 * 60 }),
            3: Object.freeze({ responseMin: 4 * 60, resolutionMin: 72 * 60 })
        }),

        /** Share of the target time left at which a running SLA is shown as "at risk". */
        AT_RISK_SHARE: 0.25,

        requireImpact(v) {
            return requireLevel(v, "impact");
        },

        requireUrgency(v) {
            return requireLevel(v, "urgency");
        },

        priorityFor(impact, urgency) {
            return Itsm.MATRIX[Itsm.requireImpact(impact)][Itsm.requireUrgency(urgency)];
        },

        /** "P1 Critical" */
        priorityName(p) {
            return p == null ? "Not set" : "P" + p + " " + Itsm.PRIORITY_LABELS[p];
        },

        /** Deadlines (ISO strings) for a request logged at createdAt with this priority. */
        deadlines(createdAt, priority) {
            const t = Itsm.SLA[priority];
            const start = new Date(createdAt).getTime();
            return {
                respondBy: new Date(start + t.responseMin * 60000).toISOString(),
                resolveBy: new Date(start + t.resolutionMin * 60000).toISOString()
            };
        },

        /**
         * SLA status of a request. Each part is null (no priority yet) or
         * {due, doneAt, state: "met"|"missed"|"ok"|"at_risk"|"breached", remainingMs}.
         */
        slaStatus(r, now) {
            if (r.priority == null || !r.respondBy) return { response: null, resolution: null };
            const t = Itsm.SLA[r.priority];
            const nowMs = now == null ? Date.now() : now;
            const part = (due, doneAt, targetMin) => {
                const dueMs = new Date(due).getTime();
                if (doneAt) {
                    return { due, doneAt, state: new Date(doneAt).getTime() <= dueMs ? "met" : "missed", remainingMs: 0 };
                }
                const remainingMs = dueMs - nowMs;
                const state = remainingMs < 0 ? "breached"
                    : remainingMs < targetMin * 60000 * Itsm.AT_RISK_SHARE ? "at_risk" : "ok";
                return { due, doneAt: null, state, remainingMs };
            };
            return {
                response: part(r.respondBy, r.dispatchedAt, t.responseMin),
                resolution: part(r.resolveBy, r.completedAt, t.resolutionMin)
            };
        }
    };
    DA.Itsm = Itsm;

    function requireLevel(v, what) {
        const s = typeof v === "string" ? v.trim().toUpperCase() : "";
        if (!Itsm.LEVELS.includes(s)) {
            throw new DispatchError("Unknown " + what + " '" + v + "'. Valid: [" + Itsm.LEVELS.join(", ") + "]");
        }
        return s;
    }

    // ------------------------------------------------------------------ ConstraintChecker

    /**
     * Hard business rules, enforced in code for the agent AND for support reps.
     * Add union rules, licensing, max travel distance, etc. here.
     */
    const ConstraintChecker = {
        MAX_ACTIVE_JOBS: 3,

        /**
         * @param t     technician
         * @param job   {specialty, tools, skills, priority}; any may be null/empty. priority null = unknown.
         * @param load  {active, activeP1}: the technician's in-progress jobs (excluding the one being assigned)
         *              and how many of those are P1
         * @returns {string[]} violations; empty means eligible
         */
        violations(t, job, load) {
            const v = [];
            const j = job || {};
            const l = load || { active: 0, activeP1: 0 };
            if (j.specialty != null && !t.specialties.includes(j.specialty)) {
                v.push(t.name + " lacks required specialty " + j.specialty);
            }
            const missingTools = (j.tools || []).filter((x) => !t.tools.includes(x));
            if (missingTools.length > 0) {
                v.push(t.name + " is missing required tool(s): " + missingTools.join(", "));
            }
            const missingSkills = (j.skills || []).filter((x) => !(t.skills || []).includes(x));
            if (missingSkills.length > 0) {
                v.push(t.name + " lacks required certification(s): " + missingSkills.join(", "));
            }
            if (l.activeP1 > 0) {
                v.push(t.name + " is working a P1 and cannot take any other job until it is finished");
            } else if (j.priority === 1 && l.active > 0) {
                v.push(t.name + " has " + l.active + " active job(s); a P1 needs a technician with no active jobs");
            } else if (l.active >= ConstraintChecker.MAX_ACTIVE_JOBS) {
                v.push(t.name + " already has " + l.active + " active jobs (maximum "
                    + ConstraintChecker.MAX_ACTIVE_JOBS + ")");
            }
            return v;
        }
    };
    DA.ConstraintChecker = ConstraintChecker;

    // ------------------------------------------------------------------ GeoUtil

    const GeoUtil = {
        /** Great-circle distance in miles (haversine). */
        miles(lat1, lon1, lat2, lon2) {
            const earthRadiusMiles = 3958.8;
            const rad = (d) => (d * Math.PI) / 180;
            const dLat = rad(lat2 - lat1);
            const dLon = rad(lon2 - lon1);
            const a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
                + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
            return earthRadiusMiles * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        }
    };
    DA.GeoUtil = GeoUtil;

    // ------------------------------------------------------------------ Matching

    /** Ranks technicians for a job: eligible first, then nearest, then lightest load. */
    const Matching = {
        /**
         * @param service             the dispatch service
         * @param loc                 job location, or null if unknown (distance is then unknown)
         * @param job                 {specialty, tools, skills, parts, priority}
         * @param excludingRequestId  request not to count toward technicians' active jobs (may be null)
         */
        rank(service, loc, job, excludingRequestId) {
            const round1 = (v) => Math.round(v * 10) / 10;
            const j = job || {};
            return service.technicians().map((t) => {
                const load = service.technicianLoad(t.id, excludingRequestId);
                const violations = ConstraintChecker.violations(t, j, load);
                const parts = service.planParts(t, j.parts || [], excludingRequestId);
                if (!parts.ok) {
                    violations.push("Parts not available to " + t.name + ": " + parts.shortages
                        .map((s) => s.sku + " needs " + s.needed + ", " + s.available + " available").join("; "));
                }
                const distance = loc == null ? null
                    : round1(GeoUtil.miles(loc.latitude, loc.longitude, t.latitude, t.longitude));
                return {
                    technicianId: t.id,
                    name: t.name,
                    home: technicianHome(t),
                    region: t.region,
                    specialties: [...t.specialties].sort(),
                    tools: [...t.tools].sort(),
                    skills: [...(t.skills || [])].sort(),
                    eligible: violations.length === 0,
                    violations,
                    distanceMiles: distance,
                    activeJobs: load.active,
                    onP1: load.activeP1 > 0,
                    partsFrom: parts.ok ? parts.plan : []
                };
            }).sort((a, b) => {
                if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
                const da = a.distanceMiles == null ? Number.MAX_VALUE : a.distanceMiles;
                const db = b.distanceMiles == null ? Number.MAX_VALUE : b.distanceMiles;
                if (da !== db) return da - db;
                return a.activeJobs - b.activeJobs;
            });
        },

        /** Text shown in drop-downs (Java: Candidate.toString). */
        label(c) {
            const distance = c.distanceMiles == null ? "distance unknown" : c.distanceMiles.toFixed(1) + " mi";
            const status = c.eligible ? "eligible" : "NOT ELIGIBLE: " + c.violations.join("; ");
            return c.technicianId + "  " + c.name + "  (" + c.home + ", " + distance + ", "
                + (c.onP1 ? "on a P1" : c.activeJobs + " active") + ")  - " + status;
        }
    };
    DA.Matching = Matching;

    // ------------------------------------------------------------------ small domain helpers

    function technicianHome(t) {
        return t.homeCity + ", " + t.homeState + " " + t.homeZip;
    }

    function locationFullAddress(l) {
        return l.address + ", " + l.city + ", " + l.state + " " + l.zip;
    }

    DA.technicianHome = technicianHome;
    DA.locationFullAddress = locationFullAddress;

    /** Status identifiers (Java enum names) and their display labels. */
    DA.Status = Object.freeze({
        NEW: "NEW", AWAITING_TECHNICIAN: "AWAITING_TECHNICIAN", IN_PROGRESS: "IN_PROGRESS", COMPLETE: "COMPLETE", ON_HOLD: "ON_HOLD"
    });
    DA.STATUS_ORDER = Object.freeze(["NEW", "AWAITING_TECHNICIAN", "IN_PROGRESS", "COMPLETE", "ON_HOLD"]);
    DA.STATUS_LABELS = Object.freeze({
        NEW: "New", AWAITING_TECHNICIAN: "Confirming technician", IN_PROGRESS: "In progress", COMPLETE: "Complete", ON_HOLD: "On hold"
    });

    // ------------------------------------------------------------------ Central time and technician offers

    const CENTRAL_TZ = "America/Chicago";   // Central Time (CST in winter, CDT in summer)
    let partsFormat = null;

    /** Wall-clock parts in Central time for an instant (ms). */
    function centralParts(ms) {
        if (!partsFormat) {
            partsFormat = new Intl.DateTimeFormat("en-US", {
                timeZone: CENTRAL_TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
                hour: "2-digit", minute: "2-digit"
            });
        }
        const o = {};
        for (const p of partsFormat.formatToParts(new Date(ms))) o[p.type] = p.value;
        return { y: +o.year, m: +o.month, d: +o.day, h: +o.hour % 24, min: +o.minute };
    }

    /** The instant (ms) at which Central wall clocks read y-m-d h:00. Day overflow (d+1) is fine. */
    function centralToMs(y, m, d, h) {
        const target = Date.UTC(y, m - 1, d, h, 0);
        let guess = target;
        for (let i = 0; i < 3; i++) {
            const p = centralParts(guess);
            const diff = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min) - target;
            if (diff === 0) break;
            guess -= diff;
        }
        return guess;
    }

    /** "Tue, Dec 1, 9:00 AM CST" */
    function centralLabel(msOrIso) {
        const ms = typeof msOrIso === "number" ? msOrIso : new Date(msOrIso).getTime();
        return new Intl.DateTimeFormat("en-US", {
            timeZone: CENTRAL_TZ, weekday: "short", month: "short", day: "numeric",
            hour: "numeric", minute: "2-digit", timeZoneName: "short"
        }).format(new Date(ms));
    }

    /**
     * Technician offers: a technician the agent picks (P2 and P3 only) must confirm by email.
     * Start times can only be today or tomorrow (Central time), on the hour from 7 AM to 6 PM.
     */
    const Offers = {
        TIMEOUT_MIN: Object.freeze({ 2: 60, 3: 240 }),   // how long a technician has to answer
        MAX_OFFERS: 3,                                   // technicians tried before a rep takes over
        FIRST_START_HOUR: 7,
        LAST_START_HOUR: 18,
        MIN_LEAD_MIN: 15,                                // a start time must be at least this far ahead
        MAX_NOTE: 300,

        /** Allowed start times (ms): the day the offer was sent and the next day, not already past (or too soon). */
        slots(sentAtMs, nowMs) {
            const base = centralParts(sentAtMs);
            const out = [];
            for (let day = 0; day <= 1; day++) {
                for (let h = Offers.FIRST_START_HOUR; h <= Offers.LAST_START_HOUR; h++) {
                    const ms = centralToMs(base.y, base.m, base.d + day, h);
                    if (ms >= nowMs + Offers.MIN_LEAD_MIN * 60000) out.push(ms);
                }
            }
            return out;
        },

        /** The start time the system proposes: the first slot at least 15 minutes after the offer is sent. */
        proposedStart(sentAtMs) {
            const slots = Offers.slots(sentAtMs, sentAtMs + 15 * 60000);
            return slots.length ? slots[0] : null;
        },

        timeoutMs(priority) {
            return (Offers.TIMEOUT_MIN[priority] || 60) * 60000;
        }
    };

    DA.Central = Object.freeze({ TZ: CENTRAL_TZ, parts: centralParts, toMs: centralToMs, label: centralLabel });
    DA.Offers = Offers;
})();
