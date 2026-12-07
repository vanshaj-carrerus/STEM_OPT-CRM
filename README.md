# STEM OPT & CPT Compliance CRM

Internal CRM for managing F-1 **CPT / OPT / STEM OPT** candidates: profiles, immigration milestones, 12-month reviews,
document vault, reminders & escalation, Gusto payroll tracking, emergency payroll queue, Ria / wire payment ledger,
roles, audit log and reports.

> This is an **operational tracker**, not a legal eligibility engine or payroll processor. Immigration deadlines and
> workflows must be confirmed with each student's DSO / qualified immigration counsel. Payroll completion is **never**
> treated as proof of work authorization.

Stack: Next.js 16 (App Router) · React 19 · Tailwind 4 · TypeScript · MongoDB (Mongoose) · Node worker (node-cron).

## Quick start

```bash
npm install
cp .env.example .env.local        # then fill in values (see below)
npm run seed                      # creates the first Super Admin (no fake candidates are ever seeded)
npm run dev                       # http://localhost:3000
npm run worker                    # in a second terminal: daily reminders / escalation job
```

### Required configuration (`.env.local`)

| Variable | Purpose |
|---|---|
| `MONGODB_URI` | MongoDB **replica set** connection string (Atlas recommended; transactions need a replica set) |
| `MONGODB_DB` | Database name (default `stem_opt_crm`) |
| `APP_SECRET` | 32+ random chars. Derives encryption/HMAC keys. **Never change after data exists** (it would make encrypted fields unreadable) — back it up securely |
| `EMAIL_USER`, `EMAIL_PASS` (alias `EMAIL_PASSWORD`) | Gmail address + a Google **app password** (16 letters from https://myaccount.google.com/apppasswords — not the normal password; 2-Step Verification must be on). Sends login codes and reminders. If empty, development prints emails to the server console; production refuses to send. `MAIL_MODE=console` forces console mode in development |
| `DOCS_DIR` | Encrypted document storage folder (swap `StorageAdapter` for S3 in production) |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` | First Super Admin (forced to change password at first sign-in) |
| `GUSTO_WEBHOOK_SECRET`, `RIA_WEBHOOK_SECRET`, `CRON_SECRET` | Optional — only when those integrations/schedulers are enabled |

Generate a secret: `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`

### Email check
`npm run email:check` logs in to Gmail and tells you exactly what is wrong if it cannot (nothing is sent). `npm run email:check -- --send-to=you@example.com` also sends one test message. `npm run email:live-otp` sends one real sign-in code through the actual OTP code path to the sender's own mailbox.

### Sign-in flow
Email + password → 6-digit code emailed to the user (10 min, 5 attempts) → session (kept for 24 h, so users are not asked to sign in again until it expires).
Accounts lock for 15 minutes after 5 failed passwords; all attempts are rate-limited and audit-logged.

## Hosting on Vercel
The app runs on Vercel with these settings (Project → Settings → Environment Variables):

| Variable | Value |
|---|---|
| `MONGODB_URI`, `MONGODB_DB`, `APP_SECRET` | as above. **Atlas → Network Access must allow Vercel** (Vercel has no fixed IP; use the Atlas–Vercel integration or allow `0.0.0.0/0` with a strong DB password) |
| `APP_URL` | your production URL, e.g. `https://crm.yourcompany.com` — **invitation e-mails link to it** |
| `EMAIL_USER`, `EMAIL_PASS` | the Gmail app password (unchanged) |
| `CRON_SECRET` | 16+ random characters. Vercel Cron then calls `GET /api/cron/tick` once a day (`vercel.json`, 11:00 UTC ≈ 6 am US Eastern) with it as a bearer token |
| `STORAGE_DRIVER` | leave empty: on Vercel documents default to **encrypted GridFS in MongoDB** (the disk is not persistent) |

Things to know:
* **Upload limit is 4 MB on Vercel** (serverless request bodies are capped near 4.5 MB). Larger scans need direct-to-storage uploads (S3 / Vercel Blob) — plan this before onboarding real documents.
* The `npm run worker` process is not used on Vercel; Vercel Cron replaces it. Check **Admin → Integration health** to see when the job last ran.
* Run `npm run seed` once against the production database to create the first Super Admin, then invite everyone else from **Admin → Users & roles**.
* Vercel Cron on the Hobby plan runs at most once a day and function time limits are shorter; use Pro for the 300 s job window.

## Administration
* **Users & roles** — Super Admins invite staff by e-mail (single-use link, 7 days), resend, edit profile, change role / team lead / sensitive access, disable, delete (work must be handed to another owner) and restore. A Super Admin can invite other Super Admins; the last active one cannot be removed.
* **Access review** — sign-off every 90 days with a snapshot of all accounts (flags: sensitive grants, dormant, never signed in, expired invites).
* **Retention & holds** — periods per record type (Settings); legal holds freeze a candidate; files are disposed of only by a Super Admin, never automatically, never while held, never payroll/payment/audit records.
* **Integration health** — read-only status of database, e-mail, scheduler, storage and each provider (Gusto/Ria/bank show as Manual/Disabled until approved).
* `GET /api/audit-events` — filterable audit history (JSON/CSV) without raw before/after values.

## Manual entry and corrections (no dependence on automation)
Everything can be entered and fixed by hand; automation (Gusto, Ria, bank, scheduler) only saves typing. Each correction needs a reason, keeps before/after, and shows in the record's history:

| Where | What can be corrected by hand | What stays locked (and how to fix it) |
|---|---|---|
| **Payments** (after Draft) | provider/bank reference, paid date, purpose, invoice ref, pay period — *Correct details* | amount, currency, fee, FX, payee, type → linked partial / return / correction event, or cancel + new linked payment |
| **Payroll batch** | pay period, company ref (while editable); notes, Gusto payroll ID, pay-statement ref, evidence note at **any** stage incl. Processed — *Edit details* | processed amounts/items → linked correction batch |
| **Tasks** | manual: title, details, priority; system: details, priority; **reschedule earlier or later** | system task titles (they come from verified dates); official DSO deadlines |
| **Documents** | issue/expiry date, title, type — without re-uploading | re-classifying a verified document sends it back to review; payroll/tax types are never re-classified |
| **Unemployment periods** | dates and notes (edited dates need re-verification) | — |
| **Reminder job** | Admin → Integration health → *Run reminder job now* (safe to repeat) | — |

Already manual before: candidates, employers, employment, authorization periods, I-983, payroll items/imports/mapping/reconciliation/evidence, emergency-payroll flag/override/resolve, payment workflow commands, monthly reviews, task creation, user and access administration.

## Security model
- **RBAC + record-level scope** (`src/lib/rbac`): roles per the spec — Super Admin, Compliance Manager/Associate (assigned candidates only),
  Payroll Preparer/Approver, Finance Operator/Approver, Auditor. Sensitive fields (SEVIS ID, EAD #, DOB, EIN, E-Verify ID, payroll amounts,
  payment destination) need separate permissions, are stored AES-256-GCM encrypted with a masked display value, and every reveal is audit-logged.
- **Separation of duties** (`src/lib/sod.ts`): preparer ≠ approver (payroll), requester ≠ approver and dual approval for high-risk payments.
- **Audit log** is append-only (model hooks reject updates/deletes) — see Admin → Audit log.
- **Documents** are encrypted at rest, scanned on upload, and downloaded only through short-lived signed, permission-checked, audited links.
- **Webhooks**: HMAC signature + replay window + unique event ids so duplicate callbacks can never create duplicate records.
- Security headers are set in `next.config.ts`; sessions are httpOnly, `SameSite=Lax`, hashed at rest.

## Integrations (controlled manual workflow first)
- **Gusto**: system of record for payroll. The CRM mirrors state through manual entry / CSV import behind a `GustoAdapter`.
  Gusto's App Integrations API is limited to approved partners (employers are directed to its CLI/MCP) — confirm your account's route in Admin → Settings.
- **Ria**: automation stays **disabled** until Ria approves the business use case in writing *and* API access exists (two checkboxes in Admin → Settings).
  Until then payments are tracked with provider references and reconciled manually.
- **Bank wires**: operator initiates in the bank's approved channel; the CRM records the reference, approvals, evidence and reconciliation.

## Project layout
```
src/lib/rbac, auth, audit, crypto, storage   foundation (security)
src/lib/compliance, reminders, payroll, payments, sod.ts   pure rule engines (unit-tested)
src/lib/candidates, documents, tasks, immigration, import   services
src/app/(auth)   login / OTP / password reset
src/app/(app)    dashboard, candidates, calendar, documents, payroll, emergency-payroll, payments, reports, admin
src/modules/*/candidate-tab.tsx   candidate-detail tabs per module
worker/          background reminder & escalation job
scripts/         seed, dev helpers
tests/           vitest (logic) · tests/db (needs MongoDB: RUN_DB_TESTS=1 npm test)
```
Theme: all colors/radii/typography are CSS variables in `src/app/globals.css` — edit that one file to rebrand.

## Auth & database tooling
`npm run test:db` (DB-backed tests incl. 64 auth + 71 candidate-management tests, scratch database only) · `npm run candidates:smoke` (real-server test of the candidate pages, forms, export and per-role views with synthetic data) · `npm run auth:smoke` (real HTTP end-to-end sign-in / OTP / lockout / reset / session test on a throw-away server + scratch database) · `npm run db:verify` · `npm run db:indexes` · `npm run db:cleanup-scratch`.

## Tests
`npm test` (logic) · `npm run test:db` (database, scratch DBs on Atlas) · `npm run e2e` (Playwright browser tests on a scratch DB) · `npm run auth:smoke` · `npm run candidates:smoke`. See [docs/acceptance-coverage.md](docs/acceptance-coverage.md) for the AC-01…AC-18 map. First time: `npx playwright install chromium`.

## Commands
`npm run dev` · `npm run build` · `npm test` · `RUN_DB_TESTS=1 npm test` · `npm run typecheck` · `npm run worker` · `npm run seed`

## Before production
1. Use MongoDB Atlas (or another replica set) with backups and a **tested restore**; restrict network access.
2. Configure the Gmail sender (`EMAIL_USER`/`EMAIL_PASS`), HTTPS, a secrets manager for `APP_SECRET` and provider secrets; deploy dev/staging/prod separately.
3. Swap local document storage for private object storage with server-side encryption + a real malware scanner (`setScanner`).
4. Import the real roster only after the department supplies and validates its master roster.
5. Have DSO/immigration counsel review the milestone templates and escalation wording; agree retention schedule (Admin → Settings) and incident-response process.
6. Run an access-review and security test pass (RBAC matrix, restricted-field access, webhook replay/duplicates).
