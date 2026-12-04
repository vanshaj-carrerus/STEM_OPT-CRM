import { expect, heading, open, signInAs, test } from "./helpers";

test.describe("Reports", () => {
  test("manager sees the report list, a report table and the CSV export", async ({ page, problems }) => {
    await open(page, "compliance_manager", "/reports");
    await expect(heading(page, "Reports")).toBeVisible();
    await expect(page.getByRole("link", { name: "Lifecycle funnel" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Authorizations expiring" })).toBeVisible();
    await page.getByRole("link", { name: "Active by authorization / employer" }).click();
    await expect(page).toHaveURL(/report=active/);
    await expect(page.getByRole("link", { name: /Export CSV/ })).toBeVisible();
    expect(problems).toEqual([]);
  });

  test("the CSV export endpoint returns CSV for the manager", async ({ page }) => {
    await signInAs(page.context(), "compliance_manager");
    const res = await page.request.get("/api/reports/compliance?report=lifecycle&format=csv");
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("text/csv");
  });

  test("a payroll preparer sees only the reports their role may see", async ({ page }) => {
    await open(page, "payroll_preparer", "/reports");
    await expect(page.getByRole("link", { name: "Authorizations expiring" })).toHaveCount(0);
  });
});

test.describe("GET /api/audit-events", () => {
  test("auditor and manager can read it; it returns a page of events without raw before/after values", async ({ page }) => {
    for (const role of ["auditor", "compliance_manager"] as const) {
      await signInAs(page.context(), role);
      const res = await page.request.get("/api/audit-events?pageSize=5");
      expect(res.status(), role).toBe(200);
      const body = await res.json();
      expect(Array.isArray(body.data)).toBe(true);
      expect(body.data.length).toBeGreaterThan(0);
      for (const e of body.data) {
        expect(e).not.toHaveProperty("before");
        expect(e).not.toHaveProperty("after");
        expect(Array.isArray(e.changedFields)).toBe(true);
      }
    }
  });

  test("filters narrow the result and roles without audit.view get 403", async ({ page }) => {
    await signInAs(page.context(), "auditor");
    const none = await (await page.request.get("/api/audit-events?action=login_failed&from=2000-01-01&to=2000-01-02")).json();
    expect(none.total).toBe(0);
    await signInAs(page.context(), "payroll_preparer");
    expect((await page.request.get("/api/audit-events")).status()).toBe(403);
  });

  test("CSV export needs reports.export (manager yes, auditor no)", async ({ page }) => {
    await signInAs(page.context(), "compliance_manager");
    const ok = await page.request.get("/api/audit-events?format=csv");
    expect(ok.status()).toBe(200);
    expect(ok.headers()["content-type"]).toContain("text/csv");
    await signInAs(page.context(), "auditor");
    expect((await page.request.get("/api/audit-events?format=csv")).status()).toBe(403);
  });
});
