import type { ErrorTone } from "@/features/generator/search-errors";

// What the results area shows when there are no results to show.

// B-6.3's note, verbatim: shown under the selectors and while a large search
// runs.
export const LARGE_SEARCH_NOTE =
  "Large searches can take a few minutes. Keep this page open until it finishes.";

const box = "rounded-lg border border-line bg-panel px-5 py-5 sm:px-7 sm:py-6";

function formatElapsed(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/** From here on, the progress panel has a line more. */
export const LONG_SEARCH_SECONDS = 8;

/** `languageCount` is null until the language list has loaded. */
export function searchingText(languageCount: number | null): string {
  return languageCount === null
    ? "Searching…"
    : `Searching ${languageCount} language${languageCount === 1 ? "" : "s"}…`;
}

/**
 * In place of the results while a search is in flight, or above the last ones
 * if they are about the same meaning. Not a live region: with
 * the clock in one, a screen reader would read it out every second.
 * ResultsPage announces the search instead.
 */
export function SearchProgress({
  elapsedSeconds,
  languageCount,
  large,
  keepsResults,
}: {
  elapsedSeconds: number;
  languageCount: number | null;
  large: boolean;
  keepsResults: boolean;
}) {
  return (
    <div data-move="progress" className={box}>
      <div className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className="h-3 w-3 shrink-0 animate-pulse rounded-full bg-limb motion-reduce:animate-none"
        />
        <h2 className="text-2xl font-medium">{searchingText(languageCount)}</h2>
        <span className="ml-auto font-sans text-lg text-mute tabular-nums">
          {formatElapsed(elapsedSeconds)}
        </span>
      </div>
      {keepsResults && (
        <p className="mt-2 text-lg text-mute">
          Showing your earlier results until then.
        </p>
      )}
      {elapsedSeconds >= LONG_SEARCH_SECONDS && (
        <p className="mt-2 text-lg text-mute">
          Still working. Searches across many languages can take a while.
        </p>
      )}
      {large && <p className="mt-2 text-lg text-mute">{LARGE_SEARCH_NOTE}</p>}
    </div>
  );
}

/** "busy" is a calm notice; anything else is an error. */
export function SearchProblem({
  text,
  tone,
}: {
  text: string;
  tone: ErrorTone;
}) {
  return tone === "busy" ? (
    <p data-move="problem" role="status" className={`${box} text-xl`}>
      {text}
    </p>
  ) : (
    <p
      data-move="problem"
      role="alert"
      className={`${box} border-l-4 border-l-gold text-xl font-semibold`}
    >
      {text}
    </p>
  );
}

export function EmptyResults({ searched }: { searched: boolean }) {
  return (
    <div data-move="empty" className={box}>
      <h2 className="text-2xl font-medium">
        {searched ? "No results found" : "Nothing searched yet"}
      </h2>
      <p className="mt-1.5 text-lg text-mute">
        {searched
          ? "Try raising Breadth or Depth, or enabling more languages."
          : "Enter a meaning above and choose a sense from the dropdown."}
      </p>
    </div>
  );
}
