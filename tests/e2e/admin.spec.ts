import { expect, heading, open, state, test } from "./helpers";

test.describe("Admin: users, invites and roles", () => {
  test("a Super Admin can invite a user, see them as Invited, resend, and revoke the invite", async ({ page, problems }) => {
    await open(page, "super_admin", "/admin/users");
    await expect(heading(page, "Users & roles")).toBeVisible();

    await page.getByRole("button", { name: /Invite user/ }).click();
    await page.getByLabel("Full name").fill("Invited Person");
    await page.getByLabel("Work email").fill("invited.person@e2e.test");
    await page.getByLabel("Role").selectOption("compliance_associate");
    await page.getByRole("button", { name: "Send invite" }).click();
    await expect(page.getByText(/Invitation sent to/)).toBeVisible();
    await page.getByRole("button", { name: "Done" }).click();

    await page.reload();
    const row = page.getByRole("row", { name: /invited\.person@e2e\.test/ });
    await expect(row.getByText("Invited", { exact: true })).toBeVisible();

    await row.getByRole("button", { name: /Manage/ }).click();
    await page.getByRole("button", { name: "Resend invite" }).click();
    await expect(page.getByText(/Invitation sent to/)).toBeVisible();
    await page.keyboard.press("Escape");

    await row.getByRole("button", { name: /Manage/ }).click();
    await page.getByLabel(/Type invited\.person@e2e\.test to confirm/).fill("invited.person@e2e.test");
    await page.getByRole("button", { name: "Delete user" }).click();
    // The dialog lives inside the user's row, so it closes only once the deletion has finished and the list refreshed.
    // (While a modal is open the rows behind it are hidden from the accessibility tree, so check the dialog, not the row.)
    await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 60_000 });
    await page.reload();
    await expect(page.getByRole("row", { name: /invited\.person@e2e\.test/ })).toHaveCount(0);
    expect(problems).toEqual([]);
  });

  test("a Super Admin can add another Super Admin by invite", async ({ page }) => {
    await open(page, "super_admin", "/admin/users");
    await page.getByRole("button", { name: /Invite user/ }).click();
    await page.getByLabel("Full name").fill("Second Admin");
    await page.getByLabel("Work email").fill("second.admin@e2e.test");
    await page.getByLabel("Role").selectOption("super_admin");
    await page.getByRole("button", { name: "Send invite" }).click();
    await expect(page.getByText(/Invitation sent to/)).toBeVisible();
    await page.getByRole("button", { name: "Done" }).click();
    await page.reload();
    await expect(page.getByRole("row", { name: /second\.admin@e2e\.test/ }).getByText("Super Admin")).toBeVisible();
  });

  test("deleting a user who owns candidates requires choosing who takes over their work", async ({ page }) => {
    await open(page, "super_admin", "/admin/users");
    const row = page.getByRole("row", { name: new RegExp(state().users.compliance_manager.email) });
    await row.getByRole("button", { name: /Manage/ }).click();
    await expect(page.getByLabel("Hand over their work to")).toBeVisible();
    // submitting without a target is blocked by the form's required field
    await page.getByLabel(new RegExp(`Type ${state().users.compliance_manager.email} to confirm`)).fill(state().users.compliance_manager.email);
    await page.getByRole("button", { name: "Delete user" }).click();
    await expect(page.getByText(/Hand over|Choose who takes them over/).first()).toBeVisible();
  });

  test("you cannot delete yourself", async ({ page }) => {
    await open(page, "super_admin", "/admin/users");
    const row = page.getByRole("row", { name: new RegExp(state().users.super_admin.email) });
    await row.getByRole("button", { name: /Manage/ }).click();
    await expect(page.getByText(/can.t delete or deactivate your own account/i)).toBeVisible();
    await expect(page.getByRole("button", { name: "Delete user" })).toHaveCount(0);
  });

  test("non-admins cannot open user management", async ({ page }) => {
    await open(page, "compliance_manager", "/admin/users");
    await expect(page).toHaveURL(/\/dashboard/);
  });

  test("the accept-invite page rejects an invalid link without leaking anything", async ({ page, problems }) => {
    await page.goto("/accept-invite?token=this-is-not-a-real-token-1234567890");
    await expect(page.getByText(/isn.t valid/i)).toBeVisible();
    await page.goto("/accept-invite");
    await expect(page.getByText(/isn.t valid/i)).toBeVisible();
    expect(problems).toEqual([]);
  });
});

test.describe("Admin: audit log, settings, access review", () => {
  test("audit log filters by date range", async ({ page, problems }) => {
    await open(page, "auditor", "/admin/audit");
    await expect(heading(page, "Audit log")).toBeVisible();
    await page.getByLabel("From date").fill("2000-01-01");
    await page.getByLabel("To date").fill("2000-01-02");
    await page.getByRole("button", { name: "Filter" }).click();
    await expect(page).toHaveURL(/from=2000-01-01/);
    await expect(page.getByText("No audit events match")).toBeVisible();
    expect(problems).toEqual([]);
  });

  test("settings page renders for a Super Admin and is closed to others", async ({ page }) => {
    await open(page, "super_admin", "/admin/settings");
    await expect(heading(page, "Settings")).toBeVisible();
    await expect(page.getByText("Retention policy").first()).toBeVisible();
    await open(page, "compliance_manager", "/admin/settings");
    await expect(page).toHaveURL(/\/dashboard/);
  });

  test("access review lists accounts, flags them and records a sign-off", async ({ page, problems }) => {
    await open(page, "super_admin", "/admin/access-review");
    await expect(heading(page, "Access review")).toBeVisible();
    await expect(page.getByText(state().users.auditor.email)).toBeVisible();
    await expect(page.getByText("Not started")).toBeVisible();
    await page.getByLabel("Review notes").fill("Reviewed all e2e accounts; roles are appropriate.");
    await page.getByRole("button", { name: "Sign off access review" }).click();
    await expect(page.getByText("Access review recorded.")).toBeVisible();
    await page.reload();
    await expect(page.getByText("Up to date")).toBeVisible();
    expect(problems).toEqual([]);
  });
});

test.describe("Admin: retention, legal holds, integration health", () => {
  test("retention page shows the policy table and what is never disposed of", async ({ page, problems }) => {
    await open(page, "super_admin", "/admin/retention");
    await expect(heading(page, "Retention & legal holds")).toBeVisible();
    await expect(page.getByText("Never disposed of by this system")).toBeVisible();
    await expect(page.getByText("Nothing is eligible")).toBeVisible();
    expect(problems).toEqual([]);
  });

  test("a legal hold can be placed, shows on the candidate, and can be released", async ({ page, problems }) => {
    const cand = state().candidates[4];
    await open(page, "compliance_manager", "/admin/retention");
    await page.getByLabel("Candidate code").fill(cand.code);
    await page.getByLabel("Reason").first().fill("E2E: preserving records for a counsel request");
    await page.getByRole("button", { name: "Place legal hold" }).click();
    await expect(page.getByText(/Legal hold placed/)).toBeVisible();

    await page.goto(`/candidates/${cand.id}`);
    await expect(page.getByText("Legal hold", { exact: true })).toBeVisible();

    await page.goto("/admin/retention");
    await page.getByLabel("Release reason").fill("E2E: counsel confirmed the hold can end");
    await page.getByRole("button", { name: "Release" }).click();
    // the released hold moves out of the active list into the history, with who/why recorded
    await expect(page.getByText("Released holds (history)")).toBeVisible();
    await expect(page.getByText(/counsel confirmed the hold can end/)).toBeVisible();
    await page.goto(`/candidates/${cand.id}`);
    await expect(page.getByText("Legal hold", { exact: true })).toHaveCount(0);
    expect(problems).toEqual([]);
  });

  test("an auditor can see retention but cannot place holds; a payroll preparer cannot open it", async ({ page }) => {
    await open(page, "auditor", "/admin/retention");
    await expect(heading(page, "Retention & legal holds")).toBeVisible();
    await expect(page.getByText("Place a legal hold")).toHaveCount(0);
    await open(page, "payroll_preparer", "/admin/retention");
    await expect(page).toHaveURL(/\/dashboard/);
  });

  test("integration health shows each provider honestly (manual / disabled) and the database as healthy", async ({ page, problems }) => {
    await open(page, "super_admin", "/admin/integrations");
    await expect(heading(page, "Integration health")).toBeVisible();
    await expect(page.getByText("Manual entry / CSV import (no direct API)")).toBeVisible();
    await expect(page.getByText("Disabled — manual reference & reconciliation only")).toBeVisible();
    await expect(page.getByText("Connected")).toBeVisible();
    expect(problems).toEqual([]);
  });
});

test.describe("Invite link is reusable until it expires", () => {
  test("the same link sets a password twice; the second visit says a password was already set", async ({ page, problems }) => {
    const url = `/accept-invite?token=${state().inviteToken}`;
    await page.goto(url);
    await expect(page.getByText(/Welcome, Invited/)).toBeVisible();
    await expect(page.getByText(/already set a password/i)).toHaveCount(0); // first visit: no such note
    await page.getByLabel("New password", { exact: true }).fill("First!Passw0rd#1");
    await page.getByLabel("Confirm password").fill("First!Passw0rd#1");
    await page.getByRole("button", { name: "Set password" }).click();
    await expect(page).toHaveURL(/\/login\?invited=1/, { timeout: 60_000 });

    // the very same link, opened again, still works (a closed tab or a typo must not lock the person out)
    await page.goto(url);
    await expect(page.getByText(/already set a password with this link/i)).toBeVisible();
    await page.getByLabel("New password", { exact: true }).fill("Second!Passw0rd#2");
    await page.getByLabel("Confirm password").fill("Second!Passw0rd#2");
    await page.getByRole("button", { name: "Set password" }).click();
    await expect(page).toHaveURL(/\/login\?invited=1/, { timeout: 60_000 });
    expect(problems).toEqual([]);
  });

  test("a weak password is refused and does not use up the link", async ({ page }) => {
    await page.goto(`/accept-invite?token=${state().inviteToken}`);
    await page.getByLabel("New password", { exact: true }).fill("short");
    await page.getByLabel("Confirm password").fill("short");
    await page.getByRole("button", { name: "Set password" }).click();
    await expect(page.getByText(/Password needs/)).toBeVisible();
    await page.goto(`/accept-invite?token=${state().inviteToken}`);
    await expect(page.getByText(/Welcome, Invited/)).toBeVisible(); // still valid
  });
});
