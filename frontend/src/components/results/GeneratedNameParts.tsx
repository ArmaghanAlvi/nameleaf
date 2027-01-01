"use client";

import { useEffect, useRef, useState } from "react";
import type { NamePartKind, NameResult } from "@/features/generator/types";

const partKindLabels: Record<NamePartKind, string> = {
  root: "Verified root",
  word: "Existing word",
  inspired: "Inspired fragment",
  crafted: "Crafted element",
};

/**
 * How a generated name was put together. NOT USED YET: the API never returns
 * category "generated" (see lib/features.ts). Kept deliberately -- it is the
 * only surviving spec of the generated-name UI. Revisit when /generate is
 * wired in.
 */
export function GeneratedNameParts({ result }: { result: NameResult }) {
  const [shown, setShown] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  function scheduleShow() {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setShown(true), 550);
  }

  function hide() {
    clearTimeout(timer.current);
    setShown(false);
  }

  if (!result.parts || result.parts.length === 0) return null;

  return (
    <div
      className="relative mt-5"
      onMouseEnter={scheduleShow}
      onMouseLeave={hide}
    >
      <button
        type="button"
        className="min-h-11 w-full cursor-pointer rounded-md border border-eg bg-panel px-3 text-left"
        aria-expanded={shown}
      >
        <span className="font-sans text-[15px] font-semibold text-ink">
          Generation logic
        </span>
      </button>

      <div
        className={`absolute inset-x-0 top-full z-20 mt-2 rounded-lg border border-line bg-panel p-3 shadow-lg transition duration-150 motion-reduce:transition-none ${
          shown
            ? "pointer-events-auto opacity-100"
            : "pointer-events-none opacity-0"
        }`}
      >
        <div className="space-y-3">
          {result.parts.map((part) => (
            <div
              key={`${result.id}-${part.text}`}
              className="rounded-md border border-line bg-soft p-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="text-[20px] font-bold">
                    {part.text}
                  </p>

                  <p className="mt-1 font-sans text-[15px] text-mute">
                    {part.language}
                  </p>
                </div>

                <span className="font-sans text-[15px] text-mute">
                  {partKindLabels[part.kind]}
                </span>
              </div>

              <p className="mt-3 text-[18px] leading-[1.35]">
                {part.meaning}
              </p>

              {part.note && (
                <p className="mt-1 text-[16px] text-mute">
                  {part.note}
                </p>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
