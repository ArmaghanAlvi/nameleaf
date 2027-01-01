"use client";

import {
  memo,
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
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
import { Zoom, type ZoomLimit } from "./zoom";
import { ZoomButtons } from "./ZoomButtons";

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
  behind,
  front,
}: {
  drawing: TreeDrawing;
  label: string;
  cardId: string;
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

/** How far the mouse moves before a press becomes a drag. */
const DRAG_START = 4;

// One finger belongs to the browser, for the page or the box; two are ours.
// Fitted, there is nothing to scroll, so the page scrolls instead.
const ZOOM_BOX =
  "overflow-hidden [overflow-anchor:none] select-none [touch-action:pan-x_pan-y] data-zoomed:cursor-grab data-zoomed:overflow-auto data-zoomed:active:cursor-grabbing [&_[data-near]]:outline-2 [&_[data-near]]:outline-gold";

export function TreeStage({
  model,
  drawing,
  label,
  hint,
  note,
  size,
  readingScale,
  arrivalNumber,
  behind,
  front,
  showLanguageList,
}: {
  model: ResultsModel;
  drawing: TreeDrawing;
  label: string;
  hint?: string;
  note?: string;
  /** Width limits of the drawing inside its scroll box. Not with zoom. */
  size?: CSSProperties;
  /**
   * Turns zoom on, for a square drawing: it opens whole, in a box of its own.
   * Px per drawing unit for comfortable reading in a box of a given width.
   */
  readingScale?(boxWidth: number): number;
  arrivalNumber: number;
  behind?: ReactNode;
  front?: ReactNode;
  showLanguageList(languageKey: string): void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HoverCardHandle>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const paperRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const buttonsRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef<Zoom | null>(null);
  const [limit, setLimit] = useState<ZoomLimit>("fitted");
  /** The word whose card shows although the pointer only came close to it. */
  const nearRef = useRef<{ button: HTMLElement; index: number } | null>(null);
  const pointerTypeRef = useRef("mouse");
  const dragRef = useRef<{
    x: number;
    y: number;
    left: number;
    top: number;
    moved: boolean;
  } | null>(null);
  const cardId = useId();
  const endId = useId();

  /** At once: what it is about is about to move. */
  const hideCard = useCallback(() => {
    cardRef.current?.hide(true);
    nearRef.current?.button.removeAttribute("data-near");
    nearRef.current = null;
  }, []);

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
          hideCard
        )
      ),
    [hideCard]
  );

  useLayoutEffect(() => {
    if (!readingScale) return;
    const zoom = new Zoom(
      {
        root: rootRef.current!,
        box: scrollRef.current!,
        paper: paperRef.current!,
        sheet: sheetRef.current!,
        buttons: buttonsRef.current!,
      },
      {
        drawing: () => drawingRef.current,
        readingScale,
        onStart: hideCard,
        onLimit: setLimit,
      }
    );
    zoomRef.current = zoom;
    return () => {
      zoom.destroy();
      zoomRef.current = null;
    };
  }, [readingScale, hideCard]);
  const arrivalRef = useRef(arrivalNumber);
  useLayoutEffect(() => {
    // The progress panel above is gone with the arrival, so the box can take
    // its height again. Not after a filter: the panel may be there.
    zoomRef.current?.redraw(arrivalNumber !== arrivalRef.current);
    arrivalRef.current = arrivalNumber;
  }, [drawing, arrivalNumber]);

  // Without zoom: start at the trunk. Again when the drawing changes size, but
  // not when real text widths replace the estimates: those don't change it.
  useLayoutEffect(() => {
    const box = scrollRef.current;
    if (!box || readingScale) return;
    box.scrollLeft = (box.scrollWidth - box.clientWidth) / 2;
    box.scrollTop = (box.scrollHeight - box.clientHeight) / 2;
  }, [drawing.width, drawing.height, readingScale]);

  // One set of handlers for up to a thousand buttons.
  const hitAt = (target: EventTarget) => {
    const button = (target as Element).closest<HTMLElement>("[data-hit]");
    return button
      ? { button, hit: drawing.hits[Number(button.dataset.hit)] }
      : null;
  };
  /** Marks the word of a near miss, as the pointer is not over it. */
  const setNear = (near: { button: HTMLElement; index: number } | null) => {
    const old = nearRef.current;
    if (old?.button === near?.button) return;
    old?.button.removeAttribute("data-near");
    near?.button.setAttribute("data-near", "");
    nearRef.current = near;
  };
  /** The pointer hit no word: takes the nearest, where words are tiny. */
  const showNearest = (x: number, y: number) => {
    const zoom = zoomRef.current;
    if (!zoom || isMoving() || zoom.isBusy || dragRef.current?.moved) return;
    const old = nearRef.current;
    const index = zoom.nearMiss(x, y, old?.index ?? null);
    const hit = index === null ? undefined : drawing.hits[index];
    const button =
      index !== null &&
      scrollRef.current?.querySelector<HTMLElement>(`[data-hit="${index}"]`);
    if (!button || index === null || hit?.target.kind !== "result") {
      if (old) cardRef.current?.leave(old.button);
      setNear(null);
      return;
    }
    setNear({ button, index });
    cardRef.current?.show(button, hit.target.result);
  };
  const show = (target: EventTarget) => {
    // Words on the move are not where their buttons are.
    if (isMoving() || zoomRef.current?.isBusy) return;
    const at = hitAt(target);
    if (at) setNear(null);
    if (at?.hit?.target.kind === "result" && !dragRef.current?.moved) {
      cardRef.current?.show(at.button, at.hit.target.result);
    }
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    dragRef.current = null;
    pointerTypeRef.current = event.pointerType;
    if (!zoomRef.current?.canDrag) return;
    if (event.pointerType !== "mouse" || event.button !== 0) return;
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
    if (event.pointerType === "mouse") {
      if (hitAt(event.target)) show(event.target);
      // A press may become a drag.
      else if (!event.buttons) showNearest(event.clientX, event.clientY);
    }
    const drag = dragRef.current;
    if (!drag || !(event.buttons & 1)) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < DRAG_START) return;
      drag.moved = true;
      // Keeps the drag going when the mouse leaves the box.
      event.currentTarget.setPointerCapture(event.pointerId);
      hideCard();
    }
    event.currentTarget.scrollLeft = drag.left - dx;
    event.currentTarget.scrollTop = drag.top - dy;
  };

  const onKeyDown = (event: ReactKeyboardEvent) => {
    const zoom = zoomRef.current;
    // With those keys it is the browser's own zoom.
    if (!zoom || event.ctrlKey || event.metaKey || event.altKey) return;
    const what = ({ "+": "in", "=": "in", "-": "out", "0": "whole" } as const)[
      event.key
    ];
    if (!what) return;
    event.preventDefault();
    zoom.press(what);
  };

  const tree = (
    <Drawing
      drawing={drawing}
      label={label}
      cardId={cardId}
      behind={behind}
      front={front}
    />
  );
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

      <div ref={rootRef} className="relative" onKeyDown={onKeyDown}>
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
        {readingScale && (
          <ZoomButtons
            ref={buttonsRef}
            limit={limit}
            onPress={(what) => zoomRef.current?.press(what)}
          />
        )}
        <div
          ref={scrollRef}
          data-move="tree"
          data-move-box=""
          data-move-clip=""
          className={`mt-1 ${readingScale ? ZOOM_BOX : "overflow-x-auto overflow-y-hidden"}`}
          onPointerOut={(event) => {
            const left = event.pointerType === "mouse" && hitAt(event.target);
            if (left) cardRef.current?.leave(left.button);
            // Out of the box altogether.
            const near = nearRef.current;
            if (near && !event.currentTarget.contains(event.relatedTarget as Node)) {
              cardRef.current?.leave(near.button);
              setNear(null);
            }
          }}
          onFocus={(event) => show(event.target)}
          onBlur={() => cardRef.current?.hide()}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onClick={(event) => {
            const dragged = dragRef.current?.moved;
            dragRef.current = null;
            if (dragged) return;
            const isTap = pointerTypeRef.current !== "mouse" && event.detail > 0;
            if (isTap && zoomRef.current?.tap(event.clientX, event.clientY)) {
              return;
            }
            const at = hitAt(event.target);
            if (at?.hit?.target.kind === "more") {
              showLanguageList(at.hit.target.treeKey);
            } else if (at) show(event.target);
            else showNearest(event.clientX, event.clientY);
          }}
          onDoubleClick={(event) => {
            // Taps are counted above: not every browser sends this for them.
            if (pointerTypeRef.current !== "mouse") return;
            zoomRef.current?.toggle(event.clientX, event.clientY);
          }}
        >
          {readingScale ? (
            <div ref={paperRef} className="relative">
              <div ref={sheetRef} className="absolute origin-top-left">
                {tree}
              </div>
            </div>
          ) : (
            <div className="relative mx-auto" style={size}>
              {tree}
            </div>
          )}
        </div>
        <div ref={endRef} id={endId} tabIndex={-1} className="outline-none" />
      </div>
      <HoverCard ref={cardRef} id={cardId} model={model} stageRef={scrollRef} />
    </div>
  );
}
