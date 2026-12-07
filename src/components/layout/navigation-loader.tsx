"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { PageLoader } from "@/components/layout/page-loader";

const MIN_MS = 500; // always visible at least this long, even if the page is ready instantly
const MAX_MS = 10_000; // safety: never leave the loader stuck

const here = () => location.pathname + location.search;

/**
 * Shows the content-area loader for EVERY in-app navigation: sidebar links, dynamic pages (/candidates/123),
 * tab / pagination / filter links (?tab=…, ?page=…) and GET filter forms. It starts on click/submit and
 * ends once the new URL has rendered (and MIN_MS has passed).
 */
export function NavigationLoader() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const key = `${pathname}?${search}`;

  const [active, setActive] = useState(false);
  const activeRef = useRef(false);
  const startedAt = useRef(0);
  const lastKey = useRef(key);
  const safety = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    const stop = () => {
      activeRef.current = false;
      clearTimeout(safety.current);
      setActive(false);
    };
    const begin = (url: URL) => {
      if (url.origin !== location.origin || url.pathname + url.search === here()) return;
      activeRef.current = true;
      startedAt.current = Date.now();
      setActive(true);
      clearTimeout(safety.current);
      safety.current = setTimeout(stop, MAX_MS);
    };

    const onClick = (e: MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a");
      if (!a || !a.href || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
      begin(new URL(a.href, location.href));
    };
    const onSubmit = (e: SubmitEvent) => {
      const form = e.target as HTMLFormElement;
      if (form.method.toLowerCase() !== "get" || (form.target && form.target !== "_self")) return;
      const url = new URL(form.action, location.href);
      new FormData(form).forEach((v, k) => typeof v === "string" && url.searchParams.set(k, v));
      begin(url);
    };

    document.addEventListener("click", onClick, true);
    document.addEventListener("submit", onSubmit, true);
    return () => {
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("submit", onSubmit, true);
      clearTimeout(safety.current);
    };
  }, []);

  // The URL changed → the new page has rendered; hide the loader once the minimum time is up.
  useEffect(() => {
    if (lastKey.current === key) return;
    lastKey.current = key;
    if (!activeRef.current) return;
    const wait = Math.max(0, MIN_MS - (Date.now() - startedAt.current));
    const t = setTimeout(() => {
      activeRef.current = false;
      clearTimeout(safety.current);
      setActive(false);
    }, wait);
    return () => clearTimeout(t);
  }, [key]);

  return active ? <PageLoader /> : null;
}
