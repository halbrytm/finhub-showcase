import { ImageResponse } from "next/og";

// PLACEHOLDER icon (browser tab and web-app manifest): the accent colour with a
// letter. No app icon has been designed yet; replace this file when one is.
export const size = { width: 512, height: 512 };
export const contentType = "image/png";

export default function Icon() {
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
          fontSize: 320,
          fontWeight: 700,
        }}
      >
        F
      </div>
    ),
    { ...size },
  );
}
