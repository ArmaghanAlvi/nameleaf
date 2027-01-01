"use client";

import { useEffect, useRef, useState } from "react";
import { InfoTip } from "@/components/ui/InfoTip";
import { languageLabel } from "@/features/generator/language-display";
import type { LanguageInfo } from "@/lib/api/explore";
import { controlBox, controlLabel } from "./controls";

export const NO_LANGUAGES_NOTE =
  "No languages selected — search is disabled.";

interface LanguagesPanelProps {
  /** In display order. */
  languages: LanguageInfo[];
  enabledCodes: string[];
  onEnabledCodesChange(codes: string[]): void;
  includeOtherOrigins: boolean;
  onIncludeOtherOriginsChange(include: boolean): void;
}

const PANEL_WIDTH = 330;
const PAGE_MARGIN = 20;

const smallButton =
  "min-h-10 cursor-pointer rounded-md border border-limb2 bg-panel px-3 font-sans text-[15px] font-semibold text-ink";
const row =
  "flex min-h-10 cursor-pointer items-center gap-2.5 text-base text-ink";

/** A button that looks like the other selectors and opens the checkboxes. */
export function LanguagesPanel({
  languages,
  enabledCodes,
  onEnabledCodesChange,
  includeOtherOrigins,
  onIncludeOtherOriginsChange,
}: LanguagesPanelProps) {
  const [open, setOpen] = useState(false);
  // Where the panel sits: under the control, moved left as far as it must to
  // stay on screen. Measured on opening, as the control wraps on phones.
  const [place, setPlace] = useState({ left: 0, width: PANEL_WIDTH });
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    function handleMouseDown(event: MouseEvent) {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    }
    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const all = languages.length === enabledCodes.length;
  const summary =
    languages.length === 0
      ? "All"
      : all
        ? `All ${languages.length}`
        : `${enabledCodes.length} of ${languages.length}`;

  function handleButtonClick() {
    if (!open && containerRef.current) {
      const viewport = document.documentElement.clientWidth;
      const width = Math.min(PANEL_WIDTH, viewport - 2 * PAGE_MARGIN);
      const start = containerRef.current.getBoundingClientRect().left;
      setPlace({
        left: Math.min(0, viewport - PAGE_MARGIN - width - start),
        width,
      });
    }
    setOpen(!open);
  }

  function toggle(code: string) {
    onEnabledCodesChange(
      enabledCodes.includes(code)
        ? enabledCodes.filter((c) => c !== code)
        : [...enabledCodes, code]
    );
  }

  return (
    <div
      ref={containerRef}
      className="relative"
      onBlur={(event) => {
        if (
          event.relatedTarget &&
          !event.currentTarget.contains(event.relatedTarget)
        ) {
          setOpen(false);
        }
      }}
    >
      <div className={controlLabel}>
        <span aria-hidden="true">Languages</span>
        <button
          ref={buttonRef}
          type="button"
          aria-label={`Languages: ${summary}`}
          aria-expanded={open}
          aria-controls={open ? "language-panel" : undefined}
          onClick={handleButtonClick}
          className={`${controlBox} flex cursor-pointer items-center justify-between gap-1 pr-[3px] pl-[9px] whitespace-nowrap`}
          style={{ width: all ? 68 : 86 }}
        >
          {summary}
          <svg
            aria-hidden="true"
            viewBox="0 0 10 10"
            width="10"
            height="10"
            className="shrink-0 fill-none stroke-ink"
            strokeWidth="1.8"
          >
            <path d="M1.5 3.2L5 6.8L8.5 3.2" />
          </svg>
        </button>
      </div>

      {open && (
        <div
          id="language-panel"
          role="group"
          aria-label="Languages"
          className="absolute top-full z-20 mt-1.5 rounded-md border border-line bg-panel p-3.5 font-sans shadow-lg"
          style={place}
        >
          <div className="flex gap-2">
            <button
              type="button"
              className={smallButton}
              onClick={() => onEnabledCodesChange(languages.map((l) => l.code))}
            >
              Select all
            </button>
            <button
              type="button"
              className={smallButton}
              onClick={() => onEnabledCodesChange([])}
            >
              Select none
            </button>
          </div>

          <div className="mt-2 max-h-72 overflow-y-auto overscroll-contain p-1">
            {languages.map((lang) => (
              <label key={lang.code} className={row}>
                <input
                  type="checkbox"
                  className="h-[18px] w-[18px] shrink-0 accent-btn"
                  checked={enabledCodes.includes(lang.code)}
                  onChange={() => toggle(lang.code)}
                />
                <span dir="auto">{languageLabel(lang)}</span>
              </label>
            ))}
            <div className="mt-1 flex items-center border-t border-line pt-1">
              <label className={row}>
                <input
                  type="checkbox"
                  className="h-[18px] w-[18px] shrink-0 accent-btn"
                  checked={includeOtherOrigins}
                  onChange={(event) =>
                    onIncludeOtherOriginsChange(event.target.checked)
                  }
                />
                Other origins
              </label>
              <InfoTip label="Other origins">
                Some names match your meaning but come from a language outside
                this list — French and Italian are the most common. They keep
                their real language on the card and are grouped under{" "}
                <strong>Other</strong>, along with the few names we could not
                place at all. Unticking this hides these names right away. If
                it was off when you searched, press Find names to bring them
                in.
              </InfoTip>
            </div>
          </div>

          <p className="mt-2 text-[15px] leading-snug text-mute">
            Unchecking hides results instantly; the next search skips those
            languages entirely.
          </p>
        </div>
      )}
    </div>
  );
}
