import { ImageResponse } from "next/og";
import { ICON_DATA_URI } from "@/lib/brand";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

// The icon on white with padding (iOS adds its own rounded corners).
export default function AppleIcon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#ffffff",
        }}
      >
        <img src={ICON_DATA_URI} width={124} height={124} alt="" />
      </div>
    ),
    { ...size },
  );
}
