import { ImageResponse } from "next/og";

// PLACEHOLDER icon for "Add to Home Screen" on iOS: the accent colour with a
// letter. No app icon has been designed yet; replace this file when one is.
// iOS applies its own rounded mask, so the square is deliberately full-bleed.
export const size = { width: 180, height: 180 };
export const contentType = "image/png";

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
          background: "#1f6f5c",
          color: "#ffffff",
          fontSize: 112,
          fontWeight: 700,
        }}
      >
        F
      </div>
    ),
    { ...size },
  );
}
