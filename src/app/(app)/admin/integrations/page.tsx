import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { can } from "@/lib/rbac/can";
import { integrationHealth, type HealthStatus } from "@/lib/integrations/health";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Badge, type Tone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RunJobNow } from "./run-job";
import { EmptyState, Table, TableWrap, TD, TH, THead, TR } from "@/components/ui/table";

export const metadata: Metadata = { title: "Integration health" };

const TONE: Record<HealthStatus, Tone> = { ok: "success", warn: "warning", error: "danger", manual: "info", disabled: "neutral" };
const LABEL: Record<HealthStatus, string> = { ok: "Healthy", warn: "Attention", error: "Problem", manual: "Manual", disabled: "Disabled" };

export default async function IntegrationHealthPage() {
  const me = await getSessionUser();
  if (!me || !can(me, "admin.integrations")) redirect("/dashboard");
  const report = await integrationHealth();
  const problems = report.checks.filter((c) => c.status === "error").length;
  const warnings = report.checks.filter((c) => c.status === "warn").length;

  return (
    <>
      <PageHeader
        title="Integration health"
        description="Read-only status of the platform and each provider. “Manual” and “Disabled” are normal until a provider approves automation. Nothing here contacts a provider."
        actions={
          <Button asChild variant="outline">
            <Link href="/admin/settings">Integration settings</Link>
          </Button>
        }
      />
      <div className="mb-4 rounded-md border bg-card px-4 py-3">
        <p className="mb-2 text-xs text-muted-foreground">
          Manual fallback: if the scheduler has not run, run the reminder, escalation and schedule-refresh job yourself. It is safe to run more than once — nothing is ever sent twice.
        </p>
        <RunJobNow />
      </div>
      <p className="mb-4 text-sm text-muted-foreground">
        {problems > 0 ? <span className="font-medium text-danger">{problems} problem(s)</span> : "No problems"}
        {warnings > 0 && <> · <span className="font-medium text-warning">{warnings} need attention</span></>} · checked {new Date(report.checkedAt).toLocaleString("en-US")}
      </p>
      <div className="mb-5 grid gap-4 md:grid-cols-2">
        {report.checks.map((c) => (
          <Card key={c.key}>
            <CardHeader title={c.label} action={<Badge tone={TONE[c.status]}>{LABEL[c.status]}</Badge>} />
            <CardBody className="space-y-1.5 text-sm">
              <p>{c.summary}</p>
              {c.details.map((d, i) => (
                <p key={i} className="text-xs text-muted-foreground">
                  {d}
                </p>
              ))}
            </CardBody>
          </Card>
        ))}
      </div>
      <Card>
        <CardHeader title="Recent provider events" description="Webhook / callback events received, newest first. Duplicates are recorded once and ignored." />
        {report.recentEvents.length === 0 ? (
          <EmptyState title="No provider events yet" description="Events appear here once a provider webhook is enabled." />
        ) : (
          <TableWrap>
            <Table>
              <THead>
                <tr>
                  <TH>Received</TH>
                  <TH>Provider</TH>
                  <TH>Event</TH>
                  <TH>Status</TH>
                  <TH>Error</TH>
                </tr>
              </THead>
              <tbody>
                {report.recentEvents.map((e) => (
                  <TR key={e.id}>
                    <TD className="whitespace-nowrap text-muted-foreground">{new Date(e.receivedAt).toLocaleString("en-US")}</TD>
                    <TD className="capitalize">{e.provider}</TD>
                    <TD className="font-mono text-xs">{e.eventId.slice(0, 24)}</TD>
                    <TD>
                      <Badge tone={e.status === "failed" ? "danger" : e.status === "processed" ? "success" : "neutral"}>{e.status}</Badge>
                    </TD>
                    <TD className="max-w-xs truncate text-xs text-muted-foreground">{e.error ?? "—"}</TD>
                  </TR>
                ))}
              </tbody>
            </Table>
          </TableWrap>
        )}
      </Card>
    </>
  );
}
