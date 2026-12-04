import { expect, heading, open, test } from "./helpers";

test.describe("Compliance calendar", () => {
  test("month, week and list views all render and the toggle works", async ({ page, problems }) => {
    await open(page, "compliance_manager", "/calendar");
    await expect(heading(page, "Compliance calendar")).toBeVisible();
    for (const view of ["Week", "List", "Month"]) {
      await page.getByRole("link", { name: view, exact: true }).first().click();
      await expect(page).toHaveURL(new RegExp(`view=${view.toLowerCase()}`));
      await expect(heading(page, "Compliance calendar")).toBeVisible();
    }
    expect(problems).toEqual([]);
  });

  test("a dashboard task tile opens the calendar list for exactly that preset", async ({ page, problems }) => {
    await open(page, "compliance_manager", "/dashboard");
    await page.getByRole("link", { name: /^Overdue/ }).click();
    await expect(page).toHaveURL(/\/calendar\?.*due=overdue/);
    await expect(heading(page, "Compliance calendar")).toBeVisible();
    expect(problems).toEqual([]);
  });
});
