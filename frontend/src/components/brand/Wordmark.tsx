import { BRAND, LOGO } from "@/lib/brand";

// The logo, shared by every page header. Its shapes are in lib/brand.ts. At
// this height the letters are as big as 25 px text.
const HEIGHT = 42;

export function Wordmark() {
  return (
    <svg
      viewBox={LOGO.viewBox}
      width={(HEIGHT * LOGO.width) / LOGO.height}
      height={HEIGHT}
      role="img"
      aria-label={BRAND.name}
      className="block shrink-0"
    >
      <path d={LOGO.name} className="fill-ink" />
      <path d={LOGO.leaf} className="fill-brand" />
      {/* White in both modes, so not a colour token. */}
      <path d={LOGO.leafText} className="fill-white" />
    </svg>
  );
}
