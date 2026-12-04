"use server";

import { revalidatePath } from "next/cache";
import { getSessionUser } from "@/lib/auth/session";
import { assertCan } from "@/lib/rbac/can";
import { RetentionError, disposeDocuments, placeLegalHold, releaseLegalHold } from "@/lib/retention/service";

export interface RetentionFormState {
  error?: string;
  message?: string;
  ok?: boolean;
}

const fail = (e: unknown): RetentionFormState => {
  if (e instanceof RetentionError) return { error: e.message };
  console.error("[retention]", e);
  return { error: "Something went wrong. Please try again." };
};

export async function placeHoldAction(_p: RetentionFormState, fd: FormData): Promise<RetentionFormState> {
  const actor = await getSessionUser();
  assertCan(actor, "legalhold.manage");
  try {
    await placeLegalHold(actor, { candidateCode: String(fd.get("candidateCode") ?? ""), reason: String(fd.get("reason") ?? "") });
    revalidatePath("/admin/retention");
    return { ok: true, message: "Legal hold placed. All disposal of this candidate's records is blocked." };
  } catch (e) {
    return fail(e);
  }
}

export async function releaseHoldAction(_p: RetentionFormState, fd: FormData): Promise<RetentionFormState> {
  const actor = await getSessionUser();
  assertCan(actor, "legalhold.manage");
  try {
    await releaseLegalHold(actor, String(fd.get("holdId") ?? ""), String(fd.get("reason") ?? ""));
    revalidatePath("/admin/retention");
    return { ok: true, message: "Legal hold released." };
  } catch (e) {
    return fail(e);
  }
}

export async function disposeAction(_p: RetentionFormState, fd: FormData): Promise<RetentionFormState> {
  const actor = await getSessionUser();
  assertCan(actor, "retention.dispose");
  if (String(fd.get("confirm") ?? "").trim() !== "DELETE") return { error: "Type DELETE to confirm permanent disposal." };
  try {
    const r = await disposeDocuments(actor, fd.getAll("documentId").map(String), String(fd.get("reason") ?? ""));
    revalidatePath("/admin/retention");
    const skipped = r.skipped.length ? ` ${r.skipped.length} skipped (no longer eligible).` : "";
    return { ok: true, message: `Disposed ${r.disposed.length} file(s).${skipped}` };
  } catch (e) {
    return fail(e);
  }
}
