// Tree (Wheel): the tree seen from above. Each ring is one step further from the
// searched word. Port of V.Willow in notes/redesign/source/treeviews.mjs; the
// numbers are the mock's.
import {
  flatten,
  isName,
  type LanguageTree,
  type WordNode,
} from "@/features/generator/result-model";
import type { NameResult } from "@/features/generator/types";
import {
  capNames,
  fitText,
  labelText,
  ROMAN_GAP,
  round,
  type HitTarget,
  type LayoutOptions,
  type TextFont,
  type TreeDrawing,
} from "./layout-shared";

export const WHEEL_MAX_NAMES = 6;

const RINGS = [178, 326, 462];
const EXTRA_RING = 140;
const RIM = 622;
/** Room outside the rim for the language names, then the page margin. */
const OUTSIDE = 23;
const MARGIN = 14;
/** Slots in the mock. More than this pushes every ring outwards. */
const MOCK_SLOTS = 69;
const LANGUAGE_GAP = 0.7;
const TEXT_START = 20;
const CENTRE_FONT: TextFont = { size: 25, weight: 700 };
const LANGUAGE_FONT: TextFont = { size: 15, weight: 700, sans: true };

/** Side of the mock's drawing: what the Wheel's scale is measured against. */
export const MOCK_WHEEL_SIZE = (RIM + OUTSIDE + MARGIN) * 2;

export interface WheelDrawing extends TreeDrawing {
  slots: number;
  centre: { x: number; y: number; radius: number; text: string };
  growthRings: string[];
  rim: NonNullable<TreeDrawing["rim"]>;
}

interface Sector {
  tree: LanguageTree;
  nodes: Map<WordNode, number>;
  names: { result: NameResult; slot: number }[];
  more: { count: number; slot: number } | null;
  /** Slots used, without the gap. */
  size: number;
  gap: number;
  start: number;
}

// Slots here count from the sector's own start.
function toSector(tree: LanguageTree): Sector {
  const { shown, hidden } = capNames(tree.names, WHEEL_MAX_NAMES);
  const nodes = new Map<WordNode, number>();
  let next = 0;
  const walk = (node: WordNode): number => {
    const slots = node.children.map(walk);
    const slot = slots.length
      ? slots.reduce((a, b) => a + b, 0) / slots.length
      : next++;
    nodes.set(node, slot);
    return slot;
  };
  const place = (result: NameResult) => ({ result, slot: next++ });
  // Names stand on both sides of the words.
  const half = Math.ceil(shown.length / 2);
  const before = shown.slice(0, half).map(place);
  if (tree.root) walk(tree.root);
  const after = shown.slice(half).map(place);
  return {
    tree,
    nodes,
    names: [...before, ...after],
    more: hidden ? { count: hidden, slot: next++ } : null,
    size: next,
    gap: LANGUAGE_GAP,
    start: 0,
  };
}

export function layoutWheel(
  trees: LanguageTree[],
  { searchedWord, measure }: LayoutOptions
): WheelDrawing {
  const sectors = trees.map(toSector);
  const deepest = Math.max(
    0,
    ...trees.flatMap((t) => flatten(t.root).map((n) => n.depth))
  );
  const extra = Math.max(0, deepest - 2) * EXTRA_RING;

  let slots = 0;
  let push = 0;
  const count = () => {
    slots = sectors.reduce((sum, s) => sum + s.size + s.gap, 0);
    // Keeps the mock's distance between neighbours where their labels start,
    // not at their leaves: on a big wheel tall letters would touch otherwise.
    push = Math.max(0, slots / MOCK_SLOTS - 1) * (RINGS[0] + TEXT_START);
  };
  count();
  // A language with one or two words can have less rim than its own name needs
  // on a big wheel. Widen its gap; that moves the rim, so settle in a few turns.
  for (let turn = 0; turn < 6; turn++) {
    const perSlot = (2 * Math.PI * (RIM + push + extra)) / slots;
    for (const s of sectors) {
      const needed = (measure(s.tree.label, LANGUAGE_FONT) + 10) / perSlot;
      s.gap = Math.max(s.gap, needed - s.size);
    }
    count();
  }
  let at = 0;
  for (const s of sectors) {
    s.start = at;
    at += s.size + s.gap;
  }

  const rim = RIM + push + extra;
  const centre = rim + OUTSIDE;
  const ring = (d: number) =>
    (RINGS[d] ?? RINGS[2] + (d - 2) * EXTRA_RING) + push;
  const angle = (slot: number) =>
    -Math.PI / 2 + ((slot + 0.5) / slots) * Math.PI * 2;
  const point = (a: number, r: number) =>
    [centre + Math.cos(a) * r, centre + Math.sin(a) * r] as const;
  const bend = (a0: number, r0: number, a1: number, r1: number) =>
    "M" +
    [
      point(a0, r0),
      point(a0, (r0 + r1) / 2),
      point(a1, (r0 + r1) / 2),
      point(a1, r1),
    ]
      .map((p) => `${round(p[0])} ${round(p[1])}`)
      .join(" ")
      .replace(/^(\S+ \S+) /, "$1C");

  const centreText = fitText(searchedWord, CENTRE_FONT, 148, measure);
  const centreRadius = Math.max(40, measure(centreText, CENTRE_FONT) / 2 + 10);
  const stem = centreRadius - 6;

  const limbs: TreeDrawing["limbs"] = [];
  const leaves: TreeDrawing["leaves"] = [];
  const labels: TreeDrawing["labels"] = [];
  const hits: TreeDrawing["hits"] = [];
  const rimArcs: WheelDrawing["rim"] = [];

  const put = (
    a: number,
    r: number,
    label: {
      key: string;
      text: string;
      font: TextFont;
      tone: "ink" | "name";
      romanization?: string;
      underline?: boolean;
      width: number;
    },
    target: HitTarget,
    language: string,
    longest: number
  ) => {
    const flip = Math.cos(a) < 0;
    const turn = a + (flip ? Math.PI : 0);
    const start = point(a, r + TEXT_START);
    // The text's middle, not its baseline, lies on the spoke. At the bottom of
    // a full wheel, where labels turn round, two neighbours have their
    // descenders towards each other, so the last few move up a little.
    const fromTurn = (Math.abs(Math.cos(a)) * slots) / (2 * Math.PI);
    const near =
      push > 0 && Math.sin(a) > 0 ? Math.max(0, 1 - fromTurn / 4) : 0;
    const drop = label.font.size * (0.34 - 0.1 * near);
    labels.push({
      ...label,
      owner: label.key,
      facing: flip ? "left" : "right",
      x: start[0] - Math.sin(turn) * drop,
      y: start[1] + Math.cos(turn) * drop,
      rotate: (turn * 180) / Math.PI,
      anchor: flip ? "end" : "start",
      romanizationSize: 14,
      halo: true,
    });
    const from = point(a, r - 5);
    const h = Math.min(27, ((r * Math.PI * 2) / slots) * 0.96);
    hits.push({
      key: label.key,
      target,
      language,
      x: from[0],
      y: from[1] - h / 2,
      w: Math.min(longest, label.width + 32),
      h,
      rotate: (a * 180) / Math.PI,
    });
  };

  for (const s of sectors) {
    const { tree } = s;
    const slotAngle = (slot: number) => angle(s.start + slot);
    const rootSlot = tree.root ? [s.nodes.get(tree.root)!] : [];
    const starts = [...s.names.map((n) => n.slot), ...rootSlot];
    const from = slotAngle(starts.reduce((a, b) => a + b, 0) / starts.length);

    const walk = (node: WordNode, parent: { a: number; end: number } | null) => {
      const r = node.result;
      const d = node.depth;
      const a = slotAngle(s.nodes.get(node)!);
      const radius = ring(d);
      const name = isName(r);
      const hasChildren = node.children.length > 0;
      const part = { key: r.id, owner: r.id };
      limbs.push(
        parent
          ? {
              ...part,
              d: bend(parent.a, Math.min(radius - 34, parent.end), a, radius),
              width: d === 1 ? 1.8 : 1.3,
            }
          : { ...part, d: bend(from, stem, a, radius), width: 2.4 }
      );
      const at = point(a, radius);
      leaves.push({
        ...part,
        x: at[0],
        y: at[1],
        angle: (a * 180) / Math.PI,
        size: 10.5,
        name,
      });

      // Up to the next ring's leaf, or to the rim.
      const reach = hasChildren ? ring(d + 1) - radius : rim - 16 - radius;
      const room = reach - TEXT_START - (hasChildren ? 6 : 3);
      const font: TextFont = { size: d ? 16.5 : 18, weight: name || !d ? 700 : 400 };
      const full = labelText(r);
      const text = fitText(full, font, room, measure);
      const textWidth = measure(text, font);
      const roman = r.romanization;
      const romanWidth = roman
        ? ROMAN_GAP + measure(roman, { size: 14, weight: 400, italic: true })
        : 0;
      // The mock's own rule, then the real widths.
      const showRoman =
        !!roman &&
        text === full &&
        mockWidth(full, roman) < (hasChildren ? (d ? 104 : 116) : 200) &&
        textWidth + romanWidth <= room;
      const width = textWidth + (showRoman ? romanWidth : 0);
      put(
        a,
        radius,
        {
          key: r.id,
          text,
          font,
          tone: name ? "name" : "ink",
          romanization: showRoman ? roman : undefined,
          width,
        },
        { kind: "result", result: r },
        tree.label,
        // A corner short of the next ring's boxes, which are wider.
        reach - 1
      );
      for (const child of node.children) {
        walk(child, { a, end: radius + TEXT_START + 6 + width });
      }
    };
    if (tree.root) walk(tree.root, null);

    const alone = (slot: number, key: string) => {
      const a = slotAngle(slot);
      limbs.push({ key, owner: key, d: bend(from, stem, a, ring(0)), width: 1.5 });
      return a;
    };
    const room = rim - 16 - ring(0);
    for (const { result, slot } of s.names) {
      const a = alone(slot, result.id);
      const at = point(a, ring(0));
      leaves.push({
        key: result.id,
        owner: result.id,
        x: at[0],
        y: at[1],
        angle: (a * 180) / Math.PI,
        size: 11.5,
        name: true,
      });
      const font: TextFont = { size: 19, weight: 700 };
      const text = fitText(labelText(result), font, 200, measure);
      put(
        a,
        ring(0),
        { key: result.id, text, font, tone: "name", width: measure(text, font) },
        { kind: "result", result },
        tree.label,
        room
      );
    }
    if (s.more) {
      const font: TextFont = { size: 16, weight: 700, sans: true };
      const text = `+${s.more.count} more`;
      const key = `${tree.key}-more`;
      put(
        alone(s.more.slot, key),
        ring(0),
        {
          key,
          text,
          font,
          tone: "ink",
          underline: true,
          width: measure(text, font),
        },
        {
          kind: "more",
          treeKey: tree.key,
          count: s.more.count,
          language: tree.label,
        },
        tree.label,
        room
      );
    }

    // The language's arc and name on the rim.
    const a0 = slotAngle(-0.38);
    const a1 = slotAngle(s.size - 1 + 0.38);
    const arc = rim - 16;
    const p0 = point(a0, arc);
    const p1 = point(a1, arc);
    const languageKey = `${tree.key}-language`;
    rimArcs.push({
      key: languageKey,
      owner: languageKey,
      d: `M${round(p0[0])} ${round(p0[1])}A${round(arc)} ${round(arc)} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${round(p1[0])} ${round(p1[1])}`,
      name: tree.allNames.length > 0,
    });
    const middle = slotAngle((s.size - 1) / 2);
    const low = Math.sin(middle) > 0.02;
    const onRim = point(middle, rim + (low ? LANGUAGE_FONT.size * 0.72 : 0));
    labels.push({
      key: languageKey,
      owner: languageKey,
      facing: low ? "left" : "right",
      x: onRim[0],
      y: onRim[1],
      rotate: (middle * 180) / Math.PI + (low ? 270 : 90),
      anchor: "middle",
      text: tree.label,
      font: LANGUAGE_FONT,
      tone: "ink",
      width: measure(tree.label, LANGUAGE_FONT),
    });
  }

  const size = (centre + MARGIN) * 2;
  return {
    minX: -MARGIN,
    minY: -MARGIN,
    width: size,
    height: size,
    limbs,
    leaves,
    labels,
    hits,
    turns: true,
    pivot: { x: centre, y: centre },
    slots,
    centre: { x: centre, y: centre, radius: centreRadius, text: centreText },
    growthRings: growthRings(rim, point),
    rim: rimArcs,
  };
}

/** The mock's width estimate, which decides where a romanisation is shown. */
const mockWidth = (text: string, roman: string) =>
  [...text].reduce(
    (sum, ch) => sum + (/[\u3000-\u9fff\uac00-\ud7af]/.test(ch) ? 17 : 8.4),
    0
  ) +
  roman.length * 6.9 +
  6;

/** Uneven circles, like the rings in a sawn trunk. */
function growthRings(
  rim: number,
  point: (a: number, r: number) => readonly [number, number]
): string[] {
  const rings: string[] = [];
  for (let i = 0; 54 + i * 26 <= rim + 4; i++) {
    const r = 54 + i * 26;
    const steps = 72 * Math.ceil(r / (RIM + 4));
    let d = "";
    for (let k = 0; k < steps; k++) {
      const a = (k / steps) * Math.PI * 2;
      const wobble = Math.sin(a * 3 + i * 0.5) * 2.6 + Math.sin(a * 5 - i * 0.3) * 1.8;
      const p = point(a, r + wobble);
      d += `${k ? "L" : "M"}${round(p[0])} ${round(p[1])}`;
    }
    rings.push(`${d}Z`);
  }
  return rings;
}
