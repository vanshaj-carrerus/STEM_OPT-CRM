"use client";

import { useActionState, useState } from "react";
import { Plus, Pencil, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Field, FormAlert, Input, Select, SubmitButton } from "@/components/ui/form";
import { PERMISSIONS, ROLES, ROLE_LABELS, type Permission, type Role } from "@/lib/rbac/permissions";
import {
  createUserAction,
  deleteUserAction,
  inviteUserAction,
  resendInviteAction,
  resetUserPasswordAction,
  updateProfileAction,
  updateUserAction,
  type UserFormState,
} from "./actions";

type Lead = { id: string; name: string };
type Owner = { id: string; name: string };

const TIMEZONES = [
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Phoenix",
  "America/Los_Angeles",
  "America/Anchorage",
  "Pacific/Honolulu",
  "Asia/Kolkata",
  "Europe/London",
  "UTC",
];

const ROLE_OPTIONS = ROLES.filter((r) => r !== "candidate_portal");

function TempPassword({ email, password }: { email?: string; password: string }) {
  return (
    <div className="space-y-2 rounded-md border border-warning/40 bg-warning-bg p-3 text-sm">
      <p className="font-medium text-warning">Temporary password (shown once)</p>
      <p>
        Share securely with <span className="font-medium">{email}</span>. They must change it at first sign-in.
      </p>
      <code className="block select-all rounded bg-card px-2 py-1.5 font-mono text-sm">{password}</code>
    </div>
  );
}

/** Shows the outcome of an invite: sent, or a manual link when the e-mail could not be delivered. */
function InviteOutcome({ state }: { state: UserFormState }) {
  if (state.emailed) {
    return (
      <div className="rounded-md border border-success/40 bg-success-bg p-3 text-sm text-success">
        {state.restored ? "Account restored. " : ""}Invitation sent to <span className="font-medium">{state.email}</span>. The link can be opened more than once and expires in 7 days.
      </div>
    );
  }
  return (
    <div className="space-y-2 rounded-md border border-warning/40 bg-warning-bg p-3 text-sm">
      <p className="font-medium text-warning">The invite e-mail could not be sent</p>
      {state.emailError && <p className="text-xs text-muted-foreground">{state.emailError}</p>}
      <p>
        The account exists. Send this invite link to <span className="font-medium">{state.email}</span> yourself:
      </p>
      <code className="block select-all break-all rounded bg-card px-2 py-1.5 font-mono text-xs">{state.inviteUrl}</code>
    </div>
  );
}

function RoleSelect({ defaultValue }: { defaultValue: Role }) {
  return (
    <Select id="role" name="role" defaultValue={defaultValue} required>
      {ROLE_OPTIONS.map((r) => (
        <option key={r} value={r}>
          {ROLE_LABELS[r]}
        </option>
      ))}
    </Select>
  );
}

function LeadSelect({ leads, defaultValue = "" }: { leads: Lead[]; defaultValue?: string }) {
  return (
    <Select id="teamLeadId" name="teamLeadId" defaultValue={defaultValue}>
      <option value="">— none —</option>
      {leads.map((l) => (
        <option key={l.id} value={l.id}>
          {l.name}
        </option>
      ))}
    </Select>
  );
}

function InviteForm({ leads, onDone }: { leads: Lead[]; onDone: () => void }) {
  const [state, action] = useActionState<UserFormState, FormData>(inviteUserAction, {});
  if (state.ok) {
    return (
      <div className="space-y-4">
        <InviteOutcome state={state} />
        <Button onClick={onDone} className="w-full">
          Done
        </Button>
      </div>
    );
  }
  return (
    <form action={action} className="space-y-4">
      <FormAlert error={state.error} />
      <Field label="Full name" htmlFor="name" required>
        <Input id="name" name="name" required />
      </Field>
      <Field label="Work email" htmlFor="email" required>
        <Input id="email" name="email" type="email" required />
      </Field>
      <Field label="Role" htmlFor="role" required hint="Choose Super Admin to add another administrator who can manage all users.">
        <RoleSelect defaultValue="compliance_associate" />
      </Field>
      <Field label="Team lead (escalation)" htmlFor="teamLeadId" hint="Overdue tasks escalate owner → team lead → compliance manager → admin.">
        <LeadSelect leads={leads} />
      </Field>
      <SubmitButton className="w-full" pendingText="Sending invite…">
        Send invite
      </SubmitButton>
    </form>
  );
}

function CreateForm({ leads, onDone }: { leads: Lead[]; onDone: () => void }) {
  const [state, action] = useActionState<UserFormState, FormData>(createUserAction, {});
  if (state.ok && state.tempPassword) {
    return (
      <div className="space-y-4">
        <TempPassword email={state.email} password={state.tempPassword} />
        <Button onClick={onDone} className="w-full">
          Done
        </Button>
      </div>
    );
  }
  return (
    <form action={action} className="space-y-4">
      <FormAlert error={state.error} />
      <Field label="Full name" htmlFor="name" required>
        <Input id="name" name="name" required />
      </Field>
      <Field label="Work email" htmlFor="email" required>
        <Input id="email" name="email" type="email" required />
      </Field>
      <Field label="Role" htmlFor="role" required>
        <RoleSelect defaultValue="compliance_associate" />
      </Field>
      <Field label="Team lead (escalation)" htmlFor="teamLeadId">
        <LeadSelect leads={leads} />
      </Field>
      <SubmitButton className="w-full" pendingText="Creating…">
        Create with temporary password
      </SubmitButton>
    </form>
  );
}

export function UserDialogs({ leads }: { leads: Lead[] }) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"invite" | "temp">("invite");
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>
          <Plus className="h-4 w-4" /> Invite user
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Invite user"
        description={
          mode === "invite"
            ? "We e-mail a link (valid 7 days, reusable until then) to set a password. After that they sign in with a 6-digit code sent to their email."
            : "A temporary password is shown once; the user must change it at first sign-in."
        }
      >
        {open && (
          <div className="space-y-4">
            <div className="inline-flex rounded-md border p-0.5 text-xs" role="tablist" aria-label="How to add the user">
              {(["invite", "temp"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  role="tab"
                  aria-selected={mode === m}
                  onClick={() => setMode(m)}
                  className={`rounded px-3 py-1.5 font-medium ${mode === m ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}
                >
                  {m === "invite" ? "Email invite (recommended)" : "Temporary password"}
                </button>
              ))}
            </div>
            {mode === "invite" ? <InviteForm key="invite" leads={leads} onDone={() => setOpen(false)} /> : <CreateForm key="temp" leads={leads} onDone={() => setOpen(false)} />}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export interface EditableUser {
  id: string;
  name: string;
  email: string;
  role: Role;
  active: boolean;
  timezone: string;
  teamLeadId: string;
  extraPermissions: Permission[];
  isSelf: boolean;
  invite: "none" | "pending" | "expired";
  /** Work that must be handed over before this account can be deleted. */
  owned: { candidates: number; tasks: number; emergency: number };
}

const SENSITIVE_GRANTABLE = PERMISSIONS.filter((p) => p.startsWith("sensitive."));

function ProfileForm({ user }: { user: EditableUser }) {
  const [state, action] = useActionState<UserFormState, FormData>(updateProfileAction, {});
  const zones = TIMEZONES.includes(user.timezone) ? TIMEZONES : [user.timezone, ...TIMEZONES];
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="id" value={user.id} />
      <FormAlert error={state.error} message={state.ok ? state.message : undefined} />
      <Field label="Full name" htmlFor="p-name">
        <Input id="p-name" name="name" defaultValue={user.name} required />
      </Field>
      <Field label="Work email" htmlFor="p-email" hint="Changing the email signs the user out everywhere.">
        <Input id="p-email" name="email" type="email" defaultValue={user.email} required />
      </Field>
      <Field label="Time zone" htmlFor="p-tz">
        <Select id="p-tz" name="timezone" defaultValue={user.timezone}>
          {zones.map((z) => (
            <option key={z} value={z}>
              {z}
            </option>
          ))}
        </Select>
      </Field>
      <SubmitButton variant="outline" className="w-full">
        Save profile
      </SubmitButton>
    </form>
  );
}

function InviteSection({ user }: { user: EditableUser }) {
  const [state, action] = useActionState<UserFormState, FormData>(resendInviteAction, {});
  return (
    <form action={action} className="space-y-3 border-t pt-4">
      <input type="hidden" name="id" value={user.id} />
      <p className="text-xs text-muted-foreground">
        {user.invite === "expired" ? "The invite link has expired." : "This user has not accepted their invite yet."}
      </p>
      {state.ok && <InviteOutcome state={state} />}
      <FormAlert error={state.error} />
      {!state.ok && (
        <SubmitButton variant="outline" className="w-full" pendingText="Sending…">
          {user.invite === "expired" ? "Send a new invite" : "Resend invite"}
        </SubmitButton>
      )}
    </form>
  );
}

function DeleteSection({ user, owners }: { user: EditableUser; owners: Owner[] }) {
  const [state, action] = useActionState<UserFormState, FormData>(deleteUserAction, {});
  const total = user.owned.candidates + user.owned.tasks + user.owned.emergency;
  if (state.ok) return <FormAlert message={state.message} />;
  return (
    <form action={action} className="space-y-3 border-t pt-4">
      <input type="hidden" name="id" value={user.id} />
      <input type="hidden" name="email" value={user.email} />
      <p className="text-sm font-medium text-danger">Delete user</p>
      <p className="text-xs text-muted-foreground">
        Removes sign-in access immediately. Their name stays on past audit entries. You can restore them later by inviting the same email again.
      </p>
      <FormAlert error={state.error} />
      {total > 0 && (
        <Field
          label="Hand over their work to"
          htmlFor="reassignToId"
          required
          hint={`Owns ${user.owned.candidates} candidate(s), ${user.owned.tasks} open task(s), ${user.owned.emergency} active emergency item(s).`}
        >
          <Select id="reassignToId" name="reassignToId" defaultValue="" required>
            <option value="" disabled>
              Choose a person…
            </option>
            {owners
              .filter((o) => o.id !== user.id)
              .map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
          </Select>
        </Field>
      )}
      <Field label={`Type ${user.email} to confirm`} htmlFor="confirm">
        <Input id="confirm" name="confirm" autoComplete="off" required />
      </Field>
      <SubmitButton variant="outline" className="w-full text-danger" pendingText="Deleting…">
        Delete user
      </SubmitButton>
    </form>
  );
}

function EditForm({ user, leads, owners }: { user: EditableUser; leads: Lead[]; owners: Owner[] }) {
  const [state, action] = useActionState<UserFormState, FormData>(updateUserAction, {});
  const [reset, resetAction] = useActionState<UserFormState, FormData>(resetUserPasswordAction, {});
  return (
    <div className="space-y-5">
      <ProfileForm user={user} />
      <form action={action} className="space-y-4 border-t pt-4">
        <input type="hidden" name="id" value={user.id} />
        <FormAlert error={state.error} message={state.ok ? "Saved." : undefined} />
        <Field label="Role" htmlFor="role">
          <Select id="role" name="role" defaultValue={user.role} disabled={user.isSelf}>
            {ROLE_OPTIONS.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </Select>
          {user.isSelf && <input type="hidden" name="role" value={user.role} />}
        </Field>
        <Field label="Team lead" htmlFor="teamLeadId">
          <LeadSelect leads={leads} defaultValue={user.teamLeadId} />
        </Field>
        <fieldset className="space-y-1.5">
          <legend className="mb-1.5 text-xs font-medium text-muted-foreground">Sensitive field access (logged when used)</legend>
          {SENSITIVE_GRANTABLE.map((p) => (
            <label key={p} className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="extraPermissions" value={p} defaultChecked={user.extraPermissions.includes(p)} />
              {p.replace("sensitive.", "").replace(".view", "")}
            </label>
          ))}
        </fieldset>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="active" defaultChecked={user.active} disabled={user.isSelf} />
          Account active
          {user.isSelf && <input type="hidden" name="active" value="on" />}
        </label>
        <SubmitButton className="w-full">Save access</SubmitButton>
      </form>
      {user.invite !== "none" && <InviteSection user={user} />}
      {user.invite === "none" && (
        <form action={resetAction} className="border-t pt-4">
          <input type="hidden" name="id" value={user.id} />
          {reset.ok && reset.tempPassword && <TempPassword email={reset.email} password={reset.tempPassword} />}
          <FormAlert error={reset.error} />
          {!reset.ok && (
            <SubmitButton variant="outline" className="w-full" pendingText="Resetting…">
              Reset password &amp; sign out everywhere
            </SubmitButton>
          )}
        </form>
      )}
      {!user.isSelf && <DeleteSection user={user} owners={owners} />}
      {user.isSelf && <p className="border-t pt-4 text-xs text-muted-foreground">You can&apos;t delete or deactivate your own account. Ask another Super Admin.</p>}
    </div>
  );
}

export function EditUserButton({ user, leads, owners }: { user: EditableUser; leads: Lead[]; owners: Owner[] }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          <Pencil className="h-3.5 w-3.5" /> Manage
        </Button>
      </DialogTrigger>
      <DialogContent title={user.name} description={user.email}>
        {open && <EditForm user={user} leads={leads} owners={owners} />}
      </DialogContent>
    </Dialog>
  );
}

/** Restore a deleted user = invite the same email again (fresh password, no leftover permissions). */
export function RestoreUserButton({ user }: { user: { name: string; email: string; role: Role } }) {
  const [state, action] = useActionState<UserFormState, FormData>(inviteUserAction, {});
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          <RotateCcw className="h-3.5 w-3.5" /> Restore
        </Button>
      </DialogTrigger>
      <DialogContent title={`Restore ${user.name}`} description="Re-sends an invitation. They set a new password; old permission grants are not restored.">
        {open &&
          (state.ok ? (
            <InviteOutcome state={state} />
          ) : (
            <form action={action} className="space-y-3">
              <FormAlert error={state.error} />
              <input type="hidden" name="name" value={user.name} />
              <input type="hidden" name="email" value={user.email} />
              <Field label="Role" htmlFor="restore-role">
                <Select id="restore-role" name="role" defaultValue={user.role}>
                  {ROLE_OPTIONS.map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABELS[r]}
                    </option>
                  ))}
                </Select>
              </Field>
              <SubmitButton className="w-full" pendingText="Sending…">
                Restore &amp; send invite
              </SubmitButton>
            </form>
          ))}
      </DialogContent>
    </Dialog>
  );
}
