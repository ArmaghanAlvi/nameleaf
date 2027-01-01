import type { ViewMode } from "@/features/generator/view-model";

const VIEWS: { value: ViewMode; label: string }[] = [
  { value: "cards", label: "Cards" },
  { value: "collapsed", label: "Collapsed" },
  { value: "compact", label: "Tree (Compact)" },
  { value: "map", label: "Tree (Map)" },
  { value: "wheel", label: "Tree (Wheel)" },
];

// Below 1200 px it takes a full line of its own. From 1200 px it shares the
// line with the selectors: its basis is the design's width (the labels are
// about 350 px wide, plus the design's padding), and when a long selector
// label needs the room it gives up padding instead of wrapping.
export function ViewSwitch({
  view,
  onChange,
}: {
  view: ViewMode;
  onChange(view: ViewMode): void;
}) {
  return (
    <div
      role="group"
      aria-label="View"
      className="flex gap-px overflow-hidden rounded-md border border-limb2 bg-limb2 font-sans max-[1200px]:flex-[1_1_100%] max-[1200px]:flex-wrap min-[1200px]:flex-[0_1_calc(350px+10*clamp(7px,.88vw,12px))]"
    >
      {VIEWS.map(({ value, label }) => (
        <button
          key={value}
          type="button"
          aria-pressed={view === value}
          onClick={() => onChange(value)}
          // The group clips its corners, so the focus outline goes inside.
          className={`flex min-h-[38px] flex-auto cursor-pointer items-center justify-center px-[clamp(7px,.88vw,12px)] text-base min-[1200px]:px-[3px] font-semibold whitespace-nowrap focus-visible:-outline-offset-3 ${
            view === value ? "bg-btn text-btn-ink" : "bg-panel text-ink"
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
