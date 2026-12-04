/** PURE access-review rules: which accounts deserve a closer look, and whether a review is due. */

export const ACCESS_REVIEW_INTERVAL_DAYS = 90;
export const DORMANT_DAYS = 60;

export type AccessFlag = "super_admin" | "sensitive_grants" | "never_signed_in" | "dormant" | "invite_expired" | "disabled";

export const ACCESS_FLAG_LABELS: Record<AccessFlag, string> = {
  super_admin: "Super Admin",
  sensitive_grants: "Sensitive-field access granted",
  never_signed_in: "Never signed in",
  dormant: `No sign-in for ${DORMANT_DAYS}+ days`,
  invite_expired: "Invite expired",
  disabled: "Disabled",
};

export interface ReviewableUser {
  role: string;
  active: boolean;
  extraPermissions: string[];
  lastLoginAt?: Date | string | null;
  createdAt: Date | string;
  inviteTokenHash?: string | null;
  inviteExpiresAt?: Date | string | null;
  inviteAcceptedAt?: Date | string | null;
}

export function accessFlags(u: ReviewableUser, now = new Date()): AccessFlag[] {
  const t = now.getTime();
  const flags: AccessFlag[] = [];
  if (u.role === "super_admin") flags.push("super_admin");
  if (u.extraPermissions.some((p) => p.startsWith("sensitive."))) flags.push("sensitive_grants");
  if (!u.active) flags.push("disabled");
  const pending = !!u.inviteTokenHash && !u.inviteAcceptedAt; // an accepted invite is just a user
  if (pending && (!u.inviteExpiresAt || new Date(u.inviteExpiresAt).getTime() < t)) flags.push("invite_expired");
  if (u.active && !pending) {
    if (!u.lastLoginAt) {
      if (t - new Date(u.createdAt).getTime() > 7 * 86_400_000) flags.push("never_signed_in");
    } else if (t - new Date(u.lastLoginAt).getTime() > DORMANT_DAYS * 86_400_000) flags.push("dormant");
  }
  return flags;
}

/** Flags that need attention (being a Super Admin is informational, not a problem). */
export const NEEDS_ATTENTION: AccessFlag[] = ["sensitive_grants", "never_signed_in", "dormant", "invite_expired"];
export const needsAttention = (flags: AccessFlag[]) => flags.some((f) => NEEDS_ATTENTION.includes(f));

export interface ReviewDue {
  state: "never" | "ok" | "due_soon" | "overdue";
  daysSince: number | null;
  nextDueOn: string | null;
}

export function reviewDue(lastReviewedAt: Date | string | null | undefined, now = new Date(), intervalDays = ACCESS_REVIEW_INTERVAL_DAYS): ReviewDue {
  if (!lastReviewedAt) return { state: "never", daysSince: null, nextDueOn: null };
  const last = new Date(lastReviewedAt).getTime();
  const daysSince = Math.floor((now.getTime() - last) / 86_400_000);
  const next = new Date(last + intervalDays * 86_400_000).toISOString().slice(0, 10);
  const left = intervalDays - daysSince;
  return { state: left < 0 ? "overdue" : left <= 14 ? "due_soon" : "ok", daysSince, nextDueOn: next };
}
