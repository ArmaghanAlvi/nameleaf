import type { Metadata } from "next";
import Link from "next/link";
import { Wordmark } from "@/components/brand/Wordmark";
import { Landing } from "@/components/landing/Landing";
import styles from "@/components/landing/landing.module.css";
import { BACKGROUND_LEAF } from "@/components/site/background-leaf";
import { BRAND } from "@/lib/brand";
import { absoluteUrl, pageMetadata } from "@/lib/site";

// No title: the landing page shares the root layout's segment, so it uses the
// layout's default title ("NameLeaf") without the " · NameLeaf" template.
export const metadata: Metadata = pageMetadata({
  description:
    "Pick a meaning and find real names and related words from 21 languages, from Arabic and Hindi to Old English and Welsh.",
  path: "/",
});

// WebSite structured data (Stage 5c). No potentialAction / SearchAction: that
// needs an address with the search in it, and /generate has none on purpose.
// A search started here is handed over in memory (pending-search.ts), so the
// typed word stays out of people's history and links. `<` is escaped as <, as
// the Next JSON-LD guide recommends. The @context is schema.org's vocabulary
// identifier, not a fetched URL (allowed in D3b planning).
const websiteJsonLd = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: BRAND.name,
  url: absoluteUrl("/"),
  description: BRAND.tagline,
};

export default function HomePage() {
  return (
    <div className={styles.page}>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(websiteJsonLd).replace(/</g, "\\u003c"),
        }}
      />
      {/* One faint leaf. Unlike the results pages' pair, it scrolls with the
          page. What follows is `relative`, to paint over it. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 overflow-hidden"
      >
        <svg
          viewBox={BACKGROUND_LEAF.viewBox}
          className="absolute top-[300px] left-[-230px] h-auto w-[820px] max-w-none rotate-[-24deg]"
          style={{ opacity: "var(--ghost-o)" }}
        >
          <path d={BACKGROUND_LEAF.blade} className="fill-ghost" />
          <path
            d={BACKGROUND_LEAF.veins}
            className="fill-none stroke-bg"
            strokeWidth=".9"
          />
        </svg>
      </div>

      <header className="relative mx-auto flex w-full max-w-[1320px] items-center justify-between px-[clamp(20px,2.4vw,32px)] pt-3.5">
        <Link href="/" className="inline-flex min-h-11 items-center">
          <Wordmark />
        </Link>
        <Link
          href="/sources"
          className="flex min-h-11 items-center font-sans text-[17px] underline hover:text-name-ink"
        >
          Sources
        </Link>
      </header>

      <Landing>
        <h1 className="mt-9 text-center text-[clamp(36px,4.1vw,56px)] leading-[1.1] font-medium tracking-[-0.012em] text-balance">
          Every name grows from a meaning
        </h1>
        <p className="mt-3.5 max-w-[620px] text-center text-xl leading-normal text-pretty text-mute">
          Choose a meaning and discover real names and words that share it{" "}
          <span className="inline-block">from across 21 languages.</span>
        </p>
      </Landing>
    </div>
  );
}
