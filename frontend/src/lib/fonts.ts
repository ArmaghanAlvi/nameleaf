import {
  Alegreya,
  Alegreya_Sans,
  Noto_Naskh_Arabic,
  Noto_Serif_Devanagari,
  Noto_Serif_Hebrew,
} from "next/font/google";

// next/font downloads these at build time and serves them from our own site,
// as the privacy page promises. Visitors' browsers never contact Google.
//
// adjustFontFallback is off on all five. Next's automatic fallback is Times
// New Roman, which has Arabic and Hebrew letters: it would sit before the Noto
// fonts in the list and be used in their place.
//
// The design asks for weight 600 in places. Only 400, 500 and 700 of Alegreya
// are loaded, so the browser shows 700 there, which is the approved look.

const alegreya = Alegreya({
  subsets: ["latin"],
  weight: ["400", "500", "700"],
  style: ["normal", "italic"],
  variable: "--font-alegreya",
  adjustFontFallback: false,
});

const alegreyaSans = Alegreya_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "700"],
  variable: "--font-alegreya-sans",
  adjustFontFallback: false,
});

const notoDevanagari = Noto_Serif_Devanagari({
  subsets: ["devanagari"],
  weight: ["400", "600"],
  variable: "--font-noto-devanagari",
  preload: false,
  adjustFontFallback: false,
});

const notoArabic = Noto_Naskh_Arabic({
  subsets: ["arabic"],
  weight: ["400", "600"],
  variable: "--font-noto-arabic",
  preload: false,
  adjustFontFallback: false,
});

const notoHebrew = Noto_Serif_Hebrew({
  subsets: ["hebrew"],
  weight: ["400", "600"],
  variable: "--font-noto-hebrew",
  preload: false,
  adjustFontFallback: false,
});

/** Put this on <html>: it defines the variables globals.css builds on. */
export const fontVariables = [
  alegreya.variable,
  alegreyaSans.variable,
  notoDevanagari.variable,
  notoArabic.variable,
  notoHebrew.variable,
].join(" ");
