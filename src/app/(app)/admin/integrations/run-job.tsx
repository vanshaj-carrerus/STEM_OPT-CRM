"use client";

import { useActionState } from "react";
import { Play } from "lucide-react";
import { runJobNowAction, type RunJobState } from "./actions";
import { SubmitButton } from "@/components/ui/form";

export function RunJobNow() {
  const [state, action] = useActionState<RunJobState, FormData>(() => runJobNowAction(), {});
  return (
    <form action={action} className="flex flex-wrap items-center gap-3">
      <SubmitButton variant="outline" size="sm" pendingText="Running…">
        <Play className="h-3.5 w-3.5" /> Run reminder job now
      </SubmitButton>
      {state.message && <span className="text-xs text-success">{state.message}</span>}
      {state.error && <span className="text-xs text-danger">{state.error}</span>}
    </form>
  );
}
