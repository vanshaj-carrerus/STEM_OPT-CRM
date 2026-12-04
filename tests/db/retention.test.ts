import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearCollections, startTestDb, stopTestDb } from "../helpers/db";
import type { SessionUser } from "@/lib/auth/session";

/** Retention enforcement + legal holds against a SCRATCH database (documents on a temp folder). */
/* eslint-disable @typescript-eslint/no-explicit-any */
const user = (id: string, role: SessionUser["role"], extra: Record<string, unknown> = {}) =>
  ({ id, role, email: `${id}@x.test`, name: id, timezone: "America/New_York", mustChangePassword: false, sessionId: "s", ...extra }) as unknown as SessionUser;
const pdf = (s: string) => Buffer.from(`%PDF-1.7 ${s}`);

let R: typeof import("@/lib/retention/service");
let D: typeof import("@/lib/documents/service");
let M: { Candidate: any; Doc: any; Audit: any; Hold: any; AuthPeriod: any };
let settings: typeof import("@/lib/settings");
let storageMod: typeof import("@/lib/storage");

beforeAll(async () => {
  process.env.DOCS_DIR = mkdtempSync(join(tmpdir(), "crm-retention-"));
  await startTestDb();
  R = await import("@/lib/retention/service");
  D = await import("@/lib/documents/service");
  settings = await import("@/lib/settings");
  storageMod = await import("@/lib/storage");
  M = {
    Candidate: (await import("@/lib/db/models/candidate")).Candidate,
    Doc: (await import("@/lib/db/models/document")).DocumentModel,
    Audit: (await import("@/lib/db/models/audit")).AuditEvent,
    Hold: (await import("@/lib/db/models/legal-hold")).LegalHold,
    AuthPeriod: (await import("@/lib/db/models/employer")).AuthorizationPeriod,
  };
});
afterAll(stopTestDb);
beforeEach(clearCollections);

const admin = user("admin", "super_admin");
const mgr = user("mgr", "compliance_manager");
const aud = user("aud", "auditor");

let n = 0;
async function candidate(over: Record<string, unknown> = {}) {
  n++;
  return M.Candidate.create({ candidateCode: `CND-RT-${n}`, legalName: `Retention Person ${n}`, email: `rt${n}@x.test`, emailLower: `rt${n}@x.test`, authType: "OPT", ownerId: "mgr", ...over });
}
const yearsAgo = (y: number) => new Date(Date.now() - y * 366 * 86_400_000);
async function docFor(candId: string) {
  return D.uploadDocument(mgr, candId, { fileName: "p.pdf", data: pdf(`doc${++n}`), meta: { type: "passport" } as never });
}
const policy = (years: number) => settings.setSetting("retention.policies", { immigration_documents: { years }, payroll_records: { years: 3 }, wage_computation: { years: 2 } }, null);

describe("closing anchor", () => {
  it("stamps closedAt when a candidate is offboarded/archived and clears it on reopen", async () => {
    const c = await candidate();
    expect((await M.Candidate.findById(c._id).lean()).closedAt).toBeNull();
    const doc = await M.Candidate.findById(c._id);
    doc.stage = "offboarded";
    await doc.save();
    const closed = (await M.Candidate.findById(c._id).lean()).closedAt;
    expect(closed).toBeInstanceOf(Date);
    doc.stage = "archived";
    await doc.save();
    expect((await M.Candidate.findById(c._id).lean()).closedAt.getTime()).toBe(closed.getTime()); // stage moves keep the original anchor
    doc.stage = "active";
    await doc.save();
    expect((await M.Candidate.findById(c._id).lean()).closedAt).toBeNull();
  });
});

describe("legal holds", () => {
  it("need a reason and the legalhold.manage permission; place + release are audited with who/why", async () => {
    const c = await candidate();
    await expect(R.placeLegalHold(aud, { candidateId: c._id, reason: "Counsel instruction 123" })).rejects.toThrow(/permission/i);
    await expect(R.placeLegalHold(mgr, { candidateId: c._id, reason: "short" })).rejects.toThrow(/at least 10/);
    await expect(R.placeLegalHold(mgr, { candidateCode: "CND-NOPE", reason: "Counsel instruction 123" })).rejects.toThrow(/not found/i);
    const h = await R.placeLegalHold(mgr, { candidateCode: c.candidateCode.toLowerCase(), reason: "Counsel instruction 123" });
    expect(await R.isCandidateHeld(c._id)).toBe(true);
    await expect(R.releaseLegalHold(mgr, h._id, "no")).rejects.toThrow(/at least 10/);
    await R.releaseLegalHold(mgr, h._id, "Counsel confirmed release");
    expect(await R.isCandidateHeld(c._id)).toBe(false);
    await expect(R.releaseLegalHold(mgr, h._id, "Counsel confirmed release")).rejects.toThrow(/already released/);
    const rows = await M.Audit.find({ entityType: "legal_hold", candidateId: c._id }).lean();
    expect(rows).toHaveLength(2);
    expect(rows.map((r: any) => r.reason)).toEqual(expect.arrayContaining(["Counsel instruction 123", "Counsel confirmed release"]));
    expect(await M.Hold.countDocuments()).toBe(1); // holds are never deleted, only released
  });

  it("a hold blocks destructive edits such as deleting an authorization period", async () => {
    const imm = await import("@/lib/immigration/service");
    const c = await candidate({ ownerId: "mgr" });
    const period = await M.AuthPeriod.create({ candidateId: c._id, type: "OPT", startDate: "2026-01-01", endDate: "2026-12-31", verification: "unverified" });
    await R.placeLegalHold(mgr, { candidateId: c._id, reason: "Audit preservation request" });
    await expect(imm.deletePeriod(mgr, c._id, period._id)).rejects.toThrow(/legal hold/i);
    expect(await M.AuthPeriod.countDocuments({ _id: period._id })).toBe(1);
  });
});

describe("disposition", () => {
  it("is blocked for open candidates, within the period, with no policy, and under a hold — and allowed only when none apply", async () => {
    await policy(3);
    const open = await candidate();
    const young = await candidate({ stage: "offboarded", closedAt: yearsAgo(1) });
    const old = await candidate({ stage: "offboarded", closedAt: yearsAgo(5) });
    const held = await candidate({ stage: "offboarded", closedAt: yearsAgo(5) });
    const [dOpen, dYoung, dOld, dHeld] = await Promise.all([docFor(open._id), docFor(young._id), docFor(old._id), docFor(held._id)]);
    await R.placeLegalHold(mgr, { candidateId: held._id, reason: "Pending litigation hold" });

    const report = await R.retentionReport(aud);
    const imm = report.byType.find((t) => t.key === "immigration_documents")!;
    expect(imm.total).toBe(4);
    expect(imm.counts).toMatchObject({ eligible: 1, within_retention: 1, not_closed: 1, legal_hold: 1 });
    expect(report.eligible.map((e) => e.documentId)).toEqual([dOld.id]);

    const res = await R.disposeDocuments(admin, [dOpen.id, dYoung.id, dOld.id, dHeld.id], "Counsel approval ref CA-2026-04");
    expect(res.disposed).toEqual([dOld.id]);
    expect(Object.fromEntries(res.skipped.map((s) => [s.documentId, s.reason]))).toEqual({ [dOpen.id]: "not_closed", [dYoung.id]: "within_retention", [dHeld.id]: "legal_hold" });
  });

  it("no policy (0 years) means nothing is ever eligible", async () => {
    await policy(0);
    const old = await candidate({ stage: "archived", closedAt: yearsAgo(30) });
    const d = await docFor(old._id);
    expect((await R.retentionReport(aud)).eligible).toHaveLength(0);
    expect((await R.disposeDocuments(admin, [d.id], "Counsel approval ref CA-1")).skipped[0].reason).toBe("no_policy");
  });

  it("deletes the stored file, leaves a tombstone row, refuses downloads, and audits who/why", async () => {
    await policy(1);
    const c = await candidate({ stage: "offboarded", closedAt: yearsAgo(3) });
    const d = await docFor(c._id);
    const raw = await M.Doc.findById(d.id).lean();
    await expect(storageMod.storage().get(raw.objectKey)).resolves.toBeTruthy();
    await R.disposeDocuments(admin, [d.id], "Counsel approval ref CA-2");
    await expect(storageMod.storage().get(raw.objectKey)).rejects.toThrow(); // the file is really gone
    const tomb = await M.Doc.findById(d.id).lean();
    expect(tomb).toMatchObject({ purgedBy: "admin", purgeReason: "Counsel approval ref CA-2", sha256: raw.sha256 });
    expect(tomb.purgedAt).toBeInstanceOf(Date);
    await expect(D.getDownloadableDocument(mgr, d.id)).rejects.toThrow(/disposed of/);
    const audit = await M.Audit.findOne({ action: "delete", entityType: "document", entityId: d.id }).lean();
    expect(audit).toMatchObject({ actorId: "admin", candidateId: c._id, reason: "Counsel approval ref CA-2" });
    expect((await R.disposeDocuments(admin, [d.id], "Counsel approval ref CA-2")).skipped[0].reason).toBe("already_purged"); // idempotent
    const list = await D.listCandidateDocuments(mgr, c._id);
    expect(list[0].latest.purged).toBe(true);
  });

  it("needs retention.dispose and a reason; a Compliance Manager cannot dispose", async () => {
    await policy(1);
    const c = await candidate({ stage: "offboarded", closedAt: yearsAgo(3) });
    const d = await docFor(c._id);
    await expect(R.disposeDocuments(mgr, [d.id], "Counsel approval ref CA-3")).rejects.toThrow(/permission/i);
    await expect(R.disposeDocuments(admin, [d.id], "")).rejects.toThrow(/at least 10/);
    await expect(R.disposeDocuments(admin, [], "Counsel approval ref CA-3")).rejects.toThrow(/at least one/i);
  });

  it("a hold placed AFTER the list was shown still blocks disposal (re-checked on the server)", async () => {
    await policy(1);
    const c = await candidate({ stage: "offboarded", closedAt: yearsAgo(3) });
    const d = await docFor(c._id);
    const shown = (await R.retentionReport(aud)).eligible.map((e) => e.documentId);
    expect(shown).toContain(d.id);
    await R.placeLegalHold(mgr, { candidateId: c._id, reason: "New matter opened today" });
    expect((await R.disposeDocuments(admin, shown, "Counsel approval ref CA-4")).disposed).toEqual([]);
    expect((await M.Doc.findById(d.id).lean()).purgedAt).toBeNull();
  });

  it("a disposed file no longer satisfies a checklist item if the candidate is reopened", async () => {
    await policy(1);
    const c = await candidate({ stage: "offboarded", closedAt: yearsAgo(3) });
    const d = await docFor(c._id);
    await M.Doc.updateOne({ _id: d.id }, { $set: { verification: "verified" } });
    await R.disposeDocuments(admin, [d.id], "Counsel approval ref CA-5");
    await M.Candidate.updateOne({ _id: c._id }, { $set: { stage: "active", closedAt: null } });
    const stats = await D.documentStats(admin as never);
    expect(stats.missing).toBeGreaterThan(0); // passport is missing again, not silently "verified"
  });
});
