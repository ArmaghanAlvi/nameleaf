import { useEffect, useRef, useState, type RefObject } from "react";
import { EXAMPLES, TREES } from "./landing-data";

const ERASE_MS = 950;
const EMPTY_MS = 180;
const TYPE_MS = 1150;
// The new word's labels are put in place, unseen, just before it grows.
const SWAP_MS = 90;
const SETTLE_MS = 250;
const holdMs = () => 4000 + Math.random() * 2000;
const LIMB_EASING = "cubic-bezier(.45,.05,.35,1)";

/** All examples in random order, not starting with the one just shown. */
function shuffledRound(justShown: number): number[] {
  const round = EXAMPLES.map((_, i) => i);
  for (let i = round.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [round[i], round[j]] = [round[j], round[i]];
  }
  if (round[0] === justShown) round.push(round.shift()!);
  return round;
}

/**
 * Changes the example every few seconds: erases the word while the branches
 * draw back, then types the next while they grow.
 *
 * React always renders the current example at rest, fully grown. Animations
 * only cover that look while they run, so cancelling them is always safe and
 * none is left behind once a word has grown.
 *
 * While `paused`, while the tab is hidden and with reduced motion, the current
 * word is simply shown in full.
 */
export function useExampleCycle(
  rootRef: RefObject<HTMLElement | null>,
  paused: boolean
) {
  const [index, setIndex] = useState(0);
  const [letters, setLetters] = useState(EXAMPLES[0].word.length);
  const indexRef = useRef(0);
  // What is left of this round. The first one is every word but "light".
  const roundRef = useRef<number[] | null>(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || paused) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let timer: ReturnType<typeof setTimeout> | undefined;
    let animations: Animation[] = [];

    const after = (ms: number, next: () => void) => {
      timer = setTimeout(next, ms);
    };
    const all = (selector: string) => [
      ...root.querySelectorAll<HTMLElement | SVGElement>(selector),
    ];
    const show = (next: number) => {
      indexRef.current = next;
      setIndex(next);
    };

    // Branches, labels and the example row, all together.
    function move(up: boolean) {
      const old = animations;
      animations = [];
      // Growing ends at the look React renders, so it needs no lasting fill.
      const fill = up ? "backwards" : "forwards";
      const play = (
        el: Element,
        property: "strokeDashoffset" | "opacity" | "transform",
        hidden: string,
        shown: string,
        timing: KeyframeAnimationOptions
      ) => {
        animations.push(
          el.animate(
            { [property]: up ? [hidden, shown] : [shown, hidden] },
            { ...timing, fill }
          )
        );
      };

      const { labels } = EXAMPLES[indexRef.current];
      for (const shape of ["wide", "narrow"] as const) {
        const { limbs, tips } = TREES[shape];
        const limbEls = all(`[data-tree="${shape}"] [data-limb]`);
        const tipEls = all(`[data-tree="${shape}"] [data-tip]`);
        limbs.forEach((limb, i) => {
          if (!labels[tips[limb.tip].code]) return;
          play(limbEls[i], "strokeDashoffset", "1", "0", {
            ...(up ? limb.grow : limb.shrink),
            easing: LIMB_EASING,
          });
        });
        tips.forEach((tip, i) => {
          play(tipEls[i], "opacity", "0", "1", {
            ...(up ? tip.grow : tip.shrink),
            easing: "ease",
          });
        });
      }
      for (const row of all("[data-chain]")) {
        play(row, "opacity", "0", "1", {
          delay: up ? 250 : 0,
          duration: up ? 700 : 600,
          easing: "ease",
        });
        play(
          row,
          "transform",
          up ? "translateY(-26px)" : "translateY(26px)",
          "translateY(0)",
          {
            delay: up ? 250 : 0,
            duration: up ? 800 : 700,
            easing: up ? "cubic-bezier(.2,.7,.3,1)" : "ease-in",
          }
        );
      }
      old.forEach((animation) => animation.cancel());
    }

    function erase() {
      const { length } = EXAMPLES[indexRef.current].word;
      move(false);
      const step = (left: number) => {
        setLetters(left);
        if (left > 0) after(ERASE_MS / length, () => step(left - 1));
        else after(EMPTY_MS, type);
      };
      after(ERASE_MS / length, () => step(length - 1));
    }

    function type() {
      roundRef.current ??= shuffledRound(0).filter((i) => i !== 0);
      if (roundRef.current.length === 0) {
        roundRef.current = shuffledRound(indexRef.current);
      }
      show(roundRef.current.shift()!);
      const { length } = EXAMPLES[indexRef.current].word;
      const step = (typed: number) => {
        setLetters(typed);
        if (typed < length) after(TYPE_MS / length, () => step(typed + 1));
        else after(holdMs(), erase);
      };
      after(SWAP_MS, () => {
        move(true);
        step(1);
      });
    }

    /** Stops everything and shows the current word in full. */
    function settle() {
      clearTimeout(timer);
      // Ease from wherever things are, rather than jump.
      const moving = animations.some((a) => a.playState === "running");
      const erased = animations.some(
        (a) => a.playState === "finished" && a.effect?.getTiming().fill === "forwards"
      );
      const from =
        (moving || erased) && !reducedMotion.matches && !document.hidden
          ? all("[data-limb], [data-tip], [data-chain]").map((el) => {
              const { strokeDashoffset, opacity, transform } =
                getComputedStyle(el);
              return [
                el,
                el.hasAttribute("data-limb")
                  ? { strokeDashoffset }
                  : el.hasAttribute("data-tip")
                    ? { opacity }
                    : { opacity, transform },
              ] as const;
            })
          : [];
      animations.forEach((animation) => animation.cancel());
      animations = [];
      for (const [el, look] of from) {
        el.animate([look], { duration: SETTLE_MS, easing: "ease" });
      }
      setLetters(EXAMPLES[indexRef.current].word.length);
    }

    function restart() {
      settle();
      if (reducedMotion.matches) {
        show(0);
        setLetters(EXAMPLES[0].word.length);
      } else if (!document.hidden) {
        after(holdMs(), erase);
      }
    }

    if (!reducedMotion.matches && !document.hidden) after(holdMs(), erase);
    reducedMotion.addEventListener("change", restart);
    document.addEventListener("visibilitychange", restart);
    return () => {
      reducedMotion.removeEventListener("change", restart);
      document.removeEventListener("visibilitychange", restart);
      settle();
    };
  }, [rootRef, paused]);

  return { example: EXAMPLES[index], letters };
}
