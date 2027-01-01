"use client";

import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { CardsView } from "@/components/results/CardsView";
import { CollapsedView } from "@/components/results/CollapsedView";
import { TreeCompactView } from "@/components/results/TreeCompactView";
import { TreeMapView } from "@/components/results/TreeMapView";
import { TreeWheelView } from "@/components/results/TreeWheelView";
import { BackgroundLeaves } from "@/components/site/BackgroundLeaves";
import { TopBar } from "@/components/site/TopBar";
import { sortLanguages } from "@/features/generator/language-display";
import { takePendingSearch } from "@/features/generator/pending-search";
import { MAX_LENGTH, MIN_LENGTH } from "@/features/generator/result-rules";
import {
  searchErrorView,
  type ErrorTone,
} from "@/features/generator/search-errors";
import type { NameResult } from "@/features/generator/types";
import {
  buildModel,
  type ResultsViewProps,
  type ViewMode,
} from "@/features/generator/view-model";
import {
  exploreSelectedSenses,
  fetchLanguages,
  fetchSearchLimits,
  type LanguageInfo,
  type SearchLimits,
  type SenseOption,
} from "@/lib/api/explore";
import { GENERATED_NAMES_ENABLED } from "@/lib/features";
import { NO_LANGUAGES_NOTE } from "./LanguagesPanel";
import { ResultsDisclaimer } from "./ResultsDisclaimer";
import { SearchBox, type SearchBoxHandle } from "./SearchBox";
import {
  EmptyResults,
  LARGE_SEARCH_NOTE,
  SearchProblem,
  SearchProgress,
  searchingText,
} from "./SearchStates";
import { SelectorRow, type SearchControls } from "./SelectorRow";

const COLUMN = "mx-auto w-full max-w-[1280px] px-[clamp(20px,3vw,40px)]";

const VIEWS: Record<
  ViewMode,
  (props: ResultsViewProps) => React.ReactNode
> = {
  cards: CardsView,
  collapsed: CollapsedView,
  compact: TreeCompactView,
  map: TreeMapView,
  wheel: TreeWheelView,
};

// Today's production values; used only until GET /search-limits answers.
const DEFAULT_SEARCH_LIMITS: Pick<
  SearchLimits,
  "maxWidth" | "maxDepth" | "largeThreshold"
> = {
  maxWidth: 3,
  maxDepth: 3,
  largeThreshold: 4,
};

/** What a search was sent with. */
interface SentSearch {
  /** The text in the box at the time. */
  queryText: string;
  option: SenseOption;
  /** null until it really goes out (it waits for the language list). */
  settings: Pick<
    SearchControls,
    "breadth" | "depth" | "enabledCodes" | "includeOtherOrigins"
  > | null;
}

export function ResultsPage() {
  const [inputValue, setInputValue] = useState("");
  const [chosen, setChosen] = useState<SenseOption | null>(null);
  const [view, setView] = useState<ViewMode>("cards");
  const [focusLanguage, setFocusLanguage] = useState<string | null>(null);
  const [controls, setControls] = useState<SearchControls>({
    category: "all",
    enabledCodes: [],
    // Stage 21. Defaults ON: §23.3 measured origin='other' on 12.5% of
    // resolved rows, so defaulting it off would hide roughly an eighth of
    // green cards on first load, which reads as missing recall rather than
    // as a filter.
    includeOtherOrigins: true,
    breadth: 0,
    depth: 0,
    sort: "cardtype",
    flavor: "default",
  });
  const { breadth, depth, enabledCodes, includeOtherOrigins } = controls;

  const [languages, setLanguages] = useState<LanguageInfo[]>([]);
  // True once /languages has answered or failed. A search sent earlier would
  // silently fall back to English only.
  const [languagesSettled, setLanguagesSettled] = useState(false);
  // B5: the maxima and the large-search threshold come from the backend
  // (GET /search-limits); these defaults apply only until it answers.
  const [limits, setLimits] = useState(DEFAULT_SEARCH_LIMITS);

  const [results, setResults] = useState<NameResult[]>([]);
  const [sent, setSent] = useState<SentSearch | null>(null);
  const [searchNumber, setSearchNumber] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  // "busy" (a 503 with a message: queue full / large search running) is
  // shown as a calm notice, not as an error.
  const [problem, setProblem] = useState<{
    text: string;
    tone: ErrorTone;
  } | null>(null);
  // Which results have their details open. Shared by Cards and Collapsed, so
  // an item stays open across a switch between the two.
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(
    new Set()
  );

  // Elapsed time of the search in flight, for the progress panel and to tell
  // a long search's dropped connection from an ordinary network failure.
  // The clock is read only in the ticking effect below; the error path reads
  // the latest tick from elapsedMsRef (at most ~1 s stale).
  const elapsedMsRef = useRef(0);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  const searchBoxRef = useRef<SearchBoxHandle>(null);
  // B1 defect 3: two searches in flight race, and the slower one wins if it
  // lands second. requestIdRef makes staleness detectable; inFlightRef makes
  // the superseded request actually stop costing backend time.
  const requestIdRef = useRef(0);
  const inFlightRef = useRef<AbortController | null>(null);
  // A search that waits for the language list.
  const waitingRef = useRef<{ queryText: string; option: SenseOption } | null>(
    null
  );

  const orderedLanguages = useMemo(() => sortLanguages(languages), [languages]);

  // enabledCodes === [] sends languageCodes: [] and gets zero trees back.
  const noLanguagesSelected = languages.length > 0 && enabledCodes.length === 0;
  const isLarge = breadth * depth >= limits.largeThreshold;

  // Ticks the progress panel's elapsed time while a search is in flight.
  useEffect(() => {
    if (!isLoading) return;
    const startedAt = Date.now();
    elapsedMsRef.current = 0;
    const timer = setInterval(() => {
      const elapsed = Date.now() - startedAt;
      elapsedMsRef.current = elapsed;
      setElapsedSeconds(Math.floor(elapsed / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [isLoading, searchNumber]);

  useEffect(() => {
    fetchSearchLimits()
      .then((answer) => {
        setLimits(answer);
        setControls((c) => ({
          ...c,
          breadth: Math.min(c.breadth, answer.maxWidth),
          depth: Math.min(c.depth, answer.maxDepth),
        }));
      })
      .catch(() => {
        // Backend down at mount: keep the defaults; the backend still
        // enforces its own limits on every search.
      });
  }, []);

  useEffect(() => {
    fetchLanguages()
      .then((answer) => {
        setLanguages(answer);
        setControls((c) => ({ ...c, enabledCodes: answer.map((l) => l.code) }));
      })
      .catch(() => {
        // Backend down at mount: leave empty; runSearch falls back to the
        // legacy en-only path (languageCodes: null) so search still works.
      })
      .finally(() => setLanguagesSettled(true));
  }, []);

  // A meaning picked on the landing page. takePendingSearch() forgets it, so
  // StrictMode's second run of this effect finds nothing.
  const startPending = useEffectEvent(() => {
    const pending = takePendingSearch();
    if (!pending) return;
    setInputValue(pending.word);
    setChosen(pending.option);
    startSearch(pending.word, pending.option);
  });
  useEffect(() => {
    // Deliberate: the pick lives outside React and can only be taken once, and
    // the page should show that search as running from its first paint.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    startPending();
  }, []);

  const startWaiting = useEffectEvent(() => {
    const waiting = waitingRef.current;
    if (!waiting) return;
    waitingRef.current = null;
    void runSearch(waiting.queryText, waiting.option);
  });
  useEffect(() => {
    if (languagesSettled) startWaiting();
  }, [languagesSettled]);

  // Leaving the page stops the search in flight.
  useEffect(() => () => inFlightRef.current?.abort(), []);

  /** Shows the search as running, and sends it once the languages are known. */
  function startSearch(queryText: string, option: SenseOption) {
    if (noLanguagesSelected) return;
    setProblem(null);
    setIsLoading(true);
    setElapsedSeconds(0);
    elapsedMsRef.current = 0;
    setExpandedIds(new Set());
    setFocusLanguage(null);
    setSearchNumber((n) => n + 1);
    setSent({ queryText, option, settings: null });
    if (languagesSettled) void runSearch(queryText, option);
    else waitingRef.current = { queryText, option };
  }

  async function runSearch(queryText: string, option: SenseOption) {
    const requestId = ++requestIdRef.current;
    inFlightRef.current?.abort();
    const controller = new AbortController();
    inFlightRef.current = controller;

    // B1 defect 1: the heading and the request both use what was chosen at
    // dispatch, never the live input.
    setSent({
      queryText,
      option,
      settings: { breadth, depth, enabledCodes, includeOtherOrigins },
    });

    try {
      const response = await exploreSelectedSenses(
        {
          selectedSenseIds: [option.senseId],
          queryText,
          breadth,
          depth,
          language: null,
          // All-on by default (roadmap 7b v1). Empty languages means
          // the /languages fetch failed -- degrade to the legacy en-only path
          // rather than sending [] and getting zero trees.
          languageCodes: languages.length > 0 ? enabledCodes : null,
          includeOtherOrigins,
          minLength: MIN_LENGTH,
          maxLength: MAX_LENGTH,
        },
        controller.signal
      );

      if (requestId !== requestIdRef.current) return;

      setResults(response.results);
    } catch (error) {
      // A superseded request is not a failure -- don't surface it.
      if (controller.signal.aborted) return;
      if (requestId !== requestIdRef.current) return;

      console.error(error);
      setResults([]);
      // B5: a limit (422), busy (503) or timeout (504) response carries a
      // message meant for the user; everything else gets plain wording
      // (trace-E3). No status codes, JSON or stack traces reach the page.
      setProblem(searchErrorView(error, elapsedMsRef.current));
    } finally {
      if (requestId === requestIdRef.current) setIsLoading(false);
    }
  }

  const model = useMemo(
    () =>
      buildModel({
        ...controls,
        searchedWord: sent?.option.word ?? "",
        results,
        languages,
        generatedNamesEnabled: GENERATED_NAMES_ENABLED,
      }),
    [controls, sent?.option.word, results, languages]
  );

  // Breadth, Depth and added languages only take effect in a new search. So
  // do other origins: the backend leaves those names out when it is off.
  const last = sent?.settings;
  const settingsChanged =
    !!last &&
    (breadth !== last.breadth ||
      (breadth > 0 && depth !== last.depth) ||
      enabledCodes.some((code) => !last.enabledCodes.includes(code)) ||
      (includeOtherOrigins && !last.includeOtherOrigins));

  const notes = [
    noLanguagesSelected && NO_LANGUAGES_NOTE,
    settingsChanged &&
      !noLanguagesSelected &&
      "Press Find names to apply your new settings.",
    isLarge && LARGE_SEARCH_NOTE,
  ].filter((note) => note !== false);

  const View = VIEWS[view];
  const showsResults =
    !isLoading && !problem && !!sent && model.results.length > 0;
  const option = sent?.option;
  const searchedLanguages = !languagesSettled
    ? null
    : languages.length > 0
      ? (last?.enabledCodes.length ?? enabledCodes.length)
      : 1;

  // Said by screen readers, which otherwise hear nothing when results arrive.
  // A problem is not repeated here: SearchProblem is a live region of its own.
  const announcement = isLoading
    ? searchingText(searchedLanguages)
    : problem || !sent
      ? ""
      : model.results.length === 0
        ? "No results found"
        : `${model.nameCount} ${model.nameCount === 1 ? "name" : "names"}, ${model.wordCount} ${model.wordCount === 1 ? "word" : "words"}`;

  return (
    <>
      <BackgroundLeaves variant={view === "collapsed" ? "collapsed" : "cards"} />
      <TopBar>
        <SearchBox
          ref={searchBoxRef}
          variant="bar"
          value={inputValue}
          onValueChange={(value) => {
            setInputValue(value);
            // B1 defect 2: a sense id belongs to the word it was chosen
            // for. Typing invalidates it. Without this, Find names re-runs
            // the OLD sense and the results genuinely are for word A
            // while the box says word B.
            setChosen(null);
          }}
          chosen={chosen}
          onPick={(picked) => {
            setChosen(picked);
            startSearch(inputValue, picked);
          }}
          onSubmitPicked={() => {
            if (chosen) startSearch(inputValue, chosen);
          }}
          busy={isLoading}
        />
      </TopBar>

      <main className="relative">
        {/* Above the results, so the languages panel opens over them. */}
        <div className={`relative z-20 pt-7 ${COLUMN}`}>
          {option ? (
            <div className="flex flex-wrap items-baseline gap-x-6 gap-y-0.5">
              <h1 className="text-[clamp(44px,4.8vw,64px)] leading-none font-bold tracking-[-0.015em] [overflow-wrap:anywhere]">
                {option.word}
              </h1>
              <p className="text-xl leading-[1.4]">
                <em className="text-mute">{option.partOfSpeech}</em>{" "}
                {option.displayDefinition || option.definition}{" "}
                <button
                  type="button"
                  className="cursor-pointer whitespace-nowrap underline hover:text-name-ink"
                  onClick={() => {
                    setInputValue(sent.queryText);
                    setChosen(option);
                    searchBoxRef.current?.openList(sent.queryText);
                  }}
                >
                  See other meanings
                </button>
              </p>
            </div>
          ) : (
            <h1 className="text-[clamp(34px,4.1vw,56px)] leading-[1.1] font-medium tracking-[-0.012em]">
              Explore names by meaning
            </h1>
          )}

          <SelectorRow
            controls={controls}
            onChange={(change) => setControls((c) => ({ ...c, ...change }))}
            languages={orderedLanguages}
            maxBreadth={limits.maxWidth}
            maxDepth={limits.maxDepth}
            view={view}
            onViewChange={(next) => {
              setFocusLanguage(null);
              setView(next);
            }}
          />
          <div role="status" className="font-sans text-base text-mute">
            {notes.map((note) => (
              <p key={note} className="mt-2.5">
                {note}
              </p>
            ))}
          </div>
        </div>

        <p role="status" className="sr-only">
          {announcement}
        </p>

        {/* Collapsed gets the full width, because its language tabs touch the
            window's edge; it pads itself. The others stay in the column. */}
        <div className="relative pt-[26px] pb-10">
          {showsResults ? (
            <>
              <div className={view === "collapsed" ? "" : COLUMN}>
                <View
                  key={searchNumber}
                  model={model}
                  expandedIds={expandedIds}
                  toggleExpanded={(id) =>
                    setExpandedIds((current) => {
                      const next = new Set(current);
                      if (!next.delete(id)) next.add(id);
                      return next;
                    })
                  }
                  focusLanguage={focusLanguage}
                  showLanguageList={(key) => {
                    setFocusLanguage(key);
                    setView("collapsed");
                  }}
                />
              </div>
              <div className={COLUMN}>
                <ResultsDisclaimer />
              </div>
            </>
          ) : (
            <div className={COLUMN}>
              {isLoading ? (
                <SearchProgress
                  elapsedSeconds={elapsedSeconds}
                  languageCount={searchedLanguages}
                  large={
                    (last ? last.breadth * last.depth : breadth * depth) >=
                    limits.largeThreshold
                  }
                />
              ) : problem ? (
                <SearchProblem {...problem} />
              ) : (
                <EmptyResults searched={!!sent} />
              )}
            </div>
          )}
        </div>
      </main>
    </>
  );
}
