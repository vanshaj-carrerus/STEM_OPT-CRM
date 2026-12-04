import { describe, expect, it } from "vitest";
import { sanitizeDashboardFilters, hasCandidateFilter, filterQuery, dateStringRange, candidateFilterConditions } from "@/lib/dashboard/filters";
import { matchesTask, buildTaskQuery, type TaskScope } from "@/lib/tasks/filters";
import { buildAuditFilter } from "@/lib/audit/query";

const mgr = { id: "m", role: "compliance_manager" } as never;
const prep = { id: "p", role: "payroll_preparer" } as never;

describe("dashboard filters (shared by every widget)", () => {
  it("keeps valid owner / employer / authorization / dates for a role with immigration access", () => {
    expect(sanitizeDashboardFilters(mgr, { ownerId: "abc-123", employerId: "emp_1", authType: "CPT", from: "2026-01-01", to: "2026-02-01" })).toEqual({
      ownerId: "abc-123", employerId: "emp_1", authType: "CPT", from: "2026-01-01", to: "2026-02-01",
    });
  });
  it("drops employer and authorization for roles without immigration access", () => {
    expect(sanitizeDashboardFilters(prep, { employerId: "emp_1", authType: "CPT", ownerId: "unassigned" })).toEqual({ ownerId: "unassigned" });
  });
  it("rejects malformed values (injection, bad dates, unknown auth types) instead of passing them to queries", () => {
    const f = sanitizeDashboardFilters(mgr, { ownerId: "{$ne:null}", employerId: "x'; drop", authType: "H1B", from: "yesterday", to: "2026-13-99x" });
    expect(f).toEqual({});
  });
  it("swaps a reversed date range", () => {
    expect(sanitizeDashboardFilters(mgr, { from: "2026-05-01", to: "2026-01-01" })).toMatchObject({ from: "2026-01-01", to: "2026-05-01" });
  });
  it("knows when a candidate-level filter is active and builds the matching conditions", () => {
    expect(hasCandidateFilter({ from: "2026-01-01" })).toBe(false);
    expect(hasCandidateFilter({ employerId: "e" })).toBe(true);
    expect(candidateFilterConditions({ ownerId: "unassigned", authType: "OPT", employerId: "e1" })).toEqual([{ ownerId: null }, { authType: "OPT" }, { currentEmployerId: "e1" }]);
  });
  it("tile links carry exactly the active filters", () => {
    expect(filterQuery({ employerId: "e1", from: "2026-01-01" }).toString()).toBe("employerId=e1&from=2026-01-01");
    expect(filterQuery({ employerId: "e1", from: "2026-01-01" }, ["employerId"]).toString()).toBe("employerId=e1");
    expect(dateStringRange({ from: "2026-01-01" })).toEqual({ $gte: "2026-01-01" });
    expect(dateStringRange({})).toBeNull();
  });
});

describe("task filters honour the employer filter in memory and in Mongo identically", () => {
  const scope: TaskScope = { actorId: "m", all: true, candidateIds: [], categories: ["immigration", "general"] };
  const t = { candidateId: "c1", category: "immigration", ownerId: "m", createdBy: "m", status: "open", dueDate: "2026-12-01", kind: "milestone" } as never;
  it("matches only candidates of that employer", () => {
    const ctx = { today: "2026-12-01", scope, candidateEmployer: new Map([["c1", "acme"]]) };
    expect(matchesTask(t, { employerId: "acme" }, ctx)).toBe(true);
    expect(matchesTask(t, { employerId: "globex" }, ctx)).toBe(false);
  });
  it("the Mongo query constrains candidateId to the resolved set", () => {
    const q = buildTaskQuery({ employerId: "acme" }, { today: "2026-12-01", scope }, ["c1", "c2"]);
    expect(JSON.stringify(q)).toContain('"candidateId":{"$in":["c1","c2"]}');
  });
});

describe("audit-event filters", () => {
  it("only accepts known actions and escapes the actor e-mail pattern", () => {
    expect(buildAuditFilter({ action: "delete" })).toEqual({ action: "delete" });
    expect(buildAuditFilter({ action: "drop table" })).toEqual({});
    const f = buildAuditFilter({ actorEmail: "a.b+c@x.test" }) as { actorEmail: { $regex: string } };
    expect(f.actorEmail.$regex).toBe("a\\.b\\+c@x\\.test");
  });
  it("date-only bounds cover the whole day in UTC; garbage dates are ignored", () => {
    const f = buildAuditFilter({ from: "2026-01-01", to: "2026-01-31" }) as { createdAt: { $gte: Date; $lte: Date } };
    expect(f.createdAt.$gte.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(f.createdAt.$lte.toISOString()).toBe("2026-01-31T23:59:59.999Z");
    expect(buildAuditFilter({ from: "not-a-date" })).toEqual({});
  });
});
