import type { Metadata } from "next";
import Link from "next/link";
import { lookupInvite } from "@/lib/users/admin";
import { AcceptInviteForm } from "./accept-form";

export const metadata: Metadata = { title: "Accept invite" };

export default async function AcceptInvitePage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token = "" } = await searchParams;
  const found = await lookupInvite(token);
  if (!found.ok) {
    return (
      <div className="space-y-3 text-center">
        <h1 className="text-lg font-semibold">{found.reason === "expired" ? "This invite has expired" : "This invite link isn't valid"}</h1>
        <p className="text-sm text-muted-foreground">
          {found.reason === "expired"
            ? "Ask your administrator to send you a new invitation."
            : "It may have already been used. If you already set a password, sign in instead."}
        </p>
        <Link href="/login" className="text-sm text-primary hover:underline">
          Go to sign in
        </Link>
      </div>
    );
  }
  return <AcceptInviteForm token={token} name={found.name} email={found.email} strict={found.role !== "super_admin"} alreadySet={found.accepted} />;
}
