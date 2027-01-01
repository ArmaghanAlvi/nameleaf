"use client";

import {
  memo,
  useId,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { LeafMark } from "@/components/ui/LeafMark";
import { typeLabel } from "@/features/generator/result-model";
import type { ResultsModel } from "@/features/generator/view-model";
import { createDrawingMover } from "../motion/drawing";
import { addMover, isMoving } from "../motion/movement";
import { HoverCard, type HoverCardHandle } from "./HoverCard";
import {
  bladePath,
  isRtlText,
  labelText,
  round,
  type Hit,
  type Label,
  type TreeDrawing,
} from "./layout-shared";

const TONES = { ink: "var(--ink)", name: "var(--name-ink)", mute: "var(--mute)" };

// Keeps a right-to-left word in one piece next to its romanisation.
const isolate = (text: string) =>
  isRtlText(text) ? `\u2067${text}\u2069` : text;

function DrawnLabel({ label }: { label: Label }) {
  const at = `${round(label.x)} ${round(label.y)}`;
  const text = isolate(label.text);
  const roman = label.romanization && (
    <tspan
      dx={label.romanizationFirst ? undefined : 6}
      fontSize={label.romanizationSize}
      fontStyle="italic"
      fontWeight={400}
      fill="var(--mute)"
    >
      {label.romanization}
    </tspan>
  );
  return (
    <text
      data-part="label"
      transform={
        label.rotate === undefined
          ? `translate(${at})`
          : `translate(${at}) rotate(${round(label.rotate * 10) / 10})`
      }
      textAnchor={label.anchor}
      className={label.font.sans ? "font-sans" : "font-serif"}
      fontSize={label.font.size}
      fontWeight={label.font.weight}
      fill={TONES[label.tone]}
      textDecoration={label.underline ? "underline" : undefined}
      {...(label.halo && {
        paintOrder: "stroke",
        stroke: "var(--bg)",
        strokeWidth: 5,
        strokeLinejoin: "round" as const,
      })}
    >
      {roman && label.romanizationFirst ? (
        <>
          {roman}
          <tspan dx={6}>{text}</tspan>
        </>
      ) : (
        <>
          {text}
          {roman}
        </>
      )}
    </text>
  );
}

const hitLabel = ({ target, language }: Hit) =>
  target.kind === "more"
    ? `${target.count} more ${language} ${target.count === 1 ? "name" : "names"}`
    : `${labelText(target.result)}, ${typeLabel(target.result).toLowerCase()}, ${language}`;

/** The drawing and its buttons. Memoised: pointing at a word never renders it. */
const Drawing = memo(function Drawing({
  drawing,
  label,
  cardId,
  startId,
  behind,
  front,
}: {
  drawing: TreeDrawing;
  label: string;
  cardId: string;
  startId?: string;
  behind?: ReactNode;
  front?: ReactNode;
}) {
  const { minX, minY, width, height } = drawing;
  const percent = (v: number, of: number) => `${((v / of) * 100).toFixed(4)}%`;
  return (
    <>
      <svg
        data-drawing=""
        viewBox={`${minX} ${minY} ${round(width)} ${round(height)}`}
        role="img"
        aria-label={label}
        className="block h-auto w-full"
      >
        {behind}
        <g fill="none" stroke="var(--limb)" strokeLinecap="round">
          {drawing.limbs.map((limb) => (
            <path
              key={`${limb.key} ${limb.facing}`}
              data-part="limb"
              d={limb.d}
              strokeWidth={limb.width}
            />
          ))}
        </g>
        {drawing.leaves.map((leaf) => (
          <path
            key={`${leaf.key} ${leaf.facing}`}
            data-part="leaf"
            d={bladePath(leaf.size)}
            transform={`translate(${round(leaf.x)} ${round(leaf.y)}) rotate(${round(leaf.angle)})`}
            fill={leaf.name ? "var(--name-leaf)" : "var(--word-leaf)"}
          />
        ))}
        {front}
        {drawing.labels.map((item) => (
          <DrawnLabel key={`${item.key} ${item.facing}`} label={item} />
        ))}
      </svg>
      {drawing.hits.map((hit, index) => (
        <button
          key={hit.key}
          type="button"
          data-hit={index}
          data-move-focus={hit.key}
          data-start={hit.key === startId ? "" : undefined}
          aria-label={hitLabel(hit)}
          aria-describedby={hit.target.kind === "result" ? cardId : undefined}
          className="absolute origin-[0_50%] cursor-pointer rounded-[4px] outline-offset-0 hover:outline-2 hover:outline-gold focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-gold"
          style={{
            left: percent(hit.x - minX, width),
            top: percent(hit.y - minY, height),
            width: percent(hit.w, width),
            height: percent(hit.h, height),
            transform: hit.rotate ? `rotate(${hit.rotate.toFixed(2)}deg)` : undefined,
          }}
        />
      ))}
    </>
  );
});

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** With less than this of the box on screen, go by the whole box. */
const LEAST_ON_SCREEN = 80;

/**
 * Scrolls the box to its start word if no word or name is in view. On a big
 * wheel the middle is all branches. Only the part of the box inside the window
 * counts, because on a phone much of it starts below the screen.
 */
function showStartWord(box: HTMLElement) {
  const start = box.querySelector("[data-start]");
  if (!start) return;
  const edge = box.getBoundingClientRect();
  let top = Math.max(edge.top, 0);
  let bottom = Math.min(edge.bottom, window.innerHeight);
  if (bottom - top < LEAST_ON_SCREEN) ({ top, bottom } = edge);
  const middleOf = (el: Element) => {
    const { left, right, top, bottom } = el.getBoundingClientRect();
    return { x: (left + right) / 2, y: (top + bottom) / 2 };
  };
  // Only words and names have a card; "+N more" has none.
  const inView = [...box.querySelectorAll("[data-hit][aria-describedby]")].some(
    (el) => {
      const { x, y } = middleOf(el);
      return x >= edge.left && x <= edge.right && y >= top && y <= bottom;
    }
  );
  if (inView) return;
  const { x, y } = middleOf(start);
  box.scrollLeft += x - (edge.left + edge.right) / 2;
  box.scrollTop += y - (top + bottom) / 2;
}

/** How far the mouse moves before a press becomes a drag. */
const DRAG_START = 4;

export function TreeStage({
  model,
  drawing,
  label,
  hint,
  note,
  size,
  boxed = false,
  startId,
  behind,
  front,
  showLanguageList,
}: {
  model: ResultsModel;
  drawing: TreeDrawing;
  label: string;
  hint?: string;
  note?: string;
  /** Width limits of the drawing inside its scroll box. */
  size: CSSProperties;
  /** A drawing too big for the page: scrolls both ways in a box of its own. */
  boxed?: boolean;
  /** Result to start at when a boxed drawing would open with no word in view. */
  startId?: string;
  behind?: ReactNode;
  front?: ReactNode;
  showLanguageList(languageKey: string): void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HoverCardHandle>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    x: number;
    y: number;
    left: number;
    top: number;
    moved: boolean;
  } | null>(null);
  const cardId = useId();
  const endId = useId();

  // For the movement between two drawings, which starts from the one on screen.
  const drawingRef = useRef(drawing);
  useLayoutEffect(() => {
    drawingRef.current = drawing;
  }, [drawing]);
  useLayoutEffect(
    () =>
      addMover(
        createDrawingMover(
          scrollRef.current!,
          () => drawingRef.current,
          () => cardRef.current?.hide(true)
        )
      ),
    []
  );

  // Start at the trunk or the centre, or at the start word. Again when the
  // drawing changes size, but not when real text widths replace the estimates:
  // those don't change it.
  useLayoutEffect(() => {
    const box = scrollRef.current;
    if (!box) return;
    box.scrollLeft = (box.scrollWidth - box.clientWidth) / 2;
    box.scrollTop = (box.scrollHeight - box.clientHeight) / 2;
    if (boxed) showStartWord(box);
  }, [drawing.width, drawing.height, boxed]);

  // One set of handlers for up to a thousand buttons.
  const hitAt = (target: EventTarget) => {
    const button = (target as Element).closest<HTMLElement>("[data-hit]");
    return button
      ? { button, hit: drawing.hits[Number(button.dataset.hit)] }
      : null;
  };
  const show = (target: EventTarget) => {
    // Words on the move are not where their buttons are.
    if (isMoving()) return;
    const at = hitAt(target);
    if (at?.hit?.target.kind === "result" && !dragRef.current?.moved) {
      cardRef.current?.show(at.button, at.hit.target.result);
    }
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    dragRef.current = null;
    if (!boxed || event.pointerType !== "mouse" || event.button !== 0) return;
    const box = event.currentTarget;
    // A press on the scroll bar is not a drag.
    const edge = box.getBoundingClientRect();
    if (
      event.clientX > edge.left + box.clientWidth ||
      event.clientY > edge.top + box.clientHeight
    ) {
      return;
    }
    dragRef.current = {
      x: event.clientX,
      y: event.clientY,
      left: box.scrollLeft,
      top: box.scrollTop,
      moved: false,
    };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    // Not onPointerOver: that also fires when the page scrolls under a mouse
    // that is at rest, as it does when Tab brings a word into view. The card
    // would then be about the word under the mouse, not the focused one.
    if (event.pointerType === "mouse") show(event.target);
    const drag = dragRef.current;
    if (!drag || !(event.buttons & 1)) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < DRAG_START) return;
      drag.moved = true;
      // Keeps the drag going when the mouse leaves the box.
      event.currentTarget.setPointerCapture(event.pointerId);
      cardRef.current?.hide(true);
    }
    event.currentTarget.scrollLeft = drag.left - dx;
    event.currentTarget.scrollTop = drag.top - dy;
  };

  return (
    <div className="-mt-2.5">
      <div
        data-move="tree-head"
        className="flex min-h-11 flex-wrap items-center gap-x-7 gap-y-1.5 font-sans text-base"
      >
        <strong className="font-semibold">
          {count(model.nameCount, "name")}, {count(model.wordCount, "word")}
        </strong>
        <span className="inline-flex items-center gap-2">
          <LeafMark kind="name" size={13} />
          Real name
        </span>
        <span className="inline-flex items-center gap-2">
          <LeafMark kind="word" size={13} />
          Word
        </span>
        {hint && <span className="text-mute">{hint}</span>}
        <span className="text-mute">
          <span className="[@media(hover:none)]:hidden">Hover over</span>
          <span className="hidden [@media(hover:none)]:inline">Tap</span> any
          word or name to see more.
        </span>
      </div>
      {note && (
        <p data-move="tree-note" className="font-sans text-base text-mute">
          {note}
        </p>
      )}

      <div className="relative">
        <a
          href={`#${endId}`}
          className="sr-only focus:not-sr-only focus:absolute focus:top-1 focus:left-0 focus:z-10 focus:flex focus:min-h-10 focus:items-center focus:rounded-md focus:bg-panel focus:px-4 focus:font-sans focus:text-base focus:underline"
          onClick={(event) => {
            // No "#…" in the address, and the next Tab goes on from the end.
            event.preventDefault();
            endRef.current?.focus();
          }}
        >
          Skip the tree
        </a>
        <div
          ref={scrollRef}
          data-move="tree"
          data-move-box=""
          data-move-clip=""
          className={`mt-1 overflow-x-auto ${boxed ? "max-h-[85vh] cursor-grab overflow-y-auto select-none active:cursor-grabbing" : "overflow-y-hidden"}`}
          onPointerOut={(event) => {
            const left = event.pointerType === "mouse" && hitAt(event.target);
            if (left) cardRef.current?.leave(left.button);
          }}
          onFocus={(event) => show(event.target)}
          onBlur={() => cardRef.current?.hide()}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onClick={(event) => {
            const dragged = dragRef.current?.moved;
            dragRef.current = null;
            if (dragged) return;
            const at = hitAt(event.target);
            if (at?.hit?.target.kind === "more") {
              showLanguageList(at.hit.target.treeKey);
            } else show(event.target);
          }}
        >
          <div className="relative mx-auto" style={size}>
            <Drawing
              drawing={drawing}
              label={label}
              cardId={cardId}
              startId={startId}
              behind={behind}
              front={front}
            />
          </div>
        </div>
        <div ref={endRef} id={endId} tabIndex={-1} className="outline-none" />
      </div>
      <HoverCard ref={cardRef} id={cardId} model={model} stageRef={scrollRef} />
    </div>
  );
}
