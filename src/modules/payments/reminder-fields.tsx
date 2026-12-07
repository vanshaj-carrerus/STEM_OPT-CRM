"use client";

import { useState } from "react";
import { BellRing } from "lucide-react";
import { Field, Input } from "@/components/ui/form";
import { cn } from "@/lib/utils";
import { DEFAULT_PAYMENT_REMINDER_OFFSETS, REMINDER_OFFSET_CHOICES } from "@/lib/payments/reminder-rules";

const label = (n: number) => (n === 0 ? "On the day" : n === 1 ? "1 day before" : `${n} days before`);

/**
 * Reminder date + custom "days before" schedule. Submits `reminderDate` and `reminderOffsets` (comma list) with the
 * surrounding form; leaving the date empty means "no reminder". Used by the payment form and the detail-page dialog.
 */
export function ReminderFields({
  defaultDate,
  defaultOffsets,
  errors = {},
  idPrefix = "rem",
}: {
  defaultDate?: string | null;
  defaultOffsets?: number[];
  errors?: Record<string, string | undefined>;
  idPrefix?: string;
}) {
  const [date, setDate] = useState(defaultDate ?? "");
  const [chosen, setChosen] = useState<number[]>(defaultOffsets?.length ? defaultOffsets : [...DEFAULT_PAYMENT_REMINDER_OFFSETS]);
  const toggle = (n: number) => setChosen((c) => (c.includes(n) ? c.filter((x) => x !== n) : [...c, n].sort((a, b) => b - a)));
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Field label="Payment reminder date" htmlFor={`${idPrefix}-date`} error={errors.reminderDate} hint="The date this payment must be done by. Leave empty for no reminder.">
        <div className="flex gap-2">
          <Input id={`${idPrefix}-date`} name="reminderDate" type="date" value={date} min={today} onChange={(e) => setDate(e.target.value)} />
          {date && (
            <button type="button" className="shrink-0 text-xs text-primary hover:underline" onClick={() => setDate("")}>
              Clear
            </button>
          )}
        </div>
      </Field>
      <div className={cn(!date && "opacity-50")}>
        <p className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <BellRing className="h-3.5 w-3.5" /> Remind me
        </p>
        <input type="hidden" name="reminderOffsets" value={date ? chosen.join(",") : ""} />
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Reminder schedule">
          {REMINDER_OFFSET_CHOICES.map((n) => {
            const on = chosen.includes(n);
            return (
              <button
                key={n}
                type="button"
                disabled={!date}
                aria-pressed={on}
                onClick={() => toggle(n)}
                className={cn(
                  "rounded-full border px-2.5 py-1 text-xs transition-colors disabled:cursor-not-allowed",
                  on ? "border-primary bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:bg-muted",
                )}
              >
                {label(n)}
              </button>
            );
          })}
        </div>
        {errors.reminderOffsets ? (
          <p className="mt-1 text-xs text-danger">{errors.reminderOffsets}</p>
        ) : (
          <p className="mt-1 text-xs text-muted-foreground">In-app and email reminders go out on these days; if nothing is selected the default schedule is used. If the payment is still open after the date, it escalates.</p>
        )}
      </div>
    </div>
  );
}
