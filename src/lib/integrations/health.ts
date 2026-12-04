import mongoose from "mongoose";
import { connectDb } from "@/lib/db/connect";
import { env } from "@/lib/env";
import { isMailConfigured } from "@/lib/mail";
import { getSetting } from "@/lib/settings";
import { storage } from "@/lib/storage";
import { Setting } from "@/lib/db/models/misc";
import { IntegrationEvent, type IIntegrationEvent } from "@/lib/db/models/integration-event";
import { PayrollSyncLog } from "@/lib/db/models/payroll-sync-log";
import { LAST_RUN_KEY } from "@/lib/reminders/runner";

/**
 * Integration & platform health for Admin → Integration health. Everything here is read-only and never calls a
 * provider: "manual" integrations report as manual, not as failing, and nothing is claimed that was not observed.
 */
export type HealthStatus = "ok" | "warn" | "error" | "manual" | "disabled";

export interface HealthCheck {
  key: string;
  label: string;
  status: HealthStatus;
  summary: string;
  details: string[];
}

export interface HealthReport {
  checkedAt: string;
  checks: HealthCheck[];
  recentEvents: { id: string; provider: string; eventId: string; status: IIntegrationEvent["status"]; error?: string; receivedAt: string }[];
}

const DAY = 86_400_000;
const ago = (iso: string | Date | undefined | null, now: number) => {
  if (!iso) return "never";
  const ms = now - new Date(iso).getTime();
  const h = Math.round(ms / 3_600_000);
  return h < 1 ? "under an hour ago" : h < 48 ? `${h} h ago` : `${Math.round(ms / DAY)} days ago`;
};

export async function integrationHealth(now = new Date()): Promise<HealthReport> {
  await connectDb();
  const t = now.getTime();
  const e = env();
  const checks: HealthCheck[] = [];
  const onVercel = !!process.env.VERCEL;
  const prod = process.env.NODE_ENV === "production";

  /* ---- database ---- */
  try {
    await mongoose.connection.db!.admin().ping();
    checks.push({ key: "database", label: "Database", status: "ok", summary: "Connected", details: [`Database: ${e.MONGODB_DB}`] });
  } catch (err) {
    checks.push({ key: "database", label: "Database", status: "error", summary: "Ping failed", details: [String((err as Error).message).slice(0, 160)] });
  }

  /* ---- e-mail ---- */
  const mail = isMailConfigured();
  checks.push({
    key: "email",
    label: "E-mail (sign-in codes, invites, reminders)",
    status: mail ? "ok" : prod ? "error" : "warn",
    summary: mail ? "Gmail sender configured" : prod ? "Not configured — sign-in codes cannot be sent" : "Console mode (development) — messages are printed, not sent",
    details: ["Delivery success can only be confirmed by sending; use Users → Invite or `npm run email:check`."],
  });

  /* ---- app URL (invite links) ---- */
  const localUrl = /localhost|127\.0\.0\.1/.test(e.APP_URL);
  checks.push({
    key: "app-url",
    label: "Public app URL",
    status: prod && localUrl ? "error" : "ok",
    summary: prod && localUrl ? "APP_URL still points at localhost — invite links will be wrong" : e.APP_URL,
    details: ["Used to build the link inside invitation e-mails. Set APP_URL to your production domain."],
  });

  /* ---- reminder scheduler ---- */
  const lastRun = (await Setting.findById(LAST_RUN_KEY).lean<{ value: { at: string; ok: boolean; error?: string; summary?: Record<string, number> } }>())?.value;
  let sched: HealthCheck;
  if (!lastRun) {
    sched = { key: "scheduler", label: "Reminder & escalation job", status: "warn", summary: "Has never run", details: [onVercel ? "Vercel Cron calls /api/cron/tick — check vercel.json and CRON_SECRET." : "Start `npm run worker` or call POST /api/cron/tick on a schedule."] };
  } else {
    const stale = t - new Date(lastRun.at).getTime() > 36 * 3_600_000;
    sched = {
      key: "scheduler",
      label: "Reminder & escalation job",
      status: !lastRun.ok ? "error" : stale ? "warn" : "ok",
      summary: !lastRun.ok ? `Last run failed ${ago(lastRun.at, t)}` : stale ? `Last ran ${ago(lastRun.at, t)} — overdue` : `Last ran ${ago(lastRun.at, t)}`,
      details: lastRun.ok && lastRun.summary ? [`Sent ${lastRun.summary.sent ?? 0}, failed ${lastRun.summary.failed ?? 0}, escalations ${lastRun.summary.escalations ?? 0}`] : lastRun.error ? [lastRun.error.slice(0, 200)] : [],
    };
  }
  checks.push(sched);
  checks.push({
    key: "cron-secret",
    label: "Scheduler endpoint (/api/cron/tick)",
    status: e.CRON_SECRET ? "ok" : onVercel ? "error" : "disabled",
    summary: e.CRON_SECRET ? "Protected by CRON_SECRET" : onVercel ? "CRON_SECRET missing — Vercel Cron cannot run the job" : "Disabled (no CRON_SECRET)",
    details: [],
  });

  /* ---- document storage ---- */
  const adapter = storage().constructor.name;
  const local = adapter === "LocalEncryptedStorage";
  checks.push({
    key: "storage",
    label: "Document storage",
    status: local && onVercel ? "error" : local && prod ? "warn" : "ok",
    summary: local && onVercel ? "Local disk is not persistent on Vercel — uploaded documents would be lost" : `${adapter}${local ? " (encrypted local disk)" : ""}`,
    details: local ? ["Switch to private object storage before production (see the hosting checklist)."] : [],
  });

  /* ---- providers ---- */
  const since = new Date(t - 7 * DAY);
  const [failedEvents, lastSync, lastSyncError, events] = await Promise.all([
    IntegrationEvent.aggregate<{ _id: string; n: number }>([{ $match: { status: "failed", receivedAt: { $gte: since } } }, { $group: { _id: "$provider", n: { $sum: 1 } } }]),
    PayrollSyncLog.findOne({}).sort({ createdAt: -1 }).lean<{ createdAt: Date; level: string; message: string }>(),
    PayrollSyncLog.findOne({ level: "error", createdAt: { $gte: since } }).sort({ createdAt: -1 }).lean<{ createdAt: Date; message: string }>(),
    IntegrationEvent.find({}).sort({ receivedAt: -1 }).limit(15).lean<IIntegrationEvent[]>(),
  ]);
  const failed = new Map(failedEvents.map((f) => [f._id, f.n]));

  const [gusto, ria, bank] = await Promise.all([getSetting("integrations.gusto"), getSetting("integrations.ria"), getSetting("integrations.bank")]);

  const gustoAuto = gusto.route !== "manual";
  const gFailed = failed.get("gusto") ?? 0;
  checks.push({
    key: "gusto",
    label: "Gusto payroll",
    status: gFailed || lastSyncError ? "warn" : gustoAuto ? (e.GUSTO_WEBHOOK_SECRET ? "ok" : "warn") : "manual",
    summary: gustoAuto ? `Route: ${gusto.route.toUpperCase()}` : "Manual entry / CSV import (no direct API)",
    details: [
      `Last sync log: ${lastSync ? `${ago(lastSync.createdAt, t)} — ${lastSync.message.slice(0, 80)}` : "none yet"}`,
      lastSyncError ? `Last error ${ago(lastSyncError.createdAt, t)}: ${lastSyncError.message.slice(0, 120)}` : "No sync errors in the last 7 days",
      `Webhook secret: ${e.GUSTO_WEBHOOK_SECRET ? "set" : "not set (webhook rejects everything)"}`,
      `Failed events (7 d): ${gFailed}`,
    ],
  });

  const riaOn = ria.contractApproved && ria.apiConfigured;
  const rFailed = failed.get("ria") ?? 0;
  checks.push({
    key: "ria",
    label: "Ria transfers",
    status: rFailed ? "warn" : riaOn ? (e.RIA_WEBHOOK_SECRET ? "ok" : "warn") : "disabled",
    summary: riaOn ? "Automation enabled" : "Disabled — manual reference & reconciliation only",
    details: [
      `Written Ria approval recorded: ${ria.contractApproved ? "yes" : "no"} · API configured: ${ria.apiConfigured ? "yes" : "no"}`,
      `Webhook secret: ${e.RIA_WEBHOOK_SECRET ? "set" : "not set"}`,
      `Failed events (7 d): ${rFailed}`,
    ],
  });

  const bFailed = failed.get("bank") ?? 0;
  checks.push({
    key: "bank",
    label: "Bank wires",
    status: bFailed ? "warn" : bank.route === "api" ? (e.BANK_WEBHOOK_SECRET ? "ok" : "warn") : "manual",
    summary: bank.route === "api" ? "Bank API route" : "Manual — operator initiates in the bank's channel",
    details: [`Webhook secret: ${e.BANK_WEBHOOK_SECRET ? "set" : "not set"}`, `Failed events (7 d): ${bFailed}`],
  });

  return {
    checkedAt: now.toISOString(),
    checks,
    recentEvents: events.map((x) => ({ id: x._id, provider: x.provider, eventId: x.eventId, status: x.status, error: x.error, receivedAt: new Date(x.receivedAt).toISOString() })),
  };
}
