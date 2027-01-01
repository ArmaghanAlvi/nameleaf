import { ImageResponse } from "next/og";
import { BRAND, LOGO, LOGO_DATA_URI } from "@/lib/brand";

export const alt = `${BRAND.name}: ${BRAND.tagline.charAt(0).toLowerCase()}${BRAND.tagline.slice(1)}`;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

// As wide as the mark and name it replaced.
const LOGO_WIDTH = 728;

// Share image: the logo and the tagline on the site's light background. Uses
// next/og's bundled default font; no fetches.
export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          background: "#FAFBF9",
        }}
      >
        <img
          src={LOGO_DATA_URI}
          width={LOGO_WIDTH}
          height={(LOGO_WIDTH * LOGO.height) / LOGO.width}
          alt=""
        />
        <div style={{ marginTop: 40, fontSize: 44, color: "#54615A" }}>
          {BRAND.tagline}
        </div>
      </div>
    ),
    { ...size },
  );
}
