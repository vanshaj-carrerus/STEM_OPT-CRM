import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clearCollections, startTestDb, stopTestDb } from "../helpers/db";

/**
 * Super Admin user management against a SCRATCH database: invite → accept, resend, expiry, delete with work hand-over,
 * soft delete + restore, profile edits — all permission-checked and audited. E-mail goes to the in-memory dev outbox
 * (never a real server), which is how the tests read the invite link.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
let A: typeof import("@/lib/users/admin");
let M: { User: any; Session: any; Candidate: any; Audit: any; EmergencyPayrollItem: any };
let mail: typeof import("@/lib/mail");
let pw: typeof import("@/lib/auth/password");
let directory: typeof import("@/lib/users/directory");

beforeAll(async () => {
  await startTestDb();
  A = await import("@/lib/users/admin");
  mail = await import("@/lib/mail");
  pw = await import("@/lib/auth/password");
  directory = await import("@/lib/users/directory");
  M = {
    User: (await import("@/lib/db/models/user")).User,
    Session: (await import("@/lib/db/models/session")).Session,
    Candidate: (await import("@/lib/db/models/candidate")).Candidate,
    Audit: (await import("@/lib/db/models/audit")).AuditEvent,
    EmergencyPayrollItem: (await import("@/lib/db/models/emergency-payroll-item")).EmergencyPayrollItem,
  };
});
afterAll(stopTestDb);

let admin: { id: string; role: "super_admin"; email: string; name: string };
beforeEach(async () => {
  await clearCollections();
  mail.devOutbox.length = 0;
  const u = await M.User.create({ name: "Root Admin", email: "root@test.example", role: "super_admin", passwordHash: "x", emailVerified: true, lastLoginAt: new Date() });
  admin = { id: String(u._id), role: "super_admin", email: u.email, name: u.name };
});

const STRONG = "Str0ng!Passw0rd#1";
const tokenFromMail = () => {
  const m = mail.devOutbox.at(-1)!.text.match(/token=([A-Za-z0-9_%-]+)/);
  if (!m) throw new Error("no invite link in the last e-mail");
  return decodeURIComponent(m[1]);
};
const invite = (over: Record<string, unknown> = {}) => A.inviteUser(admin as any, { name: "New Person", email: "New.Person@Test.Example", role: "compliance_associate", ...over } as any);

describe("invite and accept", () => {
  it("creates the account, e-mails a single-use link and stores only a HASH of the token", async () => {
    const r = await invite();
    expect(r).toMatchObject({ email: "new.person@test.example", emailed: true, restored: false });
    expect(r.inviteUrl).toBeUndefined(); // never shown to the admin when the e-mail went out
    expect(mail.devOutbox.at(-1)!.to).toBe("new.person@test.example");
    const token = tokenFromMail();
    const u = await M.User.findOne({ email: "new.person@test.example" }).lean();
    expect(u.inviteTokenHash).toBeTruthy();
    expect(u.inviteTokenHash).not.toContain(token);
    expect(u.mustChangePassword).toBe(true);
    expect(await pw.verifyPassword("anything", u.passwordHash)).toBe(false); // nobody can sign in before accepting
    expect(await A.lookupInvite(token)).toMatchObject({ ok: true, email: "new.person@test.example", role: "compliance_associate" });
  });

  it("accepting sets the password and marks the invite accepted — but the link keeps working until it expires", async () => {
    await invite();
    const token = tokenFromMail();
    await expect(A.acceptInvite(token, "weak")).rejects.toThrow(/Password needs/);
    await A.acceptInvite(token, STRONG);
    const u = await M.User.findOne({ email: "new.person@test.example" }).lean();
    expect(await pw.verifyPassword(STRONG, u.passwordHash)).toBe(true);
    expect(u).toMatchObject({ mustChangePassword: false, emailVerified: true });
    expect(u.inviteAcceptedAt).toBeInstanceOf(Date);
    expect(u.inviteTokenHash).toBeTruthy(); // NOT consumed
    expect(A.inviteStateOf(u)).toBe("none"); // shown as a normal active user, not "Invited"
    expect(await A.lookupInvite(token)).toMatchObject({ ok: true, accepted: true });
  });

  it("the link can be opened and used several times within its 7 days (e.g. a mistyped password or a closed tab)", async () => {
    await invite();
    const token = tokenFromMail();
    for (let i = 0; i < 3; i++) expect((await A.lookupInvite(token)).ok).toBe(true); // just opening it never uses it up
    await A.acceptInvite(token, STRONG);
    await A.acceptInvite(token, "An0ther!Passw0rd#2"); // second use works
    const u = await M.User.findOne({ email: "new.person@test.example" }).lean();
    expect(await pw.verifyPassword("An0ther!Passw0rd#2", u.passwordHash)).toBe(true);
    expect(await pw.verifyPassword(STRONG, u.passwordHash)).toBe(false); // the latest password wins
    expect(u.inviteLastUsedAt).toBeInstanceOf(Date);
    const rows = await M.Audit.find({ entityType: "user", entityId: String(u._id), action: "password_change" }).sort({ createdAt: 1 }).lean();
    expect(rows.map((r: any) => r.summary)).toEqual([expect.stringMatching(/accepted their invite/), expect.stringMatching(/again/)]);
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it("a used link still dies on day 7, and using it ends the user's other sessions", async () => {
    const r = await invite();
    const token = tokenFromMail();
    await M.Session.create({ userId: r.userId, tokenHash: "old-session", stage: "active", expiresAt: new Date(Date.now() + 3600_000), idleExpiresAt: new Date(Date.now() + 1800_000) });
    await A.acceptInvite(token, STRONG);
    expect(await M.Session.countDocuments({ userId: r.userId })).toBe(0);
    await M.User.updateOne({ _id: r.userId }, { $set: { inviteExpiresAt: new Date(Date.now() - 1000) } });
    expect(await A.lookupInvite(token)).toEqual({ ok: false, reason: "expired" });
    await expect(A.acceptInvite(token, STRONG)).rejects.toMatchObject({ code: "expired" });
  });

  it("deleting the user cancels the link immediately, even if it was already used", async () => {
    const r = await invite();
    const token = tokenFromMail();
    await A.acceptInvite(token, STRONG);
    await A.deleteUser(admin as any, r.userId);
    expect(await A.lookupInvite(token)).toEqual({ ok: false, reason: "invalid" });
    await expect(A.acceptInvite(token, STRONG)).rejects.toMatchObject({ code: "invalid" });
  });

  it("an expired invite is refused with a clear reason", async () => {
    await invite();
    const token = tokenFromMail();
    await M.User.updateOne({ email: "new.person@test.example" }, { $set: { inviteExpiresAt: new Date(Date.now() - 1000) } });
    expect(await A.lookupInvite(token)).toEqual({ ok: false, reason: "expired" });
    await expect(A.acceptInvite(token, STRONG)).rejects.toMatchObject({ code: "expired" });
  });

  it("resending invalidates the earlier link; an accepted user cannot be re-invited this way", async () => {
    const r = await invite();
    const first = tokenFromMail();
    await A.resendInvite(admin as any, r.userId);
    const second = tokenFromMail();
    expect(second).not.toBe(first);
    expect(await A.lookupInvite(first)).toEqual({ ok: false, reason: "invalid" });
    expect((await A.lookupInvite(second)).ok).toBe(true);
    await A.acceptInvite(second, STRONG);
    await expect(A.resendInvite(admin as any, r.userId)).rejects.toThrow(/already accepted/);
  });

  it("only a Super Admin may invite; duplicates are refused; roles are validated", async () => {
    const mgr = { id: "m", role: "compliance_manager" } as any;
    await expect(A.inviteUser(mgr, { name: "X Y", email: "x@y.test", role: "auditor" })).rejects.toThrow(/permission/i);
    await invite();
    await expect(invite()).rejects.toMatchObject({ code: "duplicate", status: 409 });
    await expect(invite({ email: "c@test.example", role: "candidate_portal" })).rejects.toThrow(/valid role/);
    await expect(invite({ email: "not-an-email" })).rejects.toThrow(/valid email/);
  });

  it("an admin can add another Super Admin", async () => {
    await invite({ email: "second.admin@test.example", name: "Second Admin", role: "super_admin" });
    expect((await M.User.findOne({ email: "second.admin@test.example" }).lean()).role).toBe("super_admin");
    await A.acceptInvite(tokenFromMail(), "simple-admin-pw"); // system admins are exempt from the complexity rule (8+ chars)
  });

  it("invite, accept and delete are audit-logged and never contain a token or password hash", async () => {
    const r = await invite();
    const token = tokenFromMail();
    await A.acceptInvite(token, STRONG);
    await A.deleteUser(admin as any, r.userId);
    const rows = await M.Audit.find({ entityType: "user" }).lean();
    expect(rows.some((e: any) => e.action === "create")).toBe(true);
    expect(rows.some((e: any) => e.action === "password_change")).toBe(true);
    expect(rows.some((e: any) => e.action === "delete")).toBe(true);
    const blob = JSON.stringify(rows);
    expect(blob).not.toContain(token);
    expect(blob).not.toMatch(/\$argon|scrypt|passwordHash":"[^[]/);
  });
});

describe("delete, hand-over and restore", () => {
  const seedOwner = async (name = "Worker One") => {
    const r = await invite({ name, email: `${name.replace(/\s/g, "").toLowerCase()}@test.example` });
    await A.acceptInvite(tokenFromMail(), STRONG);
    await M.User.updateOne({ _id: r.userId }, { $set: { lastLoginAt: new Date() } });
    return r.userId as string;
  };
  const seedCandidate = (ownerId: string, n = 1) =>
    M.Candidate.create({ candidateCode: `CND-${n}-${Math.random()}`, legalName: `Cand ${n}`, email: `c${n}@x.test`, emailLower: `c${n}@x.test`, authType: "OPT", ownerId });

  it("you cannot delete yourself, and the last active Super Admin cannot be deleted", async () => {
    await expect(A.deleteUser(admin as any, admin.id)).rejects.toMatchObject({ code: "self" });
    const other = await M.User.create({ name: "Other Admin", email: "other@test.example", role: "super_admin", passwordHash: "x", lastLoginAt: new Date() });
    await A.deleteUser(admin as any, String(other._id)); // fine: root remains
    const secondActor = { ...admin, id: "someone-else" };
    await expect(A.deleteUser(secondActor as any, admin.id)).rejects.toMatchObject({ code: "last_admin" });
  });

  it("a user who owns work cannot be deleted until it is handed to an eligible person", async () => {
    const id = await seedOwner();
    await seedCandidate(id, 1);
    await seedCandidate(id, 2);
    await expect(A.deleteUser(admin as any, id)).rejects.toMatchObject({ code: "needs_reassign", details: { candidates: 2 } });
    const payroll = await M.User.create({ name: "Pay Roll", email: "pay@test.example", role: "payroll_preparer", passwordHash: "x" });
    await expect(A.deleteUser(admin as any, id, { reassignToId: String(payroll._id) })).rejects.toThrow(/Super Admin or a Compliance/);
    const res = await A.deleteUser(admin as any, id, { reassignToId: admin.id });
    expect(res).toMatchObject({ mode: "deleted", reassigned: { candidates: 2 } });
    expect(await M.Candidate.countDocuments({ ownerId: admin.id })).toBe(2);
    expect(await M.Candidate.countDocuments({ ownerId: id })).toBe(0);
  });

  it("deleting ends sessions, blocks sign-in, hides the user from pickers and keeps the row for audit history", async () => {
    const id = await seedOwner();
    await M.Session.create({ userId: id, tokenHash: "h1", stage: "active", expiresAt: new Date(Date.now() + 3600_000), idleExpiresAt: new Date(Date.now() + 1800_000) });
    await A.deleteUser(admin as any, id);
    const u = await M.User.findById(id).lean();
    expect(u).toMatchObject({ active: false });
    expect(u.deletedAt).toBeTruthy();
    expect(u.deletedBy).toBe(admin.id);
    expect(await M.Session.countDocuments({ userId: id })).toBe(0);
    expect((await directory.listAssignableUsers()).some((x) => x.id === id)).toBe(false);
    await expect(A.deleteUser(admin as any, id)).rejects.toMatchObject({ status: 404 }); // already deleted
  });

  it("a pending (never-accepted) invite is removed outright when revoked", async () => {
    const r = await invite({ email: "pending@test.example" });
    const res = await A.deleteUser(admin as any, r.userId);
    expect(res.mode).toBe("removed");
    expect(await M.User.findById(r.userId)).toBeNull();
    await invite({ email: "pending@test.example" }); // the address is free again
  });

  it("a deleted user can be restored by inviting the same e-mail: same id, fresh password, old grants cleared", async () => {
    const id = await seedOwner("Return Person");
    await M.User.updateOne({ _id: id }, { $set: { extraPermissions: ["sensitive.sevis.view"] } });
    await A.deleteUser(admin as any, id);
    const r = await A.inviteUser(admin as any, { name: "Return Person", email: "returnperson@test.example", role: "compliance_manager" });
    expect(r).toMatchObject({ restored: true, userId: id });
    const u = await M.User.findById(id).lean();
    expect(u).toMatchObject({ active: true, role: "compliance_manager", extraPermissions: [], deletedAt: null });
    expect(await pw.verifyPassword(STRONG, u.passwordHash)).toBe(false); // old password is gone
    await A.acceptInvite(tokenFromMail(), STRONG);
  });

  it("people who escalated to a deleted team lead no longer point at them", async () => {
    const lead = await seedOwner("Lead Person");
    const r = await invite({ email: "report@test.example", name: "Report Person", teamLeadId: lead });
    await A.deleteUser(admin as any, lead);
    expect((await M.User.findById(r.userId).lean()).teamLeadId).toBeNull();
  });
});

describe("profile edits", () => {
  it("changes name / e-mail / time zone, refuses duplicates and bad values, and a new e-mail signs the user out", async () => {
    const a = await invite({ email: "a@test.example", name: "Aaa Person" });
    await invite({ email: "b@test.example", name: "Bbb Person" });
    await A.acceptInvite(tokenFromMail(), STRONG);
    await M.Session.create({ userId: a.userId, tokenHash: "s1", stage: "active", expiresAt: new Date(Date.now() + 3600_000), idleExpiresAt: new Date(Date.now() + 1800_000) });
    await expect(A.updateUserProfile(admin as any, a.userId, { name: "Aaa Person", email: "b@test.example", timezone: "America/Chicago" })).rejects.toMatchObject({ code: "duplicate" });
    await expect(A.updateUserProfile(admin as any, a.userId, { name: "Aaa Person", email: "a@test.example", timezone: "Mars/Olympus" })).rejects.toThrow(/time zone/i);
    await A.updateUserProfile(admin as any, a.userId, { name: "Aaa Renamed", email: "a@test.example", timezone: "America/Chicago" });
    expect(await M.Session.countDocuments({ userId: a.userId })).toBe(1); // name/timezone change keeps the session
    await A.updateUserProfile(admin as any, a.userId, { name: "Aaa Renamed", email: "a2@test.example", timezone: "America/Chicago" });
    expect(await M.Session.countDocuments({ userId: a.userId })).toBe(0); // e-mail change ends sessions
    const u = await M.User.findById(a.userId).lean();
    expect(u).toMatchObject({ name: "Aaa Renamed", email: "a2@test.example", timezone: "America/Chicago" });
    const aud = await M.Audit.find({ entityId: a.userId, action: "update" }).lean();
    expect(aud.length).toBeGreaterThanOrEqual(2);
  });
});
