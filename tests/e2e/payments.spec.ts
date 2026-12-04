import { expect, heading, open, state, test } from "./helpers";

test.describe("Ria & wire payments", () => {
  test("finance operator sees the ledger with the seeded transfer and can open New payment", async ({ page, problems }) => {
    await open(page, "finance_operator", "/payments");
    await expect(heading(page, "Ria & wire payments")).toBeVisible();
    await expect(page.getByRole("table").getByText("Ria transfer").first()).toBeVisible();
    await expect(page.getByRole("link", { name: /New payment/ })).toBeVisible();
    await page.getByRole("link", { name: /New payment/ }).click();
    await expect(page).toHaveURL(/\/payments\/new/);
    await expect(page.getByLabel(/amount/i).first()).toBeVisible();
    expect(problems).toEqual([]);
  });

  test("payment detail page renders with its status", async ({ page, problems }) => {
    await open(page, "finance_operator", `/payments/${state().paymentId}`);
    await expect(page.getByText("Draft").first()).toBeVisible();
    expect(problems).toEqual([]);
  });

  test("finance approver can open the pending-approvals view but cannot create payments", async ({ page }) => {
    await open(page, "finance_approver", "/payments");
    // two links share this label (a KPI card and the tab); the tab's accessible name ends with the count in parentheses
    const tab = page.getByRole("link", { name: /Pending my approval\(\d+\)/ });
    await expect(tab).toBeVisible();
    await expect(page.getByRole("link", { name: /New payment/ })).toHaveCount(0);
    await tab.click();
    await expect(page).toHaveURL(/view=approvals/);
  });

  test("a compliance associate has no payments access", async ({ page }) => {
    await open(page, "compliance_associate", "/payments");
    await expect(page).toHaveURL(/\/dashboard/);
  });
});
