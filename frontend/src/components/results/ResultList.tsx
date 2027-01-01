"use client";

// What Cards and Collapsed have in common: sections that start short, and the
// few pieces of text both put on the face of a result.
import { useRef, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { MoreButton } from "@/components/ui/MoreButton";
import {
  kindOf,
  parentWord,
  typeLabel,
} from "@/features/generator/result-model";
import type { NameResult } from "@/features/generator/types";
import {
  factsFor,
  type ResultSection,
  type ResultsModel,
} from "@/features/generator/view-model";
import { finishMovement } from "./motion/movement";

/** How many results a section shows before "Show more". */
export function shortLength(section: ResultSection, others: number): number {
  return section.key === "names" ? 20 : others;
}

function moreLabel(section: ResultSection, hidden: number, open: boolean) {
  const noun =
    section.kind === "mixed"
      ? ""
      : ` ${!open && hidden === 1 ? section.kind.slice(0, -1) : section.kind}`;
  return open ? `Show fewer${noun}` : `Show ${hidden} more${noun}`;
}

export function ResultList({
  section,
  limit,
  open,
  onToggle,
  className,
  listClassName,
  children,
}: {
  section: ResultSection;
  limit: number;
  open: boolean;
  onToggle(): void;
  className: string;
  listClassName: string;
  /** Draws one result as an <li> holding its button. */
  children(result: NameResult): ReactNode;
}) {
  const sectionRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const hidden = section.items.length - limit;

  function toggle() {
    finishMovement();
    // Rendered at once, so the new items can take the focus below.
    flushSync(onToggle);
    if (open) {
      sectionRef.current?.lastElementChild?.scrollIntoView({
        block: "nearest",
      });
    } else {
      // The button has moved below everything it revealed. Without this, a
      // keyboard user would have to go back up through all of it.
      listRef.current?.children[limit]
        ?.querySelector("button")
        ?.focus({ preventScroll: true });
    }
  }

  return (
    <section ref={sectionRef} data-fade="" className={className}>
      <h2
        data-move={`heading-${section.key}`}
        className="mb-4 text-[30px] leading-[1.15] font-medium"
      >
        {section.label}{" "}
        <span className="text-mute">({section.items.length})</span>
      </h2>
      <ul
        ref={listRef}
        data-move={`list-${section.key}`}
        data-move-box=""
        className={listClassName}
      >
        {(open ? section.items : section.items.slice(0, limit)).map(children)}
      </ul>
      {hidden > 0 && (
        <MoreButton onClick={toggle} moveId={`more-${section.key}`}>
          {moreLabel(section, hidden, open)}
        </MoreButton>
      )}
    </section>
  );
}

/** "Given name, feminine" for names; "From X" or "Closest word" for words. */
export function KindText({ result }: { result: NameResult }) {
  if (result.category === "generated") return "Generated name";
  if (kindOf(result) !== "word") return typeLabel(result);
  const parent = parentWord(result);
  return parent ? (
    <>
      From <bdi>{parent}</bdi>
    </>
  ) : (
    "Closest word"
  );
}

/** The meaning, or why there is none. Never a blank, which looks broken. */
export function MeaningText({
  result,
  model,
}: {
  result: NameResult;
  model: ResultsModel;
}) {
  if (result.meaning.trim()) return result.meaning;
  const facts = factsFor(result, model);
  return (
    <em>
      {facts.meaningSource ?? facts.nameMeaningSource ?? "Meaning not recorded"}
    </em>
  );
}

/** The romanisation of a word, unless it only repeats the word. */
export function romanizationOf(result: NameResult): string | null {
  return result.romanization && result.romanization !== result.name
    ? result.romanization
    : null;
}
