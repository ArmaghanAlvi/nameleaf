// What the Map and Wheel layouts share. Pure functions: no React, no DOM.
import { isName, nameTitle } from "@/features/generator/result-model";
import type { NameResult } from "@/features/generator/types";

export interface TextFont {
  size: number;
  weight: 400 | 700;
  italic?: boolean;
  /** Labels are Alegreya Sans, words are Alegreya. */
  sans?: boolean;
}
export type MeasureText = (text: string, font: TextFont) => number;

export interface LayoutOptions {
  searchedWord: string;
  measure: MeasureText;
}

export type Tone = "ink" | "name" | "mute";

/**
 * What a part of a drawing is, from one drawing to the next, so it can move to
 * its new place. Keys are unique among the parts of one kind.
 */
export interface Part {
  key: string;
  /** Key of the word, name or language it belongs to, which has a label. */
  owner: string;
  /** A part that comes to face the other way is a new one: it can't turn. */
  facing?: "left" | "right";
}

export interface Label extends Part {
  /** Where the text starts, or ends with anchor "end"; y is the baseline. */
  x: number;
  y: number;
  /** Degrees, around x, y. */
  rotate?: number;
  anchor: "start" | "middle" | "end";
  text: string;
  font: TextFont;
  tone: Tone;
  romanization?: string;
  romanizationSize?: number;
  /** Map's left half reads towards the trunk: the romanisation comes first. */
  romanizationFirst?: boolean;
  underline?: boolean;
  /** A page-coloured outline that keeps text readable over a branch. */
  halo?: boolean;
  /** Width of text and romanisation together. */
  width: number;
}

export interface Leaf extends Part {
  x: number;
  y: number;
  angle: number;
  size: number;
  name: boolean;
}

export interface Limb extends Part {
  d: string;
  width: number;
}

export type HitTarget =
  | { kind: "result"; result: NameResult }
  | { kind: "more"; treeKey: string; count: number; language: string };

/** A box over a word. It turns around the middle of its left edge. */
export interface Hit {
  key: string;
  target: HitTarget;
  language: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rotate: number;
}

export interface TreeDrawing {
  /** Top left corner of the drawing. */
  minX: number;
  minY: number;
  width: number;
  height: number;
  limbs: Limb[];
  leaves: Leaf[];
  labels: Label[];
  /** Wheel: an arc per language. */
  rim?: (Part & { d: string; name: boolean })[];
  hits: Hit[];
  /** Wheel: words turn around the pivot. Map: they slide. */
  turns: boolean;
  /** The point that the centre or the plate goes with. */
  pivot: { x: number; y: number };
}

export const ROMAN_GAP = 6;

export const round = (v: number) => Math.round(v * 10) / 10;

/** An almond leaf pointing along +x from its stalk. */
export const bladePath = (s: number) =>
  `M0 0C${round(s * 0.35)} ${round(-s * 0.42)} ${round(s * 0.9)} ${round(-s * 0.36)} ${round(s * 1.45)} 0` +
  `C${round(s * 0.9)} ${round(s * 0.36)} ${round(s * 0.35)} ${round(s * 0.42)} 0 0Z`;

const CJK = /[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/;
export const isRtlText = (text: string) => /[\u0590-\u08ff]/.test(text);

/** First guess at a width, until the fonts are ready: em per character. */
export const estimateText: MeasureText = (text, font) => {
  let em = 0;
  for (const ch of text) {
    if (/\p{M}/u.test(ch)) continue;
    em += CJK.test(ch) ? 1 : /[\u0400-\u04ff]/.test(ch) ? 0.56 : 0.48;
  }
  return em * font.size * (font.weight === 700 ? 1.05 : 1);
};

const segmenter = new Intl.Segmenter();

/** The text, or as much of it as fits followed by "…". */
export function fitText(
  text: string,
  font: TextFont,
  room: number,
  measure: MeasureText
): string {
  if (measure(text, font) <= room) return text;
  // By grapheme, so a Devanagari syllable or an accent is never cut in two.
  const parts = [...segmenter.segment(text)].map((s) => s.segment);
  let low = 1;
  let high = parts.length - 1;
  const cut = (n: number) => parts.slice(0, n).join("").trimEnd() + "…";
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (measure(cut(middle), font) <= room) low = middle;
    else high = middle - 1;
  }
  return cut(low);
}

/** What the trees write for a result: words as they are, names by title. */
export const labelText = (r: NameResult) =>
  r.category === "established" ? nameTitle(r).title : r.name;

/**
 * The few words under a word in Map. For a name, the part of its meaning that
 * mentions the searched word, which is often not the first.
 */
export function shortMeaning(r: NameResult, searchedWord: string): string {
  const parts = r.meaning
    .replace(/ \([^)]*\)/g, "")
    .split(/[,;]\s*/)
    .filter(Boolean);
  const wanted = searchedWord.toLowerCase();
  const match =
    isName(r) && wanted
      ? parts.find((p) => p.toLowerCase().includes(wanted))
      : undefined;
  const text = (match ?? parts[0] ?? "").replace(
    /^the (quality|state) of /,
    ""
  );
  return text.length > 25 ? text.slice(0, 24).trim() + "…" : text;
}

/** The first `max` names, and how many are left for "+N more". */
export const capNames = (names: NameResult[], max: number) => ({
  shown: names.slice(0, max),
  hidden: Math.max(0, names.length - max),
});
