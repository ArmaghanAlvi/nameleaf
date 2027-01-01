import type {
  GreenCardPayload,
  GreenVariant,
} from "@/features/generator/types";
import type { ResultsModel } from "@/features/generator/view-model";

/**
 * 9c: two groupings, never one list.
 *
 * The data distinguishes them at the source and collapsing that would
 * discard information the user wants -- but more importantly the two come
 * from DIFFERENT PLACES. Same-language variants are cluster members;
 * cross-language cognates cannot be, because build_components unions
 * same-language edges only (that filter IS the Stage 5b containment rule).
 * Rendering them as one list would imply a symmetry the data does not have.
 *
 * It also visually contains whatever cross-language chaining survives
 * Stage 5: cognates sit in their own bounded box rather than swelling the
 * variant list.
 */

type DirFor = ResultsModel["dirFor"];

function VariantRow({
  variant,
  dirFor,
}: {
  variant: GreenVariant;
  dirFor: DirFor;
}) {
  return (
    <li className="flex items-baseline justify-between gap-3 py-0.5">
      <span className="min-w-0">
        <span dir={dirFor(variant.languageCode)}>{variant.name}</span>
        {variant.romanization && variant.romanization !== variant.name && (
          <span dir="ltr" className="ml-2 text-[16px] text-mute italic">
            {variant.romanization}
          </span>
        )}
      </span>
      <span className="max-w-[55%] shrink-0 text-right font-sans text-[15px] text-mute">
        {variant.relationshipType}
        {variant.isCrossLanguage ? ` \u00b7 ${variant.language}` : ""}
      </span>
    </li>
  );
}

function Group({
  title,
  shown,
  total,
  dirFor,
}: {
  title: string;
  shown: GreenVariant[];
  total: number;
  dirFor: DirFor;
}) {
  if (shown.length === 0) return null;
  return (
    <div className="max-w-full min-w-0 flex-[1_1_240px] rounded-lg border border-line bg-panel px-3 py-2.5">
      <p className="font-sans text-[15px] text-mute">
        {title}
        {total > 0 ? ` (${total})` : ""}
      </p>
      {/* Scrollable rather than truncated, and as of Step 2 the backend caps
          sit above every census maximum, so `shown` is normally the whole
          family. The count in the header above is what makes the scroll
          depth legible BEFORE scrolling -- a 40-row list inside a fixed
          window otherwise reads as "about six forms". The "not shown" line
          below stays: it is dead in practice now, and that is exactly why
          deleting it would be dangerous -- it is the honest fallback if a
          future census finds a family above the new ceiling. */}
      <ul
        className="mt-1 max-h-80 overflow-y-auto pr-1"
        // Long enough to scroll, so the keyboard must be able to reach it.
        tabIndex={shown.length > 9 ? 0 : undefined}
        aria-label={title}
      >
        {shown.map((variant) => (
          <VariantRow
            key={`${variant.languageCode}-${variant.name}`}
            variant={variant}
            dirFor={dirFor}
          />
        ))}
      </ul>
      {total > shown.length && (
        <p className="mt-1 font-sans text-[15px] text-mute">
          and {total - shown.length} more not shown
        </p>
      )}
    </div>
  );
}

/** Always open: it sits inside a detail panel, already one click deep. */
export function RelatedForms({
  green,
  dirFor,
}: {
  green: GreenCardPayload;
  dirFor: DirFor;
}) {
  // Renders NOTHING when the name has no family.
  if (green.variantTotal + green.cognateTotal === 0) return null;

  return (
    <div className="flex flex-wrap items-start gap-3">
      <Group
        title="Variants and diminutives"
        shown={green.variants}
        total={green.variantTotal}
        dirFor={dirFor}
      />
      <Group
        title="Cognates in other languages"
        shown={green.cognates}
        total={green.cognateTotal}
        dirFor={dirFor}
      />
    </div>
  );
}
