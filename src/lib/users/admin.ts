import { createHash, randomBytes } from "node:crypto";
import { connectDb } from "@/lib/db/connect";
import { User, type IUser } from "@/lib/db/models/user";
import { Candidate } from "@/lib/db/models/candidate";
import { Task, OPEN_TASK_STATUSES } from "@/lib/db/models/task";
import { EmergencyPayrollItem } from "@/lib/db/models/emergency-payroll-item";
import { hashPassword, checkPasswordStrength } from "@/lib/auth/password";
import { destroyAllSessionsFor } from "@/lib/auth/session";
import { assertCan, type Actor } from "@/lib/rbac/can";
import { ROLES, type Role } from "@/lib/rbac/permissions";
import { audit } from "@/lib/audit";
import { env } from "@/lib/env";
import { sendMail, toMailError, inviteEmailHtml } from "@/lib/mail";
import { isValidTimezone, DEFAULT_TIMEZONE } from "@/lib/reminders/timezone";
import { ASSIGNABLE_ROLES } from "@/lib/users/directory";

/**
 * Super Admin user management: invite, resend, edit profile, soft-delete (with work reassignment) and restore.
 * Every function re-checks `admin.users` itself, so a server action or API can never skip the permission check,
 * and every change is audit-logged. Passwords never appear in logs, audit rows or API responses.
 */

export const INVITE_TTL_DAYS = 7;

export class UserAdminError extends Error {
  constructor(
    message: string,
    public status = 422,
    public code?: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "UserAdminError";
  }
}

const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
const normEmail = (e: string) => e.trim().toLowerCase();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface InviteInput {
  name: string;
  email: string;
  role: Role;
  teamLeadId?: string | null;
  timezone?: string;
}

export interface InviteResult {
  userId: string;
  email: string;
  /** True when this re-invited an account that had been deleted. */
  restored: boolean;
  emailed: boolean;
  /** Present ONLY when the e-mail could not be sent, so the admin can pass the link on manually. */
  inviteUrl?: string;
  emailError?: string;
}

function newInvite() {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashToken(token), expiresAt: new Date(Date.now() + INVITE_TTL_DAYS * 86_400_000) };
}

const inviteUrlFor = (token: string) => `${env().APP_URL.replace(/\/+$/, "")}/accept-invite?token=${encodeURIComponent(token)}`;

async function deliverInvite(user: { name: string; email: string; role: Role }, token: string, inviterName: string) {
  const url = inviteUrlFor(token);
  try {
    await sendMail({
      to: user.email,
      subject: "You've been invited to the Compliance CRM",
      text:
        `Hello ${user.name},\n\n${inviterName} invited you to the Compliance CRM.\n` +
        `Set your password here. The link is valid for ${INVITE_TTL_DAYS} days and can be opened more than once until then:
${url}

` +
        `After setting a password you sign in with a 6-digit code sent to this email address.\n` +
        `If you were not expecting this, ignore this email.`,
      html: inviteEmailHtml({ name: user.name, inviter: inviterName, url, days: INVITE_TTL_DAYS }),
    });
    return { emailed: true as const };
  } catch (e) {
    return { emailed: false as const, emailError: toMailError(e).message, inviteUrl: url };
  }
}

async function activeSuperAdminsExcluding(id: string) {
  return User.countDocuments({ role: "super_admin", active: true, deletedAt: null, _id: { $ne: id } });
}

/** Create an account (or restore a deleted one) and e-mail a link (valid 7 days, reusable until then) to set the password. */
export async function inviteUser(actor: Actor & { email?: string; name?: string }, input: InviteInput): Promise<InviteResult> {
  assertCan(actor, "admin.users");
  const name = input.name.trim();
  const email = normEmail(input.email);
  if (name.length < 2 || name.length > 120) throw new UserAdminError("Enter the person's full name.");
  if (!EMAIL_RE.test(email)) throw new UserAdminError("Enter a valid email address.");
  if (!(ROLES as readonly string[]).includes(input.role) || input.role === "candidate_portal") throw new UserAdminError("Choose a valid role.");
  const timezone = input.timezone && isValidTimezone(input.timezone) ? input.timezone : DEFAULT_TIMEZONE;

  await connectDb();
  if (input.teamLeadId) {
    const lead = await User.exists({ _id: input.teamLeadId, active: true, deletedAt: null });
    if (!lead) throw new UserAdminError("The chosen team lead is not an active user.");
  }

  const existing = await User.findOne({ email });
  if (existing && !existing.deletedAt) throw new UserAdminError("A user with that email already exists.", 409, "duplicate");

  const invite = newInvite();
  const unusable = await hashPassword(randomBytes(32).toString("base64url")); // nobody knows it; the invite link sets the real one
  let user: IUser;
  let restored = false;
  if (existing) {
    restored = true;
    await User.updateOne(
      { _id: existing._id },
      {
        $set: {
          name, role: input.role, timezone, active: true, teamLeadId: input.teamLeadId || null, passwordHash: unusable,
          mustChangePassword: true, emailVerified: false, failedLogins: 0, lockedUntil: null, extraPermissions: [], deniedPermissions: [],
          inviteTokenHash: invite.hash, inviteExpiresAt: invite.expiresAt, invitedAt: new Date(), inviteAcceptedAt: null, inviteLastUsedAt: null, deletedAt: null, deletedBy: null,
        },
      },
    );
    user = (await User.findById(existing._id).lean<IUser>())!;
  } else {
    const created = await User.create({
      name, email, role: input.role, timezone, teamLeadId: input.teamLeadId || null, passwordHash: unusable, mustChangePassword: true,
      createdBy: actor.id, inviteTokenHash: invite.hash, inviteExpiresAt: invite.expiresAt, invitedAt: new Date(),
    });
    user = created.toObject() as IUser;
  }

  await audit({
    actor, action: restored ? "update" : "create", entityType: "user", entityId: user._id,
    summary: `${restored ? "Re-invited deleted user" : "Invited user"} ${email} (${input.role})`,
    after: { email, role: input.role, name, restored },
  });

  const sent = await deliverInvite(user, invite.token, actor.name ?? actor.email ?? "An administrator");
  if (!sent.emailed) await audit({ actor, action: "system", entityType: "user", entityId: user._id, summary: `Invite e-mail to ${email} failed: ${sent.emailError}` });
  return { userId: user._id, email, restored, ...sent };
}

/** Issue a fresh link (the old one stops working). Only for accounts that have not accepted an invite yet. */
export async function resendInvite(actor: Actor & { email?: string; name?: string }, id: string): Promise<InviteResult> {
  assertCan(actor, "admin.users");
  await connectDb();
  const user = await User.findById(id);
  if (!user || user.deletedAt) throw new UserAdminError("User not found.", 404);
  if (!user.inviteTokenHash || user.inviteAcceptedAt) throw new UserAdminError("This user has already accepted their invite. Use 'Reset password' instead.", 409);
  const invite = newInvite();
  await User.updateOne({ _id: id }, { $set: { inviteTokenHash: invite.hash, inviteExpiresAt: invite.expiresAt, invitedAt: new Date() } });
  await audit({ actor, action: "update", entityType: "user", entityId: id, summary: `Re-sent invite to ${user.email}` });
  const sent = await deliverInvite(user, invite.token, actor.name ?? actor.email ?? "An administrator");
  return { userId: id, email: user.email, restored: false, ...sent };
}

export type InviteLookup = { ok: true; name: string; email: string; role: Role; accepted: boolean } | { ok: false; reason: "invalid" | "expired" };

export async function lookupInvite(token: string): Promise<InviteLookup> {
  if (!token || token.length < 20 || token.length > 200) return { ok: false, reason: "invalid" };
  await connectDb();
  const user = await User.findOne({ inviteTokenHash: hashToken(token), deletedAt: null }).lean<IUser>();
  if (!user) return { ok: false, reason: "invalid" };
  if (!user.inviteExpiresAt || user.inviteExpiresAt.getTime() < Date.now()) return { ok: false, reason: "expired" };
  return { ok: true, name: user.name, email: user.email, role: user.role, accepted: !!user.inviteAcceptedAt };
}

/**
 * Public: the invited person sets a password with the invite link. The link is NOT single-use: it keeps working until it
 * expires (7 days), so someone who closed the page or mistyped can simply open it again. Each use ends that user's other
 * sessions and is audited. A new invite (resend) or deleting the user cancels the old link at once.
 */
export async function acceptInvite(token: string, password: string): Promise<{ email: string }> {
  const found = await lookupInvite(token);
  if (!found.ok) throw new UserAdminError(found.reason === "expired" ? "This invite has expired. Ask your administrator to resend it." : "This invite link is not valid.", 410, found.reason);
  if (found.role !== "super_admin") {
    const strength = checkPasswordStrength(password);
    if (!strength.ok) throw new UserAdminError(`Password needs ${strength.problems.join(", ")}.`);
  } else if (password.length < 8) {
    throw new UserAdminError("Password must be at least 8 characters.");
  }
  const now = new Date();
  const res = await User.findOneAndUpdate(
    { inviteTokenHash: hashToken(token), deletedAt: null, inviteExpiresAt: { $gt: now } },
    {
      $set: {
        passwordHash: await hashPassword(password), mustChangePassword: false, emailVerified: true, failedLogins: 0, lockedUntil: null,
        passwordChangedAt: now, inviteLastUsedAt: now,
      },
    },
    { new: true },
  ).lean<IUser>();
  if (!res) throw new UserAdminError("This invite link is not valid.", 410, "invalid");
  const first = !found.accepted;
  if (first) await User.updateOne({ _id: res._id, inviteAcceptedAt: null }, { $set: { inviteAcceptedAt: now } });
  await destroyAllSessionsFor(res._id);
  await audit({
    actor: { id: res._id, role: res.role, email: res.email }, action: "password_change", entityType: "user", entityId: res._id,
    summary: first ? `${res.email} accepted their invite and set a password` : `${res.email} set a new password using their invite link again`,
  });
  return { email: res.email };
}

export interface ProfileInput {
  name: string;
  email: string;
  timezone: string;
}

export async function updateUserProfile(actor: Actor, id: string, input: ProfileInput) {
  assertCan(actor, "admin.users");
  const name = input.name.trim();
  const email = normEmail(input.email);
  if (name.length < 2 || name.length > 120) throw new UserAdminError("Enter the person's full name.");
  if (!EMAIL_RE.test(email)) throw new UserAdminError("Enter a valid email address.");
  if (!isValidTimezone(input.timezone)) throw new UserAdminError("Choose a valid time zone.");
  await connectDb();
  const user = await User.findById(id);
  if (!user || user.deletedAt) throw new UserAdminError("User not found.", 404);
  if (email !== user.email && (await User.exists({ email, _id: { $ne: id } }))) throw new UserAdminError("Another user already has that email.", 409, "duplicate");
  const before = { name: user.name, email: user.email, timezone: user.timezone };
  const after = { name, email, timezone: input.timezone };
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  await User.updateOne({ _id: id }, { $set: after });
  // a changed email is a changed identity: end every session and force a fresh sign-in
  if (email !== before.email) await destroyAllSessionsFor(id);
  await audit({ actor, action: "update", entityType: "user", entityId: id, summary: `Edited profile of ${before.email}`, before, after });
}

export interface DeleteResult {
  mode: "removed" | "deleted";
  reassigned: { candidates: number; tasks: number; emergency: number };
}

/** Work a user currently owns — it must be handed over before the account can be deleted. */
export async function ownedWork(id: string) {
  await connectDb();
  const [candidates, tasks, emergency, reports] = await Promise.all([
    Candidate.countDocuments({ $or: [{ ownerId: id }, { recruiterId: id }] }),
    Task.countDocuments({ ownerId: id, status: { $in: OPEN_TASK_STATUSES } }),
    EmergencyPayrollItem.countDocuments({ ownerId: id, isActive: true }),
    User.countDocuments({ teamLeadId: id, deletedAt: null }),
  ]);
  return { candidates, tasks, emergency, reports, total: candidates + tasks + emergency };
}

/**
 * Delete an account.
 *  - Pending invite never accepted → the row is removed (nothing references it).
 *  - Otherwise → soft delete: sign-in blocked, sessions ended, hidden from pickers; audit history keeps the name.
 * Owned candidates / open tasks / active emergency items must be reassigned (`reassignToId`), never silently orphaned.
 */
export async function deleteUser(actor: Actor, id: string, opts: { reassignToId?: string | null } = {}): Promise<DeleteResult> {
  assertCan(actor, "admin.users");
  await connectDb();
  const user = await User.findById(id);
  if (!user || user.deletedAt) throw new UserAdminError("User not found.", 404);
  if (user._id === actor.id) throw new UserAdminError("You cannot delete your own account.", 409, "self");
  if (user.role === "super_admin" && user.active && (await activeSuperAdminsExcluding(id)) === 0) {
    throw new UserAdminError("At least one active Super Admin is required.", 409, "last_admin");
  }

  const work = await ownedWork(id);
  let target: IUser | null = null;
  if (work.total > 0) {
    if (!opts.reassignToId) {
      throw new UserAdminError(
        `${user.name} owns ${work.candidates} candidate(s), ${work.tasks} open task(s) and ${work.emergency} active emergency item(s). Choose who takes them over.`,
        409, "needs_reassign", work,
      );
    }
    target = await User.findOne({ _id: opts.reassignToId, active: true, deletedAt: null }).lean<IUser>();
    if (!target || target._id === id) throw new UserAdminError("Choose an active user to take over this work.");
    if (!(ASSIGNABLE_ROLES as string[]).includes(target.role)) throw new UserAdminError("The new owner must be a Super Admin or a Compliance Manager/Associate.");
  }

  const reassigned = { candidates: 0, tasks: 0, emergency: 0 };
  if (target) {
    const [c1, c2, t, e] = await Promise.all([
      Candidate.updateMany({ ownerId: id }, { $set: { ownerId: target._id } }),
      Candidate.updateMany({ recruiterId: id }, { $set: { recruiterId: target._id } }),
      Task.updateMany({ ownerId: id, status: { $in: OPEN_TASK_STATUSES } }, { $set: { ownerId: target._id } }),
      EmergencyPayrollItem.updateMany({ ownerId: id, isActive: true }, { $set: { ownerId: target._id } }),
    ]);
    reassigned.candidates = c1.modifiedCount + c2.modifiedCount;
    reassigned.tasks = t.modifiedCount;
    reassigned.emergency = e.modifiedCount;
  }
  // people who escalated to this user now escalate to nobody (falls through to compliance manager → admin)
  if (work.reports) await User.updateMany({ teamLeadId: id }, { $set: { teamLeadId: null } });

  const neverAccepted = !!user.inviteTokenHash && !user.inviteAcceptedAt && !user.lastLoginAt;
  await destroyAllSessionsFor(id);
  if (neverAccepted) {
    await User.deleteOne({ _id: id });
  } else {
    await User.updateOne({ _id: id }, { $set: { deletedAt: new Date(), deletedBy: actor.id, active: false, inviteTokenHash: null, inviteExpiresAt: null } });
  }
  await audit({
    actor, action: "delete", entityType: "user", entityId: id,
    summary: `${neverAccepted ? "Revoked pending invite for" : "Deleted user"} ${user.email}${target ? `; reassigned work to ${target.name}` : ""}`,
    before: { email: user.email, role: user.role, name: user.name },
    after: { reassigned, reassignedTo: target?._id ?? null },
  });
  return { mode: neverAccepted ? "removed" : "deleted", reassigned };
}

export type InviteState = "none" | "pending" | "expired";
export const inviteStateOf = (u: Pick<IUser, "inviteTokenHash" | "inviteExpiresAt" | "inviteAcceptedAt">, now = new Date()): InviteState =>
  !u.inviteTokenHash || u.inviteAcceptedAt ? "none" : u.inviteExpiresAt && u.inviteExpiresAt.getTime() > now.getTime() ? "pending" : "expired";
