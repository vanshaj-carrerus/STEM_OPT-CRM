import { connectDb } from "@/lib/db/connect";
import { AuditEvent, AUDIT_ACTIONS, type AuditAction, type IAuditEvent } from "@/lib/db/models/audit";

/** Filters accepted by the audit log screen and `GET /api/audit-events`. Every value is validated/escaped here. */
export interface AuditQuery {
  action?: string;
  entityType?: string;
  entityId?: string;
  candidateId?: string;
  actorId?: string;
  /** Case-insensitive "contains" match on the actor e-mail. */
  actorEmail?: string;
  /** Inclusive ISO dates (YYYY-MM-DD) or ISO timestamps. */
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function parseBoundary(v: string | undefined, end: boolean): Date | null {
  if (!v) return null;
  const d = new Date(DATE_ONLY.test(v) ? `${v}${end ? "T23:59:59.999Z" : "T00:00:00.000Z"}` : v);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function buildAuditFilter(q: AuditQuery): Record<string, unknown> {
  const filter: Record<string, unknown> = {};
  if (q.action && (AUDIT_ACTIONS as readonly string[]).includes(q.action)) filter.action = q.action as AuditAction;
  if (q.entityType) filter.entityType = q.entityType.slice(0, 60);
  if (q.entityId) filter.entityId = q.entityId.slice(0, 80);
  if (q.candidateId) filter.candidateId = q.candidateId.slice(0, 80);
  if (q.actorId) filter.actorId = q.actorId.slice(0, 80);
  if (q.actorEmail) filter.actorEmail = { $regex: escapeRe(q.actorEmail).slice(0, 80), $options: "i" };
  const from = parseBoundary(q.from, false);
  const to = parseBoundary(q.to, true);
  if (from || to) filter.createdAt = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
  return filter;
}

/** Names of the fields that changed — never the values, which may be restricted identifiers or payment details. */
function changedFields(e: IAuditEvent): string[] {
  const keys = new Set<string>();
  for (const side of [e.before, e.after]) {
    if (side && typeof side === "object" && !Array.isArray(side)) for (const k of Object.keys(side as object)) keys.add(k);
  }
  return [...keys].sort();
}

export interface AuditEventDto {
  id: string;
  at: string;
  actorId: string | null;
  actorEmail: string | null;
  actorRole: string | null;
  source: string;
  action: AuditAction;
  entityType: string;
  entityId: string | null;
  candidateId: string | null;
  summary: string | null;
  reason: string | null;
  changedFields: string[];
  ip: string | null;
  correlationId: string | null;
}

export const toAuditDto = (e: IAuditEvent): AuditEventDto => ({
  id: e._id,
  at: new Date(e.createdAt).toISOString(),
  actorId: e.actorId ?? null,
  actorEmail: e.actorEmail ?? null,
  actorRole: e.actorRole ?? null,
  source: e.source,
  action: e.action,
  entityType: e.entityType,
  entityId: e.entityId ?? null,
  candidateId: e.candidateId ?? null,
  summary: e.summary ?? null,
  reason: e.reason ?? null,
  changedFields: changedFields(e),
  ip: e.ip ?? null,
  correlationId: e.correlationId ?? null,
});

export async function queryAuditEvents(q: AuditQuery) {
  const page = Math.max(1, Math.floor(q.page ?? 1));
  const pageSize = Math.min(200, Math.max(1, Math.floor(q.pageSize ?? 50)));
  const filter = buildAuditFilter(q);
  await connectDb();
  const [rows, total] = await Promise.all([
    AuditEvent.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * pageSize)
      .limit(pageSize)
      .lean<IAuditEvent[]>(),
    AuditEvent.countDocuments(filter),
  ]);
  return { rows, total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)) };
}
