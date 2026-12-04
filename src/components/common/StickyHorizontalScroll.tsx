import React, { useCallback, useEffect, useRef, useState } from "react";

interface StickyHorizontalScrollProps {
  children: React.ReactNode;
  className?: string;
}

export const StickyHorizontalScroll: React.FC<StickyHorizontalScrollProps> = ({
  children,
  className = "",
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const stickyBarRef = useRef<HTMLDivElement>(null);
  const syncLockRef = useRef<"content" | "bar" | null>(null);
  const rafRef = useRef<number | null>(null);

  const [metrics, setMetrics] = useState<{
    hasOverflow: boolean;
    scrollWidth: number;
    clientWidth: number;
  }>({
    hasOverflow: false,
    scrollWidth: 0,
    clientWidth: 0,
  });

  const updateMetrics = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const sw = el.scrollWidth;
    const cw = el.clientWidth;
    const hasOverflow = sw > cw + 2;

    setMetrics((prev) =>
      prev.hasOverflow === hasOverflow &&
      prev.scrollWidth === sw &&
      prev.clientWidth === cw
        ? prev
        : { hasOverflow, scrollWidth: sw, clientWidth: cw },
    );

    if (stickyBarRef.current && stickyBarRef.current.scrollLeft !== el.scrollLeft) {
      stickyBarRef.current.scrollLeft = el.scrollLeft;
    }
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    updateMetrics();

    const ro = new ResizeObserver(() => {
      updateMetrics();
    });
    ro.observe(el);
    if (el.firstElementChild) {
      ro.observe(el.firstElementChild);
    }

    const mo = new MutationObserver(() => {
      if (el.firstElementChild) {
        ro.observe(el.firstElementChild);
      }
      updateMetrics();
    });
    mo.observe(el, { childList: true });

    window.addEventListener("resize", updateMetrics);
    return () => {
      ro.disconnect();
      mo.disconnect();
      window.removeEventListener("resize", updateMetrics);
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [updateMetrics]);

  const handleContentScroll = useCallback(() => {
    const el = containerRef.current;
    const bar = stickyBarRef.current;
    if (!el || !bar) return;
    if (syncLockRef.current === "bar") return;

    syncLockRef.current = "content";
    bar.scrollLeft = el.scrollLeft;
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => {
      syncLockRef.current = null;
    });
  }, []);

  const handleBarScroll = useCallback(() => {
    const el = containerRef.current;
    const bar = stickyBarRef.current;
    if (!el || !bar) return;
    if (syncLockRef.current === "content") return;

    syncLockRef.current = "bar";
    el.scrollLeft = bar.scrollLeft;
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => {
      syncLockRef.current = null;
    });
  }, []);

  const scrollStep = useCallback((delta: number) => {
    const el = containerRef.current;
    if (!el) return;
    el.scrollBy({ left: delta, behavior: "smooth" });
  }, []);

  return (
    <div className={`relative ${className}`}>
      <div
        ref={containerRef}
        onScroll={handleContentScroll}
        className={`overflow-x-auto ${metrics.hasOverflow ? "no-scrollbar-x" : ""}`}
      >
        {children}
      </div>

      {metrics.hasOverflow && (
        <div className="sticky bottom-2 md:bottom-[2px] z-30 mx-3 mt-1 mb-0.5 flex items-center gap-1.5 rounded-xl bg-white/95 backdrop-blur-md border border-[#d8d8f1] shadow-[0_8px_24px_rgba(24,26,44,0.12)] px-2 py-1">
          <button
            type="button"
            onClick={() => scrollStep(-320)}
            className="size-6 shrink-0 rounded-lg bg-[#f4f2ff] hover:bg-[#e6e6ff] text-[#434655] flex items-center justify-center cursor-pointer transition-colors"
            title="Geser ke kiri"
            aria-label="Geser tabel ke kiri"
          >
            <span className="material-symbols-outlined text-[15px]">chevron_left</span>
          </button>

          <div
            ref={stickyBarRef}
            onScroll={handleBarScroll}
            className="flex-1 min-w-0 overflow-x-auto overflow-y-hidden desktop-scrollbar py-0.5"
            aria-label="Scroll horizontal tabel"
          >
            <div style={{ width: `${metrics.scrollWidth}px`, height: "1px" }} />
          </div>

          <button
            type="button"
            onClick={() => scrollStep(320)}
            className="size-6 shrink-0 rounded-lg bg-[#f4f2ff] hover:bg-[#e6e6ff] text-[#434655] flex items-center justify-center cursor-pointer transition-colors"
            title="Geser ke kanan"
            aria-label="Geser tabel ke kanan"
          >
            <span className="material-symbols-outlined text-[15px]">chevron_right</span>
          </button>
        </div>
      )}
    </div>
  );
};
