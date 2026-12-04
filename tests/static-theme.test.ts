import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * AC-17 (Existing website theme unchanged across all new screens and responsive breakpoints).
 * The theme is applied LATER; what must hold NOW is that every screen takes its colours, fonts and radii only from the
 * shared theme tokens (src/app/globals.css) and shared components — so swapping the tokens re-themes every new screen at once.
 */
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : /\.(tsx|ts)$/.test(f) ? [p] : [];
  });
const files = ["src/app", "src/components", "src/modules"].flatMap(walk).filter((f) => !f.endsWith("globals.css"));

describe("AC-17: theme tokens are the single source of colour, font and radius", () => {
  it("no screen or component hard-codes a hex/rgb colour", () => {
    const offenders = files.filter((f) => /#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(readFileSync(f, "utf8").replace(/\/\/.*$/gm, "").replace(/\{\/\*[\s\S]*?\*\/\}/g, "")));
    expect(offenders).toEqual([]);
  });
  it("no screen hard-codes a font family", () => {
    expect(files.filter((f) => /fontFamily|font-family/.test(readFileSync(f, "utf8")))).toEqual([]);
  });
  it("globals.css defines the tokens every screen reads, for light and dark", () => {
    const css = readFileSync("src/app/globals.css", "utf8");
    for (const t of ["--background", "--foreground", "--primary", "--card", "--border", "--sidebar", "--radius", "--danger", "--success", "--warning"]) expect(css).toContain(t);
    expect(css).toMatch(/prefers-color-scheme:\s*dark/);
    expect(css).toMatch(/data-theme/);
  });
  it("new admin screens are built from the shared layout components", () => {
    for (const page of ["admin/access-review", "admin/retention", "admin/integrations", "admin/users", "admin/audit"]) {
      const src = readFileSync(`src/app/(app)/${page}/page.tsx`, "utf8");
      expect(src, page).toContain("@/components/layout/page-header");
      expect(src, page).toContain("@/components/ui/card");
    }
  });
});
