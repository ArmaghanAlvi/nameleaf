"use client";

import { useSyncExternalStore } from "react";
import { estimateText, type MeasureText, type TextFont } from "./layout-shared";

// One canvas and one cache for the whole page. When a font arrives and changes
// a width that was used, `current` becomes a new function, so layouts that
// depend on it run again.
interface Measurer {
  measure: MeasureText;
  used: Map<string, { text: string; font: TextFont; width: number }>;
}
let current: Measurer | null = null;

function createMeasurer(): Measurer {
  const context = document.createElement("canvas").getContext("2d");
  const used: Measurer["used"] = new Map();
  if (!context) return { measure: estimateText, used };
  // The families behind font-serif and font-sans, as the browser resolved them.
  const family = (className: string) => {
    const probe = document.createElement("span");
    probe.className = className;
    document.body.append(probe);
    const value = getComputedStyle(probe).fontFamily;
    probe.remove();
    return value;
  };
  const serif = family("font-serif");
  const sans = family("font-sans");

  const measure: MeasureText = (text, font) => {
    const style = `${font.italic ? "italic " : ""}${font.weight} ${font.size}px `;
    const families = font.sans ? sans : serif;
    const css = style + families;
    const key = `${css}|${text}`;
    let width = used.get(key)?.width;
    if (width === undefined) {
      // Alegreya alone: with the whole list, check() also waits for fallback
      // fonts that cover this text but are never used, so never load.
      if (document.fonts.check(style + families.split(",")[0], text)) {
        context.font = css;
        width = context.measureText(text).width;
      } else {
        width = estimateText(text, font);
      }
      used.set(key, { text, font, width });
    }
    return width;
  };
  return { measure, used };
}

function subscribe(onChange: () => void) {
  const refresh = () => {
    const next = createMeasurer();
    // The hover card loads fonts too. Laying out a thousand words again for
    // that would be a visible hitch on the first hover.
    const same =
      current &&
      [...current.used.values()].every(
        ({ text, font, width }) =>
          Math.abs(next.measure(text, font) - width) < 0.1
      );
    if (same) return;
    current = next;
    onChange();
  };
  document.fonts.addEventListener("loadingdone", refresh);
  return () => document.fonts.removeEventListener("loadingdone", refresh);
}

const getSnapshot = () => (current ??= createMeasurer()).measure;

/** Real text widths, or estimates for text whose font hasn't loaded yet. */
export const useTextMeasure = (): MeasureText =>
  useSyncExternalStore(subscribe, getSnapshot, () => estimateText);
