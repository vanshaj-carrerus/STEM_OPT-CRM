import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startTestDb, stopTestDb } from "../helpers/db";

// The mailer is made to fail so we can prove the invite flow degrades safely.
vi.mock("@/lib/mail", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/mail")>();
  return { ...real, sendMail: vi.fn().mockRejectedValue(new real.MailError("network", "Could not reach the mail server (ETIMEDOUT).")) };
});

describe("invite when e-mail delivery fails", () => {
  beforeAll(startTestDb);
  afterAll(stopTestDb);

  it("keeps the account, reports the problem, and hands the one-time link to the admin instead of losing it", async () => {
    const { inviteUser, lookupInvite } = await import("@/lib/users/admin");
    const { User } = await import("@/lib/db/models/user");
    const { AuditEvent } = await import("@/lib/db/models/audit");
    const admin = { id: "root", role: "super_admin", email: "root@x.test", name: "Root" } as never;
    const r = await inviteUser(admin, { name: "Offline Person", email: "offline@test.example", role: "auditor" });
    expect(r.emailed).toBe(false);
    expect(r.emailError).toMatch(/mail server/);
    expect(r.inviteUrl).toMatch(/\/accept-invite\?token=/);
    expect(await User.exists({ email: "offline@test.example" })).toBeTruthy();
    const token = decodeURIComponent(new URL(r.inviteUrl!).searchParams.get("token")!);
    expect((await lookupInvite(token)).ok).toBe(true); // the link the admin received really works
    expect(await AuditEvent.countDocuments({ entityType: "user", summary: /Invite e-mail .* failed/ })).toBe(1);
  });
});
