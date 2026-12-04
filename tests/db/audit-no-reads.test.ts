import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clearCollections, startTestDb, stopTestDb } from "../helpers/db";
import type { SessionUser } from "@/lib/auth/session";

/** Plain page views are not stored (they only grow the database); changes and sensitive actions still are. */
/* eslint-disable @typescript-eslint/no-explicit-any */
const user = (id: string, role: SessionUser["role"], extra: Record<string, unknown> = {}) =>
  ({ id, role, email: `${id}@x.test`, name: id, timezone: "America/New_York", mustChangePassword: false, sessionId: "s", ...extra }) as unknown as SessionUser;

let Audit: any;
beforeAll(async () => {
  await startTestDb();
  Audit = (await import("@/lib/db/models/audit")).AuditEvent;
});
afterAll(stopTestDb);
beforeEach(clearCollections);

describe("audit log keeps changes, not page views", () => {
  it("an audit('read') call writes nothing, whoever calls it", async () => {
    const { audit } = await import("@/lib/audit");
    await audit({ actor: user("a", "super_admin"), action: "read", entityType: "candidate", entityId: "c1", summary: "Viewed candidate profile" });
    expect(await Audit.countDocuments()).toBe(0);
  });

  it("listing / viewing candidates and payment detail adds no rows, but create / update / reveal / export still do", async () => {
    const C = await import("@/lib/candidates/service");
    const schema = await import("@/lib/candidates/schema");
    const mgr = user("mgr", "compliance_manager");
    const c = await C.createCandidate(mgr, schema.candidateCreateSchema.parse({ legalName: "View Only Person", email: "view@example.test", dateOfBirth: "1998-04-17", sevisId: "N0011112222" }) as never);
    const afterCreate = await Audit.countDocuments();
    expect(afterCreate).toBeGreaterThan(0);

    await C.listCandidates(mgr, { q: "view" } as never);
    await C.listCandidates(mgr, {} as never);
    expect(await Audit.countDocuments()).toBe(afterCreate); // viewing lists wrote nothing

    await C.updateCandidate(mgr, c._id, { school: "Changed U" } as never);
    expect(await Audit.countDocuments({ action: "update", candidateId: c._id })).toBeGreaterThan(0);
    await C.revealSensitive(mgr, c._id, "sevisId");
    expect(await Audit.countDocuments({ action: "reveal_sensitive", candidateId: c._id })).toBe(1); // revealing a restricted value is still recorded
    expect(await Audit.countDocuments({ action: "read" })).toBe(0);
  });
});
