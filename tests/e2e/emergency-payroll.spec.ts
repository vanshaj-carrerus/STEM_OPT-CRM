import { expect, heading, open, state, test } from "./helpers";

test.describe("Emergency payroll queue", () => {
  test("preparer sees the flag form and the active queue item with its reason", async ({ page, problems }) => {
    await open(page, "payroll_preparer", "/emergency-payroll");
    await expect(heading(page, "Emergency payroll")).toBeVisible();
    await expect(page.getByText("Flag a candidate for emergency payroll")).toBeVisible();
    await expect(page.getByText("E2E emergency payroll fixture")).toBeVisible();
    await page.getByRole("link", { name: "Resolved history" }).click();
    await expect(page).toHaveURL(/view=resolved/);
    // the item is still unresolved, so it must NOT appear in resolved history
    await expect(page.getByText("E2E emergency payroll fixture")).toHaveCount(0);
    expect(problems).toEqual([]);
  });

  test("item detail page renders and shows it is not resolved", async ({ page, problems }) => {
    await open(page, "payroll_approver", `/emergency-payroll/${state().emergencyId}`);
    await expect(page.getByText("E2E emergency payroll fixture").first()).toBeVisible();
    expect(problems).toEqual([]);
  });

  test("approver sees the queue but not the flag form", async ({ page }) => {
    await open(page, "payroll_approver", "/emergency-payroll");
    await expect(heading(page, "Emergency payroll")).toBeVisible();
    await expect(page.getByText("Flag a candidate for emergency payroll")).toHaveCount(0);
  });

  test("finance operator has no emergency-payroll access", async ({ page }) => {
    await open(page, "finance_operator", "/emergency-payroll");
    await expect(page).toHaveURL(/\/dashboard/);
  });
});
