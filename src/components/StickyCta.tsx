import type { ReactNode } from "react";

interface StickyCtaProps {
  children: ReactNode;
}

/** One primary action pinned to the bottom thumb zone, above the iOS safe area. */
export function StickyCta({ children }: StickyCtaProps) {
  return (
    <div className="sticky-cta" data-testid="sticky-cta">
      <div className="sticky-cta-inner">{children}</div>
    </div>
  );
}
