"use client";

import { useEffect, useEffectEvent, useId, useState } from "react";
import { flushSync } from "react-dom";
import { LeafMark } from "@/components/ui/LeafMark";
import { isName, kindOf, nameTitle } from "@/features/generator/result-model";
import type { NameResult } from "@/features/generator/types";
import type {
  ResultSection,
  ResultsModel,
  ResultsViewProps,
} from "@/features/generator/view-model";
import { ResultFactsPanel } from "./ResultFactsPanel";
import {
  KindText,
  MeaningText,
  ResultList,
  romanizationOf,
  shortLength,
} from "./ResultList";

const limitOf = (section: ResultSection) => shortLength(section, 16);

/** A language's first row, and its section if the row is past the short list. */
function firstRowOf(model: ResultsModel, languageKey: string) {
  for (const section of model.sections) {
    const index = section.items.findIndex(
      (r) => model.languageKeyOf(r) === languageKey
    );
    if (index >= 0) {
      return {
        result: section.items[index],
        hiddenIn: index >= limitOf(section) ? section.key : null,
      };
    }
  }
  return null;
}

/** The languages on screen, in the order of the trees: other origins last. */
function languageTabs(model: ResultsModel) {
  const hasName = new Map<string, boolean>();
  for (const r of model.results) {
    const key = model.languageKeyOf(r);
    hasName.set(key, hasName.get(key) || isName(r));
  }
  return model.trees
    .filter((tree) => hasName.has(tree.key))
    .map((tree) => ({
      key: tree.key,
      label: tree.label,
      hasName: hasName.get(tree.key),
    }));
}

function Row({
  result,
  model,
  open,
  onToggle,
  rowId,
}: {
  result: NameResult;
  model: ResultsModel;
  open: boolean;
  onToggle(): void;
  rowId: string;
}) {
  const word = kindOf(result) === "word";
  const { title, native } = word
    ? { title: result.name, native: null }
    : nameTitle(result);
  const romanization = word ? romanizationOf(result) : null;
  const dir = model.dirFor(result.languageCode);

  return (
    <li
      id={rowId}
      className={`scroll-mt-3.5 border-b border-line leading-[normal] ${open ? "bg-soft" : ""}`}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={open ? `${rowId}-facts` : undefined}
        className="flex min-h-[50px] w-full cursor-pointer flex-wrap items-baseline gap-x-[18px] px-3.5 py-[7px] text-left [overflow-wrap:anywhere]"
      >
        <span className="flex min-w-0 flex-[1_1_250px] flex-wrap items-baseline gap-x-2.5">
          <LeafMark kind={word ? "word" : "name"} />
          {word ? (
            <span dir={dir} className="min-w-0 text-[23px] font-bold">
              {title}
            </span>
          ) : (
            <span className="min-w-0 text-[24px] font-bold text-name-ink">
              {title}
            </span>
          )}
          {native && (
            <span dir={dir} className="min-w-0 text-[20px]">
              {native}
            </span>
          )}
          {romanization && (
            <em className="min-w-0 text-[17px] text-mute">{romanization}</em>
          )}
        </span>
        <span className="min-w-0 flex-[2_1_300px] text-[18px] leading-[1.35]">
          <MeaningText result={result} model={model} />
        </span>
        <span className="min-w-0 flex-[1_1_190px] font-sans text-[15px] text-mute">
          <KindText result={result} />
        </span>
        <span className="min-w-0 flex-[0_1_100px] font-sans text-[15px]">
          {model.languageLabelOf(result)}
        </span>
        <svg
          aria-hidden="true"
          width="12"
          height="12"
          viewBox="0 0 12 12"
          className={`shrink-0 self-center fill-none stroke-mute stroke-[1.6] ${
            open ? "rotate-90" : ""
          }`}
        >
          <path d="M4 1.5L8.5 6L4 10.5" />
        </svg>
      </button>
      {open && (
        <ResultFactsPanel
          id={`${rowId}-facts`}
          result={result}
          model={model}
          className="pt-0.5 pr-3.5 pb-[18px] pl-12"
        />
      )}
    </li>
  );
}

export function CollapsedView({
  model,
  expandedIds,
  toggleExpanded,
  focusLanguage,
}: ResultsViewProps) {
  const id = useId();
  const rowId = (result: NameResult) => `${id}-${result.id}`;
  const [openSections, setOpenSections] = useState<ReadonlySet<string>>(() => {
    const hiddenIn =
      focusLanguage && firstRowOf(model, focusLanguage)?.hiddenIn;
    return new Set(hiddenIn ? [hiddenIn] : []);
  });

  function goToRow(result: NameResult) {
    const row = document.getElementById(rowId(result));
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    row?.querySelector("button")?.focus({ preventScroll: true });
    row?.scrollIntoView({
      block: "start",
      behavior: calm ? "auto" : "smooth",
    });
  }

  function jumpTo(languageKey: string) {
    const first = firstRowOf(model, languageKey);
    if (!first) return;
    const { hiddenIn, result } = first;
    // Rendered at once, so the row exists before we scroll to it.
    if (hiddenIn && !openSections.has(hiddenIn)) {
      flushSync(() =>
        setOpenSections((current) => new Set(current).add(hiddenIn))
      );
    }
    goToRow(result);
  }

  // Sent here from a tree view. The row's section is open from the first render.
  const arrive = useEffectEvent(() => {
    const first = focusLanguage && firstRowOf(model, focusLanguage);
    if (first) goToRow(first.result);
  });
  useEffect(() => arrive(), []);

  return (
    <div className="flex flex-col min-[842px]:flex-row-reverse min-[842px]:items-start">
      {/* First in the page's order, so the keyboard reaches the tabs without
          passing every row. Beside the list they touch the window's edge. */}
      <nav
        aria-label="Jump to a language"
        className="flex gap-0.5 overflow-x-auto px-[clamp(20px,3vw,40px)] pt-1.5 pb-6 font-sans min-[842px]:flex-[1_0_142px] min-[842px]:flex-col min-[842px]:overflow-visible min-[842px]:px-0 min-[842px]:pt-0.5 min-[842px]:pb-0"
      >
        {languageTabs(model).map(({ key, label, hasName }) => {
          const endonym = model.endonymOf(key);
          return (
            <button
              key={key}
              type="button"
              onClick={() => jumpTo(key)}
              className={`flex min-h-[50px] shrink-0 cursor-pointer flex-col items-start justify-center rounded-md px-3.5 py-[3px] text-left text-[15px] leading-tight hover:text-name-ink min-[842px]:rounded-l-[25px] min-[842px]:rounded-r-none min-[842px]:pr-2.5 min-[842px]:pl-5 ${
                hasName ? "bg-name-bg" : "bg-soft"
              }`}
            >
              <span className="font-semibold">{label}</span>
              {endonym && (
                <span dir={model.dirFor(key)} className="font-serif text-mute">
                  {endonym}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="min-w-0 min-[842px]:flex-[999_1_700px] min-[842px]:pl-[max(0px,calc((100%-1280px)/2))]">
        <div className="mx-auto w-full max-w-[1280px] px-[clamp(20px,3vw,40px)]">
          {model.sections.map((section) => (
            <ResultList
              key={section.key}
              section={section}
              limit={limitOf(section)}
              open={openSections.has(section.key)}
              onToggle={() =>
                setOpenSections((current) => {
                  const next = new Set(current);
                  if (!next.delete(section.key)) next.add(section.key);
                  return next;
                })
              }
              className="mt-[38px] first:mt-0"
              listClassName="border-t-2 border-ink"
            >
              {(result) => (
                <Row
                  key={result.id}
                  result={result}
                  model={model}
                  open={expandedIds.has(result.id)}
                  onToggle={() => toggleExpanded(result.id)}
                  rowId={rowId(result)}
                />
              )}
            </ResultList>
          ))}
        </div>
      </div>
    </div>
  );
}
