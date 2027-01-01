import { BACKGROUND_LEAF } from "./background-leaf";

const PAIRS = {
  cards: [
    "right-[-260px] top-[330px] w-[900px] rotate-[26deg]",
    "bottom-[-430px] left-[70px] w-[640px] rotate-[-64deg]",
  ],
  collapsed: [
    "left-[-300px] top-[420px] w-[920px] rotate-[-28deg]",
    "bottom-[-430px] right-[40px] w-[640px] rotate-[50deg]",
  ],
} as const;

/**
 * Two faint leaves behind a results page. Fixed to the window, so they stay
 * still while the page scrolls. Put this first in the page: what follows must
 * be `relative` to paint over it.
 */
export function BackgroundLeaves({ variant }: { variant: keyof typeof PAIRS }) {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 overflow-hidden"
    >
      {PAIRS[variant].map((place) => (
        <svg
          key={place}
          viewBox={BACKGROUND_LEAF.viewBox}
          className={`absolute h-auto max-w-none ${place}`}
          style={{ opacity: "var(--ghost-o)" }}
        >
          <path d={BACKGROUND_LEAF.blade} className="fill-ghost" />
          <path
            d={BACKGROUND_LEAF.veins}
            className="fill-none stroke-bg"
            strokeWidth=".9"
          />
        </svg>
      ))}
    </div>
  );
}
