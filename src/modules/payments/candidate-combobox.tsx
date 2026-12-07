"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Check, ChevronsUpDown, Loader2, Search, X } from "lucide-react";
import { cn } from "@/lib/utils";

export interface CandidateOption {
  id: string;
  label: string; // "C-0042 · Jane Doe"
  detail?: string; // email · stage
}

interface Row {
  _id: string;
  candidateCode: string;
  legalName: string;
  email?: string;
  stage?: string;
}

const toOption = (r: Row): CandidateOption => ({
  id: r._id,
  label: `${r.candidateCode} · ${r.legalName}`,
  detail: [r.email, r.stage?.replace(/_/g, " ")].filter(Boolean).join(" · ") || undefined,
});

/**
 * Searchable candidate dropdown (combobox). Opens with the first candidates you may see, filters as you type (server-side,
 * record-scoped via /api/candidates), supports the keyboard (↑ ↓ Enter Esc) and submits the chosen id as `candidateId`.
 */
export function CandidateCombobox({
  defaultCandidate,
  locked,
  onChange,
  invalid,
}: {
  defaultCandidate?: CandidateOption;
  locked?: boolean;
  onChange?: (id: string) => void;
  invalid?: boolean;
}) {
  const uid = useId();
  const listId = `${uid}-list`;
  const [selected, setSelected] = useState<CandidateOption | null>(defaultCandidate ?? null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<CandidateOption[]>([]);
  const [total, setTotal] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const seq = useRef(0);

  useEffect(() => {
    onChange?.(selected?.id ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id]);

  // fetch whenever the list is open: empty query → first page, otherwise a debounced search (stale responses are dropped)
  useEffect(() => {
    if (!open || locked) return;
    const mine = ++seq.current;
    const t = setTimeout(async () => {
      setBusy(true);
      setFailed(false);
      try {
        const q = query.trim();
        const res = await fetch(`/api/candidates?pageSize=30${q ? `&q=${encodeURIComponent(q)}` : ""}`);
        if (mine !== seq.current) return;
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as { rows: Row[]; total: number };
        setOptions(data.rows.map(toOption));
        setTotal(data.total);
        setActive(0);
      } catch {
        if (mine === seq.current) setFailed(true);
      } finally {
        if (mine === seq.current) setBusy(false);
      }
    }, query ? 220 : 0);
    return () => clearTimeout(t);
  }, [open, query, locked]);

  // click outside closes the list
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const choose = useCallback((o: CandidateOption) => {
    setSelected(o);
    setQuery("");
    setOpen(false);
  }, []);

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) setOpen(true);
      else setActive((i) => Math.min(i + 1, Math.max(options.length - 1, 0)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      if (open && options[active]) {
        e.preventDefault(); // never submit the payment form from the dropdown
        choose(options[active]);
      }
    } else if (e.key === "Escape") {
      if (open) {
        e.preventDefault();
        setOpen(false);
      }
    }
  }

  return (
    <div ref={rootRef} className="relative">
      <input type="hidden" name="candidateId" value={selected?.id ?? ""} />
      {locked && selected ? (
        <div className="flex items-center rounded-md border bg-muted/40 px-3 py-2 text-sm">{selected.label}</div>
      ) : (
        <>
          <div
            className={cn(
              "flex h-10 items-center gap-2 rounded-md border bg-card px-3 text-sm focus-within:outline-2",
              invalid ? "border-danger" : "border-input",
            )}
          >
            <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            <input
              ref={inputRef}
              role="combobox"
              aria-expanded={open}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={open && options[active] ? `${uid}-opt-${active}` : undefined}
              aria-label="Candidate"
              autoComplete="off"
              className={cn("h-full min-w-0 flex-1 truncate bg-transparent outline-none placeholder:text-muted-foreground", !open && selected && "text-card-foreground")}
              placeholder={selected ? selected.label : "Select a candidate — type a name, email or code…"}
              value={open ? query : (selected?.label ?? "")}
              onFocus={() => setOpen(true)}
              onClick={() => setOpen(true)}
              onChange={(e) => {
                setQuery(e.target.value);
                setOpen(true);
              }}
              onKeyDown={onKeyDown}
            />
            {busy && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" aria-label="Loading" />}
            {selected && (
              <button
                type="button"
                className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                aria-label="Clear candidate"
                onClick={() => {
                  setSelected(null);
                  setQuery("");
                  inputRef.current?.focus();
                }}
              >
                <X className="h-4 w-4" />
              </button>
            )}
            <button type="button" tabIndex={-1} aria-label="Toggle candidate list" className="text-muted-foreground" onClick={() => (open ? setOpen(false) : (setOpen(true), inputRef.current?.focus()))}>
              <ChevronsUpDown className="h-4 w-4" />
            </button>
          </div>

          {open && (
            <div className="absolute z-30 mt-1 w-full overflow-hidden rounded-md border bg-card shadow-lg">
              <ul ref={listRef} id={listId} role="listbox" aria-label="Candidates" className="max-h-64 overflow-auto py-1 text-sm">
                {options.map((o, i) => (
                  <li
                    key={o.id}
                    id={`${uid}-opt-${i}`}
                    data-index={i}
                    role="option"
                    aria-selected={selected?.id === o.id}
                    className={cn("flex cursor-pointer items-center justify-between gap-3 px-3 py-2", i === active ? "bg-muted" : "hover:bg-muted/60")}
                    onMouseEnter={() => setActive(i)}
                    onMouseDown={(e) => e.preventDefault()} // keep focus in the input
                    onClick={() => choose(o)}
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{o.label}</span>
                      {o.detail && <span className="block truncate text-xs text-muted-foreground">{o.detail}</span>}
                    </span>
                    {selected?.id === o.id && <Check className="h-4 w-4 shrink-0 text-primary" aria-hidden />}
                  </li>
                ))}
              </ul>
              {!busy && options.length === 0 && (
                <p className="px-3 py-3 text-sm text-muted-foreground">{failed ? "Could not load candidates. Try again." : query.trim() ? `No candidates match “${query.trim()}”.` : "No candidates available."}</p>
              )}
              {total > options.length && options.length > 0 && <p className="border-t px-3 py-1.5 text-xs text-muted-foreground">Showing {options.length} of {total} — keep typing to narrow down.</p>}
            </div>
          )}
        </>
      )}
    </div>
  );
}
