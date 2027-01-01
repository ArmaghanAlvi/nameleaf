import type { Metadata, Viewport } from "next";
import { SiteFooter } from "@/components/site/SiteFooter";
import { BRAND } from "@/lib/brand";
import { fontVariables } from "@/lib/fonts";
import { SITE_URL } from "@/lib/site";
import "./globals.css";

// Site-wide defaults. Each public page adds its own title, description,
// canonical and og/twitter fields through pageMetadata() (lib/site.ts).
export const metadata: Metadata = {
  metadataBase: SITE_URL,
  title: {
    default: BRAND.name,
    template: `%s · ${BRAND.name}`,
  },
  description: BRAND.tagline,
  openGraph: {
    siteName: BRAND.name,
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
  },
};

// The browser's own bar takes the colour of the top bar (--panel).
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#FFFFFF" },
    { media: "(prefers-color-scheme: dark)", color: "#1D211E" },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={fontVariables}>
      <body className="flex min-h-screen flex-col bg-bg font-serif text-ink">
        <div className="flex-1">{children}</div>
        <SiteFooter />
      </body>
    </html>
  );
}
