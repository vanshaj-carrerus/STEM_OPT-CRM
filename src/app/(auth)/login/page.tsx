import type { Metadata } from "next";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ reset?: string; invited?: string }> }) {
  const sp = await searchParams;
  return <LoginForm resetDone={sp.reset === "1"} invitedDone={sp.invited === "1"} />;
}
