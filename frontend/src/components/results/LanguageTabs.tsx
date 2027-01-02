"use client";

import { Component, createRef } from "react";
import { isCalm, play } from "./motion/timing";

const STEP_MS = 28;
const LEAVE: KeyframeAnimationOptions = {
  duration: 320,
  easing: "cubic-bezier(.5,0,.85,.6)",
  fill: "both",
};
const ENTER: KeyframeAnimationOptions = {
  duration: 420,
  easing: "cubic-bezier(.2,.7,.3,1)",
  fill: "backwards",
};
const SPACE: KeyframeAnimationOptions = { duration: 200, easing: "ease-out" };

export interface LanguageTab {
  key: string;
  label: string;
  endonym: string | null;
  dir: "rtl" | undefined;
  /** Marks a language with names; the others are the words' yellow. */
  isGreen: boolean;
}

interface Props {
  tabs: LanguageTab[];
  onPick(languageKey: string): void;
  /** Beside or above the "Words" heading, rather than all the results. */
  besideWords: boolean;
  /** How many sections come before the tabs. */
  before: number;
  /** On its way out: shown where it was, but no longer usable. */
  leaving: boolean;
  /** Narrow screens: a leaving line still has its place between the results. */
  keepsSpace: boolean;
  /** Narrow screens: the line's space opens smoothly when it appears. */
  opensSpace: boolean;
  /** Narrow screens: the line's space closes smoothly after it has left. */
  closesSpace: boolean;
  /** The set has left and can be removed. */
  onGone(): void;
}

interface Snapshot {
  top: number;
  scrollLeft: number;
}

/**
 * The language tabs: a column at the window's edge from 842 px, a line that
 * scrolls sideways below that. They slide in and out as a wave.
 *
 * A wave always starts from where each tab is, so it can turn around at any
 * moment. Only tabs in the window take part: nobody waits for unseen ones.
 *
 * A class, because a leaving set stays where it was, and only
 * getSnapshotBeforeUpdate can read that place before the results change.
 */
export class LanguageTabs extends Component<Props> {
  private nav = createRef<HTMLElement>();
  private wave: Animation[] = [];
  private space: Animation | null = null;
  /** Counts the turns, so that only the latest one removes the set. */
  private turn = 0;

  componentDidMount() {
    document.addEventListener("visibilitychange", this.hurry);
    this.enter(true);
  }

  getSnapshotBeforeUpdate(prev: Props): Snapshot | null {
    const nav = this.nav.current!;
    if (
      prev.leaving === this.props.leaving &&
      prev.before === this.props.before
    ) {
      return null;
    }
    return {
      top:
        nav.getBoundingClientRect().top -
        nav.parentElement!.getBoundingClientRect().top,
      scrollLeft: nav.scrollLeft,
    };
  }

  componentDidUpdate(prev: Props, _: unknown, was: Snapshot | null) {
    if (!was) return;
    const nav = this.nav.current!;
    const turned = prev.leaving !== this.props.leaving;
    if (turned && this.props.leaving) {
      nav.style.setProperty("--top", `${was.top}px`);
    }
    // Lost if the line was moved in the page.
    nav.scrollLeft = was.scrollLeft;
    if (!turned) return;
    if (this.props.leaving) this.leave();
    else this.enter(false);
  }

  componentWillUnmount() {
    document.removeEventListener("visibilitychange", this.hurry);
    this.turn++;
    this.wave.forEach((animation) => animation.cancel());
    this.space?.cancel();
  }

  /** A hidden tab runs no animations, and a leaving set must not stay. */
  private hurry = () => {
    if (!document.hidden) return;
    [...this.wave, this.space].forEach((animation) => animation?.finish());
  };

  /**
   * Each tab, how far right of its place it is, how far it must go to be out
   * of the window, and whether its place is in the window.
   */
  private measure() {
    const nav = this.nav.current!;
    const root = nav.parentElement!.getBoundingClientRect();
    // A leaving set is cut off where the results end.
    const bottom = this.props.leaving
      ? Math.min(innerHeight, root.bottom)
      : innerHeight;
    return [...nav.children].map((tab) => {
      const x = new DOMMatrixReadOnly(getComputedStyle(tab).transform).m41;
      const rect = tab.getBoundingClientRect();
      const left = rect.left - x;
      return {
        tab,
        x,
        out: root.right - left,
        seen:
          rect.bottom > 0 &&
          rect.top < bottom &&
          rect.right - x > 0 &&
          left < root.right,
      };
    });
  }

  /** Slides tabs, one after the other; those already on their way go at once. */
  private slide(
    moves: { tab: Element; from: number; to: number; moving: boolean }[],
    timing: KeyframeAnimationOptions
  ) {
    this.wave.forEach((animation) => animation.cancel());
    let waiting = 0;
    this.wave = moves.flatMap(
      ({ tab, from, to, moving }) =>
        play(
          tab,
          {
            transform: [`translateX(${from}px)`, `translateX(${to}px)`],
          },
          { ...timing, delay: moving ? 0 : STEP_MS * waiting++ }
        ) ?? []
    );
  }

  private enter(isNew: boolean) {
    this.turn++;
    const calm = isCalm();
    const tabs = this.measure();
    const inView = tabs.some((t) => t.seen);
    this.slide(
      calm
        ? []
        : tabs
            .filter((t) => t.seen && (isNew || t.x > 0))
            .map(({ tab, x, out }) => ({
              tab,
              from: isNew ? out : x,
              to: 0,
              moving: !isNew && x < out - 1,
            })),
      ENTER
    );
    if (!isNew) this.moveSpace(true, false);
    else if (this.props.opensSpace && inView && !calm) {
      this.moveSpace(true, true);
    }
  }

  private leave() {
    this.turn++;
    const tabs = this.measure();
    const going = tabs.filter((t) => t.seen && t.x < t.out - 1);
    if (isCalm() || going.length === 0) {
      this.props.onGone();
      return;
    }
    this.slide(
      going.map(({ tab, x, out }) => ({
        tab,
        from: x,
        to: out,
        moving: x > 0,
      })),
      LEAVE
    );
    const last = this.wave;
    // The others are simply gone, also if the page is scrolled to them now.
    this.wave = [
      ...last,
      ...tabs
        .filter((t) => !going.includes(t))
        .flatMap(
          ({ tab, out }) =>
            play(
              tab,
              { transform: [`translateX(${out}px)`, `translateX(${out}px)`] },
              { duration: 0, fill: "both" }
            ) ?? []
        ),
    ];
    this.after(last, () => {
      const closing = this.props.closesSpace && this.moveSpace(false, false);
      if (closing) this.after([closing], () => this.props.onGone());
      else this.props.onGone();
    });
  }

  /** Runs `next` once all have ended, unless the set has turned meanwhile. */
  private after(animations: Animation[], next: () => void) {
    const { turn } = this;
    void Promise.allSettled(animations.map((a) => a.finished)).then(() => {
      if (turn === this.turn) next();
    });
  }

  /** Narrow screens: opens or closes the space the line takes. */
  private moveSpace(open: boolean, fromClosed: boolean): Animation | null {
    if (isCalm() && !open) return null;
    const nav = this.nav.current!;
    const now = parseFloat(getComputedStyle(nav).marginBottom);
    this.space?.cancel();
    this.space = null;
    const { position, marginTop, marginBottom } = getComputedStyle(nav);
    if (position === "absolute" || matchMedia("(min-width: 842px)").matches) {
      return null;
    }
    const rest = parseFloat(marginBottom);
    const closed = -(nav.offsetHeight + parseFloat(marginTop));
    const from = fromClosed ? closed : now;
    const to = open ? rest : closed;
    if (Math.abs(from - to) < 1) return null;
    this.space = play(
      nav,
      { marginBottom: [`${from}px`, `${to}px`] },
      { ...SPACE, fill: open ? "none" : "forwards" }
    );
    return this.space;
  }

  /** Where the line or column sits, and its distance to what is around it. */
  private place(): string {
    const { besideWords, before, leaving, keepsSpace } = this.props;
    // Cut off where the results end, so it can't cover or push the footer.
    const loose =
      "top-[min(var(--top),100%)] max-h-[calc(100%-var(--top))] overflow-y-hidden";
    const looseColumn =
      "min-[842px]:absolute min-[842px]:top-[min(var(--top),100%)] min-[842px]:right-0 min-[842px]:m-0 min-[842px]:max-h-[calc(100%-var(--top))] min-[842px]:w-[142px] min-[842px]:overflow-x-visible min-[842px]:overflow-y-clip";
    if (leaving && !keepsSpace) {
      return `absolute inset-x-0 ${loose} min-[842px]:left-auto ${looseColumn}`;
    }
    // The line: 32 px below the section before it, and the next section's own
    // 38 px margin is taken back, so its heading follows the line directly.
    const line = before > 0 ? "mt-8 -mb-[38px]" : "";
    if (leaving) return `${line} ${looseColumn}`;
    // The column: the middle of a 50 px tab level with the middle of the
    // 34.5 px heading, which is 38 px down unless its section is the first.
    const column = !besideWords
      ? "min-[842px]:mt-0"
      : before > 0
        ? "min-[842px]:mt-[30.25px]"
        : "min-[842px]:-mt-[7.75px]";
    return `${line} min-[842px]:col-start-3 min-[842px]:mb-0 min-[842px]:self-start min-[842px]:[grid-row:var(--row)/-1] min-[842px]:overflow-visible ${column}`;
  }

  render() {
    const { tabs, onPick, before, leaving, besideWords } = this.props;
    return (
      <nav
        ref={this.nav}
        aria-label="Jump to a language"
        inert={leaving}
        className={`flex shrink-0 gap-0.5 overflow-x-auto px-[clamp(20px,3vw,40px)] pt-1.5 pb-6 font-sans min-[842px]:min-w-0 min-[842px]:flex-col min-[842px]:px-0 min-[842px]:pb-0 ${
          besideWords ? "min-[842px]:pt-0" : "min-[842px]:pt-0.5"
        } ${this.place()}`}
        style={{ "--row": before + 1 } as React.CSSProperties}
      >
        {tabs.map(({ key, label, endonym, dir, isGreen }) => (
          <button
            key={key}
            type="button"
            data-move={`tab-${key}`}
            onClick={() => onPick(key)}
            className={`flex min-h-[50px] shrink-0 cursor-pointer flex-col items-start justify-center rounded-md px-3.5 py-[3px] text-left text-[15px] leading-tight hover:text-name-ink min-[842px]:rounded-l-[25px] min-[842px]:rounded-r-none min-[842px]:pr-2.5 min-[842px]:pl-5 ${
              isGreen ? "bg-name-bg" : "bg-word-tab"
            }`}
          >
            <span className="font-semibold">{label}</span>
            {endonym && (
              <span dir={dir} className="font-serif text-mute">
                {endonym}
              </span>
            )}
          </button>
        ))}
      </nav>
    );
  }
}
