"use client"; // Error boundaries must be Client Components.

import Link from "next/link";
import { useEffect } from "react";

// App error boundary (trace-E3). Props per Next 16.4's
// docs/01-app/03-api-reference/03-file-conventions/error.md: `retry`, not
// the older `reset`. Never shows the error's text or stack to the visitor.
export default function Error({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <main>
      <div className="mx-auto box-content max-w-[560px] px-[clamp(20px,3vw,40px)] py-16">
        <h1 className="text-[40px] leading-tight font-bold tracking-[-0.012em]">Something went wrong</h1>
        <p className="mt-4 text-lg leading-[1.6]">
          Please try again. If it keeps happening, email{" "}
          <a
            href="mailto:contact@nameleaf.app"
            className="underline underline-offset-2 hover:text-name-ink"
          >
            contact@nameleaf.app
          </a>
          .
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => retry()}
            className="cursor-pointer inline-flex min-h-11 items-center rounded-md bg-btn px-5 font-sans text-base font-semibold text-btn-ink"
          >
            Try again
          </button>
          <Link
            href="/"
            className="inline-flex min-h-11 items-center rounded-md border border-limb2 bg-panel px-5 font-sans text-base font-semibold text-ink"
          >
            Home
          </Link>
        </div>
      </div>
    </main>
  );
}
