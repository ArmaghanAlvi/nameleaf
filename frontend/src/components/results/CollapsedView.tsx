"use client";

import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { LeafMark } from "@/components/ui/LeafMark";
import { isName, kindOf, nameTitle } from "@/features/generator/result-model";
import type { NameResult } from "@/features/generator/types";
import type {
  ResultSection,
  ResultsModel,
  ResultsViewProps,
} from "@/features/generator/view-model";
import { goToRow } from "./go-to-row";
import { LanguageTabs, type LanguageTab } from "./LanguageTabs";
import { finishMovement } from "./motion/movement";
import { ResultFactsPanel } from "./ResultFactsPanel";
import {
  KindText,
  MeaningText,
  ResultList,
  romanizationOf,
  shortLength,
} from "./ResultList";

const rowIdOf = (listId: string, result: NameResult) =>
  `${listId}-${result.id}`;
const limitOf = (section: ResultSection) => shortLength(section, 16);

/** A language's first row, and its section if the row is past the short list. */
function firstRowOf(
  model: ResultsModel,
  languageKey: string,
  sections = model.sections
) {
  for (const section of sections) {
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

interface TabSet {
  /** Which results the tabs belong to, and jump within. */
  place: "words" | "all";
  /** The sections above the tabs. */
  after: string[];
  tabs: LanguageTab[];
}

/**
 * The tabs for the current sort, in the order of the trees: other origins
 * last. Sorted by type they are about the words alone, so none is green, which
 * means name. In the other sorts a language's results are spread over the list,
 * so there are none.
 */
function tabSetOf(model: ResultsModel): TabSet | null {
  const { sort, sections, results } = model;
  if (sort !== "cardtype" && sort !== "language") return null;
  const words = sections.findIndex((s) => s.key === "words");
  if (sort === "cardtype" && words < 0) return null;

  const listed = sort === "cardtype" ? sections[words].items : results;
  const keys = new Set(listed.map(model.languageKeyOf));
  const withNames = new Set(results.filter(isName).map(model.languageKeyOf));
  return {
    place: sort === "cardtype" ? "words" : "all",
    after:
      sort === "cardtype" ? sections.slice(0, words).map((s) => s.key) : [],
    tabs: model.trees
      .filter((tree) => keys.has(tree.key))
      .map(({ key, label }) => ({
        key,
        label,
        endonym: model.endonymOf(key),
        dir: model.dirFor(key),
        isGreen: sort === "language" && withNames.has(key),
      })),
  };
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
      data-move={result.id}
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
  const [openSections, setOpenSections] = useState<ReadonlySet<string>>(() => {
    const hiddenIn =
      focusLanguage && firstRowOf(model, focusLanguage)?.hiddenIn;
    return new Set(hiddenIn ? [hiddenIn] : []);
  });

  // One set of tabs at a time: the old one leaves before the new one comes in,
  // and if the sort changes back meanwhile, the same one turns around.
  const wanted = useMemo(() => tabSetOf(model), [model]);
  const [shown, setShown] = useState({ set: wanted, opensSpace: false });
  const leaving = shown.set !== null && shown.set.place !== wanted?.place;
  if (!leaving && shown.set !== wanted) {
    setShown({
      set: wanted,
      opensSpace: shown.set ? shown.opensSpace : true,
    });
  }
  const tabs = leaving ? shown.set : wanted;
  // Whether what was above the leaving tabs is still there.
  const keepsSpace =
    !!tabs &&
    tabs.after.every((key, index) => model.sections[index]?.key === key);
  const tabsAt = tabs && keepsSpace ? tabs.after.length : 0;
  const sameSpace =
    keepsSpace && !!wanted && wanted.after.length === tabs.after.length;

  const clearHighlight = useRef<(() => void) | null>(null);
  // A changed sort or filter ends the highlight, and so does leaving.
  useLayoutEffect(() => () => clearHighlight.current?.(), [model]);

  function goTo(result: NameResult) {
    // The row must be in its place, or the page scrolls past it.
    finishMovement();
    const row = document.getElementById(rowIdOf(id, result));
    if (!row) return;
    clearHighlight.current?.();
    clearHighlight.current = goToRow(row);
  }

  function jumpTo(languageKey: string) {
    const first = firstRowOf(
      model,
      languageKey,
      wanted?.place === "words"
        ? model.sections.filter((s) => s.key === "words")
        : model.sections
    );
    if (!first) return;
    const { hiddenIn, result } = first;
    // Rendered at once, so the row exists before we scroll to it.
    if (hiddenIn && !openSections.has(hiddenIn)) {
      flushSync(() =>
        setOpenSections((current) => new Set(current).add(hiddenIn))
      );
    }
    goTo(result);
  }

  // Sent here from a tree view. The row's section is open from the first render.
  const arrive = useEffectEvent(() => {
    const first = focusLanguage && firstRowOf(model, focusLanguage);
    if (first) goTo(first.result);
  });
  useEffect(() => arrive(), []);

  // Kept while only the tabs change: a set that comes or goes must not draw
  // every row again, which would also delay the wave.
  const lists = useMemo(
    () =>
      model.sections.map((section, index) => (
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
          className={`mx-auto w-full max-w-[1280px] min-w-0 px-[clamp(20px,3vw,40px)] min-[842px]:col-start-2 ${
            index > 0 ? "mt-[38px]" : ""
          }`}
          listClassName="border-t-2 border-ink"
        >
          {(result) => (
            <Row
              key={result.id}
              result={result}
              model={model}
              open={expandedIds.has(result.id)}
              onToggle={() => toggleExpanded(result.id)}
              rowId={rowIdOf(id, result)}
            />
          )}
        </ResultList>
      )),
    [model, openSections, expandedIds, toggleExpanded, id]
  );
  const content = [...lists];
  // Right before the results they belong to in the page's order, so the
  // keyboard reaches the tabs without passing every row.
  if (tabs) {
    content.splice(
      tabsAt,
      0,
      <LanguageTabs
        key={`tabs-${tabs.place}`}
        tabs={tabs.tabs}
        onPick={jumpTo}
        besideWords={tabs.place === "words"}
        before={tabsAt}
        leaving={leaving}
        keepsSpace={keepsSpace}
        opensSpace={shown.opensSpace}
        closesSpace={!sameSpace}
        onGone={() => setShown({ set: wanted, opensSpace: !sameSpace })}
      />
    );
  }

  // From 842 px: the left margin, the list, and a column for the tabs that is
  // kept without them, so the list never changes width. Each section is a row;
  // the tabs start at theirs and run on into the last row, which takes what is
  // left of them. Clipped, because tabs slide in from outside the window.
  return (
    <div
      className="relative flex flex-col overflow-x-clip min-[842px]:grid min-[842px]:grid-cols-[max(0px,calc((100%-1280px)/2))_minmax(0,1fr)_142px] min-[842px]:grid-rows-[repeat(var(--sections),auto)_1fr]"
      style={{ "--sections": model.sections.length } as React.CSSProperties}
    >
      {content}
    </div>
  );
}
