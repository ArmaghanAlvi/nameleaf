"use client";

import {
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import { lookupSenses, type SenseOption } from "@/lib/api/explore";
import { rtlCodesOf } from "@/features/generator/result-rules";

const LOOKUP_DELAY_MS = 350;
const RTL_CODES = rtlCodesOf([]);

export interface SearchBoxHandle {
  /** Opens the meaning list for `word`, looking it up if needed. */
  openList(word: string): void;
}

interface SearchBoxProps {
  variant: "bar" | "landing";
  value: string;
  onValueChange(value: string): void;
  /** A meaning was chosen. */
  onPick(option: SenseOption): void;
  /** Button pressed with a meaning already chosen. */
  onSubmitPicked?(): void;
  /**
   * The meaning in force for `value`. The parent keeps it: set it on a pick,
   * clear it in onValueChange. Without it the button always opens the list.
   */
  chosen?: SenseOption | null;
  busy?: boolean;
  /** Landing: the grey example word. */
  overlay?: ReactNode;
  onFocusChange?(focused: boolean): void;
  ref?: Ref<SearchBoxHandle>;
}

type Lookup =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "done"; word: string; options: SenseOption[] }
  | { status: "failed" };

/**
 * The one search box: a combobox whose list holds the meanings of the typed
 * word. A search always needs a meaning, so pressing the button without one
 * opens the list instead.
 */
export function SearchBox({
  variant,
  value,
  onValueChange,
  onPick,
  onSubmitPicked,
  chosen = null,
  busy = false,
  overlay,
  onFocusChange,
  ref,
}: SearchBoxProps) {
  const [lookup, setLookup] = useState<Lookup>({ status: "idle" });
  const [open, setOpen] = useState(false);
  // The button was pressed without a meaning: say what to do.
  const [prompted, setPrompted] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const id = useId();
  const listId = `${id}-list`;
  const optionId = (index: number) => `${id}-option-${index}`;
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  // A lookup that answers after a newer one started is ignored.
  const lookupIdRef = useRef(0);

  useEffect(
    () => () => {
      clearTimeout(timerRef.current);
      lookupIdRef.current += 1;
    },
    []
  );

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (!containerRef.current?.contains(event.target as Node)) close();
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => {
    if (activeIndex < 0) return;
    listRef.current?.children[activeIndex]?.scrollIntoView({
      block: "nearest",
    });
  }, [activeIndex]);

  function close() {
    setOpen(false);
    setPrompted(false);
    setActiveIndex(-1);
  }

  async function runLookup(text: string) {
    clearTimeout(timerRef.current);
    const word = text.trim();
    const lookupId = ++lookupIdRef.current;
    setLookup({ status: "loading" });
    try {
      const { options } = await lookupSenses(word, "en");
      if (lookupId !== lookupIdRef.current) return;
      setLookup({ status: "done", word, options });
    } catch {
      if (lookupId !== lookupIdRef.current) return;
      setLookup({ status: "failed" });
    }
  }

  function openList(text: string, prompt: boolean) {
    const word = text.trim();
    setPrompted(prompt);
    setActiveIndex(-1);
    setOpen(true);
    const current =
      (lookup.status === "done" && lookup.word === word) ||
      (lookup.status === "loading" && word === value.trim());
    if (word && !current) void runLookup(word);
  }

  useImperativeHandle(ref, () => ({
    openList(word: string) {
      inputRef.current?.focus();
      openList(word, false);
    },
  }));

  function handleChange(text: string) {
    onValueChange(text);
    clearTimeout(timerRef.current);
    // Whatever is on its way belongs to the old text.
    lookupIdRef.current += 1;
    setPrompted(false);
    setActiveIndex(-1);

    if (text.trim().length === 0) {
      setLookup({ status: "idle" });
      setOpen(false);
      return;
    }
    // The old rows go at once, as they can't be chosen for the new text. The
    // new ones show when they arrive, unless the list was closed meanwhile.
    setOpen(true);
    setLookup({ status: "loading" });
    timerRef.current = setTimeout(() => void runLookup(text), LOOKUP_DELAY_MS);
  }

  function pick(option: SenseOption) {
    close();
    onPick(option);
  }

  function handleSubmit() {
    if (chosen && value.trim()) {
      close();
      onSubmitPicked?.();
      return;
    }
    inputRef.current?.focus();
    openList(value, true);
  }

  const options = lookup.status === "done" ? lookup.options : [];
  const listShown = open && options.length > 0;

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      if (open) event.preventDefault();
      close();
      return;
    }
    if (event.key === "Enter" && listShown && activeIndex >= 0) {
      event.preventDefault();
      pick(options[activeIndex]);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (!value.trim()) return;
    event.preventDefault();
    if (!listShown) {
      openList(value, false);
      if (lookup.status === "done" && options.length > 0) {
        setActiveIndex(event.key === "ArrowDown" ? 0 : options.length - 1);
      }
      return;
    }
    const step = event.key === "ArrowDown" ? 1 : -1;
    setActiveIndex((index) =>
      index < 0 && step < 0
        ? options.length - 1
        : (index + step + options.length) % options.length
    );
  }

  let message: string | null = null;
  if (lookup.status === "failed") {
    message = "Couldn't load meanings right now. Try again in a moment.";
  } else if (prompted && lookup.status === "done" && options.length === 0) {
    message = `No meanings found for “${lookup.word}”. Try another word.`;
  } else if (prompted && lookup.status !== "loading") {
    message = "Choose a meaning from the list.";
  }
  const panelShown = open && (options.length > 0 || message !== null);

  const bar = variant === "bar";
  const inputText = bar
    ? "h-[46px] px-[18px] text-[22px]"
    : "h-[60px] px-[22px] text-[28px]";

  return (
    <div
      ref={containerRef}
      className={
        bar
          ? "relative max-w-[620px] min-w-0 flex-[1_1_min(360px,100%)]"
          : "relative w-full max-w-[660px]"
      }
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          // Leaving with the keyboard. A click elsewhere is handled above.
          if (event.relatedTarget) close();
        }
      }}
    >
      {/* The frame clips the button's corners, so it shows the focus outline
          for the input itself. */}
      <form
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          handleSubmit();
        }}
        className={`flex bg-panel has-[input:focus-visible]:outline-3 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-gold ${
          bar
            ? "overflow-hidden rounded-md border-2 border-limb2"
            : "rounded-[40px] border-[1.5px] border-limb p-[5px]"
        }`}
      >
        <label htmlFor={`${id}-input`} className="sr-only">
          Meaning to search for
        </label>
        <div className="relative min-w-0 flex-1">
          {overlay && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 flex items-center overflow-hidden pl-[22px] text-[28px] leading-none text-eg"
            >
              {overlay}
            </div>
          )}
          <input
            ref={inputRef}
            id={`${id}-input`}
            type="text"
            role="combobox"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-autocomplete="list"
            aria-haspopup="listbox"
            aria-expanded={listShown}
            aria-controls={listShown ? listId : undefined}
            aria-activedescendant={
              listShown && activeIndex >= 0 ? optionId(activeIndex) : undefined
            }
            value={value}
            placeholder={
              bar ? "Enter meanings, such as light, freedom, or sky" : undefined
            }
            onChange={(event) => handleChange(event.target.value)}
            onKeyDown={handleKeyDown}
            onFocus={() => {
              onFocusChange?.(true);
              if (options.length > 0) setOpen(true);
            }}
            onClick={() => {
              if (options.length > 0) setOpen(true);
            }}
            onBlur={() => onFocusChange?.(false)}
            className={`relative block w-full bg-transparent text-ink outline-none placeholder:text-mute placeholder-shown:text-ellipsis ${inputText}`}
          />
          {lookup.status === "loading" && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 bg-panel pl-2 font-sans text-[15px] text-mute"
            >
              Looking up…
            </span>
          )}
        </div>
        <button
          type="submit"
          disabled={busy && chosen !== null}
          className={`shrink-0 cursor-pointer bg-gold font-sans font-semibold text-gold-ink disabled:cursor-progress ${
            bar
              ? "px-[22px] text-[17px] focus-visible:-outline-offset-4 focus-visible:outline-gold-ink"
              : "rounded-[36px] px-[clamp(16px,2.2vw,30px)] text-[19px]"
          }`}
        >
          Find names
        </button>
      </form>

      <p role="status" className="sr-only">
        {open && lookup.status === "loading" && "Looking up…"}
        {open && message}
        {listShown &&
          !message &&
          `${options.length} ${options.length === 1 ? "meaning" : "meanings"}`}
      </p>

      {panelShown && (
        <div className="absolute inset-x-0 top-full z-40 mt-1.5 flex max-h-96 flex-col overflow-hidden rounded-md border border-line bg-panel text-left shadow-lg">
          {message && (
            <p
              aria-hidden="true"
              className="border-b border-line px-[18px] py-2.5 font-sans text-base text-ink last:border-b-0"
            >
              {message}
            </p>
          )}
          {options.length > 0 && (
            <ul
              ref={listRef}
              id={listId}
              role="listbox"
              aria-label="Meanings"
              className="min-h-0 overflow-y-auto overscroll-contain"
            >
              {options.map((option, index) => (
                <li
                  key={option.senseId}
                  id={optionId(index)}
                  role="option"
                  aria-selected={index === activeIndex}
                  // Keep the focus in the input.
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseMove={() => setActiveIndex(index)}
                  onClick={() => pick(option)}
                  className={`cursor-pointer border-b border-line px-[18px] py-2.5 last:border-b-0 ${
                    index === activeIndex ? "bg-soft" : ""
                  }`}
                >
                  <MeaningRow option={option} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function MeaningRow({ option }: { option: SenseOption }) {
  const rtl = option.languageCode && RTL_CODES.has(option.languageCode);
  const notes = [
    option.senseGroup,
    option.selectionCount > 0 &&
      `Chosen ${option.selectionCount} ${
        option.selectionCount === 1 ? "time" : "times"
      }`,
  ].filter(Boolean);
  return (
    <>
      <span className="block text-xl leading-snug">
        <span className="font-semibold" dir={rtl ? "rtl" : undefined}>
          {option.word}
        </span>
        {option.romanization && option.romanization !== option.word && (
          <span dir="ltr" className="ml-2 text-mute italic">
            {option.romanization}
          </span>
        )}{" "}
        <em className="text-mute">{option.partOfSpeech}</em>
        {option.duplicateCount > 1 && (
          <span className="ml-2 font-sans text-[15px] text-mute">
            ×{option.duplicateCount}
          </span>
        )}
      </span>
      <span className="block text-lg leading-snug">
        {option.displayDefinition ||
          option.definition ||
          "No definition text stored."}
      </span>
      {notes.length > 0 && (
        <span className="mt-0.5 block font-sans text-[15px] text-mute">
          {notes.join(" · ")}
        </span>
      )}
    </>
  );
}
