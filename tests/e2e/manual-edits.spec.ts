import { expect, heading, open, state, test } from "./helpers";

/** Nobody should be stuck waiting for automation or a re-do: mistakes are fixed by hand, with a reason and visible history. */
test.describe("Manual corrections keep their history", () => {
  test("a paid payment's reference and invoice can be corrected; the timeline shows before → after and why", async ({ page, problems }) => {
    await open(page, "finance_operator", `/payments/${state().paidPaymentId}`);
    await page.getByRole("button", { name: /Correct details/ }).click();
    await page.getByLabel("Provider / bank reference").fill("RIA-E2E-FIXED");
    await page.getByLabel("Invoice ref").fill("INV-E2E-2");
    await page.getByLabel("Why are you changing this?").fill("typo in the transfer ID");
    await page.getByRole("button", { name: "Save correction" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 60_000 });
    await expect(page.getByText(/Details corrected 1×/)).toBeVisible();
    await expect(page.getByText("typo in the transfer ID")).toBeVisible();
    await expect(page.getByText("RIA-E2E-0001")).toBeVisible(); // the old value is kept in the history…
    await expect(page.getByText("RIA-E2E-FIXED").first()).toBeVisible(); // …next to the new one
    expect(problems).toEqual([]);
  });

  test("a draft payment uses Edit, not Correct details; the amount is not offered for correction", async ({ page }) => {
    await open(page, "finance_operator", `/payments/${state().paymentId}`);
    await expect(page.getByRole("button", { name: /Correct details/ })).toHaveCount(0);
    await open(page, "finance_operator", `/payments/${state().paidPaymentId}`);
    await page.getByRole("button", { name: /Correct details/ }).click();
    await expect(page.getByLabel(/^Amount/)).toHaveCount(0);
    await expect(page.getByLabel(/recipient|payee|destination/i)).toHaveCount(0);
  });

  test("a processed payroll batch keeps its period locked but its Gusto payroll ID can be corrected, with history", async ({ page, problems }) => {
    await open(page, "payroll_preparer", `/payroll/${state().processedBatchId}`);
    await page.getByRole("button", { name: /Edit details/ }).click();
    await expect(page.getByLabel("Period start")).toHaveCount(0); // locked once with Gusto
    await page.getByLabel("Gusto payroll ID (provider reference)").fill("GUSTO-E2E-RIGHT");
    await page.getByLabel("Why are you changing this?").fill("mistyped the payroll ID");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 60_000 });
    await expect(page.getByText("GUSTO-E2E-RIGHT").first()).toBeVisible();
    await expect(page.getByText("Change history", { exact: false })).toBeVisible();
    await expect(page.getByText("mistyped the payroll ID").first()).toBeVisible();
    expect(problems).toEqual([]);
  });

  test("a draft batch's pay period can be edited", async ({ page }) => {
    await open(page, "payroll_preparer", `/payroll/${state().batchId}`);
    await page.getByRole("button", { name: /Edit details/ }).click();
    await expect(page.getByLabel("Period start")).toBeVisible();
    await page.getByLabel("Pay date").fill("2026-11-25");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 60_000 });
    await expect(page.getByText(/Pay date .*25/).first()).toBeVisible();
  });

  test("a manual task can be edited and rescheduled earlier or later; the history is on the task", async ({ page, problems }) => {
    await open(page, "compliance_manager", `/candidates/${state().candidates[0].id}?tab=tasks`);
    const row = () => page.getByRole("listitem").filter({ hasText: /E2E follow-up call|E2E follow-up call, renamed/ }).first();
    await row().getByRole("button", { name: "Edit" }).click();
    await page.getByLabel("Title").fill("E2E follow-up call, renamed");
    await page.getByLabel(/Why are you changing it/).fill("scope changed");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 60_000 });
    await expect(page.getByText("E2E follow-up call, renamed").first()).toBeVisible();

    await row().getByRole("button", { name: "Reschedule" }).click();
    await page.getByLabel("New due date").fill("2026-12-02"); // EARLIER than the original 2026-12-30
    await page.getByLabel("Reason").fill("employer needs it sooner");
    await page.getByRole("button", { name: "Reschedule", exact: true }).last().click();
    await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 60_000 });
    await page.locator("summary", { hasText: "History (2)" }).click(); // the history is collapsed by default
    await expect(page.getByText(/Moved earlier .* employer needs it sooner/)).toBeVisible();
    await expect(page.getByText(/Edited title — scope changed/)).toBeVisible();
    expect(problems).toEqual([]);
  });

  test("a document's expiry date can be corrected without re-uploading; the new date shows", async ({ page, problems }) => {
    await open(page, "compliance_manager", `/candidates/${state().candidates[0].id}?tab=documents`);
    await page.getByRole("button", { name: /Edit details/ }).first().click();
    const dlg = page.getByRole("dialog");
    await dlg.getByLabel("Expiry date", { exact: true }).fill("2031-06-30");
    await dlg.getByLabel("Why are you changing this?").fill("read the wrong line");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 60_000 });
    await expect(page.getByText(/Jun(e)? 30, 2031|2031-06-30|30 Jun 2031/).first()).toBeVisible();
    expect(problems).toEqual([]);
  });

  test("an auditor gets none of the edit buttons", async ({ page }) => {
    await open(page, "auditor", `/candidates/${state().candidates[0].id}?tab=documents`);
    await expect(page.getByRole("button", { name: /Edit details/ })).toHaveCount(0);
    await open(page, "auditor", `/payments/${state().paidPaymentId}`);
    await expect(page.getByRole("button", { name: /Correct details/ })).toHaveCount(0);
  });

  test("an admin can run the reminder job by hand when the scheduler has not", async ({ page, problems }) => {
    await open(page, "super_admin", "/admin/integrations");
    await expect(heading(page, "Integration health")).toBeVisible();
    await page.getByRole("button", { name: /Run reminder job now/ }).click();
    await expect(page.getByText(/^Done\. Scanned \d+ tasks/)).toBeVisible({ timeout: 90_000 });
    expect(problems).toEqual([]);
  });
});
