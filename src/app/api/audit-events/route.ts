import { NextResponse, type NextRequest } from "next/server";
import { route, pageParams } from "@/lib/api";
import { assertCan } from "@/lib/rbac/can";
import { audit } from "@/lib/audit";
import { csvEscape } from "@/lib/csv";
import { queryAuditEvents, toAuditDto, type AuditQuery } from "@/lib/audit/query";

export const dynamic = "force-dynamic";

/**
 * GET /api/audit-events — authorized audit history (long spec §13).
 * Filters: action, entityType, entityId, candidateId, actorId, actorEmail, from, to (YYYY-MM-DD), page, pageSize.
 * `format=csv` additionally requires `reports.export` and is itself audited. Responses carry the NAMES of changed
 * fields, never before/after values (those can contain restricted identifiers).
 */
export const GET = route(async (user, req: NextRequest) => {
  assertCan(user, "audit.view");
  const sp = req.nextUrl.searchParams;
  const csv = sp.get("format") === "csv";
  if (csv) assertCan(user, "reports.export");

  const { page, pageSize } = pageParams(sp, 50);
  const q: AuditQuery = {
    action: sp.get("action") ?? undefined,
    entityType: sp.get("entityType") ?? undefined,
    entityId: sp.get("entityId") ?? undefined,
    candidateId: sp.get("candidateId") ?? undefined,
    actorId: sp.get("actorId") ?? undefined,
    actorEmail: sp.get("actorEmail") ?? undefined,
    from: sp.get("from") ?? undefined,
    to: sp.get("to") ?? undefined,
    page,
    pageSize: csv ? 200 : pageSize,
  };
  const result = await queryAuditEvents(q);
  const data = result.rows.map(toAuditDto);

  if (!csv) {
    return NextResponse.json({ data, page: result.page, pageSize: result.pageSize, total: result.total, pages: result.pages });
  }

  await audit({
    actor: user,
    action: "export",
    entityType: "audit_events",
    source: "api",
    summary: `Exported ${data.length} audit events to CSV (page ${result.page} of ${result.pages})`,
    after: { filters: { ...q, page: undefined, pageSize: undefined } },
  });
  const cols = ["at", "actorEmail", "actorRole", "source", "action", "entityType", "entityId", "candidateId", "summary", "reason", "ip", "correlationId"] as const;
  const lines = [cols.join(","), ...data.map((r) => cols.map((c) => csvEscape(r[c])).join(","))];
  return new NextResponse(lines.join("\r\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="audit-events-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "no-store",
      "X-Total-Count": String(result.total),
    },
  });
});
