"use server";

import { revalidatePath } from "next/cache";
import { getSessionUser } from "@/lib/auth/session";
import { assertCan } from "@/lib/rbac/can";
import { audit } from "@/lib/audit";
import { runDailyJob } from "@/lib/reminders/runner";

export interface RunJobState {
  error?: string;
  message?: string;
}

/**
 * Run the reminder / escalation / schedule-refresh job RIGHT NOW. This is the manual fallback for when the scheduler
 * (Vercel Cron or the worker) has not fired — nobody has to wait for automation. The job is idempotent: reminders are
 * inserted against a unique key before sending, so running it twice never sends anything twice.
 */
export async function runJobNowAction(): Promise<RunJobState> {
  const actor = await getSessionUser();
  assertCan(actor, "admin.integrations");
  try {
    const s = await runDailyJob({ revalidate: (paths) => paths.forEach((p) => revalidatePath(p)) });
    await audit({ actor, action: "system", entityType: "scheduler", summary: `Ran the reminder & escalation job manually: ${s.sent} sent, ${s.failed} failed, ${s.escalations} escalated`, after: s as unknown as Record<string, unknown> });
    revalidatePath("/admin/integrations");
    return { message: `Done. Scanned ${s.tasksScanned} tasks · sent ${s.sent} · already sent ${s.duplicates} · failed ${s.failed} · escalations ${s.escalations}.` };
  } catch (e) {
    console.error("[manual job run]", e);
    return { error: "The job failed. Check the server log; it is safe to try again." };
  }
}
