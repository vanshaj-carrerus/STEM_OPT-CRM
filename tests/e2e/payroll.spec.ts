import { expect, heading, open, state, test } from "./helpers";

test.describe("Payroll (Gusto) pages", () => {
  test("payroll preparer sees the batch list, Gusto banner, tabs and can open the new-batch form", async ({ page, problems }) => {
    await open(page, "payroll_preparer", "/payroll");
    await expect(heading(page, "Payroll (Gusto)")).toBeVisible();
    await expect(page.getByRole("link", { name: /New batch/ })).toBeVisible();
    await expect(page.getByRole("link", { name: "Gusto sync & logs" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Failures & exceptions" })).toBeVisible();
    await expect(page.getByRole("table").getByText("Draft").first()).toBeVisible(); // the seeded batch
    await page.getByRole("link", { name: "Gusto sync & logs" }).click();
    await expect(page).toHaveURL(/tab=sync/);
    await page.goto("/payroll/new");
    await expect(page.getByRole("button", { name: /create|save|start/i }).first()).toBeVisible();
    expect(problems).toEqual([]);
  });

  test("batch detail page renders for the preparer", async ({ page, problems }) => {
    await open(page, "payroll_preparer", `/payroll/${state().batchId}`);
    await expect(page.getByText("2026-11-20").or(page.getByText(/Nov(ember)? 20, 2026/)).first()).toBeVisible();
    expect(problems).toEqual([]);
  });

  test("auditor can read payroll but has no New batch button", async ({ page }) => {
    await open(page, "auditor", "/payroll");
    await expect(heading(page, "Payroll (Gusto)")).toBeVisible();
    await expect(page.getByRole("link", { name: /New batch/ })).toHaveCount(0);
  });

  test("a compliance associate has no payroll access and is sent to the dashboard", async ({ page }) => {
    await open(page, "compliance_associate", "/payroll");
    await expect(page).toHaveURL(/\/dashboard/);
  });
});
