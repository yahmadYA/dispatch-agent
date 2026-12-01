# Field Service Dispatch (with sign-in and shared data)

A field-service dispatch app with a Claude-powered triage agent.

- **Sign in with Google** (Microsoft is built in too; see "Adding Microsoft sign-in later"). Nobody types a password into this site.
- **One shared dispatch queue.** Every user's requests go into the same queue, and the data lives in a database, so you see the same thing from any computer.
- **Two kinds of account.** A *customer* gets the Customer view only. A *support rep* gets both views. An *admin* is a rep who can also manage who is a rep.

```
 Browser (GitHub Pages)  ──sign in──►  Supabase Auth ──► Google / Microsoft
        │  token (who you are)
        ▼
 Cloudflare Worker  ── checks the token, checks your role, applies ALL the rules,
        │              runs the Claude agent
        ▼
 Supabase Postgres  (the shared queue, technicians, stock, user roles)
```

The browser never talks to the database and never holds an Anthropic key. Every rule (who may do what, technician eligibility,
P1 approval, inventory) is enforced in the Worker, so editing the page in the browser tools cannot bypass it.

## What each role can do

| | Customer | Support rep | Admin |
|---|:--:|:--:|:--:|
| Submit requests, see **their own** requests | ✓ | ✓ | ✓ |
| See everyone's requests, approve/reject, dispatch, change status | | ✓ | ✓ |
| Technicians and inventory tabs, download audit.log | | ✓ | ✓ |
| Users and roles, Reset demo data | | | ✓ |

Everyone who signs in starts as a **customer**. The first admin is named in the Worker's `BOOTSTRAP_ADMIN_EMAILS` setting;
after that, admins promote people in **Admin ▸ Users and roles**.

## Setup (about 45 minutes, once)

You need free accounts at Supabase, Google Cloud, Microsoft Azure (any Microsoft account works), Cloudflare and the Anthropic Console.
Keep a scratch note open: you will copy a few values between the sites.

### 1. Supabase: database and sign-in

1. supabase.com ▸ **New project**. Pick a region near you and save the database password somewhere safe.
2. **SQL Editor ▸ New query**, paste all of `supabase/schema.sql`, **Run**. This creates the two tables and locks them so browsers cannot read them.
3. **Project Settings ▸ API Keys**. Copy: the **Project URL** (`https://xxxx.supabase.co`), the **publishable** key (`sb_publishable_...`), and the **secret** key (`sb_secret_...`).
   If your project only shows the older "anon" and "service_role" keys, use those instead: `anon` is the publishable key, `service_role` is the secret key.
   The secret key goes only into the Worker, never into this site or GitHub.
4. **Authentication ▸ URL Configuration**:
   - **Site URL**: your site, e.g. `https://YOUR-NAME.github.io/YOUR-REPO/`
   - **Redirect URLs**: add the same address, and `http://localhost:8000/` if you test on your own computer.

### 2. Google sign-in

1. console.cloud.google.com ▸ create a project ▸ **APIs & Services ▸ OAuth consent screen** ▸ User type **External**, fill in the app name and your email, save.
   Under **Audience** (or **Publishing status**), move the app to **In production** so people outside your test list can sign in. Only the basic scopes (email, profile) are used.
2. **Credentials ▸ Create credentials ▸ OAuth client ID ▸ Web application**.
   **Authorized redirect URI**: `https://YOUR-PROJECT-REF.supabase.co/auth/v1/callback` (the Project URL from step 1, plus `/auth/v1/callback`).
3. Copy the **Client ID** and **Client secret**.
4. Supabase ▸ **Authentication ▸ Sign In / Providers ▸ Google** ▸ enable, paste both, save.

### 3. Microsoft sign-in (optional, skip for Google only)

The site shows only the Google button by default (`SIGN_IN_PROVIDERS` in `js/config.js`). To add Microsoft, do this section, then set `SIGN_IN_PROVIDERS: ["google", "azure"]`.
It needs an Azure directory, which a personal Microsoft account does not have by itself (a free Azure account creates one) and which school accounts often block.

1. portal.azure.com ▸ **Microsoft Entra ID ▸ App registrations ▸ New registration**.
   **Supported account types**: *Accounts in any organizational directory and personal Microsoft accounts*.
   **Redirect URI**: platform **Web**, value `https://YOUR-PROJECT-REF.supabase.co/auth/v1/callback`.
2. On the app's **Overview** copy the **Application (client) ID**.
3. **Certificates & secrets ▸ New client secret** ▸ copy the secret **Value** right away (it is shown once).
4. Supabase ▸ **Authentication ▸ Sign In / Providers ▸ Azure** ▸ enable, paste the client ID and the secret.
   Leave **Azure Tenant URL** empty to allow any Microsoft account, or set it to your organization's tenant URL to allow only that organization.

### 4. Cloudflare Worker: the server

1. dash.cloudflare.com ▸ **Workers & Pages ▸ Create ▸ Hello World ▸ Deploy**, then **Edit code**.
2. Delete the sample code and paste the whole of **`worker/worker.js`** from this folder. **Deploy**.
3. **Settings ▸ Variables and Secrets ▸ Add**:

| Name | Type | Value |
|---|---|---|
| `SUPABASE_URL` | Text | the Project URL |
| `SUPABASE_PUBLISHABLE_KEY` | Text | the publishable key |
| `SUPABASE_SECRET_KEY` | **Secret** | the secret key |
| `ANTHROPIC_API_KEY` | **Secret** | your key from console.anthropic.com (without it, every new request goes to the audit queue) |
| `ALLOWED_ORIGINS` | Text | your site's origin, **no path**: `https://YOUR-NAME.github.io` (add `,http://localhost:8000` for local tests) |
| `BOOTSTRAP_ADMIN_EMAILS` | Text | your email, e.g. `you@gmail.com` (comma-separate for more) |
| `MAX_SUBMITS_PER_HOUR` | Text, optional | per customer, default `10` |
| `MAX_AGENT_RUNS_PER_HOUR` | Text, optional | all users together, default `60` |
| `MODEL` | Text, optional | default `claude-sonnet-5-5` |

4. Open the Worker's address (`https://NAME.YOUR-SUBDOMAIN.workers.dev`) in a browser. You should see JSON where every `configured` value is `true`.
5. In the Anthropic Console, set a **monthly spend limit**. The per-hour limits above also cap what a stranger can cost you.

### 5. The website

1. Open `js/config.js` and fill in `SUPABASE_URL` (just `https://xxxx.supabase.co`, no path), `SUPABASE_PUBLISHABLE_KEY` and `API_URL` (the Worker's address). None of these three is secret.
2. Upload the folder's contents to GitHub (see "Publishing" below). Leave `.nojekyll` in.
3. Open your site, click **Continue with Google**, and sign in with the email you put in `BOOTSTRAP_ADMIN_EMAILS`.
   You become admin. Then **Admin ▸ Users and roles** lists everyone who has signed in.

> **Admin email tip.** The first admin is only granted if the provider says the email is verified. Google does. If you want to be admin
> through Microsoft, sign in once, then run this in the Supabase SQL Editor:
> `update public.profiles set role = 'admin' where email = 'you@example.com';`

## Publishing to GitHub Pages

Upload the **contents** of this folder (not the folder itself) to the repository root, including `.nojekyll`.
Repository ▸ **Settings ▸ Pages** ▸ deploy from branch `main`, folder `/ (root)`. The site address is
`https://YOUR-NAME.github.io/YOUR-REPO/`. Use that exact address for Supabase's Site URL and Redirect URLs.

`worker/`, `server/`, `supabase/` and `tests/` are not used by the website; they can stay in the repository for your team.

## Technician email offers (P2 and P3)

When the agent picks a technician for a **P2 or P3** request, the technician is not dispatched yet. The request moves to **Confirming technician** and the technician gets an email with a link to a reply page (`reply.html`). On that page they can:

- **accept** the proposed start time,
- **pick another start time**: only today or tomorrow (the day the email was sent), on the hour from 7 AM to 6 PM **Central time**, or
- **say they cannot take it.**

What happens next:

- **Accepted:** the request becomes In progress with a confirmed start time, parts are reserved, and the customer sees the time.
- **Declined, no answer in time, or no longer eligible:** the agent is asked again and offers the job to the next best technician. Technicians who already said no are never offered it again.
  The wait is **1 hour for a P2** and **4 hours for a P3**. After **3 technicians** the request goes to the audit queue for a rep.
- **P1 is unchanged:** the agent proposes, a rep approves, and **no emails are sent**. A rep who uses *Take over / Dispatch* also dispatches immediately; an open offer is cancelled and the technician is told.
- A pending offer counts toward the technician's 3-job limit, so one technician is not offered four jobs at once.
- Time-outs are noticed when any page is open (each open page asks the server to check when an offer is overdue).

### Sending the emails (Gmail through Apps Script, no email service needed)

1. Go to <https://script.google.com>, create a project, and paste in `mail-relay/Code.gs`. Change `SECRET` to a long random password.
2. **Deploy ▸ New deployment ▸ Web app**, *Execute as: Me*, *Who has access: Anyone*. Approve the prompts and copy the Web app URL (it ends in `/exec`).
3. In Cloudflare ▸ your Worker ▸ Settings ▸ Variables and Secrets, add:

| Name | Type | Value |
|---|---|---|
| `SITE_URL` | Text | your website's address with no trailing slash, e.g. `https://your-name.github.io/your-repo` |
| `TECH_EMAIL` | Text | the one address every technician's email goes to (demo setup) |
| `MAIL_RELAY_URL` | Text | the Web app URL from step 2 |
| `MAIL_RELAY_SECRET` | Secret | the same password you put in `Code.gs` |

Emails are sent from the Gmail account that owns the script. Each email's subject names the technician and request, so with one shared inbox you can tell them apart.

**No relay set up?** Nothing breaks: the emails are recorded as *simulated* and a rep can open any request, expand **Emails to technicians**, and read the message and its reply link. That is enough to demo the whole flow.

## Day-to-day notes

- **Live updates.** Open pages check for changes every 10 seconds (every 3 seconds while the agent is working on a request) and pause when the tab is in the background.
  A customer who submits a request sees it move from New to In progress without refreshing.
- **Two people at once.** Saves are version-checked. If someone else saves first, the server re-applies your change to the newer data and re-checks every rule.
  If the agent was working while a rep took over the same request, the rep wins.
- **Interrupted agent runs.** The agent runs in the background after the reply is sent. If it is cut off, the request is flagged for a rep within a few minutes.
- **Times.** The Activity log's clock times are in UTC (the server's clock).
- **The AI agent is off?** The pill in the header says so. New requests wait in the audit queue for a rep.

## Limits to know about (free plans)

- **Supabase free projects pause after about a week without activity.** The site then shows a load error until you click *Restore* in the Supabase dashboard. Paid plans do not pause.
- **Cloudflare Workers free: 100,000 requests per day.** One open page uses about 8,600 per day while visible. Expect around ten people online at once before this matters.
- **Anyone with a Google or Microsoft account can sign in** and becomes a customer. They can submit only `MAX_SUBMITS_PER_HOUR` requests per hour,
  but there is no email-domain allowlist yet. If this is for one company, tell me and I will add `ALLOWED_EMAIL_DOMAINS`.
- **Privacy.** The database stores each user's name, email address and requests. Deleting a user in Supabase ▸ Authentication removes their profile;
  their past requests stay in the queue (marked with their user ID). The sign-in screen tells users what is collected; adjust that text for your organization.
- **Apple sign-in** is not included (it needs a paid Apple developer account).
- **Data saved by the older single-browser version** (localStorage) is not imported; the shared queue starts with the demo technicians, locations and stock.

## Files

| Path | What it is |
|---|---|
| `index.html`, `css/`, `js/` | The website: screens (`js/ui/`), sign-in (`js/auth.js`), server connection (`js/remote.js`) |
| `js/rules.js`, `js/service.js`, `js/tools.js`, `js/agent.js` | The rules and the agent. **Run on the server**; the website only uses `rules.js` and the read side of `service.js` |
| `server/` | The API (`api.js`), Supabase, Anthropic and mail clients, the Worker entry point, `build.js` |
| `reply.html`, `js/reply.js` | The technician's reply page (opened from the email link, no sign-in) |
| `mail-relay/Code.gs` | The Google Apps Script that sends the emails from your Gmail |
| `worker/worker.js` | **Generated** single file to paste into Cloudflare. Rebuild with `node server/build.js` after changing `js/` or `server/` |
| `supabase/schema.sql` | Database tables and locks |
| `tests/` | `node tests/run.js` runs every test (about 155) with no network and no keys |
| `data-tools/` | Generator for the demo technicians, locations and stock |

## Changing things

- Edit the rules or the agent prompt in `js/`, then `node server/build.js`, then paste the new `worker/worker.js` into Cloudflare ▸ Edit code ▸ Deploy.
- Run `node tests/run.js` first. It needs Node 18 or newer.
