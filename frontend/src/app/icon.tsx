import { ImageResponse } from "next/og";
import { BRAND, MARK, markDataUri } from "@/lib/brand";

// The mark again, but it lightens on a dark browser theme. An icon is its own
// document, so the site's colour tokens don't reach it.
const ICON_SVG =
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${MARK.viewBox}">` +
  `<style>path{fill:${BRAND.color}}` +
  `@media (prefers-color-scheme:dark){path{fill:#7DBB98}}</style>` +
  `<path fill-rule="evenodd" d="${MARK.leaf}"/><path d="${MARK.stem}"/></svg>`;

// Two icons from one source: the SVG mark, and a 32x32 PNG fallback for
// browsers that don't take SVG icons.
export function generateImageMetadata() {
  return [
    { id: "svg", contentType: "image/svg+xml", size: { width: 32, height: 32 } },
    { id: "png", contentType: "image/png", size: { width: 32, height: 32 } },
  ];
}

export default async function Icon({ id }: { id: Promise<string | number> }) {
  if ((await id) === "svg") {
    return new Response(ICON_SVG, {
      headers: { "Content-Type": "image/svg+xml" },
    });
  }
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex" }}>
        <img src={markDataUri()} width={32} height={32} alt="" />
      </div>
    ),
    { width: 32, height: 32 },
  );
}
