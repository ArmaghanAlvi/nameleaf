"use client"; // Error boundaries must be Client Components.

import { fontVariables } from "@/lib/fonts";
import "./globals.css";

// Errors thrown in the root layout itself. This replaces the root layout when
// active, so it renders its own <html>/<body> and imports the global styles and fonts
// (docs/01-app/03-api-reference/03-file-conventions/error.md, global-error).
// Same copy as app/error.tsx; never shows the error's text or stack.
export default function GlobalError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  console.error(error);
  return (
    <html lang="en" className={fontVariables}>
      <body className="bg-bg font-serif text-ink">
        <title>NameLeaf</title>
        <main className="mx-auto box-content max-w-[560px] px-[clamp(20px,3vw,40px)] py-16">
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
          <button
            type="button"
            onClick={() => retry()}
            className="mt-8 cursor-pointer inline-flex min-h-11 items-center rounded-md bg-btn px-5 font-sans text-base font-semibold text-btn-ink"
          >
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
