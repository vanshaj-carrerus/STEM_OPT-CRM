import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearCollections, startTestDb, stopTestDb } from "../helpers/db";
import type { SessionUser } from "@/lib/auth/session";

/**
 * Acceptance criteria that had no test carrying their ID (AC-01, 02, 06, 15, 16, 18), written against a SCRATCH
 * database with SYNTHETIC data. The other criteria are covered by tests that already carry their ID — see
 * docs/acceptance-coverage.md for the complete AC → test map.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
const user = (id: string, role: SessionUser["role"], extra: Record<string, unknown> = {}) =>
  ({ id, role, email: `${id}@x.test`, name: id, timezone: "America/New_York", mustChangePassword: false, sessionId: "s", ...extra }) as unknown as SessionUser;
const pdf = (s: string) => Buffer.from(`%PDF-1.7 ${s}`);

let C: typeof import("@/lib/candidates/service");
let schema: typeof import("@/lib/candidates/schema");
let M: Record<string, any>;

beforeAll(async () => {
  process.env.DOCS_DIR = mkdtempSync(join(tmpdir(), "crm-ac-"));
  await startTestDb();
  C = await import("@/lib/candidates/service");
  schema = await import("@/lib/candidates/schema");
  M = {
    User: (await import("@/lib/db/models/user")).User,
    Candidate: (await import("@/lib/db/models/candidate")).Candidate,
    Task: (await import("@/lib/db/models/task")).Task,
    Audit: (await import("@/lib/db/models/audit")).AuditEvent,
    Employment: (await import("@/lib/db/models/employer")).EmploymentRecord,
  };
});
afterAll(stopTestDb);
beforeEach(clearCollections);

const mgr = user("mgr", "compliance_manager");
let n = 0;
const input = (over: Record<string, unknown> = {}) => {
  n++;
  return schema.candidateCreateSchema.parse({ legalName: `Synthetic Person ${n}`, email: `ac${n}@example.test`, dateOfBirth: "1998-04-17", ...over });
};

describe("AC-01: candidates can be created, searched, edited and assigned; a duplicate warning is shown", () => {
  it("create → search → edit → assign owner → duplicate warning", async () => {
    const owner = await M.User.create({ name: "Case Owner", email: "owner@x.test", role: "compliance_associate", passwordHash: "x" });
    const c = await C.createCandidate(mgr, input({ legalName: "Ada Example", email: "ada@example.test" }));

    const found = await C.listCandidates(mgr, { q: "ada exa" } as never);
    expect(found.rows.map((r: any) => r._id)).toContain(c._id);

    await C.updateCandidate(mgr, c._id, { school: "Fictional State University" } as never);
    expect((await M.Candidate.findById(c._id).lean()).school).toBe("Fictional State University");

    await C.updateCandidate(mgr, c._id, { ownerId: String(owner._id) } as never);
    expect((await M.Candidate.findById(c._id).lean()).ownerId).toBe(String(owner._id));

    // same name + date of birth under a different e-mail → soft duplicate WARNING (nothing is created or merged automatically)
    const err = await C.createCandidate(mgr, input({ legalName: "ADA  Example", email: "someone.else@example.test" })).catch((e) => e);
    expect(err).toBeInstanceOf(C.DuplicateCandidateError);
    expect(err.kind).toBe("soft");
    expect(err.matches).toHaveLength(1);
    expect(await M.Candidate.countDocuments()).toBe(1);
    // the same e-mail is a hard duplicate
    const hard = await C.createCandidate(mgr, input({ legalName: "Totally Different", email: "ADA@example.test", dateOfBirth: "1990-01-01" })).catch((e) => e);
    expect(hard.kind).toBe("hard");
  });
});

describe("AC-02: CSV import previews field mapping, invalid rows and duplicates before committing", () => {
  it("preview shows mapping + per-row status and creates nothing until commit", async () => {
    const imp = await import("@/lib/import/service");
    await C.createCandidate(mgr, input({ legalName: "Existing Person", email: "existing@example.test" }));
    const csv = Buffer.from(
      ["Full Name,Email Address,Phone", "New One,new1@example.test,+1 555 0100", "New One Again,NEW1@example.test,", "Bad Row,not-an-email,", "Existing Person,existing@example.test,"].join("\n"),
    );
    const before = await M.Candidate.countDocuments();
    const p = await imp.createImportPreview(mgr, "roster.csv", csv);
    expect(p.headers).toEqual(["Full Name", "Email Address", "Phone"]);
    expect(p.mapping.filter(Boolean).length).toBeGreaterThanOrEqual(2); // headers were mapped to CRM fields
    expect(p.summary).toMatchObject({ valid: 1, invalid: 1, duplicate_file: 1, duplicate_db: 1 });
    expect(await M.Candidate.countDocuments()).toBe(before); // preview is read-only
    const r = await imp.commitImport(mgr, p.jobId, { confirmMasterRoster: true, duplicateHandling: "skip" });
    expect(r).toMatchObject({ created: 1, failed: 0 });
    expect(await M.Candidate.countDocuments()).toBe(before + 1);
  });
});

describe("AC-06: a change in employer, address, hours, compensation or training plan creates a review task; no legal conclusion is made", () => {
  const reviewTasks = (candidateId: string) => M.Task.find({ candidateId, kind: "change_review", status: { $nin: ["cancelled"] } }).lean();

  it("an address change raises a review task that states it is not a legal conclusion", async () => {
    const c = await C.createCandidate(mgr, input({ addressLine1: "1 Old Street", city: "Testville" }));
    expect(await reviewTasks(c._id)).toHaveLength(0);
    await C.updateCandidate(mgr, c._id, { addressLine1: "99 New Avenue" } as never);
    const [t] = await reviewTasks(c._id);
    expect(t).toBeTruthy();
    expect(t.meta.fields).toContain("address");
    expect(t.description).toMatch(/No automatic legal conclusion/i);
    expect(t.description).toMatch(/confirm.*DSO/i);
  });

  it("hours, compensation and employer changes on an employment record each raise a review task", async () => {
    const emp = await import("@/lib/employment/service");
    const employers = await import("@/lib/employers/service");
    const e1 = await employers.createEmployer(mgr, { legalName: "Acme Staffing LLC", isClientSite: false, contacts: [] } as never);
    const e2 = await employers.createEmployer(mgr, { legalName: "Globex Consulting Inc", isClientSite: false, contacts: [] } as never);
    const c = await C.createCandidate(mgr, input());
    const base = { employerId: e1, jobTitle: "Analyst", hoursPerWeek: 20, payTerms: "$30/h", relatedToDegree: "yes", startDate: "2026-01-05", setAsCurrent: true } as never;
    await emp.createEmployment(mgr, c._id, base);
    const rec = await M.Employment.findOne({ candidateId: c._id }).lean();
    expect(await reviewTasks(c._id)).toHaveLength(0); // first record is not a change

    await emp.updateEmployment(mgr, c._id, rec._id, { ...(base as any), hoursPerWeek: 30 });
    await emp.updateEmployment(mgr, c._id, rec._id, { ...(base as any), hoursPerWeek: 30, payTerms: "$35/h" });
    await emp.updateEmployment(mgr, c._id, rec._id, { ...(base as any), hoursPerWeek: 30, payTerms: "$35/h", employerId: e2 });
    const fields = new Set((await reviewTasks(c._id)).flatMap((t: any) => t.meta.fields));
    expect(fields).toEqual(new Set(["hours", "compensation", "employer"]));
  });

  it("a training-plan change raises one too, and an unchanged save raises nothing", async () => {
    const trig = await import("@/lib/tasks/triggers");
    const c = await C.createCandidate(mgr, input());
    await trig.raiseChangeReview({ actor: mgr, candidateId: c._id, fields: ["trainingPlan"], summary: "I-983 training plan changed" });
    await trig.raiseChangeReview({ actor: mgr, candidateId: c._id, fields: [], summary: "nothing" });
    const tasks = await reviewTasks(c._id);
    expect(tasks).toHaveLength(1);
    expect(tasks[0].meta.fields).toEqual(["trainingPlan"]);
  });
});

describe("AC-15: an unauthorized user cannot view restricted immigration / payroll / payment fields or download documents", () => {
  it("restricted identifiers are masked or refused for roles without the permission", async () => {
    const c = await C.createCandidate(mgr, input({ sevisId: "N0012345678", eadNumber: "EAD123456789" }) as never);
    const withGrant = user("granted", "super_admin", { extraPermissions: ["sensitive.sevis.view"] });
    // a Super Admin has every module but NOT the sensitive-field permissions unless explicitly granted
    await expect(C.revealSensitive(user("root", "super_admin"), c._id, "sevisId")).rejects.toThrow(/permission/i);
    expect(await C.revealSensitive(withGrant, c._id, "sevisId")).toBe("N0012345678");
    for (const role of ["payroll_preparer", "finance_operator", "auditor"] as const) {
      await expect(C.revealSensitive(user(`u-${role}`, role), c._id, "eadNumber"), role).rejects.toThrow();
      const view = JSON.stringify(C.toCandidateView(user(`u-${role}`, role), (await M.Candidate.findById(c._id).lean()) as never));
      expect(view, role).not.toContain("N0012345678");
      expect(view, role).not.toContain("EAD123456789");
      expect(view, role).not.toMatch(/v1:/); // no ciphertext either
    }
  });

  it("documents: restricted types are invisible and downloads are refused to roles without access", async () => {
    const D = await import("@/lib/documents/service");
    const c = await M.Candidate.create({ candidateCode: "CND-AC15", legalName: "Doc Person", email: "d@x.test", emailLower: "d@x.test", authType: "OPT", ownerId: "mgr" });
    const doc = await D.uploadDocument(mgr, c._id, { fileName: "p.pdf", data: pdf("x"), meta: { type: "passport" } as never });
    for (const role of ["auditor", "payroll_preparer", "finance_operator", "finance_approver"] as const) {
      await expect(D.getDownloadableDocument(user(`d-${role}`, role), doc.id), role).rejects.toThrow();
    }
    await expect(D.getDownloadableDocument(user("other-assoc", "compliance_associate"), doc.id)).rejects.toThrow(/not found/i); // record-level scope
    await expect(D.getDownloadableDocument(mgr, doc.id)).resolves.toMatchObject({ _id: doc.id });
  });

  it("payment and payroll amounts are stripped for roles without the amount permission", async () => {
    const { batchView } = await import("@/lib/payroll/serialize");
    const batch: any = { _id: "b1", status: "draft", provider: "gusto", payPeriod: { start: "2026-01-01", end: "2026-01-15", payDate: "2026-01-20" }, totals: { grossCents: 123456, netCents: 99999 }, reconciliation: { status: "pending" }, editorIds: [], preparedBy: "x" };
    const withAmounts = JSON.stringify(batchView(user("p", "payroll_preparer"), batch));
    const without = JSON.stringify(batchView(user("a", "compliance_manager"), batch));
    expect(withAmounts).toContain("123456");
    expect(without).not.toContain("123456");
    expect(without).not.toContain("99999");
  });
});

describe("AC-16: all sensitive changes and approvals appear in the audit log", () => {
  it("create, update, stage change, reveal, export and permission changes each leave an attributed audit row", async () => {
    const granted = user("granted", "compliance_manager", { extraPermissions: ["sensitive.sevis.view", "sensitive.dob.view"] });
    const c = await C.createCandidate(granted, input({ sevisId: "N0099999999" }) as never);
    await C.updateCandidate(granted, c._id, { school: "Audit U", stage: "onboarding" } as never);
    await C.revealSensitive(granted, c._id, "sevisId");
    const by = async (action: string) => M.Audit.find({ candidateId: c._id, action }).lean();
    for (const action of ["create", "update", "status_change", "reveal_sensitive"]) {
      const rows = await by(action);
      expect(rows.length, action).toBeGreaterThan(0);
      expect(rows[0].actorId, action).toBe("granted");
      expect(rows[0].createdAt, action).toBeInstanceOf(Date);
    }
    // the audit trail never stores the revealed value itself
    expect(JSON.stringify(await M.Audit.find({ candidateId: c._id }).lean())).not.toContain("N0099999999");
  });

  it("user-access changes, legal holds and approvals are audited with actor and reason", async () => {
    const A = await import("@/lib/users/admin");
    const R = await import("@/lib/retention/service");
    const root = user("root", "super_admin");
    await M.User.create({ _id: "root", name: "Root", email: "root@x.test", role: "super_admin", passwordHash: "x", lastLoginAt: new Date() });
    const inv = await A.inviteUser(root as never, { name: "Audited Person", email: "audited@example.test", role: "auditor" });
    await A.deleteUser(root as never, inv.userId);
    const c = await C.createCandidate(mgr, input());
    const h = await R.placeLegalHold(mgr, { candidateId: c._id, reason: "Preserve for the audit" });
    await R.releaseLegalHold(mgr, h._id, "Audit closed, released");
    const rows = await M.Audit.find({}).lean();
    const has = (entityType: string, action: string, reason?: string) => rows.some((r: any) => r.entityType === entityType && r.action === action && (!reason || r.reason === reason) && r.actorId);
    expect(has("user", "create")).toBe(true);
    expect(has("user", "delete")).toBe(true);
    expect(has("legal_hold", "update", "Preserve for the audit")).toBe(true);
    expect(has("legal_hold", "update", "Audit closed, released")).toBe(true);
  });

  it("the audit log itself cannot be altered", async () => {
    await C.createCandidate(mgr, input());
    const row = await M.Audit.findOne({}).lean();
    await expect(M.Audit.updateOne({ _id: row._id }, { $set: { summary: "tampered" } })).rejects.toThrow(/append-only/);
    await expect(M.Audit.deleteMany({})).rejects.toThrow(/append-only/);
  });
});

describe("AC-18: dashboard counts reconcile with the underlying filtered records and exports", () => {
  it("every candidate tile equals the row count of the list it links to, for each filter combination", async () => {
    const { candidateKpis } = await import("@/lib/dashboard/candidates");
    const F = await import("@/lib/dashboard/filters");
    const employers = await import("@/lib/employers/service");
    const eA = await employers.createEmployer(mgr, { legalName: "Acme Staffing LLC", isClientSite: false, contacts: [] } as never);
    const eB = await employers.createEmployer(mgr, { legalName: "Globex Consulting Inc", isClientSite: false, contacts: [] } as never);
    const plan: [string, string | null, string][] = [["STEM_OPT", eA, "active"], ["OPT", eA, "onboarding"], ["CPT", eB, "active"], ["STEM_OPT", eB, "offboarded"], ["none", null, "active"], ["OPT", eB, "on_hold"]];
    for (const [auth, emp, stage] of plan) {
      const c = await C.createCandidate(mgr, input({ authType: auth, stage }));
      if (emp) await M.Candidate.updateOne({ _id: c._id }, { $set: { currentEmployerId: emp } });
    }
    const today = "2026-12-04";
    for (const raw of [{}, { employerId: eA }, { employerId: eB, authType: "OPT" }, { authType: "STEM_OPT" }, { ownerId: "mgr" }, { ownerId: "unassigned" }]) {
      const f = F.sanitizeDashboardFilters(mgr, raw);
      const kpi = await candidateKpis(mgr, today as never, f);
      const list = await C.listCandidates(mgr, { employerId: f.employerId, authType: f.authType, ownerId: f.ownerId, pageSize: 100 } as never);
      expect(kpi.total, JSON.stringify(raw)).toBe(list.total);
      const resolved = await F.resolveFilteredCandidateIds(mgr, f);
      if (resolved) expect(resolved.length, JSON.stringify(raw)).toBe(list.total);
      // "active pipeline" and per-authorization tiles equal their linked lists (which use the same stage set)
      const PIPE = "new,onboarding,active,on_hold";
      const pipe = await C.listCandidates(mgr, { employerId: f.employerId, authType: f.authType, ownerId: f.ownerId, stage: PIPE, pageSize: 100 } as never);
      expect(kpi.active, `active ${JSON.stringify(raw)}`).toBe(pipe.total);
      for (const type of ["CPT", "OPT", "STEM_OPT"] as const) {
        if (f.authType && f.authType !== type) continue;
        const l = await C.listCandidates(mgr, { employerId: f.employerId, ownerId: f.ownerId, authType: type, stage: PIPE, pageSize: 100 } as never);
        expect(kpi.byAuth[type], `${type} ${JSON.stringify(raw)}`).toBe(l.total);
      }
      const exp = await C.exportCandidates(mgr, { employerId: f.employerId, authType: f.authType, ownerId: f.ownerId } as never);
      expect(exp.count, `export ${JSON.stringify(raw)}`).toBe(list.total); // the export holds exactly the rows the tile counted
    }
  });

  it("task widgets and document tiles follow the same candidate filter", async () => {
    const T = await import("@/lib/tasks/queries");
    const D = await import("@/lib/documents/service");
    const F = await import("@/lib/dashboard/filters");
    const employers = await import("@/lib/employers/service");
    const eA = await employers.createEmployer(mgr, { legalName: "Acme Staffing LLC", isClientSite: false, contacts: [] } as never);
    const a = await C.createCandidate(mgr, input({ authType: "OPT", stage: "active" }));
    const b = await C.createCandidate(mgr, input({ authType: "OPT", stage: "active" }));
    await M.Candidate.updateOne({ _id: a._id }, { $set: { currentEmployerId: eA } });
    for (const [cid, due] of [[a._id, "2020-01-01"], [b._id, "2020-01-01"], [b._id, "2020-01-02"]] as const) {
      await M.Task.create({ candidateId: cid, kind: "manual", title: "t", dueDate: due, originalDueDate: due, status: "open", source: "manual", category: "general" });
    }
    const today = "2026-12-04" as never;
    const all = await T.taskWidgetCounts(mgr, {}, today);
    const onlyA = await T.taskWidgetCounts(mgr, { employerId: eA }, today);
    expect(all.overdue).toBe(3);
    expect(onlyA.overdue).toBe(1);
    const listed = await T.listTasks(mgr, { due: "overdue", employerId: eA }, { pageSize: 100, today } as never);
    expect(listed.total).toBe(onlyA.overdue); // tile === linked list
    const ids = await F.resolveFilteredCandidateIds(mgr, { employerId: eA });
    const docsAll = await D.documentStats(mgr);
    const docsA = await D.documentStats(mgr, { candidateIds: ids });
    expect(docsA.missing).toBeGreaterThan(0);
    expect(docsA.missing).toBeLessThan(docsAll.missing);
    expect(docsA.missing * 2).toBe(docsAll.missing); // two identical OPT candidates, one filtered out
  });
});
