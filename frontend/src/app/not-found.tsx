import Link from "next/link";
import { TopBar } from "@/components/site/TopBar";

// Root not-found: also serves every unmatched URL (Next 16 docs,
// file-conventions/not-found.md).
export default function NotFound() {
  return (
    <main>
      <TopBar />

      <div className="mx-auto box-content max-w-[560px] px-[clamp(20px,3vw,40px)] py-16">
        <h1 className="text-[40px] leading-tight font-bold tracking-[-0.012em]">Page not found</h1>
        <p className="mt-4 text-lg leading-[1.6]">
          That page doesn&apos;t exist or has moved.
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link
            href="/"
            className="inline-flex min-h-11 items-center rounded-md border border-limb2 bg-panel px-5 font-sans text-base font-semibold text-ink"
          >
            Home
          </Link>
          <Link
            href="/generate"
            className="inline-flex min-h-11 items-center rounded-md bg-btn px-5 font-sans text-base font-semibold text-btn-ink"
          >
            Search names
          </Link>
        </div>
      </div>
    </main>
  );
}
