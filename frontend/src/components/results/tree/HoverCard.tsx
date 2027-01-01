"use client";

import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from "react";
import { createPortal } from "react-dom";
import { LeafMark } from "@/components/ui/LeafMark";
import {
  isName,
  kindOf,
  nameTitle,
  typeLabel,
} from "@/features/generator/result-model";
import type { NameResult } from "@/features/generator/types";
import { factsFor, type ResultsModel } from "@/features/generator/view-model";

export interface HoverCardHandle {
  show(anchor: HTMLElement, result: NameResult): void;
  /** Soon, so moving to the next word doesn't flicker; or at once. */
  hide(now?: boolean): void;
  /** The mouse left `anchor`. Does nothing if the card is about another word. */
  leave(anchor: HTMLElement): void;
}

const CARD_WIDTH = 380;
const GAP = 10;
const EDGE = 8;
const LEAVE_DELAY_MS = 90;

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Below the word, else above it, else beside it; always inside the window and
 * never over the word. Null when the card is too big for all of them.
 */
function findPlace(word: Box, stage: Box, width: number, height: number) {
  const windowWidth = document.documentElement.clientWidth;
  const windowHeight = window.innerHeight;
  const clamp = (v: number, low: number, high: number) =>
    Math.max(low, Math.min(high, v));

  const left = clamp(
    (word.left + word.right) / 2 - width / 2,
    Math.max(EDGE, stage.left),
    Math.min(windowWidth - EDGE, stage.right) - width
  );
  if (word.bottom + GAP + height <= windowHeight - EDGE) {
    return { left, top: Math.max(EDGE, word.bottom + GAP) };
  }
  if (word.top - GAP - height >= EDGE) {
    return { left, top: Math.min(windowHeight - EDGE, word.top - GAP) - height };
  }
  const top = clamp(
    (word.top + word.bottom) / 2 - height / 2,
    EDGE,
    windowHeight - EDGE - height
  );
  if (height <= windowHeight - 2 * EDGE) {
    if (word.right + GAP + width <= windowWidth - EDGE) {
      return { left: word.right + GAP, top };
    }
    if (word.left - GAP - width >= EDGE) {
      return { left: word.left - GAP - width, top };
    }
  }
  return null;
}

const STEPS = [
  "The closest",
  "One step from the closest word",
  "Two steps from the closest word",
  "Three steps from the closest word",
];

/**
 * The one card all words share. It keeps its own state, so pointing at a word
 * renders this card and not the drawing behind it. Fixed in a portal, because
 * the drawing's scroll box would cut it off.
 */
export function HoverCard({
  ref,
  id,
  model,
  stageRef,
}: {
  ref: Ref<HoverCardHandle>;
  id: string;
  model: ResultsModel;
  stageRef: React.RefObject<HTMLElement | null>;
}) {
  const [open, setOpen] = useState<{
    anchor: HTMLElement;
    result: NameResult;
  } | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const anchorRef = useRef<HTMLElement | null>(null);

  useImperativeHandle(ref, () => ({
    show(anchor, result) {
      window.clearTimeout(timerRef.current);
      anchorRef.current = anchor;
      setOpen((old) =>
        old?.anchor === anchor && old.result === result
          ? old
          : { anchor, result }
      );
    },
    hide(now) {
      window.clearTimeout(timerRef.current);
      if (now) setOpen(null);
      else {
        timerRef.current = window.setTimeout(
          () => setOpen(null),
          LEAVE_DELAY_MS
        );
      }
    },
    leave(anchor) {
      if (anchorRef.current === anchor) this.hide(false);
    },
  }));
  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  // Placed before the browser paints, so the card never jumps. Styles are set
  // on the element because the size has to be measured at each step.
  useLayoutEffect(() => {
    const card = cardRef.current;
    const stage = stageRef.current;
    if (!open || !card || !stage) return;

    const place = () => {
      const box = stage.getBoundingClientRect();
      const word = open.anchor.getBoundingClientRect();
      // Only the part of the word that shows inside the scroll box.
      const visible = {
        left: Math.max(word.left, box.left, 0),
        top: Math.max(word.top, box.top, 0),
        right: Math.min(word.right, box.right, window.innerWidth),
        bottom: Math.min(word.bottom, box.bottom, window.innerHeight),
      };
      if (visible.left >= visible.right || visible.top >= visible.bottom) {
        // Scrolled away, or about to be scrolled into view by the keyboard.
        card.style.visibility = "hidden";
        return;
      }
      card.style.width = `${Math.min(CARD_WIDTH, box.width)}px`;
      card.style.maxHeight = "";
      let spot: { left: number; top: number } | null = null;
      // Long text on a small screen: first smaller type, then a shorter meaning
      // and chain, without the native form. The notes stay: the one about AI matches is required.
      for (const fit of ["full", "small", "short"]) {
        card.dataset.fit = fit;
        spot = findPlace(visible, box, card.offsetWidth, card.offsetHeight);
        if (spot) break;
      }
      if (!spot) {
        const above = visible.top - GAP - EDGE;
        const below = window.innerHeight - visible.bottom - GAP - EDGE;
        card.style.maxHeight = `${Math.floor(Math.max(above, below)) - 1}px`;
        spot = findPlace(visible, box, card.offsetWidth, card.offsetHeight);
      }
      if (!spot) {
        card.style.visibility = "hidden";
        return;
      }
      card.style.left = `${Math.round(spot.left)}px`;
      card.style.top = `${Math.round(spot.top)}px`;
      card.style.visibility = "visible";
    };
    place();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(null);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!open.anchor.contains(event.target as Node)) setOpen(null);
    };
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open, stageRef]);

  if (!open) return null;
  return createPortal(
    <div
      ref={cardRef}
      id={id}
      role="tooltip"
      className={`group/card pointer-events-none fixed z-50 box-border overflow-hidden rounded-lg border border-t-4 border-line bg-panel px-6 pt-[18px] pb-[22px] font-serif text-ink shadow-card data-[fit=short]:pt-3 data-[fit=short]:pb-3 data-[fit=small]:pt-3 data-[fit=small]:pb-3 ${
        isName(open.result) ? "border-t-name-leaf" : "border-t-word-leaf"
      }`}
    >
      <CardText result={open.result} model={model} />
    </div>,
    document.body
  );
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

function CardText({
  result,
  model,
}: {
  result: NameResult;
  model: ResultsModel;
}) {
  const facts = factsFor(result, model);
  const kind = kindOf(result);
  const named = kind !== "word";
  const { title, native } = named
    ? nameTitle(result)
    : { title: result.name, native: null };
  const language = model.languageLabelOf(result);
  const endonym = model.endonymOf(model.languageKeyOf(result));

  // A name with no word between it and the search has nothing to draw: its
  // note says how it was found.
  const chain =
    facts.chain.length > (kind === "name" ? 2 : 1) ? facts.chain : [];
  const depth = result.depth ?? 0;
  const searched = kind !== "name" && depth === 0 && chain.length === 0;
  const step =
    kind === "name" || searched
      ? null
      : depth === 0
        ? `${STEPS[0]} ${language} word`
        : (STEPS[depth] ?? `${depth} steps from the closest word`);
  const small = "mt-0.5 font-sans text-[15px] leading-[1.45] text-mute";

  return (
    <>
      <div className="flex justify-between gap-3 font-sans text-base text-mute">
        <span>{language}</span>
        {endonym && <bdi>{endonym}</bdi>}
      </div>
      <div
        className={`mt-1.5 text-[44px] leading-[1.15] font-semibold [overflow-wrap:anywhere] group-data-[fit=short]/card:mt-0 group-data-[fit=short]/card:text-2xl group-data-[fit=small]/card:mt-0 group-data-[fit=small]/card:text-[30px] ${named ? "text-name-ink" : ""}`}
      >
        <bdi>{title}</bdi>
      </div>
      {(native || (kind !== "name" && result.romanization)) && (
        <div className="flex flex-wrap items-baseline gap-x-3 group-data-[fit=short]/card:hidden">
          {native && (
            <bdi className="text-[27px] leading-[1.4] group-data-[fit=short]/card:text-xl group-data-[fit=small]/card:text-xl">
              {native}
            </bdi>
          )}
          {result.romanization && (
            <em className="text-[19px] text-mute">{result.romanization}</em>
          )}
        </div>
      )}
      {facts.meaning && (
        <p className="mt-2.5 text-[21px] leading-[1.4] group-data-[fit=short]/card:mt-1 group-data-[fit=short]/card:line-clamp-2 group-data-[fit=short]/card:text-[17px] group-data-[fit=small]/card:mt-1 group-data-[fit=small]/card:text-[17px]">
          {facts.meaning}
        </p>
      )}
      <p className="mt-2 font-sans text-base leading-[1.45] group-data-[fit=short]/card:mt-1 group-data-[fit=small]/card:mt-1">
        <strong className="font-semibold">{typeLabel(result)}</strong>
        {facts.alsoWord && (
          <>
            <br />
            Also an everyday {language} word
          </>
        )}
      </p>
      {facts.nameMeaning && (
        <p className="mt-1 text-[17px] leading-[1.4] group-data-[fit=short]/card:line-clamp-1">
          <span className="font-sans text-base font-bold">As a name</span>{" "}
          {facts.nameMeaning}
        </p>
      )}
      {facts.nameMeaningSource && (
        <p className={small}>{facts.nameMeaningSource}</p>
      )}

      <div className="mt-3.5 border-t border-line pt-3 group-data-[fit=short]/card:mt-2 group-data-[fit=short]/card:pt-1.5 group-data-[fit=small]/card:mt-2 group-data-[fit=small]/card:pt-1.5">
        <div className="font-sans text-sm font-semibold text-mute [overflow-wrap:anywhere]">
          How it connects to {model.searchedWord}
        </div>
        {chain.length > 0 && (
          <div className="mt-1 flex flex-wrap items-center gap-x-[9px] gap-y-0.5 text-xl leading-normal group-data-[fit=short]/card:mt-0 group-data-[fit=short]/card:max-h-6 group-data-[fit=short]/card:overflow-hidden group-data-[fit=short]/card:text-base group-data-[fit=small]/card:mt-0 group-data-[fit=small]/card:text-base">
            {chain.map((word, index) => (
              <span
                key={index}
                className="inline-flex min-w-0 items-center gap-[9px]"
              >
                {index > 0 && <LeafMark kind={word.isName ? "name" : "word"} />}
                <bdi className="min-w-0 [overflow-wrap:anywhere]">
                  {word.word}
                </bdi>
              </span>
            ))}
          </div>
        )}
        {step && (
          <p className="mt-0.5 font-sans text-base leading-[1.45]">{step}</p>
        )}
        {facts.hiddenTrigger && (
          <p className="mt-0.5 font-sans text-base leading-[1.45]">
            Found through the English word “{facts.hiddenTrigger}”, which is not
            among the displayed languages.
          </p>
        )}
        {facts.matchNote && (
          <p
            className={
              step ? small : "mt-0.5 font-sans text-base leading-[1.45]"
            }
          >
            {facts.matchNote}
          </p>
        )}
        {facts.relatedFormCount > 0 && (
          <p className={small}>
            {plural(facts.relatedFormCount, "related form")}
          </p>
        )}
      </div>
    </>
  );
}
