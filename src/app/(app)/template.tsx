"use client";

import { useEffect, useState } from "react";
import { PageLoader } from "@/components/layout/page-loader";

const MIN_LOADER_MS = 500;

// Set once the first page has mounted in this browser tab; later mounts are page navigations.
let hasMounted = false;

// First load of the website only: full-screen loader for at least MIN_LOADER_MS.
// Page navigations / data loads are handled by NavigationLoader (content area only) and loading.tsx.
export default function Template({ children }: { children: React.ReactNode }) {
  const [show, setShow] = useState(() => !hasMounted);
  useEffect(() => {
    hasMounted = true;
    const t = setTimeout(() => setShow(false), MIN_LOADER_MS);
    return () => clearTimeout(t);
  }, []);
  return (
    <>
      {children}
      {show && <PageLoader fullScreen />}
    </>
  );
}
