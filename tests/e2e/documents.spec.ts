import { expect, heading, open, state, test } from "./helpers";

test.describe("Documents", () => {
  test("manager sees the review queue, filter tabs, and the missing-documents list names candidates", async ({ page, problems }) => {
    await open(page, "compliance_manager", "/documents");
    await expect(heading(page, "Documents")).toBeVisible();
    for (const label of ["Awaiting review", "Expiring soon", "Expired", "Rejected", "Missing"]) {
      await expect(page.getByRole("link", { name: new RegExp(`^${label}`) })).toBeVisible();
    }
    await page.getByRole("link", { name: /^Missing/ }).click();
    await expect(page).toHaveURL(/filter=missing/);
    await expect(page.getByText(state().candidates[0].name).first()).toBeVisible();
    expect(problems).toEqual([]);
  });

  test("candidate Documents tab shows the required-document checklist", async ({ page, problems }) => {
    await open(page, "compliance_manager", `/candidates/${state().candidates[0].id}?tab=documents`);
    await expect(page.getByText(/Passport/).first()).toBeVisible();
    expect(problems).toEqual([]);
  });

  test("auditor can view the queue but is told they cannot download files", async ({ page }) => {
    await open(page, "auditor", `/candidates/${state().candidates[0].id}?tab=documents`);
    await expect(page.getByText(/cannot download or preview files/i)).toBeVisible();
  });

  test("payroll preparer has no document access", async ({ page }) => {
    await open(page, "payroll_preparer", "/documents");
    await expect(page).toHaveURL(/\/dashboard/);
  });
});
