import { BRAND, MARK } from "@/lib/brand";

// The mark plus the product name, shared by every page header. The mark's
// colour is the --brand CSS variable (globals.css); its geometry is in
// lib/brand.ts.
export function Wordmark() {
  return (
    <span className="inline-flex items-center gap-2.5 font-serif text-[25px] leading-normal font-semibold text-ink">
      <svg
        viewBox={MARK.viewBox}
        width="27"
        height="27"
        className="shrink-0 fill-brand"
        aria-hidden="true"
      >
        <path fillRule="evenodd" d={MARK.leaf} />
        <path d={MARK.stem} />
      </svg>
      {BRAND.name}
    </span>
  );
}
