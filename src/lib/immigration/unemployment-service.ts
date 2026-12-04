import { connectDb } from "@/lib/db/connect";
import { assertNoLegalHold } from "@/lib/retention/service";
import { UnemploymentPeriod } from "@/lib/db/models/immigration-extra";
import { audit } from "@/lib/audit";
import { assertCan, can } from "@/lib/rbac/can";
import type { SessionUser } from "@/lib/auth/session";
import { refreshRiskFlags } from "./flags";
import { todayFor } from "./calendar";
import { ImmigrationError, requireCandidate } from "./access";
import type { UnemploymentInput } from "./schema";

/**
 * Unemployment periods are MANUAL input (never inferred from payroll). Entered by someone holding `immigration.verify`
 * they are stamped verified; otherwise they stay "unverified" until a verifier confirms them.
 */
export async function addUnemployment(actor: SessionUser, candidateId: string, input: UnemploymentInput) {
  assertCan(actor, "immigration.edit");
  await requireCandidate(actor, candidateId);
  await connectDb();
  const verified = can(actor, "immigration.verify");
  const row = await UnemploymentPeriod.create({
    candidateId,
    startDate: input.startDate,
    endDate: input.endDate ?? null,
    notes: input.notes,
    verifiedBy: verified ? actor.id : null,
    verifiedAt: verified ? new Date() : null,
    createdBy: actor.id,
  });
  await audit({
    actor, action: "create", entityType: "unemployment_period", entityId: row._id, candidateId,
    summary: `Recorded unemployment period ${input.startDate} to ${input.endDate ?? "ongoing"}${verified ? " (verified)" : " (unverified)"}`,
  });
  await refreshRiskFlags(candidateId, todayFor(actor));
}

export async function verifyUnemployment(actor: SessionUser, candidateId: string, periodId: string) {
  assertCan(actor, "immigration.verify");
  await requireCandidate(actor, candidateId);
  const row = await UnemploymentPeriod.findOne({ _id: periodId, candidateId });
  if (!row) throw new ImmigrationError("Unemployment period not found.");
  row.verifiedBy = actor.id;
  row.verifiedAt = new Date();
  await row.save();
  await audit({ actor, action: "approve", entityType: "unemployment_period", entityId: periodId, candidateId, summary: "Verified unemployment period" });
}

export async function deleteUnemployment(actor: SessionUser, candidateId: string, periodId: string) {
  assertCan(actor, "immigration.edit");
  await requireCandidate(actor, candidateId);
  await assertNoLegalHold(candidateId, "deleting an unemployment period").catch((e) => {
    throw new ImmigrationError(e instanceof Error ? e.message : "Blocked by legal hold.");
  });
  const row = await UnemploymentPeriod.findOneAndDelete({ _id: periodId, candidateId });
  if (!row) throw new ImmigrationError("Unemployment period not found.");
  await audit({
    actor, action: "delete", entityType: "unemployment_period", entityId: periodId, candidateId,
    summary: `Deleted unemployment period ${row.startDate} to ${row.endDate ?? "ongoing"}`,
  });
  await refreshRiskFlags(candidateId, todayFor(actor));
}

/**
 * Correct an unemployment period by hand (wrong dates / notes). Because the dates changed, the verification no longer
 * applies: a changed period goes back to "unverified" until a verifier confirms it again. Reason + before/after are audited.
 */
export async function editUnemployment(actor: SessionUser, candidateId: string, periodId: string, input: UnemploymentInput & { reason: string }) {
  assertCan(actor, "immigration.edit");
  await requireCandidate(actor, candidateId);
  const reason = (input.reason ?? "").trim();
  if (reason.length < 3) throw new ImmigrationError("Say why you are changing this period.");
  await connectDb();
  const row = await UnemploymentPeriod.findOne({ _id: periodId, candidateId });
  if (!row) throw new ImmigrationError("Unemployment period not found.");
  const before = { startDate: row.startDate, endDate: row.endDate ?? null, notes: row.notes ?? null };
  const after = { startDate: input.startDate, endDate: input.endDate ?? null, notes: input.notes ?? null };
  if (JSON.stringify(before) === JSON.stringify(after)) throw new ImmigrationError("Nothing was changed.");
  const datesChanged = before.startDate !== after.startDate || before.endDate !== after.endDate;
  row.startDate = after.startDate;
  row.endDate = after.endDate;
  row.notes = after.notes ?? undefined;
  // changed dates need a fresh verification; a verifier editing their own correction re-verifies it in the same step
  const reverify = datesChanged && can(actor, "immigration.verify");
  if (datesChanged) {
    row.verifiedBy = reverify ? actor.id : null;
    row.verifiedAt = reverify ? new Date() : null;
  }
  await row.save();
  await audit({
    actor, action: "update", entityType: "unemployment_period", entityId: periodId, candidateId,
    summary: `Corrected unemployment period ${after.startDate} to ${after.endDate ?? "ongoing"}${datesChanged ? (reverify ? " (re-verified)" : " (now unverified)") : ""}`,
    reason, before, after,
  });
  await refreshRiskFlags(candidateId, todayFor(actor));
}
