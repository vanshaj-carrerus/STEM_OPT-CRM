import { connectDb } from "@/lib/db/connect";
import { User, type IUser } from "@/lib/db/models/user";
import { AccessReview, type IAccessReview } from "@/lib/db/models/access-review";
import { assertCan, type Actor } from "@/lib/rbac/can";
import { audit } from "@/lib/audit";
import { accessFlags, needsAttention, reviewDue, type AccessFlag } from "./rules";

export class AccessReviewError extends Error {
  constructor(message: string, public status = 422) {
    super(message);
    this.name = "AccessReviewError";
  }
}

export interface ReviewRow {
  id: string;
  name: string;
  email: string;
  role: string;
  active: boolean;
  sensitiveGrants: string[];
  lastLoginAt: string | null;
  flags: AccessFlag[];
}

export async function accessReviewOverview(actor: Actor, now = new Date()) {
  assertCan(actor, "admin.users");
  await connectDb();
  const [users, past] = await Promise.all([
    User.find({ deletedAt: null }).sort({ name: 1 }).lean<IUser[]>(),
    AccessReview.find({}).sort({ reviewedAt: -1 }).limit(10).select("-snapshot").lean<Omit<IAccessReview, "snapshot">[]>(),
  ]);
  const rows: ReviewRow[] = users.map((u) => ({
    id: u._id,
    name: u.name,
    email: u.email,
    role: u.role,
    active: u.active,
    sensitiveGrants: u.extraPermissions.filter((p) => p.startsWith("sensitive.")),
    lastLoginAt: u.lastLoginAt ? new Date(u.lastLoginAt).toISOString() : null,
    flags: accessFlags(u, now),
  }));
  return {
    rows,
    flagged: rows.filter((r) => needsAttention(r.flags)).length,
    superAdmins: rows.filter((r) => r.role === "super_admin" && r.active).length,
    due: reviewDue(past[0]?.reviewedAt, now),
    past: past.map((p) => ({ id: p._id, reviewerName: p.reviewerName, reviewedAt: new Date(p.reviewedAt).toISOString(), notes: p.notes, totals: p.totals })),
  };
}

/** Record that the access list was reviewed. The snapshot is stored so the evidence shows exactly what was reviewed. */
export async function completeAccessReview(actor: Actor & { name?: string }, notes: string, now = new Date()) {
  assertCan(actor, "admin.users");
  const text = notes.trim();
  if (text.length < 10) throw new AccessReviewError("Describe what you reviewed and any follow-up (at least 10 characters).");
  const { rows, flagged, superAdmins } = await accessReviewOverview(actor, now);
  const review = await AccessReview.create({
    reviewedBy: actor.id,
    reviewerName: actor.name ?? "Administrator",
    reviewedAt: now,
    notes: text,
    snapshot: rows.map((r) => ({ userId: r.id, name: r.name, email: r.email, role: r.role, active: r.active, sensitiveGrants: r.sensitiveGrants, lastLoginAt: r.lastLoginAt, flags: r.flags })),
    totals: { users: rows.length, flagged, superAdmins },
  });
  await audit({
    actor, action: "approve", entityType: "access_review", entityId: review._id,
    summary: `Completed access review (${rows.length} users, ${flagged} flagged)`, reason: text,
  });
  return review._id;
}
