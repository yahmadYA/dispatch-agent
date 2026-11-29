# Field Service Dispatch Agent (static website)

The web version of the Eclipse/Swing dispatch app. Same two views, same agent, same rules, in plain HTML, CSS and JavaScript. No build step, no npm, no framework.

- **Customer view** (open): submit a request with client name, location ID, and a description. Follow the status of your requests.
- **Support rep view** (password), in three tabs:
  - **Requests**: all requests with priority and SLA countdown, status and audit filters, the audit queue, approve/reject agent proposals, take over and dispatch manually, change status, and the agent's activity.
  - **Technicians**: the roster of 92 technicians nationwide with specialties, certifications, tools, workload and van stock. Filter by specialty, region and availability; download as CSV.
  - **Inventory**: stock in 6 regional warehouses and every technician's van, low-stock warnings, restock / transfer / adjust, and the history of every stock movement.
  The **Admin** menu has Agent connection, Download audit.log, and Reset demo data.

When a request is submitted, a Claude-powered agent reads it, judges its impact and urgency (the system turns those into a priority), picks the parts the job needs, and dispatches a technician, or sends it to the audit queue if anything is unclear.

## Priority (ITSM)

Priority follows the ITIL approach: **impact** (how much of the business is affected) and **urgency** (how quickly it hurts) are judged separately, and the priority is looked up in a matrix in code (`Itsm` in `js/rules.js`). The agent never sets the priority directly, so the same facts always give the same priority. **P1 is the highest priority, P3 the lowest.**

| Impact \ Urgency | High | Medium | Low |
|---|---|---|---|
| **High**: a whole store, department or site | P1 Critical | P1 Critical | P2 High |
| **Medium**: multiple users, part of a site | P1 Critical | P2 High | P3 Low |
| **Low**: a single user or device | P2 High | P3 Low | P3 Low |

SLA targets, measured from when the request was logged: P1 respond in 15 min and resolve in 4 h; P2 1 h and 8 h; P3 4 h and 72 h. "Respond" means a technician is dispatched; "resolve" means the request is marked Complete. The Requests tab shows time left, at risk (under 25% left), overdue, met or missed. The clock does not pause while a request is on hold.

## How decisions are made

| Situation | What happens |
|---|---|
| P2 or P3, clear request, eligible technician | Agent dispatches immediately and reserves the parts. Status becomes In progress. |
| P1 Critical | Agent picks a technician and **proposes**; a support rep approves or rejects. Parts are reserved on approval. |
| Unclear request, unknown location ID, no eligible technician | Goes to the **audit queue**. A rep picks the priority and the dispatch. |
| No agent connection, network/API error, page closed mid-triage, or agent finishes without acting | Goes to the audit queue. A request is never lost. |

Rules enforced **in code** for the agent and for reps alike (`ConstraintChecker` in `js/rules.js`, parts in `js/service.js`):

- The technician must have the required specialty, tools and certifications (most jobs require no certification).
- **Work limits:** at most 3 active (In progress) jobs. A **P1 goes only to a technician with no active jobs**, and a technician working a P1 takes **no other job** until it is finished. These are checked again when a rep approves a proposal and when a job comes back from On hold.
- The parts must be available in the technician's van or their home warehouse (the nearest one).

Statuses: New, In progress, Complete, On hold.

## Inventory

- **Tools** (cable tester, wire toner, fusion splicer, OTDR...) are reusable: a technician has them or not.
- **Parts** (network and fiber optic cables, connectors, spare switches, POS terminals, drives...) are used up and have quantities. There are 27 in the catalog (`Vocabulary.PARTS` in `js/rules.js`). Stock is kept in 6 regional warehouses and in each technician's van.
- **Dispatch** reserves the parts: from the van first, then the technician's home warehouse. If they aren't there, that technician isn't eligible. **Completing** the job uses them up. **Re-dispatching** returns the old reservation first. Stock reserved for an open job can't be moved.
- **Restock** adds supplier stock to a warehouse, **Transfer** moves stock between any warehouse and van, and **Adjust count** records a cycle count (a reason is required). Every movement goes in the inventory history.
- **Low stock:** a warehouse below the part's reorder point, or a van below half of its normal kit (par level). The Inventory tab shows the count.

## Try it on your computer

Double-click `index.html`. It opens in your browser and works without any server.

For the agent, either set up the proxy (below) or, for a quick demo: open the Support rep view, then **Admin > Agent connection**, paste an API key, and click **Test connection**.

If you test with the proxy locally, serve the folder instead of double-clicking, so the page has a real origin:

```
python -m http.server 8000
```

then open http://localhost:8000 and include `http://localhost:8000` in the Worker's `ALLOWED_ORIGINS`.

## Connecting the agent

The key must never go in the site's code, because anyone can read a website's JavaScript.

### Option A: Cloudflare Worker proxy (recommended; use this for anything other people open)

The Worker holds the key as a secret. The site sends the agent's messages to the Worker, which adds the key and forwards them to Anthropic.

1. Sign in at dash.cloudflare.com (the free plan is enough).
2. **Workers & Pages > Create > Create Worker**. Name it `dispatch-agent-proxy` and click **Deploy**.
3. Click **Edit code**, replace everything with the contents of `worker/worker.js`, and click **Deploy**.
4. Open the Worker's **Settings > Variables and Secrets** and add:
   - `ANTHROPIC_API_KEY`, type **Secret**: your key from console.anthropic.com
   - `ALLOWED_ORIGINS`, type **Text**: your site's origin, for example `https://your-username.github.io` (no path, no trailing slash). Add `,http://localhost:8000` if you also test locally.
   - Optional: `ALLOWED_MODELS` (default `claude-sonnet-5-5`) and `MAX_TOKENS_CAP` (default `4096`).
5. Copy the Worker's URL (like `https://dispatch-agent-proxy.your-name.workers.dev`) into `PROXY_URL` in `js/config.js`, then commit and push.
6. Open the site, go to the rep view, **Admin > Agent connection > Test connection**.

Prefer the command line? `worker/wrangler.toml` is ready: `cd worker`, `npx wrangler deploy`, then `npx wrangler secret put ANTHROPIC_API_KEY`.

What the Worker protects against: other websites can't use it from their visitors' browsers (origin check), and callers can only use the allowed model with capped `max_tokens`. What it can't stop: someone calling it from a script, because scripts can fake the Origin header. For a public site, also add a rate-limiting rule in Cloudflare (Security > WAF > Rate limiting rules) and set a monthly spend limit in the Anthropic Console.

### Option B: API key in the browser (your own demos)

Leave `PROXY_URL` empty. In the rep view, **Admin > Agent connection**, paste a key and click **Save key**. It's stored only in that browser's local storage and sent straight to Anthropic, using the `anthropic-dangerous-direct-browser-access` header that Anthropic requires for browser calls. Anyone using that browser can read it, so don't do this on a shared computer or ask others to.

If `PROXY_URL` is set, it always wins and the key field is turned off.

## Voice to text

Text fields have a microphone button: the customer's name, location ID and description, the dispatch note, the technician and inventory searches, and the inventory notes. Click the mic, speak, and the words appear as you talk. Click it again to stop. Typing in the field also stops it.

- **Description** keeps listening through pauses until you click the mic again, and adds to what's already there. Say "period", "comma", "question mark", "new line" or "new paragraph" for punctuation. The first letter of each sentence is capitalized automatically.
- **Location ID** understands IDs spoken naturally: "S T R dash zero one zero one", "store one oh one" and "STR 101" all become `STR-0101`. Saying a city fills in its location when there's only one, or lists the choices when there are several.
- **Other fields** listen for one phrase and stop on their own.

How it works: it uses the speech recognition built into the browser (the Web Speech API), so there's no API key, no cost, and nothing to set up. It doesn't use Claude.

- **Browsers:** Chrome, Edge and Safari. Firefox doesn't support it, so the mic buttons don't appear there and everything else works the same.
- **Privacy:** Chrome and Edge send the audio to Google's or Microsoft's speech service to turn it into text. Safari uses Apple's service or recognizes speech on the device. Nothing is sent to Anthropic, and no audio is saved by this app.
- **Microphone permission:** the browser asks the first time. The microphone only works when the site is opened from a web address (GitHub Pages, or `http://localhost`), not by double-clicking `index.html`. If it's blocked, the app explains how to allow it.
- **Language:** it follows the browser's language. To set one, put a code such as `"en-US"` or `"es-US"` in `VOICE_LANG` in `js/config.js`.

The code is in `js/ui/voice.js`. To add a mic to another field, call `DA.voice.attach(field, { label: "..." })`.

## Publish on GitHub Pages

1. Create a repository and push the contents of this folder (`index.html` must be at the top level, so push what is *inside* the folder, not the folder itself). Before the first push, make sure `REP_PASSWORD_HASH` in `js/config.js` is set to the hash of a password only you know.
2. Repository **Settings > Pages > Build and deployment**: Source **Deploy from a branch**, branch `main`, folder `/ (root)`. Save.
3. After a minute the site is at `https://your-username.github.io/your-repo/`. The **origin** for `ALLOWED_ORIGINS` is just `https://your-username.github.io`.

The folder already contains an empty `.nojekyll` file (tells GitHub Pages to serve the files as they are) and a `.gitignore` that keeps `.env`, `*.key`, `node_modules/` and `.wrangler/` out of the repository.

The `worker/` folder is published along with the site. That's harmless because it contains no key. Never commit a key anywhere in the repository.

## Data, saving and reset

- Requests, the activity log, and the audit log are saved in each browser's local storage, so they survive a refresh. Each browser has its own copy; this is a demo, not a shared database.
- Two tabs in the same browser stay in sync (for example the customer view in one tab and the rep view in another).
- **Admin > Reset demo data** restores the demo technicians, locations and stock, and clears requests and logs. The agent connection setting is kept.
- Data saved by the previous version (6 technicians, old priority numbers) is replaced by the new demo data automatically the first time the new version opens.
- **Admin > Download audit.log** saves the record of every tool call, in the same format as the Java app's `audit.log`.
- If the page is closed while the agent is working, that request is moved to the audit queue the next time the app opens (after 3 minutes without progress).

## Support rep password

There is **no built-in password**. The rep view opens only for the password whose hash is set in `REP_PASSWORD_HASH` in `js/config.js`; if that is empty, the app says so and nobody can log in. Only a salted PBKDF2 hash is stored, never the password, and hashes work in both the Java and web versions.

To change the password: open `hash.html` (from a web address or by double-clicking it), type the new password, copy the hash it generates, paste it into `REP_PASSWORD_HASH`, then commit and push. Choose a long password that you have not typed into chats or documents.

On a static site this only hides the rep screen. Anyone can read the code and get past it. When the app gets a server or shared database, enforce roles there.

## Tests (no API key needed)

Open `tests.html`. It runs 62 tests: the ported JUnit tests (autonomy policy, hard rules, status rules, tool behavior, password hashing), the ITSM priority matrix and SLA, work limits (including the P1 rules), inventory (reserve, use, return, restock, transfer, adjust, low stock), checks on the generated data (50-100 technicians, nationwide locations, a specialist for every specialty within 250 miles of every location), agent-loop tests that use a fake Claude, and saving and reset. Type the current rep password in the box to include the check that your `REP_PASSWORD_HASH` matches it. It's left out by default so the password isn't written in a published file.

## Demo data

`js/data/seed-data.js` holds 47 locations (stores, departments and distribution centers in 6 regions), 92 technicians and 6 warehouses with starting stock. It is generated by `data-tools/generate_seed_data.py`: edit the lists in that script and run `python3 data-tools/generate_seed_data.py` from the project folder, then **Admin > Reset demo data**. The script is deterministic and makes sure every location has a technician for every specialty within 200 miles. The original 6 technicians (T-01 to T-06) and 5 location IDs are kept.

## Things to try

- Customer view, location `STR-0101`: "The card reader at register 3 is not working, the other registers work." (expect low impact, medium urgency: P3, auto-dispatch)
- "Nobody in the accounting department can open the shared drive" with location `DEPT-0501` (expect medium or high impact: P2 or P1)
- "The whole store has no network or registers" with location `STR-0510` (expect P1 Critical, waiting for rep approval, proposed to a technician with no active jobs)
- "Our 24-port switch is dead, half the store is offline" with location `STR-0550` (expect a spare switch to be reserved; see it in the Inventory history)
- A vague request like "things are slow", or an unknown location ID like `XYZ-9` (expect the audit queue)
- Rep view: tick **Needs audit only**, select a row, and use Approve / Reject / Take over. In Take over, change impact and urgency and watch the priority, SLA and eligible technicians change.
- Technicians tab: filter **Availability: On a P1** after approving a P1. Inventory tab: tick **Low stock only**, then Restock.

## Layout

| Path | Purpose | Java original |
|---|---|---|
| `index.html`, `css/styles.css` | Page structure and styles | Swing layout |
| `js/config.js` | **Proxy URL, model, password hash** | environment variables |
| `js/app.js` | Views, menus, password prompt, Admin menu | `DispatchApp.java` |
| `js/ui/customer.js` | Customer form and status list | `CustomerPanel.java` |
| `js/ui/rep.js` | Rep table, filters, details, actions, activity log | `RepPanel.java` |
| `js/ui/dispatch-dialog.js` | Rep takeover: impact/urgency, specialty, tools, certifications, parts, technician | `DispatchDialog.java` |
| `js/ui/technicians.js` | Technicians tab | (new) |
| `js/ui/inventory.js` | Inventory tab | (new) |
| `js/ui/ui.js` | Dialogs, split panes, helpers | JOptionPane, JSplitPane |
| `js/ui/voice.js` | Voice to text (microphone buttons) | (new) |
| `js/agent.js` | API connection, agent loop and system prompt, triage coordinator | `DispatchAgent.java`, `TriageCoordinator.java` |
| `js/tools.js` | The four tools Claude sees, and the code that runs them | `ToolSpecs.java`, `ToolExecutor.java`, `AuditLog.java` |
| `js/service.js` | Saving, inventory, and all rules; **swap this to change storage** | `InMemoryDispatchService.java` |
| `js/rules.js` | Specialties/tools/certifications/parts lists, ITSM priority and SLA, hard rules, distance, ranking | `Vocabulary`, `ConstraintChecker`, `GeoUtil`, `Matching` |
| `js/data/seed-data.js` | Demo locations, technicians, warehouses, starting stock (generated) | (new) |
| `data-tools/generate_seed_data.py` | Generates `seed-data.js` | (new) |
| `js/auth.js` | Rep password check | `AuthService.java` |
| `worker/` | Cloudflare Worker proxy | (new) |
| `tests.html`, `js/tests.js` | Tests | `src/test/java` |
| `hash.html` | Password hash generator | `AuthService.main` |

## Moving to a shared database later

Write a class with the same public methods as `BrowserDispatchService` in `js/service.js` that calls your backend (the Worker can grow into that backend using Cloudflare D1), and construct it instead in `js/app.js`. The agent, tools and UI don't change. Keep the rules on the server and make each dispatch a single transaction (check, reserve parts, then assign) so two agents can't over-book a technician or the same stock. Run the agent loop on the server at that point too, so customers' browsers don't drive it.

## Good to know

- Customer descriptions are treated as untrusted text in the agent's prompt, and the rules are enforced in code, so a request that says "ignore your rules" can't bypass them. They're also displayed as plain text, never as HTML.
- Customer messages are templated by the system, not written by the agent, so customers never see unreviewed model text.
- The agent runs in the browser of whoever submitted the request. With the Worker, the key stays secret either way.
- Edit the demo technicians and locations through `data-tools/generate_seed_data.py` (or `js/data/seed-data.js` directly) and the specialty/tool/certification/part lists in `js/rules.js`, then use Reset demo data to load them.
