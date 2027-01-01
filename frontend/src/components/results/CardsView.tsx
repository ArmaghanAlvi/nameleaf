"use client";

import { useId, useState } from "react";
import { LeafMark } from "@/components/ui/LeafMark";
import { kindOf, nameTitle } from "@/features/generator/result-model";
import type { NameResult } from "@/features/generator/types";
import type {
  ResultsModel,
  ResultsViewProps,
} from "@/features/generator/view-model";
import { GeneratedNameParts } from "./GeneratedNameParts";
import { ResultFactsPanel } from "./ResultFactsPanel";
import {
  KindText,
  MeaningText,
  ResultList,
  romanizationOf,
  shortLength,
} from "./ResultList";

const BACKGROUND = {
  name: "bg-name-bg",
  word: "bg-word-bg",
  // The only gradient on the site.
  both: "bg-[linear-gradient(90deg,var(--word-bg)_32%,var(--name-bg)_68%)]",
};

/**
 * Each card spans two rows of the grid: its face, and its details. Closed cards
 * fill only the first, so the faces in a row are equally high and opening one
 * card doesn't stretch the others. The 14 px between cards is padding under
 * each item, not a row gap, which would count twice.
 */
function Card({
  result,
  model,
  open,
  onToggle,
  panelId,
}: {
  result: NameResult;
  model: ResultsModel;
  open: boolean;
  onToggle(): void;
  panelId: string;
}) {
  const kind = kindOf(result);
  const { title, native } =
    kind === "word" ? { title: result.name, native: null } : nameTitle(result);
  const romanization = kind === "word" ? romanizationOf(result) : null;

  return (
    <li className="row-span-2 grid min-w-0 grid-rows-subgrid pb-3.5 leading-[normal]">
      <article
        data-move={result.id}
        className={`min-w-0 rounded-lg border border-line ${BACKGROUND[kind]} ${
          open ? "row-span-2 grid grid-rows-subgrid" : ""
        }`}
      >
        {/* Open, the card's bottom border is under the details; the extra
            pixel keeps the face as high as it was. */}
        <div
          className={`flex h-full min-w-0 flex-col px-[18px] pt-4 ${
            open ? "pb-[11px]" : "pb-2.5"
          }`}
        >
          <div className="flex items-center justify-between gap-2.5 font-sans text-[15px] text-mute">
            <span>{model.languageLabelOf(result)}</span>
            <LeafMark kind={kind} />
            {kind === "both" && (
              <span className="sr-only">Both a name and a word</span>
            )}
          </div>
          <h3
            className={`mt-2 leading-[1.2] font-semibold [overflow-wrap:anywhere] ${
              kind === "word" ? "text-[27px]" : "text-[31px]"
            }`}
          >
            {kind === "word" ? (
              <span dir={model.dirFor(result.languageCode)}>{title}</span>
            ) : (
              <span className="text-name-ink">{title}</span>
            )}
            {native && (
              <span className="font-normal">
                {" "}
                (<bdi>{native}</bdi>)
              </span>
            )}
            {romanization && (
              <span className="text-[19px] font-normal text-mute italic">
                {" "}
                {romanization}
              </span>
            )}
          </h3>
          <p className="mt-1 text-[19px] leading-[1.35] [overflow-wrap:anywhere]">
            <MeaningText result={result} model={model} />
          </p>
          {result.category === "generated" && (
            <GeneratedNameParts result={result} />
          )}
          <div className="mt-auto flex items-center justify-between gap-2.5 pt-2 font-sans text-[15px] text-mute">
            <span className="min-w-0 [overflow-wrap:anywhere]">
              <KindText result={result} />
            </span>
            <button
              type="button"
              onClick={onToggle}
              aria-expanded={open}
              aria-controls={open ? panelId : undefined}
              className="min-h-11 shrink-0 cursor-pointer text-ink underline hover:text-name-ink"
            >
              Details<span className="sr-only"> for {title}</span>
            </button>
          </div>
        </div>
        {open && (
          <ResultFactsPanel
            id={panelId}
            result={result}
            model={model}
            className="min-w-0 content-start px-[18px] pt-0.5 pb-[18px]"
          />
        )}
      </article>
    </li>
  );
}

export function CardsView({
  model,
  expandedIds,
  toggleExpanded,
}: ResultsViewProps) {
  const id = useId();
  const [openSections, setOpenSections] = useState<ReadonlySet<string>>(
    new Set()
  );

  return model.sections.map((section) => (
    <ResultList
      key={section.key}
      section={section}
      limit={shortLength(section, 12)}
      open={openSections.has(section.key)}
      onToggle={() =>
        setOpenSections((current) => {
          const next = new Set(current);
          if (!next.delete(section.key)) next.add(section.key);
          return next;
        })
      }
      className="mt-11 first:mt-0"
      listClassName="-mb-3.5 grid grid-cols-[repeat(auto-fill,minmax(min(250px,100%),1fr))] gap-x-3.5"
    >
      {(result) => (
        <Card
          key={result.id}
          result={result}
          model={model}
          open={expandedIds.has(result.id)}
          onToggle={() => toggleExpanded(result.id)}
          panelId={`${id}-${result.id}`}
        />
      )}
    </ResultList>
  ));
}
