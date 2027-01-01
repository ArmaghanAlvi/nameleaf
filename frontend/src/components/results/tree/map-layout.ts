// Tree (Map): trained flat against a wall. Languages leave a central trunk left
// and right, every word on its own shelf. Port of V.Espalier in
// notes/redesign/source/treeviews.mjs; the numbers are the mock's.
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
  shortMeaning,
  type LayoutOptions,
  type TextFont,
  type TreeDrawing,
} from "./layout-shared";

export const MAP_MAX_NAMES = 12;

const HALF = 600;
const ROW = 45;
const TOP = 70;
const LANGUAGE_GAP = 0.55;
/** Distance from the trunk to each level's column. */
const COLUMNS = [46, 232, 416, 600];
const COLUMN_STEP = 184;
const SHELF = [172, 172, 166, 166];
const NAME_SHELF = 210;
const TEXT_START = 24;
const PLATE_FONT: TextFont = { size: 25, weight: 700 };

export interface MapDrawing extends TreeDrawing {
  trunk: string;
  plate: { x: number; y: number; width: number; height: number; text: string };
}

interface Block {
  tree: LanguageTree;
  shown: NameResult[];
  hidden: number;
  rows: Map<WordNode, number>;
  firstNameRow: number;
  height: number;
}

function toBlock(tree: LanguageTree): Block {
  const rows = new Map<WordNode, number>();
  let next = 0;
  const walk = (node: WordNode): number => {
    const row = node.children.length
      ? node.children.map(walk)[0]
      : next++;
    rows.set(node, row);
    return row;
  };
  if (tree.root) walk(tree.root);
  const { shown, hidden } = capNames(tree.names, MAP_MAX_NAMES);
  return {
    tree,
    shown,
    hidden,
    rows,
    firstNameRow: next,
    height: next + shown.length + (hidden ? 1 : 0),
  };
}

export function layoutMap(
  trees: LanguageTree[],
  { searchedWord, measure }: LayoutOptions
): MapDrawing {
  const deepest = Math.max(
    0,
    ...trees.flatMap((t) => flatten(t.root).map((n) => n.depth))
  );
  // A third level gets its own column, and the drawing widens to hold it.
  const half = HALF + Math.max(0, deepest - 2) * COLUMN_STEP;
  const column = (d: number) =>
    COLUMNS[d] ?? COLUMNS[3] + (d - 3) * COLUMN_STEP;

  const limbs: TreeDrawing["limbs"] = [];
  const leaves: TreeDrawing["leaves"] = [];
  const labels: TreeDrawing["labels"] = [];
  const hits: TreeDrawing["hits"] = [];

  let leftRows = 0;
  let rightRows = 0;
  for (const tree of trees) {
    const block = toBlock(tree);
    const side = leftRows <= rightRows ? -1 : 1;
    const start = side < 0 ? leftRows : rightRows;
    if (side < 0) leftRows += block.height + LANGUAGE_GAP;
    else rightRows += block.height + LANGUAGE_GAP;

    const anchor = side < 0 ? "end" : "start";
    const facing = side < 0 ? "left" : "right";
    const languageKey = `${tree.key}-language`;
    const y = (row: number) => TOP + (start + row) * ROW + ROW;
    const x = (d: number, offset = 0) => half + side * (column(d) + offset);

    const shelf = (
      r: NameResult,
      d: number,
      row: number,
      width: number,
      hasChildren: boolean
    ) => {
      const name = isName(r);
      const top = y(row);
      const part = { key: r.id, owner: r.id, facing } as const;
      limbs.push({
        ...part,
        d: `M${round(x(d))} ${round(top)}H${round(x(d, width))}`,
        width: [3, 2.2, 1.6][d] ?? 1.6,
      });
      leaves.push({
        ...part,
        x: x(d, 3),
        y: top - 1,
        angle: side < 0 ? 180 + 32 : -32,
        size: 12,
        name,
      });

      // Up to the next word's leaf, or to the end of the column.
      const room = hasChildren ? width - 26 : d ? 158 : 186;
      const font: TextFont = { size: d ? 18 : 20, weight: name || !d ? 700 : 400 };
      const full = labelText(r);
      const text = fitText(full, font, room, measure);
      const textWidth = measure(text, font);
      const roman = r.category === "established" ? null : r.romanization;
      const romanFont: TextFont = { size: 15, weight: 400, italic: true };
      const romanWidth = roman ? ROMAN_GAP + measure(roman, romanFont) : 0;
      // The mock's own rule, then the real widths.
      const showRoman =
        !!roman &&
        text === full &&
        [...full].length * 9.5 + roman.length * 7 < width - 30 &&
        textWidth + romanWidth <= room;
      labels.push({
        ...part,
        x: x(d, TEXT_START),
        y: top - 8,
        anchor,
        text,
        font,
        tone: name ? "name" : "ink",
        romanization: showRoman ? roman : undefined,
        romanizationSize: 15,
        romanizationFirst: side < 0,
        halo: true,
        width: textWidth + (showRoman ? romanWidth : 0),
      });

      const meaningFont: TextFont = { size: 14.5, weight: 400 };
      const meaning = fitText(
        shortMeaning(r, searchedWord),
        meaningFont,
        room,
        measure
      );
      if (meaning) {
        labels.push({
          ...part,
          key: `${r.id}-meaning`,
          x: x(d, TEXT_START),
          y: top + 14,
          anchor,
          text: meaning,
          font: meaningFont,
          tone: "mute",
          width: measure(meaning, meaningFont),
        });
      }

      const hitWidth = Math.min(width, d ? 176 : 204);
      hits.push({
        key: r.id,
        target: { kind: "result", result: r },
        language: tree.label,
        x: Math.min(x(d), x(d, hitWidth)),
        y: top - 27,
        w: hitWidth,
        h: 42,
        rotate: 0,
      });
    };

    // The branch leaves the trunk at the block's first row, which is the root
    // word's or, in a language without one, its first name's.
    const first = y(0);
    limbs.push({
      key: languageKey,
      owner: languageKey,
      facing,
      d:
        `M${half} ${round(first + 30)}C${half} ${round(first + 6)} ` +
        `${round(half + side * 12)} ${round(first)} ${round(half + side * 34)} ${round(first)}H${round(x(0))}`,
      width: 4,
    });

    const walk = (node: WordNode) => {
      const d = node.depth;
      const row = block.rows.get(node)!;
      const hasChildren = node.children.length > 0;
      const width = hasChildren
        ? column(d + 1) - column(d)
        : (SHELF[d] ?? SHELF[3]);
      shelf(node.result, d, row, width, hasChildren);
      node.children.forEach((child, index) => {
        if (index) {
          const from = x(d + 1, -16);
          const to = y(block.rows.get(child)!);
          limbs.push({
            key: `${child.result.id}-from-parent`,
            owner: child.result.id,
            facing,
            d:
              `M${round(from)} ${round(y(row))}V${round(to - 12)}` +
              `Q${round(from)} ${round(to)} ${round(x(d + 1, -2))} ${round(to)}`,
            width: d ? 1.6 : 2.2,
          });
        }
        walk(child);
      });
    };
    if (tree.root) walk(tree.root);

    const connect = (row: number, owner: string) => {
      if (row === 0) return;
      const from = x(0, -10);
      const to = y(row);
      limbs.push({
        key: `${owner}-from-first`,
        owner,
        facing,
        d:
          `M${round(from)} ${round(first)}V${round(to - 12)}` +
          `Q${round(from)} ${round(to)} ${round(x(0, 4))} ${round(to)}`,
        width: 2.4,
      });
    };
    block.shown.forEach((r, index) => {
      const row = block.firstNameRow + index;
      connect(row, r.id);
      shelf(r, 0, row, NAME_SHELF, false);
    });
    if (block.hidden) {
      const row = block.firstNameRow + block.shown.length;
      const font: TextFont = { size: 16, weight: 700, sans: true };
      const text = `+${block.hidden} more`;
      const key = `${tree.key}-more`;
      connect(row, key);
      labels.push({
        key,
        owner: key,
        facing,
        x: x(0, 12),
        y: y(row) + 5,
        anchor,
        text,
        font,
        tone: "ink",
        underline: true,
        width: measure(text, font),
      });
      hits.push({
        key,
        target: {
          kind: "more",
          treeKey: tree.key,
          count: block.hidden,
          language: tree.label,
        },
        language: tree.label,
        x: Math.min(x(0, 4), x(0, 124)),
        y: y(row) - 21,
        w: 120,
        h: 42,
        rotate: 0,
      });
    }

    const languageFont: TextFont = { size: 15, weight: 700, sans: true };
    labels.push({
      key: languageKey,
      owner: languageKey,
      facing,
      x: x(0, -2),
      y: first - 31,
      anchor,
      text: tree.label,
      font: languageFont,
      tone: "ink",
      width: measure(tree.label, languageFont),
    });
  }

  const height = Math.max(leftRows, rightRows) * ROW + TOP + 70;
  const plateText = fitText(searchedWord, PLATE_FONT, 360, measure);
  const plateWidth = Math.max(124, measure(plateText, PLATE_FONT) + 44);
  return {
    minX: 0,
    minY: 0,
    width: half * 2,
    height,
    limbs,
    leaves,
    labels,
    hits,
    turns: false,
    pivot: { x: half, y: height - 46 },
    trunk: `M${half - 5.5} ${round(height - 44)}L${half - 3} 46H${half + 3}L${half + 5.5} ${round(height - 44)}Z`,
    plate: {
      x: half - plateWidth / 2,
      y: height - 46,
      width: plateWidth,
      height: 42,
      text: plateText,
    },
  };
}
