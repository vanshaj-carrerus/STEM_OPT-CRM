import { connectDb } from "@/lib/db/connect";
import { Candidate, type ICandidate } from "@/lib/db/models/candidate";
import { DocumentModel, type IDocument } from "@/lib/db/models/document";
import { LegalHold, type ILegalHold } from "@/lib/db/models/legal-hold";
import { User } from "@/lib/db/models/user";
import { assertCan, type Actor } from "@/lib/rbac/can";
import { audit } from "@/lib/audit";
import { getSetting } from "@/lib/settings";
import { storage } from "@/lib/storage";
import { DOCUMENT_TYPE_MAP } from "@/lib/documents/types";
import {
  NEVER_DISPOSED,
  RECORD_TYPE_LABELS,
  documentRecordType,
  evaluateRetention,
  validReason,
  MIN_REASON_LENGTH,
  type RetentionStatus,
} from "./rules";

export class RetentionError extends Error {
  constructor(
    message: string,
    public status = 422,
    public code?: string,
  ) {
    super(message);
    this.name = "RetentionError";
  }
}

/* --------------------------------- legal holds --------------------------------- */

export async function activeHoldCandidateIds(): Promise<Set<string>> {
  await connectDb();
  return new Set((await LegalHold.distinct("candidateId", { active: true })) as string[]);
}

export async function isCandidateHeld(candidateId: string): Promise<boolean> {
  await connectDb();
  return !!(await LegalHold.exists({ candidateId, active: true }));
}

/** Guard for every destructive operation on candidate-linked records. Holds always win over policy. */
export async function assertNoLegalHold(candidateId: string, what: string): Promise<void> {
  if (await isCandidateHeld(candidateId)) {
    throw new RetentionError(`This candidate is under legal hold; ${what} is blocked until the hold is released.`, 423, "legal_hold");
  }
}

export async function placeLegalHold(actor: Actor, input: { candidateId?: string; candidateCode?: string; reason: string }): Promise<ILegalHold> {
  assertCan(actor, "legalhold.manage");
  if (!validReason(input.reason)) throw new RetentionError(`Enter a reason of at least ${MIN_REASON_LENGTH} characters (matter, counsel instruction, etc.).`);
  await connectDb();
  const filter = input.candidateId ? { _id: input.candidateId } : { candidateCode: (input.candidateCode ?? "").trim().toUpperCase() };
  const cand = await Candidate.findOne(filter).select("candidateCode legalName").lean<ICandidate>();
  if (!cand) throw new RetentionError("Candidate not found. Use the candidate code, e.g. CND-000001.", 404);
  const hold = await LegalHold.create({ candidateId: cand._id, reason: input.reason.trim(), placedBy: actor.id, placedAt: new Date() });
  await audit({
    actor, action: "update", entityType: "legal_hold", entityId: hold._id, candidateId: cand._id,
    summary: `Placed legal hold on ${cand.candidateCode}`, reason: input.reason.trim(), after: { active: true },
  });
  return hold.toObject() as ILegalHold;
}

export async function releaseLegalHold(actor: Actor, holdId: string, reason: string): Promise<void> {
  assertCan(actor, "legalhold.manage");
  if (!validReason(reason)) throw new RetentionError(`Enter a release reason of at least ${MIN_REASON_LENGTH} characters.`);
  await connectDb();
  const res = await LegalHold.findOneAndUpdate(
    { _id: holdId, active: true },
    { $set: { active: false, releasedBy: actor.id, releasedAt: new Date(), releaseReason: reason.trim() } },
    { new: true },
  ).lean<ILegalHold>();
  if (!res) throw new RetentionError("That hold does not exist or was already released.", 404);
  await audit({
    actor, action: "update", entityType: "legal_hold", entityId: holdId, candidateId: res.candidateId,
    summary: "Released legal hold", reason: reason.trim(), before: { active: true }, after: { active: false },
  });
}

export interface HoldRow {
  id: string;
  candidateId: string;
  candidateCode?: string;
  candidateName?: string;
  reason: string;
  placedAt: string;
  placedByName?: string;
  active: boolean;
  releasedAt?: string;
  releasedByName?: string;
  releaseReason?: string;
}

export async function listLegalHolds(actor: Actor, opts: { active?: boolean; limit?: number } = {}): Promise<HoldRow[]> {
  assertCan(actor, "retention.view");
  await connectDb();
  const rows = await LegalHold.find(opts.active === undefined ? {} : { active: opts.active })
    .sort({ active: -1, placedAt: -1 })
    .limit(opts.limit ?? 200)
    .lean<ILegalHold[]>();
  const [cands, users] = await Promise.all([
    Candidate.find({ _id: { $in: rows.map((r) => r.candidateId) } }).select("candidateCode legalName").lean<ICandidate[]>(),
    User.find({ _id: { $in: rows.flatMap((r) => [r.placedBy, r.releasedBy].filter(Boolean) as string[]) } }).select("name").lean<{ _id: string; name: string }[]>(),
  ]);
  const cm = new Map(cands.map((c) => [c._id, c]));
  const um = new Map(users.map((u) => [u._id, u.name]));
  return rows.map((r) => ({
    id: r._id,
    candidateId: r.candidateId,
    candidateCode: cm.get(r.candidateId)?.candidateCode,
    candidateName: cm.get(r.candidateId)?.legalName,
    reason: r.reason,
    placedAt: new Date(r.placedAt).toISOString(),
    placedByName: um.get(r.placedBy),
    active: r.active,
    releasedAt: r.releasedAt ? new Date(r.releasedAt).toISOString() : undefined,
    releasedByName: r.releasedBy ? um.get(r.releasedBy) : undefined,
    releaseReason: r.releaseReason,
  }));
}

/* ------------------------------- retention report ------------------------------- */

type Slim = Pick<IDocument, "_id" | "candidateId" | "category" | "type" | "version" | "fileName" | "sizeBytes" | "purgedAt">;

export interface EligibleDocument {
  documentId: string;
  candidateId: string;
  candidateCode: string;
  candidateName: string;
  typeLabel: string;
  version: number;
  fileName: string;
  sizeBytes: number;
  recordType: string;
  closedAt: string;
  eligibleOn: string;
}

export interface TypeSummary {
  key: string;
  label: string;
  years: number;
  total: number;
  counts: Record<RetentionStatus, number>;
}

const emptyCounts = (): Record<RetentionStatus, number> => ({ eligible: 0, within_retention: 0, no_policy: 0, not_closed: 0, legal_hold: 0, already_purged: 0 });

async function classify(now: Date) {
  const [policies, holds] = await Promise.all([getSetting("retention.policies"), activeHoldCandidateIds()]);
  const docs = await DocumentModel.find({}).select("candidateId category type version fileName sizeBytes purgedAt").lean<Slim[]>();
  const cands = await Candidate.find({ _id: { $in: [...new Set(docs.map((d) => d.candidateId))] } })
    .select("candidateCode legalName stage closedAt updatedAt")
    .lean<ICandidate[]>();
  const cmap = new Map(cands.map((c) => [c._id, c]));
  return { policies, holds, docs, cmap, now };
}

export async function retentionReport(actor: Actor, now = new Date()) {
  assertCan(actor, "retention.view");
  await connectDb();
  const { policies, holds, docs, cmap } = await classify(now);

  const summaries = new Map<string, TypeSummary>();
  for (const key of new Set([...Object.keys(policies), "payroll_records", "immigration_documents"])) {
    summaries.set(key, { key, label: RECORD_TYPE_LABELS[key] ?? key, years: policies[key]?.years ?? 0, total: 0, counts: emptyCounts() });
  }
  const eligible: EligibleDocument[] = [];
  for (const d of docs) {
    const c = cmap.get(d.candidateId);
    const recordType = documentRecordType(d.category);
    const closed = c && (c.stage === "offboarded" || c.stage === "archived");
    const closedAt = closed ? (c!.closedAt ?? c!.updatedAt ?? null) : null; // legacy rows closed before the anchor existed fall back to updatedAt
    const decision = evaluateRetention({ policyYears: policies[recordType]?.years, closedAt, onHold: holds.has(d.candidateId), purged: !!d.purgedAt, now });
    const s = summaries.get(recordType)!;
    s.total++;
    s.counts[decision.status]++;
    if (decision.status === "eligible" && c && closedAt && eligible.length < 500) {
      eligible.push({
        documentId: d._id, candidateId: c._id, candidateCode: c.candidateCode, candidateName: c.legalName,
        typeLabel: DOCUMENT_TYPE_MAP[d.type]?.label ?? d.type, version: d.version, fileName: d.fileName, sizeBytes: d.sizeBytes,
        recordType, closedAt: new Date(closedAt).toISOString().slice(0, 10), eligibleOn: decision.eligibleOn!,
      });
    }
  }
  return {
    generatedAt: now.toISOString(),
    byType: [...summaries.values()],
    eligible: eligible.sort((a, b) => a.eligibleOn.localeCompare(b.eligibleOn)),
    neverDisposed: NEVER_DISPOSED,
    activeHolds: holds.size,
  };
}

/* ------------------------------- disposition ------------------------------- */

export interface DisposeResult {
  disposed: string[];
  skipped: { documentId: string; reason: RetentionStatus | "not_found" }[];
}

/**
 * Permanently delete the stored FILES of documents that are eligible RIGHT NOW. Eligibility is re-evaluated on the
 * server for every id (the UI list is never trusted) and a legal hold placed a second ago still blocks it.
 * The metadata row stays as a tombstone so history and the audit trail remain complete.
 */
export async function disposeDocuments(actor: Actor, documentIds: string[], reason: string, now = new Date()): Promise<DisposeResult> {
  assertCan(actor, "retention.dispose");
  if (!validReason(reason)) throw new RetentionError(`Enter a reason of at least ${MIN_REASON_LENGTH} characters (e.g. the counsel approval reference).`);
  const ids = [...new Set(documentIds)].slice(0, 200);
  if (!ids.length) throw new RetentionError("Select at least one document.");
  await connectDb();
  const policies = await getSetting("retention.policies");
  const holds = await activeHoldCandidateIds();
  const docs = await DocumentModel.find({ _id: { $in: ids } }).lean<IDocument[]>();
  const cands = await Candidate.find({ _id: { $in: [...new Set(docs.map((d) => d.candidateId))] } }).select("candidateCode stage closedAt updatedAt").lean<ICandidate[]>();
  const cmap = new Map(cands.map((c) => [c._id, c]));
  const byId = new Map(docs.map((d) => [d._id, d]));

  const result: DisposeResult = { disposed: [], skipped: [] };
  for (const id of ids) {
    const d = byId.get(id);
    if (!d) {
      result.skipped.push({ documentId: id, reason: "not_found" });
      continue;
    }
    const c = cmap.get(d.candidateId);
    const closed = c && (c.stage === "offboarded" || c.stage === "archived");
    const decision = evaluateRetention({
      policyYears: policies[documentRecordType(d.category)]?.years,
      closedAt: closed ? (c!.closedAt ?? c!.updatedAt ?? null) : null,
      onHold: holds.has(d.candidateId),
      purged: !!d.purgedAt,
      now,
    });
    if (decision.status !== "eligible") {
      result.skipped.push({ documentId: id, reason: decision.status });
      continue;
    }
    // claim the row first (only one concurrent request can win), then delete the file
    const claimed = await DocumentModel.findOneAndUpdate(
      { _id: id, purgedAt: null },
      { $set: { purgedAt: now, purgedBy: actor.id, purgeReason: reason.trim() } },
    ).lean<IDocument>();
    if (!claimed) {
      result.skipped.push({ documentId: id, reason: "already_purged" });
      continue;
    }
    await storage().delete(d.objectKey);
    result.disposed.push(id);
    await audit({
      actor, action: "delete", entityType: "document", entityId: id, candidateId: d.candidateId,
      summary: `Disposed ${DOCUMENT_TYPE_MAP[d.type]?.label ?? d.type} v${d.version} (${d.fileName}) under the retention policy`,
      reason: reason.trim(), before: { sha256: d.sha256, sizeBytes: d.sizeBytes }, after: { purged: true },
    });
  }
  return result;
}
