"use client";

import {
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { CardsView } from "@/components/results/CardsView";
import { CollapsedView } from "@/components/results/CollapsedView";
import { finishMovement } from "@/components/results/motion/movement";
import { useShown } from "@/components/results/motion/useShown";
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
  LONG_SEARCH_SECONDS,
  SearchProblem,
  SearchProgress,
  searchingText,
} from "./SearchStates";
import { SelectorRow, type SearchControls } from "./SelectorRow";

const COLUMN = "mx-auto w-full max-w-[1280px] px-[clamp(20px,3vw,40px)]";

// Memoised, so that choosing another view or a tick of the clock doesn't draw
// the results again.
const VIEWS: Record<
  ViewMode,
  React.MemoExoticComponent<(props: ResultsViewProps) => React.ReactNode>
> = {
  cards: memo(CardsView),
  collapsed: memo(CollapsedView),
  compact: memo(TreeCompactView),
  map: memo(TreeMapView),
  wheel: memo(TreeWheelView),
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

/** Another search for the same meaning shows its progress only after this. */
const PROGRESS_DELAY_MS = 300;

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
  // The selectors show, and a search uses, what is chosen. The notes and the
  // results below follow a moment later, with a transition.
  const { chosen: choice, shown, follower } = useShown({
    view: "cards",
    focusLanguage: null,
    controls: {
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
    },
  });
  const { view, controls } = choice;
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
  // Changes with the meaning only. The view keeps its open items and lists
  // when the same meaning is searched again.
  const [meaningNumber, setMeaningNumber] = useState(0);
  // Changes when results arrive, and not when filters change what shows.
  const [arrivalNumber, setArrivalNumber] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  // While results are loading, the old ones are about the same meaning: a new
  // meaning clears them at once.
  const keepsResults = isLoading && results.length > 0;
  const [progressDue, setProgressDue] = useState(false);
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

  // Ticks the progress panel's elapsed time while a search is in flight.
  useEffect(() => {
    if (!isLoading) return;
    const startedAt = Date.now();
    elapsedMsRef.current = 0;
    const timer = setInterval(() => {
      const wasLong = elapsedMsRef.current >= LONG_SEARCH_SECONDS * 1000;
      const elapsed = Date.now() - startedAt;
      elapsedMsRef.current = elapsed;
      const tick = () => setElapsedSeconds(Math.floor(elapsed / 1000));
      // The panel grows by a line, and pushes the results under it down.
      if (keepsResults && !wasLong && elapsed >= LONG_SEARCH_SECONDS * 1000) {
        follower.moveWith(tick);
      } else tick();
    }, 1000);
    return () => clearInterval(timer);
  }, [isLoading, searchNumber, keepsResults, follower]);

  useEffect(() => {
    if (!keepsResults || progressDue) return;
    const timer = setTimeout(
      () => follower.moveWith(() => setProgressDue(true)),
      PROGRESS_DELAY_MS
    );
    return () => clearTimeout(timer);
  }, [keepsResults, progressDue, searchNumber, follower]);

  useEffect(() => {
    fetchSearchLimits()
      .then((answer) => {
        setLimits(answer);
        follower.set(({ controls: c }) => ({
          controls: {
            ...c,
            breadth: Math.min(c.breadth, answer.maxWidth),
            depth: Math.min(c.depth, answer.maxDepth),
          },
        }));
      })
      .catch(() => {
        // Backend down at mount: keep the defaults; the backend still
        // enforces its own limits on every search.
      });
  }, [follower]);

  useEffect(() => {
    fetchLanguages()
      .then((answer) => {
        setLanguages(answer);
        follower.set(({ controls: c }) => ({
          controls: { ...c, enabledCodes: answer.map((l) => l.code) },
        }));
      })
      .catch(() => {
        // Backend down at mount: leave empty; runSearch falls back to the
        // legacy en-only path (languageCodes: null) so search still works.
      })
      .finally(() => setLanguagesSettled(true));
  }, [follower]);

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
    // The same meaning again while its results show, or still show: they stay
    // until the new ones arrive.
    const again =
      results.length > 0 &&
      languagesSettled &&
      sent?.option.senseId === option.senseId;
    elapsedMsRef.current = 0;
    const begin = () => {
      setProblem(null);
      setIsLoading(true);
      setElapsedSeconds(0);
      setSearchNumber((n) => n + 1);
    };
    if (again) {
      follower.moveWith(() => {
        begin();
        if (!isLoading) setProgressDue(false);
        // Takes "Press Find names…" away as part of the movement.
        setSent({
          queryText,
          option,
          settings: { breadth, depth, enabledCodes, includeOtherOrigins },
        });
      });
    } else {
      // Or results that wait for a fade would show under the new heading.
      follower.forget();
      begin();
      setResults([]);
      setExpandedIds(new Set());
      setMeaningNumber((n) => n + 1);
      follower.set(() => ({ focusLanguage: null }));
      setSent({ queryText, option, settings: null });
    }
    if (languagesSettled) void runSearch(queryText, option, again);
    else waitingRef.current = { queryText, option };
  }

  /** `again`: the last results of the same meaning are showing. */
  async function runSearch(
    queryText: string,
    option: SenseOption,
    again = false
  ) {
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

      const arrive = () => {
        // A newer search may have started while the old results faded.
        if (requestId !== requestIdRef.current) return;
        setResults(response.results);
        setArrivalNumber((n) => n + 1);
        setIsLoading(false);
      };
      if (again) {
        await (response.results.length > 0
          ? follower.arrive(arrive)
          : follower.replace(arrive));
      } else if (response.results.length > 0) follower.reveal(arrive);
      else arrive();
    } catch (error) {
      // A superseded request is not a failure -- don't surface it.
      if (controller.signal.aborted) return;
      if (requestId !== requestIdRef.current) return;

      console.error(error);
      const fail = () => {
        if (requestId !== requestIdRef.current) return;
        setResults([]);
        setIsLoading(false);
        // B5: a limit (422), busy (503) or timeout (504) response carries a
        // message meant for the user; everything else gets plain wording
        // (trace-E3). No status codes, JSON or stack traces reach the page.
        setProblem(searchErrorView(error, elapsedMsRef.current));
      };
      if (again) await follower.replace(fail);
      else fail();
    } finally {
      if (requestId === requestIdRef.current) setIsLoading(false);
    }
  }

  const model = useMemo(
    () =>
      buildModel({
        ...shown.controls,
        searchedWord: sent?.option.word ?? "",
        results,
        languages,
        generatedNamesEnabled: GENERATED_NAMES_ENABLED,
      }),
    [shown.controls, sent?.option.word, results, languages]
  );

  // Breadth, Depth and added languages only take effect in a new search. So
  // do other origins: the backend leaves those names out when it is off.
  const last = sent?.settings;
  const now = shown.controls;
  const settingsChanged =
    !!last &&
    (now.breadth !== last.breadth ||
      (now.breadth > 0 && now.depth !== last.depth) ||
      now.enabledCodes.some((code) => !last.enabledCodes.includes(code)) ||
      (now.includeOtherOrigins && !last.includeOtherOrigins));
  const nothingEnabled = languages.length > 0 && now.enabledCodes.length === 0;

  const notes = [
    nothingEnabled && NO_LANGUAGES_NOTE,
    settingsChanged &&
      !nothingEnabled &&
      "Press Find names to apply your new settings.",
    // Only when such a search is still to come: once it runs, the progress
    // panel says it. `sent`, as `last` is empty while a search waits.
    now.breadth * now.depth >= limits.largeThreshold &&
      !nothingEnabled &&
      (!sent || settingsChanged) &&
      LARGE_SEARCH_NOTE,
  ].filter((note) => note !== false);

  const toggleExpanded = useCallback((id: string) => {
    finishMovement();
    setExpandedIds((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);
  const showLanguageList = useCallback(
    (key: string) =>
      follower.choose(() => ({ view: "collapsed", focusLanguage: key })),
    [follower]
  );

  const View = VIEWS[shown.view];
  const showsResults = !problem && !!sent && model.results.length > 0;
  const showsProgress = isLoading && (!keepsResults || progressDue);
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
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5">
                <h1 className="min-w-0 text-[clamp(44px,4.8vw,64px)] leading-none font-bold tracking-[-0.015em] [overflow-wrap:anywhere]">
                  {option.word}
                </h1>
                <p className="text-xl leading-[1.4] text-mute italic">
                  {option.partOfSpeech}
                </p>
              </div>
              <p className="text-xl leading-[1.4]">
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
            onChange={(change) =>
              follower.choose(({ controls: c }) => ({
                controls: { ...c, ...change },
              }))
            }
            languages={orderedLanguages}
            maxBreadth={limits.maxWidth}
            maxDepth={limits.maxDepth}
            view={view}
            onViewChange={(next) =>
              follower.choose(() => ({ view: next, focusLanguage: null }))
            }
          />
          <div role="status" className="font-sans text-base text-mute">
            {notes.map((note) => (
              <p key={note} data-move={`note-${note}`} className="mt-2.5">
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
        <div
          ref={follower.setArea}
          data-move-area=""
          // Takes the focus when the focused result and all others are gone.
          tabIndex={-1}
          onClickCapture={follower.ignoreClick}
          className="relative pt-[26px] pb-10 outline-none"
        >
          {showsProgress && (
            <div className={`${COLUMN} ${showsResults ? "mb-[26px]" : ""}`}>
              <SearchProgress
                elapsedSeconds={elapsedSeconds}
                languageCount={searchedLanguages}
                large={
                  (last ? last.breadth * last.depth : breadth * depth) >=
                  limits.largeThreshold
                }
                keepsResults={showsResults}
              />
            </div>
          )}
          {showsResults ? (
            <>
              <div
                data-results=""
                className={shown.view === "collapsed" ? "" : COLUMN}
              >
                <View
                  key={meaningNumber}
                  model={model}
                  arrivalNumber={arrivalNumber}
                  expandedIds={expandedIds}
                  toggleExpanded={toggleExpanded}
                  focusLanguage={shown.focusLanguage}
                  showLanguageList={showLanguageList}
                />
              </div>
              <div className={COLUMN}>
                <ResultsDisclaimer />
              </div>
            </>
          ) : (
            !showsProgress && (
              <div className={COLUMN}>
                {problem ? (
                  <SearchProblem {...problem} />
                ) : (
                  <EmptyResults searched={!!sent} />
                )}
              </div>
            )
          )}
        </div>
      </main>
    </>
  );
}
