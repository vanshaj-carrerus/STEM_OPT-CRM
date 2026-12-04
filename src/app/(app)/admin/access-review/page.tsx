import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { can } from "@/lib/rbac/can";
import { ROLE_LABELS, type Role } from "@/lib/rbac/permissions";
import { accessReviewOverview } from "@/lib/access-review/service";
import { ACCESS_FLAG_LABELS, ACCESS_REVIEW_INTERVAL_DAYS, NEEDS_ATTENTION } from "@/lib/access-review/rules";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableWrap, TD, TH, THead, TR } from "@/components/ui/table";
import { ReviewForm } from "./review-form";

export const metadata: Metadata = { title: "Access review" };

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-US") : "Never");

export default async function AccessReviewPage() {
  const me = await getSessionUser();
  if (!me || !can(me, "admin.users")) redirect("/dashboard");
  const o = await accessReviewOverview(me);
  const dueTone = o.due.state === "overdue" || o.due.state === "never" ? "danger" : o.due.state === "due_soon" ? "warning" : "success";
  const dueText =
    o.due.state === "never"
      ? "No review recorded yet"
      : o.due.state === "overdue"
        ? `Overdue — last review ${o.due.daysSince} days ago`
        : `Last review ${o.due.daysSince} days ago · next due ${fmt(o.due.nextDueOn)}`;

  return (
    <>
      <PageHeader
        title="Access review"
        description={`Review who has access at least every ${ACCESS_REVIEW_INTERVAL_DAYS} days. Sign-off is recorded with a snapshot of every account as evidence.`}
        actions={
          <Button asChild variant="outline">
            <Link href="/admin/users">Manage users</Link>
          </Button>
        }
      />
      <div className="mb-5 grid gap-3 sm:grid-cols-4">
        {[
          { label: "Accounts", value: o.rows.length },
          { label: "Need attention", value: o.flagged, tone: o.flagged ? "text-warning" : "" },
          { label: "Active Super Admins", value: o.superAdmins },
        ].map((s) => (
          <div key={s.label} className="rounded-lg border bg-card p-4 shadow-sm">
            <p className="text-xs font-medium text-muted-foreground">{s.label}</p>
            <p className={`mt-1 text-2xl font-semibold tabular-nums ${s.tone ?? ""}`}>{s.value}</p>
          </div>
        ))}
        <div className="rounded-lg border bg-card p-4 shadow-sm">
          <p className="text-xs font-medium text-muted-foreground">Review status</p>
          <p className="mt-1 text-sm">
            <Badge tone={dueTone}>{o.due.state === "ok" ? "Up to date" : o.due.state === "due_soon" ? "Due soon" : o.due.state === "never" ? "Not started" : "Overdue"}</Badge>
          </p>
          <p className="mt-1 text-[11px] text-muted-foreground">{dueText}</p>
        </div>
      </div>

      <Card className="mb-5">
        <CardHeader title="Accounts" description="Flags highlight accounts that deserve a decision: sensitive-field grants, dormant or never-used accounts, expired invites." />
        <TableWrap>
          <Table>
            <THead>
              <tr>
                <TH>Name</TH>
                <TH>Role</TH>
                <TH>Last sign-in</TH>
                <TH>Flags</TH>
                <TH className="text-right">Action</TH>
              </tr>
            </THead>
            <tbody>
              {o.rows.map((r) => (
                <TR key={r.id}>
                  <TD>
                    <div className="font-medium">{r.name}</div>
                    <div className="text-xs text-muted-foreground">{r.email}</div>
                  </TD>
                  <TD>{ROLE_LABELS[r.role as Role] ?? r.role}</TD>
                  <TD className="text-muted-foreground">{fmt(r.lastLoginAt)}</TD>
                  <TD>
                    <div className="flex flex-wrap gap-1">
                      {r.flags.length === 0 && <span className="text-xs text-muted-foreground">—</span>}
                      {r.flags.map((f) => (
                        <Badge key={f} tone={NEEDS_ATTENTION.includes(f) ? "warning" : "neutral"}>
                          {ACCESS_FLAG_LABELS[f]}
                        </Badge>
                      ))}
                    </div>
                    {r.sensitiveGrants.length > 0 && <div className="mt-1 text-[11px] text-muted-foreground">{r.sensitiveGrants.map((g) => g.replace("sensitive.", "").replace(".view", "")).join(", ")}</div>}
                  </TD>
                  <TD className="text-right">
                    <Button asChild variant="ghost" size="sm">
                      <Link href="/admin/users">Open</Link>
                    </Button>
                  </TD>
                </TR>
              ))}
            </tbody>
          </Table>
        </TableWrap>
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader title="Sign off this review" description="Records your name, today's date, your notes and a snapshot of the accounts above." />
          <ReviewForm flagged={o.flagged} />
        </Card>
        <Card>
          <CardHeader title="Past reviews" />
          <ul className="divide-y text-sm">
            {o.past.length === 0 && <li className="p-4 text-muted-foreground">No reviews recorded yet.</li>}
            {o.past.map((p) => (
              <li key={p.id} className="p-4">
                <p className="font-medium">
                  {fmt(p.reviewedAt)} · {p.reviewerName}
                </p>
                <p className="text-xs text-muted-foreground">
                  {p.totals.users} accounts, {p.totals.flagged} flagged
                </p>
                <p className="mt-1 text-sm">{p.notes}</p>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  );
}
