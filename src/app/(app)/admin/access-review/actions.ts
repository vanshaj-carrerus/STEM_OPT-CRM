"use server";

import { revalidatePath } from "next/cache";
import { getSessionUser } from "@/lib/auth/session";
import { assertCan } from "@/lib/rbac/can";
import { AccessReviewError, completeAccessReview } from "@/lib/access-review/service";

export interface ReviewFormState {
  error?: string;
  ok?: boolean;
}

export async function completeReviewAction(_p: ReviewFormState, fd: FormData): Promise<ReviewFormState> {
  const actor = await getSessionUser();
  assertCan(actor, "admin.users");
  try {
    await completeAccessReview(actor, String(fd.get("notes") ?? ""));
    revalidatePath("/admin/access-review");
    return { ok: true };
  } catch (e) {
    if (e instanceof AccessReviewError) return { error: e.message };
    console.error("[access-review]", e);
    return { error: "Something went wrong. Please try again." };
  }
}
