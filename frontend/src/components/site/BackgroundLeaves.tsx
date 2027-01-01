"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import {
  FADE_IN_MS,
  FADE_OUT_MS,
  isCalm,
  play,
} from "@/components/results/motion/timing";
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
 * be `relative` to paint over it. Another pair fades in over the old one, in the
 * time the results take to change their view.
 */
export function BackgroundLeaves({ variant }: { variant: keyof typeof PAIRS }) {
  const ref = useRef<HTMLDivElement>(null);
  const shownRef = useRef<{ variant: string; copy: HTMLElement } | null>(null);
  const fadesRef = useRef(new Map<Animation, HTMLElement | null>());

  useLayoutEffect(() => {
    const leaves = ref.current!;
    const old = shownRef.current;
    // React has already replaced the old pair, so a copy of it fades out.
    shownRef.current = { variant, copy: leaves.cloneNode(true) as HTMLElement };
    if (!old || old.variant === variant || isCalm()) return;

    const opacity = Number(getComputedStyle(leaves).opacity);
    const timing = { duration: FADE_OUT_MS + FADE_IN_MS };
    leaves.after(old.copy);
    const out = play(old.copy, [{ opacity }, { opacity: 0 }], {
      ...timing,
      fill: "forwards",
    });
    const into = play(leaves, [{ opacity: 0 }, { opacity: 1 }], timing);
    if (!out || !into) {
      old.copy.remove();
      return;
    }
    const fades = fadesRef.current;
    fades.set(out, old.copy);
    fades.set(into, null);
    setTimeout(() => {
      fades.delete(out);
      fades.delete(into);
      old.copy.remove();
    }, timing.duration);
  }, [variant]);

  // At once when the tab gets hidden, or the page is left.
  useEffect(() => {
    const fades = fadesRef.current;
    const finish = () => {
      fades.forEach((copy, animation) => {
        animation.cancel();
        copy?.remove();
      });
      fades.clear();
    };
    document.addEventListener("visibilitychange", finish);
    return () => {
      document.removeEventListener("visibilitychange", finish);
      finish();
    };
  }, []);

  return (
    <div
      ref={ref}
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
