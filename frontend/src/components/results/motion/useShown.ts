"use client";

import { useEffect, useState } from "react";
import type { ViewMode } from "@/features/generator/view-model";
import type { SearchControls } from "@/components/search/SelectorRow";
import { applyNow, finishMovement, move } from "./movement";
import { FADE_IN_MS, FADE_OUT_MS, isCalm, play } from "./timing";

export interface Choice {
  view: ViewMode;
  /** Collapsed: jump here on arrival. */
  focusLanguage: string | null;
  controls: SearchControls;
}

/**
 * Lets the results follow the selectors. `chosen` changes at once; `shown`
 * follows with a fade (another view or sort) or a movement (anything else).
 *
 * Timers decide when `shown` changes, never the end of an animation, and a tab
 * that gets hidden catches up at once, as its timers and frames may not run.
 */
class Follower {
  private target: Choice;
  private current: Choice;
  private area: HTMLElement | null = null;
  private fades = new Map<Element, Animation>();
  /** The old results are on their way out. */
  private leaving = false;
  /** All of them, not only the lists between the language tabs. */
  private whole = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private swapAt = 0;
  private frame = 0;
  /** A state change to make together with the next one of `shown`. */
  private along: (() => void) | null = null;
  /** The results leave for a message. No choice can bring them back. */
  private ending = false;

  constructor(
    initial: Choice,
    private setChosen: (choice: Choice) => void,
    private setShown: (choice: Choice) => void
  ) {
    this.target = this.current = initial;
  }

  setArea = (area: HTMLElement | null) => {
    this.area = area;
  };

  /** The visitor changed a selector. */
  choose = (change: (choice: Choice) => Partial<Choice>) => {
    this.target = { ...this.target, ...change(this.target) };
    if (isCalm()) {
      this.setChosen(this.target);
      this.finish();
      return;
    }
    move(() => this.setChosen(this.target), "below");
    const fades =
      this.ending ||
      ((this.target.view !== this.current.view ||
        this.target.controls.sort !== this.current.controls.sort) &&
        !!this.area?.querySelector("[data-results]"));
    if (fades) this.fadeOut();
    else {
      // Chosen back again before the old results were gone.
      if (this.leaving) this.fadeIn();
      this.moveSoon();
    }
  };

  /** Changes selectors and results together. For changes nobody made by hand. */
  set = (change: (choice: Choice) => Partial<Choice>) => {
    this.target = { ...this.target, ...change(this.target) };
    this.setChosen(this.target);
    this.catchUp();
  };

  /** Shows what is chosen, now, as part of the caller's own state change. */
  catchUp = () => {
    this.stop();
    finishMovement();
    this.show();
  };

  /** Runs `apply`, which sets React state, now, and moves what it moves. */
  moveWith = (apply: () => void) => {
    if (this.leaving) {
      // What is seen is on its way out.
      apply();
      return;
    }
    this.cancelPlans();
    move(() => {
      this.show();
      apply();
    });
  };

  /**
   * New results in place of old ones: with a movement, or at the end of a fade
   * that has begun. `apply` must check that it is still wanted. Resolves when
   * it has run.
   */
  arrive = (apply: () => void) =>
    new Promise<void>((resolve) => {
      const change = () => {
        apply();
        resolve();
      };
      if (this.leaving) this.along = change;
      else this.moveWith(change);
    });

  /** The same for a message that takes the results' place, with a fade. */
  replace = (apply: () => void) =>
    new Promise<void>((resolve) => {
      this.along = () => {
        apply();
        resolve();
      };
      if (isCalm()) this.finish();
      else {
        this.ending = true;
        this.fadeOut();
      }
    });

  /** Forgets what `arrive` or `replace` was given and has not run. */
  forget = () => {
    this.along = null;
  };

  /** Runs `apply`, which sets React state, and fades the results in. */
  reveal = (apply: () => void) => {
    this.stop();
    finishMovement();
    applyNow(() => {
      this.show();
      apply();
    });
    if (!isCalm() && this.area) this.fade([this.area], 0, 1, FADE_IN_MS);
  };

  /** Old results take no clicks while they leave, by mouse or keyboard. */
  ignoreClick = (event: { preventDefault(): void; stopPropagation(): void }) => {
    if (!this.leaving) return;
    event.preventDefault();
    event.stopPropagation();
  };

  onVisibilityChange = () => {
    if (!document.hidden) return;
    const pending = this.target !== this.current || this.along !== null;
    this.stop();
    if (pending) this.finish();
  };

  /** Stops all that is planned or running. Nothing is left half faded. */
  stop = () => {
    this.cancelPlans();
    this.leaving = false;
    this.ending = false;
    this.clearFades();
  };

  private cancelPlans() {
    clearTimeout(this.timer);
    cancelAnimationFrame(this.frame);
    this.timer = undefined;
    this.frame = 0;
  }

  private finish() {
    this.stop();
    finishMovement();
    applyNow(() => this.show());
  }

  private show() {
    this.current = this.target;
    this.setShown(this.target);
    const along = this.along;
    this.along = null;
    along?.();
  }

  /** After the selector has been painted with its new value. */
  private moveSoon() {
    if (this.frame || this.timer !== undefined) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.timer = setTimeout(() => {
        this.timer = undefined;
        if (this.target !== this.current || this.along) move(() => this.show());
      });
    });
  }

  /**
   * What fades. Between two sorts in Collapsed, all but the language tabs,
   * which have a movement of their own.
   */
  private parts(): Element[] {
    if (!this.area) return [];
    return this.whole
      ? [this.area]
      : [...this.area.querySelectorAll("[data-fade]")];
  }

  private fadeOut() {
    const whole =
      this.ending ||
      this.current.view !== "collapsed" || this.target.view !== "collapsed";
    if (this.leaving) {
      // Another choice meanwhile. It can need more to fade than the last one.
      if (whole && !this.whole) {
        this.whole = true;
        const left = Math.max(0, this.swapAt - performance.now());
        this.fade(this.parts(), null, 0, left);
      }
      return;
    }
    this.cancelPlans();
    this.leaving = true;
    this.whole = whole;
    this.swapAt = performance.now() + FADE_OUT_MS;
    this.fade(this.parts(), null, 0, FADE_OUT_MS);
    this.timer = setTimeout(() => this.swap(), FADE_OUT_MS);
  }

  private swap() {
    try {
      move(() => this.show(), "around");
    } finally {
      // Also if something failed: the results are never left unseen.
      this.stop();
    }
    this.fade(this.parts(), 0, 1, FADE_IN_MS);
  }

  private fadeIn() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.leaving = false;
    this.fade([...this.fades.keys()], null, 1, FADE_IN_MS);
  }

  /** From null: from how it looks now. */
  private fade(parts: Element[], from: number | null, to: number, ms: number) {
    const starts = parts.map(
      (el) => from ?? Number(getComputedStyle(el).opacity)
    );
    parts.forEach((el, index) => {
      const old = this.fades.get(el);
      const animation = play(
        el,
        [{ opacity: starts[index] }, { opacity: to }],
        { duration: ms, fill: to === 0 ? "forwards" : "none" }
      );
      if (animation) this.fades.set(el, animation);
      else this.fades.delete(el);
      old?.cancel();
    });
  }

  private clearFades() {
    this.fades.forEach((animation) => animation.cancel());
    this.fades.clear();
  }
}

export function useShown(initial: Choice) {
  const [chosen, setChosen] = useState(initial);
  const [shown, setShown] = useState(initial);
  const [follower] = useState(
    () => new Follower(initial, setChosen, setShown)
  );
  useEffect(() => {
    document.addEventListener("visibilitychange", follower.onVisibilityChange);
    return () => {
      document.removeEventListener(
        "visibilitychange",
        follower.onVisibilityChange
      );
      follower.stop();
      finishMovement();
    };
  }, [follower]);
  return { chosen, shown, follower };
}
