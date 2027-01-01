const HOLD_MS = 1500;
const FADE_MS = 1000;

/** The row's `scroll-mt-3.5`. */
const ROW_MARGIN = 14;

// A shadow, because it lies over whatever background the row has, under its
// text, and takes no space.
const TINT =
  "inset 0 0 0 100vmax color-mix(in srgb, var(--gold) 22%, transparent)";
const NO_TINT = "inset 0 0 0 100vmax transparent";

/**
 * Scrolls to a row, focuses it and tints its button, which is the whole row, or
 * the top line of an open one. Once the scrolling has ended the tint holds,
 * then fades. Returns a function that ends it at once.
 *
 * Drawn outside React, so a tint never renders up to 1,000 rows again in the
 * middle of a scroll.
 */
export function goToRow(row: HTMLElement): () => void {
  const button = row.querySelector("button");
  if (!button) return () => {};
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;

  const scroll = () =>
    row.scrollIntoView({ block: "start", behavior: calm ? "auto" : "smooth" });
  button.focus({ preventScroll: true });
  scroll();

  let tint = button.animate([{ boxShadow: TINT }, { boxShadow: TINT }], {
    duration: Infinity,
  });

  function release() {
    tint.cancel();
    tint = button!.animate(
      calm
        ? [{ boxShadow: TINT }, { boxShadow: TINT }]
        : [
            { boxShadow: TINT },
            { boxShadow: TINT, offset: HOLD_MS / (HOLD_MS + FADE_MS) },
            { boxShadow: NO_TINT },
          ],
      { duration: calm ? HOLD_MS : HOLD_MS + FADE_MS }
    );
  }

  // A visitor who scrolls meanwhile is not pulled back.
  let takenOver = false;
  const listening = new AbortController();
  for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) {
    addEventListener(type, () => (takenOver = true), {
      passive: true,
      signal: listening.signal,
    });
  }

  // The scroll has ended when the page is still. `scrollend` is not used:
  // Safari may lack it, and it never fires for a row that is already in place.
  // The row can have moved meanwhile, by hundreds of pixels: a list that was
  // just opened loads the fonts of its scripts. Then it scrolls again.
  let frame = 0;
  let lastY = scrollY;
  let lastTime = 0;
  let stillMs = 0;
  let corrections = 3;
  function watch(time: number) {
    // Capped, so that one long frame doesn't count as a still page.
    stillMs = scrollY === lastY ? stillMs + Math.min(time - lastTime, 32) : 0;
    lastY = scrollY;
    lastTime = time;
    if (stillMs < 100) {
      frame = requestAnimationFrame(watch);
      return;
    }
    const off = row.getBoundingClientRect().top - ROW_MARGIN;
    const atEnd =
      scrollY + innerHeight >= document.documentElement.scrollHeight - 2;
    // Chrome ends a very long scroll a few pixels off.
    const arrived = Math.abs(off) <= 8 || (atEnd && off > 0);
    if (arrived || takenOver || corrections === 0) {
      listening.abort();
      release();
      return;
    }
    corrections--;
    stillMs = 0;
    scroll();
    frame = requestAnimationFrame(watch);
  }
  frame = requestAnimationFrame((time) => {
    lastTime = time;
    watch(time);
  });

  return () => {
    cancelAnimationFrame(frame);
    listening.abort();
    tint.cancel();
  };
}
