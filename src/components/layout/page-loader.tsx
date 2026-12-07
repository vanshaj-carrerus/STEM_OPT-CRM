/* eslint-disable @next/next/no-img-element */
// Loader GIF on a theme-aware background (white in light mode, dark in dark mode).
// fullScreen: covers the whole window (initial website load).
// otherwise: fills only the page area, so the sidebar and top bar stay visible.
export function PageLoader({ fullScreen = false }: { fullScreen?: boolean }) {
  return (
    <div
      role="status"
      aria-label="Loading"
      className={`${fullScreen ? "fixed z-[100]" : "absolute z-10"} inset-0 flex items-center justify-center bg-background`}
    >
      <img src="/loader.webp" alt="Loading" className="loader-img h-40 w-40 object-contain" />
    </div>
  );
}
