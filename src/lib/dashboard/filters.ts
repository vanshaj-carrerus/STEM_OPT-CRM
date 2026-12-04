import { connectDb } from "@/lib/db/connect";
import { Candidate } from "@/lib/db/models/candidate";
import { can, candidateScopeFilter, type Actor } from "@/lib/rbac/can";

/**
 * ONE definition of the dashboard filters, shared by every widget (candidates, tasks, documents, payroll,
 * emergency payroll, payments) and by the pages the tiles link to — so each tile equals its linked, filtered list (AC-18).
 *
 *  - ownerId / employerId / authType are CANDIDATE-level filters: they narrow which candidates every widget counts.
 *  - from / to (date-only, inclusive) narrow DATED items: task due date, document upload date, payroll pay date,
 *    emergency requested pay date and payment creation date. Candidate head-counts and "missing document" gaps are
 *    states, not dated events, so the date range does not apply to them.
 */
export interface DashboardFilters {
  ownerId?: string; // user id or "unassigned"
  employerId?: string;
  authType?: string; // CPT | OPT | STEM_OPT
  from?: string;
  to?: string;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const AUTH_TYPES = ["CPT", "OPT", "STEM_OPT"];

/** Validates raw query-string input and drops filters the actor may not use. Safe to call with untrusted values. */
export function sanitizeDashboardFilters(
  actor: Actor,
  raw: { ownerId?: string; employerId?: string; authType?: string; from?: string; to?: string },
): DashboardFilters {
  const out: DashboardFilters = {};
  if (raw.ownerId && (raw.ownerId === "unassigned" || ID.test(raw.ownerId))) out.ownerId = raw.ownerId;
  const canImm = can(actor, "immigration.view");
  if (canImm && raw.authType && AUTH_TYPES.includes(raw.authType)) out.authType = raw.authType;
  if (canImm && raw.employerId && ID.test(raw.employerId)) out.employerId = raw.employerId;
  if (raw.from && DATE_ONLY.test(raw.from)) out.from = raw.from;
  if (raw.to && DATE_ONLY.test(raw.to)) out.to = raw.to;
  if (out.from && out.to && out.from > out.to) [out.from, out.to] = [out.to, out.from];
  return out;
}

/** What every widget query receives: the resolved candidate set (null = no candidate filter) and the date range. */
export interface WidgetFilter {
  candidateIds?: string[] | null;
  from?: string;
  to?: string;
}

/** True when any candidate-level filter is set. */
export const hasCandidateFilter = (f: DashboardFilters) => !!(f.ownerId || f.employerId || f.authType);

/** Mongo conditions for the candidate-level filters (no scope). */
export function candidateFilterConditions(f: DashboardFilters): Record<string, unknown>[] {
  const and: Record<string, unknown>[] = [];
  if (f.ownerId) and.push({ ownerId: f.ownerId === "unassigned" ? null : f.ownerId });
  if (f.authType) and.push({ authType: f.authType });
  if (f.employerId) and.push({ currentEmployerId: f.employerId });
  return and;
}

/**
 * Candidate ids matching the candidate-level filters inside the actor's record scope.
 * `null` = no candidate-level filter is active (callers then apply only their normal scope).
 */
export async function resolveFilteredCandidateIds(actor: Actor, f: DashboardFilters): Promise<string[] | null> {
  if (!hasCandidateFilter(f)) return null;
  await connectDb();
  return (await Candidate.find({ $and: [candidateScopeFilter(actor), ...candidateFilterConditions(f)] }).distinct("_id")) as string[];
}

/** Query string for tile links, so a tile's target page applies exactly the filters the tile counted. */
export function filterQuery(f: DashboardFilters, keys: (keyof DashboardFilters)[] = ["ownerId", "employerId", "authType", "from", "to"]): URLSearchParams {
  const q = new URLSearchParams();
  for (const k of keys) if (f[k]) q.set(k, f[k] as string);
  return q;
}

/** date-only inclusive bounds → Mongo range on a date-only STRING field. */
export function dateStringRange(f: DashboardFilters): Record<string, string> | null {
  if (!f.from && !f.to) return null;
  const r: Record<string, string> = {};
  if (f.from) r.$gte = f.from;
  if (f.to) r.$lte = f.to;
  return r;
}

/** date-only inclusive bounds → Mongo range on a Date field (UTC day boundaries). */
export function dateRange(f: DashboardFilters): Record<string, Date> | null {
  if (!f.from && !f.to) return null;
  const r: Record<string, Date> = {};
  if (f.from) r.$gte = new Date(`${f.from}T00:00:00.000Z`);
  if (f.to) r.$lte = new Date(`${f.to}T23:59:59.999Z`);
  return r;
}
