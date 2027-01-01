"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { LeafMark } from "@/components/ui/LeafMark";
import {
  flatten,
  isName,
  nameTitle,
  type LanguageTree,
  type WordNode,
} from "@/features/generator/result-model";
import type {
  ResultsModel,
  ResultsViewProps,
} from "@/features/generator/view-model";
import type { NameResult } from "@/features/generator/types";
import { afterMovement, finishMovement, isMoving } from "./motion/movement";

// Tree (Compact): one row per language, its branch peeling off a trunk on the
// left. The labels are ordinary text, so they can wrap; their sizes are
// measured, and every line is drawn from those measurements.

const CLOSED_NAME_LIMIT = 4;

// Left edge of the branches; the trunk and the language names sit before it.
const BRANCH_LEFT = 262;
const BRANCH_MIN_WIDTH = 700;
const NAMES_WIDTH = 218;

// Inside an open branch, in pixels.
const FIRST_COLUMN = 38;
const COLUMN_STEP = 230;
const LABEL_OFFSET = 28; // from a word's dot to its text
const LABEL_TO_NEXT = 30; // 24 clear pixels, then the next word's dot
const SLOT_HALF = 21;
// From the top of a label to just above its first baseline, where its line runs.
const BASELINE = { root: 19, word: 16 } as const;

const TRUNK_LEFT = 14;
const TRUNK_SPACING = 3.6; // as designed for 21 languages
const TRUNK_MAX_WIDTH = 20 * TRUNK_SPACING;
const TRUNK_COLOURS = [
  "stroke-limb2",
  "stroke-limb",
  "stroke-limb3",
  "stroke-limb",
];

interface Size {
  width: number;
  height: number;
}

interface BranchLayout {
  /** In flatten() order. `y` is where the word's line meets it. */
  points: { x: number; y: number }[];
  lines: string[];
  width: number;
  height: number;
}

const round = (n: number) => Math.round(n * 10) / 10;

/**
 * Places a branch. Each word gets a horizontal band that holds its own label
 * and all of its descendants, and bands never overlap, so no line can reach
 * another word's text. A parent sits at the average height of its children.
 */
function layoutBranch(nodes: WordNode[], sizes: Size[]): BranchLayout {
  const index = new Map(nodes.map((node, i) => [node, i]));
  const sizeOf = (node: WordNode) => sizes[index.get(node)!];

  // A column is wider than designed only for a single word too long to wrap.
  const columns = [FIRST_COLUMN];
  const deepest = Math.max(...nodes.map((node) => node.depth));
  for (let depth = 0; depth < deepest; depth++) {
    const widest = Math.max(
      0,
      ...nodes
        .filter((node) => node.depth === depth && node.children.length > 0)
        .map((node) => sizeOf(node).width)
    );
    columns.push(
      columns[depth] +
        Math.max(COLUMN_STEP, Math.ceil(widest) + LABEL_OFFSET + LABEL_TO_NEXT)
    );
  }

  const heights = new Map<WordNode, number>();
  const place = (node: WordNode, top: number): number => {
    const baseline = node.depth === 0 ? BASELINE.root : BASELINE.word;
    const below = Math.max(SLOT_HALF, sizeOf(node).height - baseline);
    let bottom = top;
    for (const child of node.children) bottom = place(child, bottom);
    const y = node.children.length
      ? node.children.reduce((sum, c) => sum + heights.get(c)!, 0) /
        node.children.length
      : top + SLOT_HALF;
    heights.set(node, y);
    return Math.max(bottom, y + below);
  };
  const height = place(nodes[0], 5) + 5;

  const lines: string[] = [];
  let width = BRANCH_MIN_WIDTH;
  for (const node of nodes) {
    const right = columns[node.depth] + LABEL_OFFSET + sizeOf(node).width;
    width = Math.max(width, Math.ceil(right) + 2);
    const y = round(heights.get(node)!);
    for (const child of node.children) {
      const childX = columns[child.depth];
      const childY = round(heights.get(child)!);
      const start = round(Math.min(right + 8, childX - 22));
      const middle = round((start + childX - 8) / 2);
      lines.push(
        `M${start} ${y}C${middle} ${y} ${middle} ${childY} ${childX - 8} ${childY}`
      );
    }
  }
  return {
    points: nodes.map((node) => ({
      x: columns[node.depth],
      y: round(heights.get(node)!),
    })),
    lines,
    width,
    height,
  };
}

/** Long definitions give way to their first clause; nothing is cut mid-way. */
function shortMeaning(meaning: string): string {
  return meaning.length > 29 ? meaning.split(/[,;]/)[0] : meaning;
}

/** The first two languages with a name below their root, else the searched word's own. */
function firstOpen(trees: LanguageTree[]): ReadonlySet<string> {
  const withNames = trees
    .filter((tree) => flatten(tree.root).slice(1).some((n) => isName(n.result)))
    .slice(0, 2);
  if (withNames.length > 0) return new Set(withNames.map((tree) => tree.key));
  const own = trees.find((tree) => tree.root?.result.rootRung === "selected");
  return new Set(own ? [own.key] : []);
}

/** Nothing to open when a language has no words and all its names already show. */
const canOpen = (tree: LanguageTree) =>
  tree.root !== null || tree.allNames.length > CLOSED_NAME_LIMIT;

export function TreeCompactView({ model, showLanguageList }: ResultsViewProps) {
  const { trees } = model;
  const [open, setOpen] = useState(() => firstOpen(trees));
  const [widths, setWidths] = useState<Readonly<Record<string, number>>>({});
  const [trunk, setTrunk] = useState<string[]>([]);
  const boxRef = useRef<HTMLDivElement>(null);

  const branchWidth = Math.max(
    BRANCH_MIN_WIDTH,
    ...trees.filter((t) => t.root && open.has(t.key)).map((t) => widths[t.key] ?? 0)
  );

  // The trunk: one line per row, from the top to that row's language name,
  // wherever the row has ended up.
  const drawTrunk = useCallback(() => {
    const box = boxRef.current;
    // Rows that are still sliding are not where the trunk must end.
    if (!box || isMoving()) return;
    const origin = box.getBoundingClientRect();
    const labels = [...box.querySelectorAll("[data-trunk-end]")];
    const spacing = Math.min(
      TRUNK_SPACING,
      TRUNK_MAX_WIDTH / Math.max(1, labels.length - 1)
    );
    const next = labels.map((label, i) => {
      const rect = label.getBoundingClientRect();
      const x = round(TRUNK_LEFT + (labels.length - 1 - i) * spacing);
      const y = round(rect.top + rect.height / 2 - origin.top);
      const end = round(Math.max(x + 8, rect.left - origin.left - 22));
      const bend = Math.min(56, y - 2);
      return (
        `M${x} 0L${x} ${round(y - bend)}` +
        `C${x} ${round(y - bend * 0.2)} ${round(Math.min(x + 40, end - 8))} ${y} ${end} ${y}`
      );
    });
    setTrunk((current) =>
      current.length === next.length && current.every((d, i) => d === next[i])
        ? current
        : next
    );
  }, []);

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    drawTrunk();
    const observer = new ResizeObserver(drawTrunk);
    observer.observe(box);
    for (const el of box.querySelectorAll("section, [data-trunk-end]")) {
      observer.observe(el);
    }
    return () => observer.disconnect();
  }, [drawTrunk, trees]);

  useEffect(() => afterMovement(drawTrunk), [drawTrunk]);

  const reportWidth = useCallback((key: string, width: number) => {
    setWidths((current) =>
      current[key] === width ? current : { ...current, [key]: width }
    );
  }, []);

  const openOnly = (keys: Iterable<string>) => {
    finishMovement();
    setOpen(new Set(keys));
  };
  const toggle = (key: string) =>
    openOnly(
      open.has(key) ? [...open].filter((k) => k !== key) : [...open, key]
    );

  const textButton =
    "min-h-11 cursor-pointer font-sans text-base underline hover:text-name-ink";

  return (
    // The page leaves 26 px above every view; this one is drawn with 16.
    <div className="-mt-2.5">
      <div
        data-move="tree-head"
        className="flex flex-wrap items-center justify-between gap-x-7 gap-y-1"
      >
        <div className="flex min-h-11 flex-wrap items-center gap-x-7 gap-y-1.5 font-sans text-base">
          <strong className="font-semibold">
            {model.nameCount} {model.nameCount === 1 ? "name" : "names"},{" "}
            {model.wordCount} {model.wordCount === 1 ? "word" : "words"}
          </strong>
          <span className="inline-flex items-center gap-2">
            <LeafMark kind="name" size={13} />
            Real name
          </span>
          <span className="inline-flex items-center gap-2">
            <LeafMark kind="word" size={13} />
            Word
          </span>
        </div>
        <div className="flex gap-[22px]">
          <button
            type="button"
            className={textButton}
            onClick={() =>
              openOnly(trees.filter(canOpen).map((tree) => tree.key))
            }
          >
            Open every branch
          </button>
          <button
            type="button"
            className={textButton}
            onClick={() => openOnly([])}
          >
            Close all
          </button>
        </div>
      </div>

      <div
        data-move="tree"
        data-move-box=""
        data-move-clip=""
        role="region"
        aria-label="Tree by language"
        tabIndex={0}
        className="mt-2 overflow-x-auto"
      >
        <div
          ref={boxRef}
          className="relative pt-[30px]"
          style={{ minWidth: BRANCH_LEFT + branchWidth + NAMES_WIDTH }}
        >
          <svg
            aria-hidden="true"
            width={BRANCH_LEFT}
            height="100%"
            className="pointer-events-none absolute top-0 left-0 overflow-visible fill-none"
            strokeWidth="2.4"
          >
            {trunk.map((d, i) => (
              <path
                // By language: a line keeps its row when others come and go.
                key={trees[i]?.key ?? i}
                d={d}
                data-move={`trunk-${trees[i]?.key ?? i}`}
                data-move-path={`language-${trees[i]?.key ?? i}`}
                data-trunk-line=""
                className={TRUNK_COLOURS[i % TRUNK_COLOURS.length]}
              />
            ))}
          </svg>
          {trees.map((tree) => (
            <LanguageRow
              key={tree.key}
              tree={tree}
              model={model}
              isOpen={open.has(tree.key)}
              branchWidth={branchWidth}
              onToggle={() => toggle(tree.key)}
              onShowList={() => showLanguageList(tree.key)}
              onWidth={reportWidth}
              onMoved={drawTrunk}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

function LanguageRow({
  tree,
  model,
  isOpen,
  branchWidth,
  onToggle,
  onShowList,
  onWidth,
  onMoved,
}: {
  tree: LanguageTree;
  model: ResultsModel;
  isOpen: boolean;
  branchWidth: number;
  onToggle(): void;
  onShowList(): void;
  onWidth(key: string, width: number): void;
  onMoved(): void;
}) {
  const nodes = useMemo(() => flatten(tree.root), [tree.root]);
  const showsBranch = isOpen && nodes.length > 0;
  const listRef = useRef<HTMLUListElement>(null);
  const [measured, setMeasured] = useState<{
    nodes: WordNode[];
    layout: BranchLayout;
  } | null>(null);
  // A layout made for other words (the filters changed) is not reused.
  const layout =
    showsBranch && measured?.nodes === nodes ? measured.layout : null;

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!showsBranch || !list) return;
    const labels = [...list.children];
    const measure = () => {
      const next = layoutBranch(
        nodes,
        labels.map((label) => label.getBoundingClientRect())
      );
      setMeasured((current) =>
        current?.nodes === nodes &&
        JSON.stringify(current.layout) === JSON.stringify(next)
          ? current
          : { nodes, layout: next }
      );
      onWidth(tree.key, next.width);
    };
    measure();
    // Again when a font arrives and changes a label's size.
    const observer = new ResizeObserver(measure);
    for (const label of labels) observer.observe(label);
    return () => observer.disconnect();
  }, [showsBranch, nodes, onWidth, tree.key]);

  useLayoutEffect(onMoved, [onMoved, layout, showsBranch]);

  const rootY = layout?.points[0].y ?? 22;
  const names = isOpen
    ? tree.allNames
    : tree.allNames.slice(0, CLOSED_NAME_LIMIT);
  const hidden = tree.allNames.length - names.length;

  const nameList = names.length > 0 && (
    <ul className="flex flex-wrap items-center gap-x-4">
      {names.map((r) => (
        <li key={r.id} data-move={`name-of-row-${r.id}`}>
          <NameButton result={r} onClick={onShowList} />
        </li>
      ))}
      {hidden > 0 && (
        <li data-move={`more-${tree.key}`}>
          <button
            type="button"
            onClick={onToggle}
            aria-label={`Show ${hidden} more ${tree.label} ${hidden === 1 ? "name" : "names"}`}
            className="min-h-10 cursor-pointer font-sans text-[15px] text-mute underline hover:text-name-ink"
          >
            +{hidden} more
          </button>
        </li>
      )}
    </ul>
  );

  return (
    <section
      data-move={`row-${tree.key}`}
      aria-label={tree.label}
      className="relative flex min-h-14 items-center"
      style={{ paddingLeft: BRANCH_LEFT }}
    >
      <div
        className={`relative ${tree.root ? "flex-none" : "flex-auto"}`}
        style={{
          width: tree.root ? branchWidth : undefined,
          minHeight: 44,
          height: layout ? layout.height : undefined,
          marginBlock: layout ? 6 : undefined,
        }}
      >
        <LanguageLabel
          moveId={`language-${tree.key}`}
          label={tree.label}
          top={rootY - 22}
          isOpen={isOpen}
          onToggle={canOpen(tree) ? onToggle : null}
        />
        {showsBranch ? (
          <>
            {layout && (
              <BranchLines languageKey={tree.key} nodes={nodes} layout={layout} />
            )}
            <ul ref={listRef} className={layout ? "" : "invisible"}>
              {nodes.map((node, i) => (
                <WordLabel
                  key={node.result.id}
                  node={node}
                  point={layout?.points[i] ?? { x: 0, y: 22 }}
                  dir={model.dirFor(node.result.languageCode)}
                />
              ))}
            </ul>
          </>
        ) : (
          <div className="flex min-h-11 items-center">
            <span
              aria-hidden="true"
              className="h-[2.6px] w-[34px] flex-none bg-limb"
            />
            <span
              aria-hidden="true"
              className="mr-px size-[7px] flex-none rounded-full bg-limb2"
            />
            {tree.root ? (
              <ClosedRoot
                result={tree.root.result}
                related={nodes.length - 1}
                dir={model.dirFor(tree.root.result.languageCode)}
              />
            ) : (
              nameList
            )}
          </div>
        )}
      </div>
      {tree.root && (
        <div className="min-w-0 flex-[1_1_200px] pl-1.5">{nameList}</div>
      )}
    </section>
  );
}

function LanguageLabel({
  moveId,
  label,
  top,
  isOpen,
  onToggle,
}: {
  moveId: string;
  label: string;
  top: number;
  isOpen: boolean;
  onToggle: (() => void) | null;
}) {
  const place =
    "absolute right-[calc(100%+6px)] flex min-h-11 items-center justify-end gap-[9px] px-2 text-right font-sans text-[17px] leading-tight font-semibold";
  const text = (
    <span data-trunk-end="" className="w-max max-w-[110px]">
      {label}
    </span>
  );
  if (!onToggle) {
    return (
      <div data-move={moveId} className={place} style={{ top }}>
        {text}
        {/* Keeps the name in line with the rows that have a round button. */}
        <span className="w-5" />
      </div>
    );
  }
  return (
    <button
      type="button"
      data-move={moveId}
      onClick={onToggle}
      aria-expanded={isOpen}
      className={`cursor-pointer ${place}`}
      style={{ top }}
    >
      {text}
      <span
        aria-hidden="true"
        className="inline-flex size-5 flex-none items-center justify-center rounded-full border-[1.5px] border-limb pb-0.5 text-[15px] leading-none"
      >
        {isOpen ? "\u2212" : "+"}
      </span>
    </button>
  );
}

function ClosedRoot({
  result,
  related,
  dir,
}: {
  result: NameResult;
  related: number;
  dir: "rtl" | undefined;
}) {
  return (
    <>
      <LeafMark kind={isName(result) ? "name" : "word"} size={13} />
      <span className="ml-2 min-w-0">
        <Word result={result} dir={dir} className="text-[23px]" />
        {result.romanization && (
          <em className="ml-[9px] text-base text-mute">{result.romanization}</em>
        )}
      </span>
      {related > 0 && (
        <span className="ml-4 flex-none font-sans text-[15px] text-mute">
          + {related} related {related === 1 ? "word" : "words"}
        </span>
      )}
    </>
  );
}

function BranchLines({
  languageKey,
  nodes,
  layout,
}: {
  languageKey: string;
  nodes: WordNode[];
  layout: BranchLayout;
}) {
  // In the order of layout.lines.
  const ends = nodes.flatMap((node) => node.children.map((c) => c.result.id));
  return (
    <svg
      aria-hidden="true"
      width={layout.width}
      height={layout.height}
      className="pointer-events-none absolute top-0 left-0"
    >
      <g className="fill-none stroke-limb" strokeWidth="2">
        <path
          data-move={`stem-${languageKey}`}
          data-move-path={`language-${languageKey}`}
          d={`M0 ${layout.points[0].y}H${FIRST_COLUMN - 2}`}
          strokeWidth="2.6"
        />
        {layout.lines.map((d, i) => (
          <path
            key={ends[i]}
            d={d}
            data-move={`line-${ends[i]}`}
            data-move-path={`dot-${ends[i]}`}
            data-branch-line=""
          />
        ))}
      </g>
      {layout.points.map(({ x, y }, i) => (
        <g key={nodes[i].result.id} data-move={`dot-${nodes[i].result.id}`}>
          <circle cx={x - 2} cy={y} r="3.6" className="fill-limb2" />
          <path
            d="M0 0C4.2 -5 10.8 -4.3 17.4 0C10.8 4.3 4.2 5 0 0Z"
            transform={`translate(${x + 2} ${y})`}
            className={
              isName(nodes[i].result) ? "fill-name-leaf" : "fill-word-leaf"
            }
          />
        </g>
      ))}
    </svg>
  );
}

function WordLabel({
  node,
  point,
  dir,
}: {
  node: WordNode;
  point: { x: number; y: number };
  dir: "rtl" | undefined;
}) {
  const { result, depth, children } = node;
  const isRoot = depth === 0;
  return (
    <li
      data-move={`word-${result.id}`}
      data-branch-label=""
      className="absolute w-max min-w-min"
      style={{
        left: point.x + LABEL_OFFSET,
        top: point.y - (isRoot ? BASELINE.root : BASELINE.word),
        // Room for the next column, or for the names after the third.
        maxWidth: children.length > 0 || depth > 1 ? 172 : 198,
      }}
    >
      <div className={isRoot ? "leading-[24px]" : "leading-[21px]"}>
        <Word
          result={result}
          dir={dir}
          className={`mr-1 ${isRoot ? "text-[23px]" : "text-xl leading-[21px]"}`}
        />
        {result.romanization && (
          <>
            {" "}
            <em className="text-[15px] leading-[15px] text-mute">
              {result.romanization}
            </em>
          </>
        )}
      </div>
      {result.meaning && (
        <div className="-mt-px text-sm leading-[15px] text-mute">
          {shortMeaning(result.meaning)}
        </div>
      )}
    </li>
  );
}

/** `lang` picks the right shapes for characters Chinese and Japanese share. */
function Word({
  result,
  dir,
  className,
}: {
  result: NameResult;
  dir: "rtl" | undefined;
  className: string;
}): ReactNode {
  return (
    <span
      lang={result.languageCode ?? undefined}
      dir={dir}
      className={`${className} ${
        isName(result) ? "font-semibold text-name-ink" : "font-medium"
      }`}
    >
      {result.name}
    </span>
  );
}

function NameButton({
  result,
  onClick,
}: {
  result: NameResult;
  onClick(): void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={result.meaning || undefined}
      className="inline-flex min-h-10 cursor-pointer items-center gap-[7px] text-left text-xl leading-tight font-semibold text-name-ink hover:underline"
    >
      <LeafMark kind="name" size={12} />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {nameTitle(result).title}
      </span>
    </button>
  );
}
