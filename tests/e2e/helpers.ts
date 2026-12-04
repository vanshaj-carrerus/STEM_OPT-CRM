import { readFileSync } from "node:fs";
import { expect, test as base, type BrowserContext, type Page } from "@playwright/test";

export type RoleKey = "super_admin" | "compliance_manager" | "compliance_associate" | "payroll_preparer" | "payroll_approver" | "finance_operator" | "finance_approver" | "auditor";

export interface State {
  db: string;
  users: Record<RoleKey, { id: string; token: string; name: string; email: string }>;
  employers: { acme: string; globex: string };
  candidates: { id: string; code: string; name: string; employerId: string | null; authType: string }[];
  batchId: string;
  emergencyId: string;
  paymentId: string;
  inviteToken: string;
  paidPaymentId: string;
  processedBatchId: string;
  taskId: string;
  documentId: string;
}

export const state = (): State => JSON.parse(readFileSync(".e2e/state.json", "utf8"));

/** Give a browser context a live session for one role (seeded in the scratch database). */
export async function signInAs(context: BrowserContext, role: RoleKey) {
  await context.clearCookies();
  await context.addCookies([{ name: "crm_session", value: state().users[role].token, url: "http://localhost:3100", httpOnly: true, sameSite: "Lax" }]);
}

/**
 * Test fixture that fails a test on any uncaught page error or HTTP 5xx from the app — "renders" must mean
 * "renders without crashing", not just "returned a page".
 */
export const test = base.extend<{ problems: string[] }>({
  problems: async ({ page }, provide) => {
    const problems: string[] = [];
    page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
    page.on("response", (r) => {
      if (r.status() >= 500 && r.url().startsWith("http://localhost:3100")) problems.push(`HTTP ${r.status()} ${r.url()}`);
    });
    await provide(problems);
    expect(problems, "uncaught errors / 5xx during the test").toEqual([]);
  },
});
export { expect };

/** Navigate as a role and return the page (asserts we were not bounced to /login). */
export async function open(page: Page, role: RoleKey, path: string) {
  await signInAs(page.context(), role);
  await page.goto(path);
  await expect(page).not.toHaveURL(/\/login/);
}

export const heading = (page: Page, name: string | RegExp) => page.getByRole("heading", typeof name === "string" ? { name, exact: true } : { name });
