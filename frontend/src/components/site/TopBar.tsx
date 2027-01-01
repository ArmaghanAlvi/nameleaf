import Link from "next/link";
import type { ReactNode } from "react";
import { Wordmark } from "@/components/brand/Wordmark";

// The bar at the top of a page: the logo, then whatever the page puts beside
// it (the search box on the results page). Above the page content, so the
// meaning list can open over it. In the design its padding sits outside the
// 1280 px (box-content), so on wide screens the logo starts left of the column.
export function TopBar({ children }: { children?: ReactNode }) {
  return (
    <header className="relative z-30 border-b border-line bg-panel">
      <div className="mx-auto box-content flex max-w-[1280px] flex-wrap items-center gap-x-9 gap-y-2.5 px-[clamp(20px,3vw,40px)] py-3">
        <Link href="/" className="inline-flex min-h-11 items-center">
          <Wordmark />
        </Link>
        {children}
      </div>
    </header>
  );
}
