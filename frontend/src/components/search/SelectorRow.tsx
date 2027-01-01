"use client";

import { InfoTip } from "@/components/ui/InfoTip";
import type {
  CategoryFilter,
  SortOption,
} from "@/features/generator/result-rules";
import type { GenerationFlavor } from "@/features/generator/types";
import type { ViewMode } from "@/features/generator/view-model";
import type { LanguageInfo } from "@/lib/api/explore";
import { GENERATED_NAMES_ENABLED } from "@/lib/features";
import { controlBox, controlLabel } from "./controls";
import { LanguagesPanel } from "./LanguagesPanel";
import { ViewSwitch } from "./ViewSwitch";

// Widths are the box for the value it shows: the design's for its own values,
// wider only where a longer label would be cut off.
const showOptions: { value: CategoryFilter; label: string }[] = [
  { value: "all", label: "Names and words" },
  { value: "established", label: "Names" },
  { value: "translation", label: "Words" },
  { value: "generated", label: "Generated names" },
];

const sortOptions: { value: SortOption; label: string; width: number }[] = [
  { value: "cardtype", label: "Type", width: 66 },
  { value: "language", label: "Language", width: 94 },
  { value: "relevance", label: "Tree order", width: 98 },
  { value: "az", label: "A to Z", width: 74 },
  { value: "za", label: "Z to A", width: 74 },
  { value: "shortest", label: "Shortest", width: 88 },
  { value: "longest", label: "Longest", width: 86 },
];

const flavorOptions: { value: GenerationFlavor; label: string }[] = [
  { value: "default", label: "Default" },
  { value: "fantasy", label: "Fantasy" },
  { value: "ancient-inspired", label: "Ancient-inspired" },
  { value: "modern", label: "Modern" },
];

/** Everything the row controls. */
export interface SearchControls {
  category: CategoryFilter;
  enabledCodes: string[];
  includeOtherOrigins: boolean;
  breadth: number;
  depth: number;
  sort: SortOption;
  flavor: GenerationFlavor;
}

export function SelectorRow({
  controls,
  onChange,
  languages,
  maxBreadth,
  maxDepth,
  view,
  onViewChange,
}: {
  controls: SearchControls;
  onChange(change: Partial<SearchControls>): void;
  /** In display order. */
  languages: LanguageInfo[];
  maxBreadth: number;
  maxDepth: number;
  view: ViewMode;
  onViewChange(view: ViewMode): void;
}) {
  const { category, breadth, depth, sort, flavor } = controls;
  const sortable = view === "cards" || view === "collapsed";

  return (
    <div className="mt-5 flex flex-wrap items-center justify-between gap-x-3 gap-y-2.5 border-y border-line py-2.5 min-[1200px]:flex-nowrap">
      <div className="flex flex-wrap gap-x-[clamp(8px,1.02vw,14px)] gap-y-2.5 min-[1200px]:shrink-0 min-[1200px]:flex-nowrap">
        <label className={controlLabel}>
          Show
          <select
            className={controlBox}
            style={{ width: 138 }}
            value={category}
            onChange={(event) =>
              onChange({ category: event.target.value as CategoryFilter })
            }
          >
            {showOptions
              // "Generated names" stays in the array; hidden while the
              // feature is off (lib/features.ts).
              .filter(
                (option) =>
                  GENERATED_NAMES_ENABLED || option.value !== "generated"
              )
              .map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
          </select>
        </label>

        <LanguagesPanel
          languages={languages}
          enabledCodes={controls.enabledCodes}
          onEnabledCodesChange={(enabledCodes) => onChange({ enabledCodes })}
          includeOtherOrigins={controls.includeOtherOrigins}
          onIncludeOtherOriginsChange={(includeOtherOrigins) =>
            onChange({ includeOtherOrigins })
          }
        />

        <label className={controlLabel}>
          Breadth
          <NumberSelect
            max={maxBreadth}
            value={breadth}
            onChange={(value) => onChange({ breadth: value })}
          />
        </label>

        <div className="flex items-center">
          <label className={controlLabel}>
            Depth
            <NumberSelect
              max={maxDepth}
              value={depth}
              onChange={(value) => onChange({ depth: value })}
              // Breadth 0 returns only the exact meaning at every depth
              // (B-3.5), so depth is not a real choice there.
              disabled={breadth === 0}
            />
          </label>
          <InfoTip label="Breadth and Depth">
            A <strong>hop</strong> refers to the retrieving of related words.
            For example, searching one hop away from &quot;light&quot; will
            also retrieve &quot;luminance.&quot;
            <br />
            <strong>Breadth</strong> is the amount of words related to your
            searched meaning that will be retrieved per hop for each language.
            <br />
            <strong>Depth</strong> is how many hops away from the original
            meaning the expansion will stray.
          </InfoTip>
        </div>

        {/* Hidden until generated names exist (lib/features.ts). */}
        {GENERATED_NAMES_ENABLED && (
          <div className="flex items-center">
            <label className={controlLabel}>
              Generation flavor
              <select
                className={`${controlBox} disabled:cursor-not-allowed disabled:text-mute`}
                value={flavor}
                onChange={(event) =>
                  onChange({ flavor: event.target.value as GenerationFlavor })
                }
                disabled
                title="Generated names are not implemented yet"
              >
                {flavorOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <InfoTip label="Generation flavor">
              Flavors will shape newly generated names. Generated names are not
              built yet, so this control does nothing today.
            </InfoTip>
          </div>
        )}

        {/* On the tree views it keeps its place on wide screens, unseen, so
            that the view switch doesn't move. */}
        <label
          className={`${controlLabel} ${
            sortable ? "" : "max-[1200px]:hidden min-[1200px]:invisible"
          }`}
        >
          Sort
          <select
            className={controlBox}
            style={{
              width: sortOptions.find((o) => o.value === sort)?.width,
            }}
            value={sort}
            onChange={(event) =>
              onChange({ sort: event.target.value as SortOption })
            }
          >
            {sortOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <ViewSwitch view={view} onChange={onViewChange} />
    </div>
  );
}

function NumberSelect({
  max,
  value,
  onChange,
  disabled = false,
}: {
  max: number;
  value: number;
  onChange(value: number): void;
  disabled?: boolean;
}) {
  return (
    <select
      className={`${controlBox} w-[46px] disabled:opacity-60`}
      value={value}
      onChange={(event) => onChange(Number(event.target.value))}
      disabled={disabled}
    >
      {Array.from({ length: max + 1 }, (_, n) => (
        <option key={n} value={n}>
          {n}
        </option>
      ))}
    </select>
  );
}
