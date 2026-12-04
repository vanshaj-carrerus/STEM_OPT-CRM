import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { can } from "@/lib/rbac/can";
import { listLegalHolds, retentionReport } from "@/lib/retention/service";
import { RETENTION_STATUS_LABELS, type RetentionStatus } from "@/lib/retention/rules";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState, Table, TableWrap, TD, TH, THead, TR } from "@/components/ui/table";
import { DisposeForm, PlaceHoldForm, ReleaseHoldForm } from "./retention-forms";

export const metadata: Metadata = { title: "Retention & legal holds" };

const ORDER: RetentionStatus[] = ["eligible", "within_retention", "legal_hold", "not_closed", "no_policy", "already_purged"];
const day = (iso?: string) => (iso ? new Date(iso).toLocaleDateString("en-US") : "—");

export default async function RetentionPage() {
  const me = await getSessionUser();
  if (!me || !can(me, "retention.view")) redirect("/dashboard");
  const [report, holds] = await Promise.all([retentionReport(me), listLegalHolds(me)]);
  const canHold = can(me, "legalhold.manage");
  const canDispose = can(me, "retention.dispose");
  const active = holds.filter((h) => h.active);
  const released = holds.filter((h) => !h.active);

  return (
    <>
      <PageHeader
        title="Retention & legal holds"
        description="Retention periods come from Settings. Nothing is ever deleted automatically: files are disposed only by an authorized person, after the period has elapsed, with no legal hold, and with a recorded reason."
        actions={
          can(me, "admin.settings") && (
            <Button asChild variant="outline">
              <Link href="/admin/settings">Edit retention periods</Link>
            </Button>
          )
        }
      />

      <Card className="mb-5">
        <CardHeader title="Uploaded documents by retention status" description={`Clock starts when a candidate is offboarded or archived. A period of 0 years means “not defined yet — never delete”. ${report.activeHolds} candidate(s) currently under hold.`} />
        <TableWrap>
          <Table>
            <THead>
              <tr>
                <TH>Record type</TH>
                <TH>Retention</TH>
                <TH className="text-right">Files</TH>
                {ORDER.map((s) => (
                  <TH key={s} className="text-right">
                    {RETENTION_STATUS_LABELS[s]}
                  </TH>
                ))}
              </tr>
            </THead>
            <tbody>
              {report.byType.map((t) => (
                <TR key={t.key}>
                  <TD className="font-medium">{t.label}</TD>
                  <TD>{t.years > 0 ? `${t.years} yr` : <Badge tone="warning">Not defined</Badge>}</TD>
                  <TD className="text-right tabular-nums">{t.total}</TD>
                  {ORDER.map((s) => (
                    <TD key={s} className="text-right tabular-nums text-muted-foreground">
                      {t.counts[s]}
                    </TD>
                  ))}
                </TR>
              ))}
            </tbody>
          </Table>
        </TableWrap>
        <div className="border-t px-4 py-3 text-xs text-muted-foreground">
          <p className="font-medium text-foreground">Never disposed of by this system</p>
          <ul className="mt-1 list-disc pl-5">
            {report.neverDisposed.map((n) => (
              <li key={n.key}>
                {n.label} — {n.why}
              </li>
            ))}
          </ul>
        </div>
      </Card>

      <Card className="mb-5">
        <CardHeader title={`Eligible for disposition (${report.eligible.length})`} description="Re-checked on the server when you submit: a hold placed in the meantime still blocks disposal. Obtain counsel review first." />
        {report.eligible.length === 0 ? (
          <EmptyState title="Nothing is eligible" description="No file is past its retention period for a closed candidate without a legal hold." />
        ) : canDispose ? (
          <DisposeForm rows={report.eligible} />
        ) : (
          <p className="p-4 text-sm text-muted-foreground">Only a Super Admin can dispose of files. {report.eligible.length} file(s) are eligible.</p>
        )}
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader title={`Active legal holds (${active.length})`} />
          {active.length === 0 ? (
            <EmptyState title="No active holds" />
          ) : (
            <ul className="divide-y text-sm">
              {active.map((h) => (
                <li key={h.id} className="space-y-2 p-4">
                  <p className="font-medium">
                    {h.candidateName ?? "Candidate"} <span className="text-xs text-muted-foreground">{h.candidateCode}</span>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Placed {day(h.placedAt)} by {h.placedByName ?? "—"}
                  </p>
                  <p>{h.reason}</p>
                  {canHold && <ReleaseHoldForm holdId={h.id} />}
                </li>
              ))}
            </ul>
          )}
        </Card>
        {canHold && (
          <Card>
            <CardHeader title="Place a legal hold" description="Blocks disposal and destructive edits for that candidate until released." />
            <PlaceHoldForm />
          </Card>
        )}
      </div>

      {released.length > 0 && (
        <Card className="mt-5">
          <CardHeader title="Released holds (history)" />
          <ul className="divide-y text-sm">
            {released.slice(0, 20).map((h) => (
              <li key={h.id} className="p-4">
                <p className="font-medium">
                  {h.candidateName} <span className="text-xs text-muted-foreground">{h.candidateCode}</span>
                </p>
                <p className="text-xs text-muted-foreground">
                  {day(h.placedAt)} → {day(h.releasedAt)} · released by {h.releasedByName ?? "—"}: {h.releaseReason}
                </p>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
