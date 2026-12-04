# Acceptance-criteria coverage (spec §16, AC-01 … AC-18)

Every criterion has at least one test whose name starts with its ID. Run them with:

| Command | What it runs |
|---|---|
| `npm test` | logic tests (no database) |
| `npm run test:db` | database tests, in throw-away `dbtest_*` databases on the Atlas cluster in `.env.local` |
| `npm run e2e` | Playwright browser tests (scratch database, synthetic data) |

| ID | Criterion | Tests (search the title for the ID) |
|---|---|---|
| AC-01 | Create, search, edit, assign owner; duplicate warning | `tests/db/acceptance.test.ts` · `tests/db/candidates-flow.test.ts` |
| AC-02 | Import previews mapping, invalid rows, duplicates before commit | `tests/db/acceptance.test.ts` · `tests/db/import-commit.test.ts` · `tests/import-logic.test.ts` |
| AC-03 | CPT needs employer-specific dates + verified evidence before start-clearance | `tests/compliance.test.ts` (AC-03) · `tests/immigration-clearance.test.ts` |
| AC-04 | STEM milestones at 6/12/18/24 months from the STEM EAD start | `tests/compliance.test.ts` (AC-04/AC-05) · `tests/immigration-milestones.test.ts` |
| AC-05 | 12-month I-983 evaluation and final evaluation tasks | `tests/compliance.test.ts` (AC-04/AC-05) |
| AC-06 | Change in employer/address/hours/compensation/training plan raises a review task, no legal conclusion | `tests/db/acceptance.test.ts` · `tests/immigration-milestones.test.ts` (AC-06) |
| AC-07 | Monthly review tasks 1–12 with correct due dates and evidence | `tests/compliance.test.ts` (AC-07) · `tests/tasks-lifecycle-tracker.test.ts` |
| AC-08 | Reminder offsets send once; retries do not duplicate | `tests/reminders.test.ts` · `tests/tasks-reminder-plan.test.ts` · `tests/db/tasks-reminders.test.ts` |
| AC-09 | Emergency payroll stays active while processing or failed | `tests/payroll-emergency.test.ts` · `tests/payroll-payments.test.ts` · `tests/db/payroll-flow.test.ts` |
| AC-10 | Emergency payroll leaves the queue only after completion + reconciliation; history searchable | same as AC-09 |
| AC-11 | Payroll preparer cannot approve own batch | `tests/payroll-batch-reconcile.test.ts` · `tests/payroll-payments.test.ts` · `tests/db/payroll-flow.test.ts` |
| AC-12 | Payment requester cannot approve own high-risk payment | `tests/payroll-payments.test.ts` · `tests/db/payments.test.ts` |
| AC-13 | Duplicate webhook/retry cannot create duplicate records | `tests/db/payroll-flow.test.ts` · `tests/db/payments.test.ts` · `tests/payments-workflow-logic.test.ts` · `tests/payroll-webhook.test.ts` · `tests/storage-events.test.ts` |
| AC-14 | Unreconciled or returned transfers stay flagged and visible | `tests/payroll-payments.test.ts` (AC-14) |
| AC-15 | Unauthorized users cannot see restricted fields or download documents | `tests/db/acceptance.test.ts` · `tests/db/documents-vault.test.ts` · `tests/rbac.test.ts` · `tests/e2e/*.spec.ts` (role redirects) |
| AC-16 | Sensitive changes and approvals appear in the audit log | `tests/db/acceptance.test.ts` · `tests/db/audit-append-only.test.ts` · `tests/e2e/reports.spec.ts` (`/api/audit-events`) |
| AC-17 | Existing site theme unchanged on all new screens and breakpoints | `tests/static-theme.test.ts` — **partial, see note** |
| AC-18 | Dashboard counts reconcile with filtered records and exports | `tests/db/acceptance.test.ts` · `tests/tasks-calendar-widgets.test.ts` · `tests/e2e/dashboard-filters.spec.ts` |

## AC-17 — what is and is not proven

The real website theme has not been supplied yet, so "unchanged" cannot be checked against it. What *is* enforced now, and
will keep protecting the theme when it is applied:

* no screen or component hard-codes a colour or a font family — all of them read the tokens in `src/app/globals.css`;
* the tokens exist for light and dark;
* the new admin screens are built from the shared layout components.

Still to do once the theme exists: apply the real tokens, then review each screen visually (desktop, tablet, phone).

## Browser tests (`npm run e2e`)

`tests/e2e/` renders payroll, emergency payroll, payments, documents, calendar, reports and the admin screens as real
roles, and fails on any uncaught page error or HTTP 5xx. Sign-in (password + e-mail code) is covered separately by
`npm run auth:smoke`; the browser tests give each role a live session cookie in the scratch database.
