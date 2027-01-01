// Zooming and moving around in the Wheel. Plain DOM: React draws the wheel and
// this decides how large it is and which part of it shows.
//
//   box     What shows. Scrolls by itself when the wheel is larger than fitted.
//   paper   What scrolls: the wheel and the space around it.
//   sheet   The wheel, in its real size. A `transform` covers it only during a
//           gesture or a step, so text is sharp at rest and ending or losing
//           an animation at any moment leaves the right page.
//
// The space around the wheel is always that of the fitted wheel. So there is
// nothing to scroll when it is fitted, and zooming in at any point of a fitted
// wheel never meets an edge that would push that point away.
import { finishMovement } from "../motion/movement";
import { isCalm, play } from "../motion/timing";
import type { Hit, TreeDrawing } from "./layout-shared";

/** One press of a button. */
const STEP = 1.6;
const STEP_MS = 200;
/** The most that one event of a scroll wheel changes: one click of a mouse's. */
const WHEEL_STEP = 1.25;
/** A pinch on a trackpad ends this long after its last event. */
const WHEEL_END_MS = 150;
/** The largest scale, measured against reading size or the fitted wheel. */
const MOST = 1.5;

const SMALLEST_BOX = 420;
/** Left free between the box and the bottom of the window. */
const BELOW_BOX = 16;

/** Two taps are a double-tap within this time and distance. */
const DOUBLE_TAP_MS = 350;
const DOUBLE_TAP_PX = 30;

/** Words smaller than this on screen are also found by a near miss. */
const SMALL_WORD_PX = 10;
const WORD_UNITS = 16.5;
const NEAR_MISS_PX = 12;
/** Another word must be closer by this much, so two can't take turns. */
const STICKY_PX = 1;

interface Point {
  x: number;
  y: number;
}

/** Where the wheel's top left corner is in the box, and px per drawing unit. */
interface Place extends Point {
  scale: number;
}

/** What the buttons need to know. */
export type ZoomLimit = "fitted" | "between" | "largest";

interface Elements {
  /** Around the box and the buttons. */
  root: HTMLElement;
  box: HTMLElement;
  paper: HTMLElement;
  sheet: HTMLElement;
  buttons: HTMLElement;
}

interface Callbacks {
  drawing(): TreeDrawing;
  /** Px per drawing unit for comfortable reading, in a box of this width. */
  readingScale(boxWidth: number): number;
  /** A zoom starts. */
  onStart(): void;
  onLimit(limit: ZoomLimit): void;
}

const clamp = (v: number, low: number, high: number) =>
  Math.max(low, Math.min(high, v));

/** Where a word's box starts, in drawing units. */
const startOf = (hit: Hit): Point => ({ x: hit.x, y: hit.y + hit.h / 2 });

/** The middle of a word's box, in drawing units. */
const middleOf = (hit: Hit): Point => {
  const turn = (hit.rotate * Math.PI) / 180;
  return {
    x: hit.x + (Math.cos(turn) * hit.w) / 2,
    y: hit.y + hit.h / 2 + (Math.sin(turn) * hit.w) / 2,
  };
};

/** From a point to a word's box, in drawing units. 0 inside it. */
function distanceTo(hit: Hit, { x, y }: Point): number {
  const turn = (hit.rotate * Math.PI) / 180;
  const dx = x - hit.x;
  const dy = y - (hit.y + hit.h / 2);
  const along = dx * Math.cos(turn) + dy * Math.sin(turn);
  const across = dy * Math.cos(turn) - dx * Math.sin(turn);
  return Math.hypot(
    Math.max(-along, 0, along - hit.w),
    Math.max(Math.abs(across) - hit.h / 2, 0)
  );
}

export class Zoom {
  /** As the sheet is laid out now. */
  private drawing: TreeDrawing;
  private width = 0;
  private height = 0;
  /** Side of the fitted wheel, in px. */
  private side = 0;
  /** In decimals, which a scroll position may not keep. */
  private at: Place = { x: 0, y: 0, scale: 1 };
  private isFitted = true;
  /** The scale the sheet has without its transform. */
  private laidScale = 1;
  /** The scroll position as the browser took it. */
  private scroll: Point = { x: 0, y: 0 };

  private step: Animation | null = null;
  private stepTimer: ReturnType<typeof setTimeout> | undefined;
  private gesture: "wheel" | "fingers" | "safari" | null = null;
  private wheelTimer: ReturnType<typeof setTimeout> | undefined;
  /** Where a pinch began: the wheel, and the fingers. */
  private pinch: { from: Place; middle: Point; spread: number } | null = null;
  /** The fingers as they were last seen. */
  private fingers: { middle: Point; spread: number } | null = null;
  private touches = 0;
  /** Where a single finger last came down. */
  private touchedAt: Point | null = null;
  private lastTap: (Point & { time: number }) | null = null;

  private cleanup = new AbortController();
  private observer: ResizeObserver;

  constructor(
    private el: Elements,
    private on: Callbacks
  ) {
    this.drawing = on.drawing();
    this.measure(true);
    this.layOut();

    const { signal } = this.cleanup;
    const { root, box } = el;
    const active = { passive: false, signal };
    // Not React's: those are passive, and could not keep the browser from
    // zooming the whole page.
    root.addEventListener("wheel", this.onWheel, active);
    for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
      root.addEventListener(type, this.onSafariGesture, active);
    }
    box.addEventListener("touchstart", this.onTouch, active);
    box.addEventListener("touchmove", this.onTouch, active);
    box.addEventListener("touchend", this.onTouch, active);
    box.addEventListener("touchcancel", this.onTouch, active);
    box.addEventListener("scroll", this.readScroll, { passive: true, signal });
    addEventListener("resize", this.onResize, { signal });
    // A scroll bar of the page that comes or goes changes the width too.
    this.observer = new ResizeObserver(() => {
      if (Math.abs(box.getBoundingClientRect().width - this.width) > 0.5) {
        this.onResize();
      }
    });
    this.observer.observe(box);
  }

  destroy() {
    this.cleanup.abort();
    this.observer.disconnect();
    clearTimeout(this.wheelTimer);
    this.endStep();
  }

  /** While this is true, words are not where their buttons say. */
  get isBusy() {
    return this.step !== null || this.gesture !== null;
  }

  get canDrag() {
    return !this.isFitted;
  }

  /** One press of a button or key: around the middle of the view. */
  press(what: "in" | "out" | "whole") {
    const scale = {
      in: this.at.scale * STEP,
      out: this.at.scale / STEP,
      whole: this.least,
    }[what];
    this.stepTo(scale, { x: this.width / 2, y: this.height / 2 });
  }

  /** Double-click or double-tap, at a point in the window. */
  toggle(clientX: number, clientY: number) {
    const reading = this.on.readingScale(this.width);
    const closer = reading > this.least * 1.05 ? reading : this.most;
    this.stepTo(
      this.isFitted ? closer : this.least,
      this.inBox({ x: clientX, y: clientY })
    );
  }

  /** A tap. True if it was the second of a double-tap, which zooms. */
  tap(clientX: number, clientY: number): boolean {
    // A browser may move a tap's click onto the word next to it. On a large
    // wheel, that would zoom to another spot than the one tapped.
    const touch = this.touchedAt;
    if (touch && Math.hypot(clientX - touch.x, clientY - touch.y) < DOUBLE_TAP_PX) {
      clientX = touch.x;
      clientY = touch.y;
    }
    const last = this.lastTap;
    const time = performance.now();
    const isSecond =
      last !== null &&
      time - last.time < DOUBLE_TAP_MS &&
      Math.hypot(clientX - last.x, clientY - last.y) < DOUBLE_TAP_PX;
    this.lastTap = isSecond ? null : { x: clientX, y: clientY, time };
    if (isSecond) this.toggle(clientX, clientY);
    return isSecond;
  }

  /**
   * The word for a pointer that hits none: the nearest one close by, where
   * words are too small to aim at. `old` is the one it had last.
   */
  nearMiss(clientX: number, clientY: number, old: number | null): number | null {
    if (this.at.scale * WORD_UNITS >= SMALL_WORD_PX) return null;
    const point = this.toUnits(this.inBox({ x: clientX, y: clientY }), this.at);
    const { hits } = this.drawing;
    const pxTo = (hit: Hit) => distanceTo(hit, point) * this.at.scale;
    let best: number | null = null;
    let least = NEAR_MISS_PX;
    hits.forEach((hit, index) => {
      if (hit.target.kind !== "result") return;
      const distance = pxTo(hit);
      if (distance <= least) {
        least = distance;
        best = index;
      }
    });
    if (best !== null && old !== null && hits[old]?.target.kind === "result") {
      const distance = pxTo(hits[old]);
      if (distance <= NEAR_MISS_PX && distance < least + STICKY_PX) return old;
    }
    return best;
  }

  /**
   * React has drawn another wheel. A fitted one stays fitted. Otherwise the
   * scale stays, and the word nearest the middle of the view that is still
   * there keeps its place.
   */
  redraw(isNewSearch: boolean) {
    const old = this.drawing;
    const drawing = this.on.drawing();
    if (drawing === old && !isNewSearch) return;
    this.endStep();
    this.readScroll();
    const middle = { x: this.width / 2, y: this.height / 2 };
    const anchor = this.isFitted ? null : this.anchorIn(old, drawing, middle);
    const was = this.at;
    this.drawing = drawing;
    this.measure(isNewSearch);
    if (anchor) {
      const scale = clamp(was.scale, this.least, this.most);
      this.at = {
        scale,
        x: anchor.shown.x - (anchor.now.x - drawing.minX) * scale,
        y: anchor.shown.y - (anchor.now.y - drawing.minY) * scale,
      };
    }
    this.layOut();
    this.restartPinch();
  }

  /** A point that the two drawings share, and where it shows in the box. */
  private anchorIn(old: TreeDrawing, drawing: TreeDrawing, middle: Point) {
    const places = new Map(
      drawing.hits
        .filter((hit) => hit.target.kind === "result")
        .map((hit) => [hit.key, hit])
    );
    let best: { shown: Point; now: Point } | null = null;
    let least = Infinity;
    for (const hit of old.hits) {
      const now = places.get(hit.key);
      if (!now) continue;
      const shown = this.toBox(middleOf(hit), this.at, old);
      const isSeen =
        shown.x >= 0 &&
        shown.x <= this.width &&
        shown.y >= 0 &&
        shown.y <= this.height;
      const distance = Math.hypot(shown.x - middle.x, shown.y - middle.y);
      if (!isSeen || distance >= least) continue;
      least = distance;
      // By where it starts: its width may be an estimate until fonts load.
      best = { shown: this.toBox(startOf(hit), this.at, old), now: startOf(now) };
    }
    return (
      best ?? { shown: this.toBox(old.pivot, this.at, old), now: drawing.pivot }
    );
  }

  private onResize = () => {
    const middle = { x: this.width / 2, y: this.height / 2 };
    const point = this.toUnits(middle, this.at);
    const old = { width: this.width, height: this.height };
    this.measure(true);
    if (old.width === this.width && old.height === this.height) return;
    this.endStep();
    if (!this.isFitted) {
      const scale = clamp(this.at.scale, this.least, this.most);
      const { minX, minY } = this.drawing;
      this.at = {
        scale,
        x: this.width / 2 - (point.x - minX) * scale,
        y: this.height / 2 - (point.y - minY) * scale,
      };
    }
    this.layOut();
    this.restartPinch();
  };

  /**
   * The sizes of the box and of the fitted wheel. The box's height is measured
   * anew only if `withHeight`: what is above it may be there for a moment.
   */
  private measure(withHeight: boolean) {
    const { root, box, buttons } = this.el;
    const width = box.getBoundingClientRect().width;
    if (withHeight) {
      // By its offset in the root, which doesn't slide in a movement.
      const top =
        root.getBoundingClientRect().top + scrollY + box.offsetTop + BELOW_BOX;
      // `svh`, or the wheel would change size when a phone's bar hides.
      box.style.height = `max(${Math.min(SMALLEST_BOX, width)}px, calc(100svh - ${Math.ceil(top)}px))`;
    }
    this.width = width;
    this.height = box.getBoundingClientRect().height;

    // As large as fits, clear of the buttons in the corner.
    this.side = Math.min(this.width, this.height);
    for (const button of buttons.querySelectorAll("button")) {
      const left = buttons.offsetLeft - box.offsetLeft + button.offsetLeft;
      const bottom =
        buttons.offsetTop - box.offsetTop + button.offsetTop + button.offsetHeight;
      const away = Math.hypot(
        Math.max(0, left - this.width / 2),
        Math.max(0, this.height / 2 - bottom)
      );
      this.side = Math.min(this.side, away * 2);
    }
  }

  /** The smallest scale: the whole wheel. */
  private get least() {
    return this.side / this.drawing.width;
  }
  private get most() {
    return MOST * Math.max(this.on.readingScale(this.width), this.least);
  }
  /** Where the fitted wheel is. */
  private get margin(): Point {
    return {
      x: (this.width - this.side) / 2,
      y: (this.height - this.side) / 2,
    };
  }

  private inBox({ x, y }: Point): Point {
    const box = this.el.box.getBoundingClientRect();
    return { x: x - box.left, y: y - box.top };
  }
  private toUnits({ x, y }: Point, at: Place): Point {
    const { minX, minY } = this.drawing;
    return { x: (x - at.x) / at.scale + minX, y: (y - at.y) / at.scale + minY };
  }
  private toBox({ x, y }: Point, at: Place, { minX, minY }: TreeDrawing): Point {
    return { x: at.x + (x - minX) * at.scale, y: at.y + (y - minY) * at.scale };
  }

  /** The place where what shows at `from` shows at `to`, as far as possible. */
  private zoomed(was: Place, scale: number, from: Point, to = from): Place {
    scale = clamp(scale, this.least, this.most);
    const k = scale / was.scale;
    return this.allowed({
      scale,
      x: to.x - (from.x - was.x) * k,
      y: to.y - (from.y - was.y) * k,
    });
  }

  /** The wheel always covers the place of the fitted one. */
  private allowed({ x, y, scale }: Place): Place {
    const { margin } = this;
    const more = scale * this.drawing.width - this.side;
    return {
      scale,
      x: clamp(x, margin.x - more, margin.x),
      y: clamp(y, margin.y - more, margin.y),
    };
  }

  /** Gives the sheet its real size and place, and ends any transform. */
  private layOut() {
    const { box, paper, sheet } = this.el;
    const { margin, least } = this;
    if (this.at.scale <= least * 1.0001) this.isFitted = true;
    if (this.isFitted) this.at = { ...margin, scale: least };
    this.at = this.allowed(this.at);
    const { x, y, scale } = this.at;
    const size = scale * this.drawing.width;
    sheet.style.transform = "";
    Object.assign(sheet.style, {
      left: `${margin.x}px`,
      top: `${margin.y}px`,
      width: `${size}px`,
      height: `${size}px`,
    });
    paper.style.width = `${size + 2 * margin.x}px`;
    paper.style.height = `${size + 2 * margin.y}px`;
    this.laidScale = scale;
    // An attribute: movements set and clear the overflow in the style.
    box.toggleAttribute("data-zoomed", !this.isFitted);
    box.scrollLeft = margin.x - x;
    box.scrollTop = margin.y - y;
    this.scroll = { x: box.scrollLeft, y: box.scrollTop };
    this.tellLimit();
  }

  private tellLimit() {
    const { scale } = this.at;
    this.on.onLimit(
      scale <= this.least * 1.0001
        ? "fitted"
        : scale >= this.most * 0.9999
          ? "largest"
          : "between"
    );
  }

  /** The visitor scrolls or drags; or the browser brings a word into view. */
  private readScroll = () => {
    const { scrollLeft: x, scrollTop: y } = this.el.box;
    // During a gesture the scroll position is not where the wheel is.
    if (!this.gesture) {
      if (x !== this.scroll.x) this.at.x = this.margin.x - x;
      if (y !== this.scroll.y) this.at.y = this.margin.y - y;
    }
    this.scroll = { x, y };
  };

  /** Where the wheel is seen now, perhaps in the middle of a step. */
  private seen(): Place {
    const sheet = this.el.sheet.getBoundingClientRect();
    return {
      ...this.inBox({ x: sheet.left, y: sheet.top }),
      scale: sheet.width / this.drawing.width,
    };
  }

  private stepTo(scale: number, around: Point) {
    if (this.gesture) this.endGesture();
    this.readScroll();
    const next = this.zoomed(this.at, scale, around);
    if (Math.abs(next.scale / this.at.scale - 1) < 0.0001) return;
    finishMovement();
    this.on.onStart();
    const from = this.seen();
    this.endStep();
    this.at = next;
    this.isFitted = false;
    this.layOut();
    if (isCalm()) return;
    const { x, y } = this.at;
    this.step = play(
      this.el.sheet,
      {
        transform: [
          `translate(${from.x - x}px,${from.y - y}px) scale(${from.scale / this.at.scale})`,
          "translate(0,0) scale(1)",
        ],
      },
      { duration: STEP_MS, easing: "ease-out" }
    );
    // Not the animation's own end: it may never come.
    if (this.step) this.stepTimer = setTimeout(() => this.endStep(), STEP_MS + 20);
  }

  private endStep() {
    clearTimeout(this.stepTimer);
    this.step?.cancel();
    this.step = null;
  }

  private startGesture(kind: NonNullable<Zoom["gesture"]>) {
    if (this.gesture === kind) return;
    if (this.gesture) this.endGesture();
    finishMovement();
    this.on.onStart();
    this.readScroll();
    if (this.step) {
      // Goes on from what is seen.
      this.at = this.seen();
      this.endStep();
    }
    this.gesture = kind;
    this.el.sheet.style.willChange = "transform";
  }

  /** Shows a place during a gesture, without laying anything out again. */
  private preview(at: Place) {
    this.at = at;
    this.isFitted = false;
    const x = at.x - (this.margin.x - this.scroll.x);
    const y = at.y - (this.margin.y - this.scroll.y);
    this.el.sheet.style.transform = `translate(${x}px,${y}px) scale(${at.scale / this.laidScale})`;
    this.tellLimit();
  }

  private endGesture() {
    clearTimeout(this.wheelTimer);
    this.gesture = null;
    this.pinch = null;
    this.el.sheet.style.willChange = "";
    this.layOut();
  }

  private onWheel = (event: WheelEvent) => {
    if (!event.ctrlKey && !event.metaKey) return;
    // Also at a limit, or the page would zoom from there.
    event.preventDefault();
    const unit = [1, 16, this.height][event.deltaMode] ?? 1;
    const change = clamp(
      Math.exp(-event.deltaY * unit * 0.01),
      1 / WHEEL_STEP,
      WHEEL_STEP
    );
    const scale = clamp(this.at.scale * change, this.least, this.most);
    if (scale === this.at.scale && !this.gesture) return;
    this.startGesture("wheel");
    this.preview(
      this.zoomed(
        this.at,
        this.at.scale * change,
        this.inBox({ x: event.clientX, y: event.clientY })
      )
    );
    clearTimeout(this.wheelTimer);
    this.wheelTimer = setTimeout(() => this.endGesture(), WHEEL_END_MS);
  };

  /** Safari's own events for a pinch on a trackpad. */
  private onSafariGesture = (event: Event) => {
    event.preventDefault();
    // On a touch screen they come along with the touch events.
    if (this.touches > 0) return;
    const { scale, clientX, clientY } = event as Event & {
      scale: number;
      clientX: number;
      clientY: number;
    };
    if (event.type === "gestureend") {
      if (this.gesture === "safari") this.endGesture();
      return;
    }
    this.pinchTo("safari", this.inBox({ x: clientX, y: clientY }), scale);
  };

  private onTouch = (event: TouchEvent) => {
    const { touches } = event;
    this.touches = touches.length;
    if (event.type === "touchstart" && touches.length === 1) {
      this.touchedAt = { x: touches[0].clientX, y: touches[0].clientY };
    }
    if (touches.length !== 2) {
      if (this.gesture === "fingers") this.endGesture();
      return;
    }
    // The browser is scrolling already, and keeps this gesture.
    if (!event.cancelable) return;
    event.preventDefault();
    this.lastTap = null;
    const [a, b] = touches;
    const middle = this.inBox({
      x: (a.clientX + b.clientX) / 2,
      y: (a.clientY + b.clientY) / 2,
    });
    const spread = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    this.pinchTo("fingers", middle, Math.max(spread, 1));
  };

  /** Keeps what was between the fingers between them. */
  private pinchTo(kind: "fingers" | "safari", middle: Point, spread: number) {
    this.startGesture(kind);
    this.fingers = { middle, spread };
    this.pinch ??= { from: this.at, middle, spread };
    const { from, middle: start, spread: first } = this.pinch;
    this.preview(
      this.zoomed(from, from.scale * (spread / first), start, middle)
    );
  }

  /** The wheel changed under the fingers: they go on from here. */
  private restartPinch() {
    if (this.pinch && this.fingers) {
      this.pinch = { from: this.at, ...this.fingers };
    }
  }
}
