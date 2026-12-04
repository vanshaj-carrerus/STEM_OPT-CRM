import { describe, expect, it } from "vitest";
import { accessFlags, needsAttention, reviewDue } from "@/lib/access-review/rules";

const now = new Date("2026-12-01T00:00:00Z");
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);
const base = { role: "compliance_associate", active: true, extraPermissions: [] as string[], createdAt: daysAgo(200), lastLoginAt: daysAgo(2) };

describe("access review rules", () => {
  it("an ordinary recently-active user has no flags", () => {
    expect(accessFlags(base, now)).toEqual([]);
  });
  it("flags sensitive grants, dormant, never-signed-in, disabled and expired invites", () => {
    expect(accessFlags({ ...base, extraPermissions: ["sensitive.sevis.view"] }, now)).toContain("sensitive_grants");
    expect(accessFlags({ ...base, lastLoginAt: daysAgo(90) }, now)).toContain("dormant");
    expect(accessFlags({ ...base, lastLoginAt: null }, now)).toContain("never_signed_in");
    expect(accessFlags({ ...base, lastLoginAt: null, createdAt: daysAgo(2) }, now)).not.toContain("never_signed_in"); // brand new
    expect(accessFlags({ ...base, active: false }, now)).toContain("disabled");
    expect(accessFlags({ ...base, inviteTokenHash: "h", inviteExpiresAt: daysAgo(1) }, now)).toContain("invite_expired");
    expect(accessFlags({ ...base, inviteTokenHash: "h", inviteExpiresAt: new Date(now.getTime() + 86_400_000) }, now)).toEqual([]); // pending invite is fine
    // a reusable invite link that has expired is irrelevant once the invite was accepted — the person is just a user
    expect(accessFlags({ ...base, inviteTokenHash: "h", inviteExpiresAt: daysAgo(30), inviteAcceptedAt: daysAgo(35) }, now)).not.toContain("invite_expired");
  });
  it("being a Super Admin is informational, not a problem", () => {
    const f = accessFlags({ ...base, role: "super_admin" }, now);
    expect(f).toContain("super_admin");
    expect(needsAttention(f)).toBe(false);
    expect(needsAttention(["dormant"])).toBe(true);
  });
  it("review is due every 90 days: never → overdue → due soon → ok", () => {
    expect(reviewDue(null, now).state).toBe("never");
    expect(reviewDue(daysAgo(10), now).state).toBe("ok");
    expect(reviewDue(daysAgo(80), now).state).toBe("due_soon");
    expect(reviewDue(daysAgo(120), now).state).toBe("overdue");
    expect(reviewDue(daysAgo(10), now).nextDueOn).toBe("2027-02-19");
  });
});
