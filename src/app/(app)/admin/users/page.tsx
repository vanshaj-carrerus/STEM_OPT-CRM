import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connectDb } from "@/lib/db/connect";
import { User, type IUser } from "@/lib/db/models/user";
import { Candidate } from "@/lib/db/models/candidate";
import { Task, OPEN_TASK_STATUSES } from "@/lib/db/models/task";
import { EmergencyPayrollItem } from "@/lib/db/models/emergency-payroll-item";
import { getSessionUser } from "@/lib/auth/session";
import { can } from "@/lib/rbac/can";
import { ROLE_LABELS } from "@/lib/rbac/permissions";
import { inviteStateOf } from "@/lib/users/admin";
import { ASSIGNABLE_ROLES } from "@/lib/users/directory";
import { PageHeader } from "@/components/layout/page-header";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableWrap, TD, TH, THead, TR } from "@/components/ui/table";
import { UserDialogs, EditUserButton, RestoreUserButton } from "./user-dialogs";

export const metadata: Metadata = { title: "Users & roles" };

type Counts = Map<string, number>;
const toMap = (rows: { _id: string | null; n: number }[]): Counts => new Map(rows.filter((r) => r._id).map((r) => [r._id as string, r.n]));

export default async function UsersPage({ searchParams }: { searchParams: Promise<{ deleted?: string }> }) {
  const me = await getSessionUser();
  if (!me || !can(me, "admin.users")) redirect("/dashboard");
  const sp = await searchParams;
  const showDeleted = sp.deleted === "1";
  await connectDb();
  const [all, ownerCands, ownerTasks, ownerEmerg] = await Promise.all([
    User.find().sort({ name: 1 }).lean<IUser[]>(),
    Candidate.aggregate<{ _id: string | null; n: number }>([{ $match: { ownerId: { $ne: null } } }, { $group: { _id: "$ownerId", n: { $sum: 1 } } }]),
    Task.aggregate<{ _id: string | null; n: number }>([{ $match: { ownerId: { $ne: null }, status: { $in: OPEN_TASK_STATUSES } } }, { $group: { _id: "$ownerId", n: { $sum: 1 } } }]),
    EmergencyPayrollItem.aggregate<{ _id: string | null; n: number }>([{ $match: { ownerId: { $ne: null }, isActive: true } }, { $group: { _id: "$ownerId", n: { $sum: 1 } } }]),
  ]);
  const cands = toMap(ownerCands);
  const tasks = toMap(ownerTasks);
  const emerg = toMap(ownerEmerg);

  const live = all.filter((u) => !u.deletedAt);
  const deletedCount = all.length - live.length;
  const users = showDeleted ? all : live;
  const leads = live.filter((u) => u.active).map((u) => ({ id: u._id, name: u.name }));
  const owners = live.filter((u) => u.active && (ASSIGNABLE_ROLES as string[]).includes(u.role)).map((u) => ({ id: u._id, name: u.name }));
  const admins = live.filter((u) => u.role === "super_admin" && u.active).length;

  return (
    <>
      <PageHeader
        title="Users & roles"
        description={`Invite staff, assign roles and manage access. Super Admins (${admins} active) can add other admins and manage every user. Every change is audit-logged.`}
        actions={<UserDialogs leads={leads} />}
      />
      <Card>
        <TableWrap>
          <Table>
            <THead>
              <tr>
                <TH>Name</TH>
                <TH>Email</TH>
                <TH>Role</TH>
                <TH>Status</TH>
                <TH>Last sign-in</TH>
                <TH className="text-right">Actions</TH>
              </tr>
            </THead>
            <tbody>
              {users.map((u) => {
                const invite = inviteStateOf(u);
                return (
                  <TR key={u._id} className={u.deletedAt ? "opacity-60" : undefined}>
                    <TD className="font-medium">{u.name}</TD>
                    <TD className="text-muted-foreground">{u.email}</TD>
                    <TD>
                      <Badge tone="primary">{ROLE_LABELS[u.role]}</Badge>
                      {u.extraPermissions.length > 0 && (
                        <Badge tone="warning" className="ml-1.5">
                          +{u.extraPermissions.length} granted
                        </Badge>
                      )}
                    </TD>
                    <TD>
                      {u.deletedAt ? (
                        <Badge tone="danger">Deleted</Badge>
                      ) : invite === "pending" ? (
                        <Badge tone="info">Invited</Badge>
                      ) : invite === "expired" ? (
                        <Badge tone="warning">Invite expired</Badge>
                      ) : u.active ? (
                        <Badge tone="success">Active</Badge>
                      ) : (
                        <Badge tone="neutral">Disabled</Badge>
                      )}
                    </TD>
                    <TD className="text-muted-foreground">{u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString("en-US") : "Never"}</TD>
                    <TD className="text-right">
                      {u.deletedAt ? (
                        <RestoreUserButton user={{ name: u.name, email: u.email, role: u.role }} />
                      ) : (
                        <EditUserButton
                          user={{
                            id: u._id,
                            name: u.name,
                            email: u.email,
                            role: u.role,
                            active: u.active,
                            timezone: u.timezone,
                            teamLeadId: u.teamLeadId ?? "",
                            extraPermissions: u.extraPermissions,
                            isSelf: u._id === me.id,
                            invite,
                            owned: { candidates: cands.get(u._id) ?? 0, tasks: tasks.get(u._id) ?? 0, emergency: emerg.get(u._id) ?? 0 },
                          }}
                          leads={leads.filter((l) => l.id !== u._id)}
                          owners={owners}
                        />
                      )}
                    </TD>
                  </TR>
                );
              })}
            </tbody>
          </Table>
        </TableWrap>
        {deletedCount > 0 && (
          <div className="border-t px-4 py-3 text-xs text-muted-foreground">
            <Button asChild variant="ghost" size="sm">
              <Link href={showDeleted ? "/admin/users" : "/admin/users?deleted=1"}>{showDeleted ? "Hide" : "Show"} {deletedCount} deleted user{deletedCount === 1 ? "" : "s"}</Link>
            </Button>
          </div>
        )}
      </Card>
    </>
  );
}
