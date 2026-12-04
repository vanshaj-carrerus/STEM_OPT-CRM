"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { rateLimit } from "@/lib/auth/ratelimit";
import { acceptInvite, UserAdminError } from "@/lib/users/admin";

export interface AcceptState {
  error?: string;
}

/** Public action: the invited person sets a password using the link from their e-mail (reusable until it expires). */
export async function acceptInviteAction(_prev: AcceptState, fd: FormData): Promise<AcceptState> {
  const token = String(fd.get("token") ?? "");
  const password = String(fd.get("password") ?? "");
  const confirm = String(fd.get("confirm") ?? "");
  const h = await headers();
  const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? h.get("x-real-ip") ?? "unknown";
  const rl = await rateLimit(`invite:ip:${ip}`, 15, 15 * 60);
  if (!rl.allowed) return { error: "Too many attempts. Try again in a few minutes." };
  if (password !== confirm) return { error: "The two passwords do not match." };
  if (password.length > 256) return { error: "Password is too long." };
  try {
    await acceptInvite(token, password);
  } catch (e) {
    if (e instanceof UserAdminError) return { error: e.message };
    console.error("[invite] accept failed:", e);
    return { error: "Something went wrong. Please try again." };
  }
  redirect("/login?invited=1");
}
