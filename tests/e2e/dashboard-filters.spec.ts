import { expect, open, state, test } from "./helpers";
import type { Page } from "@playwright/test";

/** Read the number on a dashboard tile, e.g. "Total candidates". */
async function tile(page: Page, label: RegExp) {
  const text = (await page.getByRole("link", { name: label }).first().innerText()).replace(/\s+/g, " ");
  const m = /(\d+)\s*(?:\D*)$/.exec(text.replace(label, "").trim()) ?? /(\d+)/.exec(text);
  return Number(m![1]);
}

test.describe("Dashboard filters apply to every widget", () => {
  test("employer + authorization narrow the candidate tiles", async ({ page, problems }) => {
    const s = state();
    await open(page, "compliance_manager", "/dashboard");
    expect(await tile(page, /^Total candidates/)).toBe(5);

    await page.goto(`/dashboard?employerId=${s.employers.acme}`);
    expect(await tile(page, /^Total candidates/)).toBe(2);
    await page.goto(`/dashboard?employerId=${s.employers.globex}&authType=STEM_OPT`);
    expect(await tile(page, /^Total candidates/)).toBe(1);
    expect(await tile(page, /^Active STEM OPT/)).toBe(1);
    expect(await tile(page, /^Active CPT/)).toBe(0);
    expect(problems).toEqual([]);
  });

  test("the missing-documents tile follows the filter too", async ({ page }) => {
    const s = state();
    await open(page, "compliance_manager", "/dashboard");
    const all = await tile(page, /^Missing documents/);
    await page.goto(`/dashboard?employerId=${s.employers.globex}`);
    const some = await tile(page, /^Missing documents/);
    expect(some).toBeGreaterThan(0);
    expect(some).toBeLessThan(all);
  });

  test("the date range empties dated tiles outside it", async ({ page }) => {
    await open(page, "compliance_manager", "/dashboard?from=2099-01-01&to=2099-12-31");
    expect(await tile(page, /^Overdue/)).toBe(0);
    expect(await tile(page, /^Due today/)).toBe(0);
    expect(await tile(page, /^Due in 7 days/)).toBe(0);
  });

  test("tile links carry the filters so the linked list matches the tile", async ({ page }) => {
    const s = state();
    await open(page, "compliance_manager", `/dashboard?employerId=${s.employers.acme}&from=2026-01-01`);
    const total = await page.getByRole("link", { name: /^Total candidates/ }).first().getAttribute("href");
    expect(total).toContain(`employerId=${s.employers.acme}`);
    const missing = await page.getByRole("link", { name: /^Missing documents/ }).first().getAttribute("href");
    expect(missing).toContain(`employerId=${s.employers.acme}`);
    expect(missing).toContain("from=2026-01-01");
    const overdue = await page.getByRole("link", { name: /^Overdue/ }).first().getAttribute("href");
    expect(overdue).toContain("dueFrom=2026-01-01");

    // and the candidate list behind the tile shows the same two people
    await page.goto(total!);
    await expect(page.getByText("Ada Example")).toBeVisible();
    await expect(page.getByText("Ben Sample")).toBeVisible();
    await expect(page.getByText("Cara Testcase")).toHaveCount(0);
  });

  test("the filter form offers an Employer dropdown and a date range", async ({ page }) => {
    await open(page, "compliance_manager", "/dashboard");
    await page.getByLabel("Employer").selectOption({ label: "Acme Staffing LLC" });
    await page.getByRole("button", { name: "Apply" }).click();
    await expect(page).toHaveURL(/employerId=/);
    await expect(page.getByLabel("From date")).toBeVisible();
    await expect(page.getByLabel("To date")).toBeVisible();
  });

  test("a role without immigration access cannot use the employer or authorization filters", async ({ page }) => {
    await open(page, "payroll_preparer", `/dashboard?employerId=${state().employers.acme}&authType=CPT`);
    await expect(page.getByLabel("Employer")).toHaveCount(0);
    await expect(page.getByLabel("Authorization type")).toHaveCount(0);
  });
});
