import { connectDb } from "@/lib/db/connect";
import { AuditEvent, type IAuditEvent } from "@/lib/db/models/audit";
import { Card, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/table";

const show = (v: unknown) => (v === null || v === undefined || v === "" ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v));

/** Before → after for the fields an event recorded (audit rows only ever carry non-sensitive values for these record types). */
function Changes({ before, after }: { before: unknown; after: unknown }) {
  const b = (before && typeof before === "object" ? before : {}) as Record<string, unknown>;
  const a = (after && typeof after === "object" ? after : {}) as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((k) => JSON.stringify(b[k]) !== JSON.stringify(a[k]));
  if (!keys.length) return null;
  return (
    <ul className="mt-1 space-y-0.5 text-xs">
      {keys.slice(0, 8).map((k) => (
        <li key={k}>
          <span className="font-medium">{k}:</span> <span className="text-muted-foreground line-through">{show(b[k])}</span> → <span>{show(a[k])}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Every create / edit / correction / status change on ONE record (payroll batch, task, document…), newest first, with who,
 * when, why and what changed. Rows are immutable. The caller has already checked the viewer may open the record.
 */
export async function RecordHistory({ entityType, entityId, title = "Change history", limit = 100 }: { entityType: string; entityId: string; title?: string; limit?: number }) {
  await connectDb();
  const rows = await AuditEvent.find({ entityType, entityId }).sort({ createdAt: -1 }).limit(limit).lean<IAuditEvent[]>();
  return (
    <Card>
      <CardHeader title={title} description="Immutable: who changed what, when and why." />
      {rows.length === 0 ? (
        <EmptyState title="No changes recorded" />
      ) : (
        <ul className="divide-y text-sm">
          {rows.map((r) => (
            <li key={r._id} className="px-5 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="neutral">{r.action}</Badge>
                <span>{r.summary}</span>
              </div>
              <p className="text-xs text-muted-foreground">
                {new Date(r.createdAt).toLocaleString("en-US")} · {r.actorEmail ?? "system"}
              </p>
              {r.reason && <p className="text-xs">Reason: {r.reason}</p>}
              <Changes before={r.before} after={r.after} />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
