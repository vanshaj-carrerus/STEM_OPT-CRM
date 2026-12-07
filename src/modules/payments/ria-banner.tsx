import { Info } from "lucide-react";
import { riaAutomationEnabled } from "@/lib/payments/automation";

/** Shown on every Ria/wire area while Ria automation is not approved (driven by Admin → Settings → integrations.ria). */
export async function RiaBanner() {
  if (await riaAutomationEnabled()) return null;
  return (
    <></>
  );
}
