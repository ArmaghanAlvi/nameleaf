// Moves what is on screen from its old place to its new one when the page
// changes. Plain DOM: it knows nothing about the views.
//
//   data-move="id"   An item. The id must be unique on the page, and mean the
//                    same thing before and after the change.
//   data-move-box    An item that only holds other items. Its copy is empty.
//   data-move-path="id"
//                    An item that is an SVG path. Its numbers are interpolated,
//                    if the old and the new path have the same commands and the
//                    item with this id, where the line ends, slides too.
//   data-move-clip   A scroll box. Copies of what is in it are cut off at its
//                    edges.
//   data-move-focus="id"
//                    A button that is not an item, but can take the focus from
//                    one that left.
//   data-move-area   The results. Copies of what left are put in here.
//
// The page itself is always in its final state. Animations only cover it while
// they run, so ending or losing one at any moment leaves the right page.
//
// What is drawn by numbers, such as Map and Wheel, moves through a Mover.
import { flushSync } from "react-dom";
import { slidePath } from "./paths";
import {
  ARRIVE,
  isCalm,
  LEAVE_MS,
  MOVEMENT_MS,
  NEAR_PX,
  play,
  SLIDE,
} from "./timing";

type Item = HTMLElement | SVGElement;

interface Look {
  el: Item;
  /** In the window, as it looked, with any movement in progress. */
  rect: DOMRect;
  opacity: number;
  /** Set for items near the window, as a copy has no parent to inherit from. */
  text: Partial<CSSStyleDeclaration> | null;
  /** Being animated by other code, such as the language tabs' wave. */
  busy: boolean;
  /** The item around it. */
  parent: string | undefined;
  /** What is visible of the scroll box it is in. */
  clip: DOMRect | null;
  /** SVG items: where the whole drawing is. */
  svg: { el: SVGSVGElement; rect: DOMRect } | null;
  path: { d: string; stroke: string } | null;
}

interface Copy {
  el: Item;
  fade: Animation;
}

const INHERITED = [
  "color",
  "fontFamily",
  "fontSize",
  "fontStyle",
  "fontWeight",
  "lineHeight",
  "listStyleType",
  "textAlign",
] as const;
const INHERITED_SVG = ["fill", "stroke", "strokeWidth", "strokeLinecap"] as const;

/**
 * What a change can move. "page": everything. "around": all but the results,
 * which fade meanwhile. "below": everything, by as much as the results' top
 * moves, because a selector changed its width and the row wrapped.
 */
type Scope = "page" | "around" | "below";

/** The animations of the movement in progress. */
let running = new Set<Animation>();
/** What is fading out, by item. */
const copies = new Map<string, Copy>();
/** Holds the copies. Exists only during a movement. */
let layer: HTMLElement | null = null;
/** Where the page was scrolled to when the layer was at 0, 0. */
const origin = { x: 0, y: 0 };
let timer: ReturnType<typeof setTimeout> | undefined;
/** Between the start and the end of a movement that the results are part of. */
let moving = false;
const listeners = new Set<() => void>();

/** A path on its way, one frame at a time. */
interface Tween {
  el: Item;
  at(progress: number): string;
  target: string;
  /** What was written last. Anything else means React has drawn it again. */
  last: string;
}
let tweens: Tween[] = [];
let tweenFrame = 0;
/** An animation of nothing, with the timing of everything that slides. */
let clock: Animation | null = null;
/** Undoes the styles that a movement needs. */
let undo: (() => void)[] = [];

export interface MoveTools {
  run(
    el: Element,
    frames: PropertyIndexedKeyframes,
    timing: KeyframeAnimationOptions
  ): void;
  /** Sets a path's `d` in every frame, and to `target` at the end. */
  tween(el: Item, at: (progress: number) => string, target: string): void;
  style(el: Item, name: string, value: string): void;
  /** Fades `el` out at a place in the window, cut off at the edges of `clip`. */
  fadeOut(el: Item, rect: DOMRect, clip: DOMRect): void;
  /** An item that fades in, with all that is in it. */
  isNew(item: Element): boolean;
}

/** Reads the old state when called, just before a change. */
export type Mover = () => {
  /** The item the drawing is in. */
  region: Element;
  /** How far down the change moved what the visitor was looking at. */
  offset(): number | null;
  /** Called after the change, if the region is gone too. */
  animate(tools: MoveTools): void;
};
const movers = new Set<Mover>();
export function addMover(mover: Mover): () => void {
  movers.add(mover);
  return () => void movers.delete(mover);
}

/** How far the movement in progress is, as eased. 1 if there is none. */
export const movementProgress = () =>
  clock?.effect?.getComputedTiming().progress ?? 1;

/**
 * True while results are away from their places, when measuring them gives
 * wrong answers. Not while only what is around them moves, in a view change.
 * `afterMovement` tells when that is over.
 */
export const isMoving = () => moving;
export function afterMovement(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

const areaOf = () => document.querySelector<HTMLElement>("[data-move-area]");

const isNear = (r: DOMRect, dx = 0, dy = 0) =>
  r.bottom + dy > -NEAR_PX &&
  r.top + dy < innerHeight + NEAR_PX &&
  r.right + dx > -NEAR_PX &&
  r.left + dx < innerWidth + NEAR_PX;

const isBusy = (el: Element) =>
  el.getAnimations().some((animation) => !running.has(animation));

/** Ends a movement at once: everything is in its place, and no copy is left. */
export function finishMovement() {
  clearTimeout(timer);
  endTweens();
  clock = null;
  undo.forEach((restore) => restore());
  undo = [];
  const old = running;
  running = new Set();
  old.forEach((animation) => animation.cancel());
  copies.clear();
  layer?.remove();
  layer = null;
  removeEventListener("scroll", followScroll);
  removeEventListener("resize", finishMovement);
  document.removeEventListener("visibilitychange", finishMovement);
  setScrollAnchoring(true);
  setPageEnd(false);
  if (moving) {
    moving = false;
    listeners.forEach((listener) => listener());
  }
}

/** Puts every path in its final form. */
function endTweens() {
  cancelAnimationFrame(tweenFrame);
  for (const { el, last, target } of tweens) {
    if (el.getAttribute("d") === last) el.setAttribute("d", target);
  }
  tweens = [];
}

/**
 * Moves the paths in step with the items: both go by the progress of an
 * animation with the same timing, so a line can't drift from its word.
 */
function runTweens() {
  const step = () => {
    const progress = movementProgress();
    for (const tween of tweens) {
      const { el } = tween;
      if (el.getAttribute("d") !== tween.last) continue;
      el.setAttribute("d", tween.at(progress));
      // As the browser gives it back.
      tween.last = el.getAttribute("d")!;
    }
    if (clock?.playState === "running") tweenFrame = requestAnimationFrame(step);
  };
  step();
}

/** Copies scroll with the page, although their layer is fixed to the window. */
function followScroll() {
  if (!layer) return;
  layer.style.transform = `translate(${origin.x - scrollX}px,${origin.y - scrollY}px)`;
}

/** Styles on the page itself, for as long as a movement runs. */
function setPageStyles(el: Item, styles: Record<string, string | null>) {
  for (const [name, value] of Object.entries(styles)) {
    if (value === null) el.style.removeProperty(name);
    else el.style.setProperty(name, value);
  }
  if (!el.getAttribute("style")) el.removeAttribute("style");
}

/** Off while this module keeps the page's place, or both would correct it. */
const setScrollAnchoring = (on: boolean) =>
  setPageStyles(document.documentElement, {
    "overflow-anchor": on ? null : "none",
  });

/**
 * Keeps the page's size while items slide up from below its new end: what is
 * past the end is cut off. Not when something else reaches past the end, such
 * as the languages panel on a short page, which must stay whole.
 */
function setPageEnd(fixed: boolean) {
  const { documentElement: root, body } = document;
  setPageStyles(root, { overflow: null });
  setPageStyles(body, { overflow: null });
  const boxes = document.querySelectorAll<HTMLElement>("[data-move-clip]");
  for (const box of boxes) {
    setPageStyles(box, { "overflow-x": null, "overflow-y": null });
    // What slides in from outside would give it a scroll bar for a moment.
    if (fixed && box.scrollHeight <= box.clientHeight) {
      setPageStyles(box, { "overflow-y": "hidden" });
    }
    if (fixed && box.scrollWidth <= box.clientWidth) {
      setPageStyles(box, { "overflow-x": "hidden" });
    }
  }
  if (!fixed || root.scrollHeight > Math.ceil(body.getBoundingClientRect().height)) {
    return;
  }
  // With a value of its own on the root, the body's applies to the body only.
  setPageStyles(root, { overflow: "auto" });
  setPageStyles(body, { overflow: "clip" });
}

const itemsOn = (scope: Scope) =>
  [...document.querySelectorAll<Item>("[data-move]")].filter(
    (el) => scope !== "around" || !el.closest("[data-move-area]")
  );

const parentOf = (el: Element) =>
  el.parentElement?.closest<Item>("[data-move]") ?? null;

/** Where a drawing is. Measured once, however many items are in it. */
function placesOfDrawings() {
  const known = new Map<SVGSVGElement, DOMRect>();
  return (svg: SVGSVGElement) => {
    const rect = known.get(svg) ?? svg.getBoundingClientRect();
    known.set(svg, rect);
    return rect;
  };
}

function look(scope: Scope): Map<string, Look> {
  const looks = new Map<string, Look>();
  const places = placesOfDrawings();
  for (const el of itemsOn(scope)) {
    const rect = el.getBoundingClientRect();
    const near = isNear(rect);
    const style = near ? getComputedStyle(el) : null;
    const text: Look["text"] =
      style && Object.fromEntries(INHERITED.map((name) => [name, style[name]]));
    // An open card's rows are its grid's. Its copy has no such grid.
    if (text && style?.display === "grid") {
      text.gridTemplateRows = [...el.children]
        .map((child) => `${child.getBoundingClientRect().height}px`)
        .join(" ");
    }
    const svg = el instanceof SVGElement ? el.ownerSVGElement : null;
    if (text && style && svg) {
      for (const name of INHERITED_SVG) text[name] = style[name];
    }
    looks.set(el.dataset.move!, {
      el,
      rect,
      opacity: style ? Number(style.opacity) : 1,
      text,
      busy: near && isBusy(el),
      parent: parentOf(el)?.dataset.move,
      clip: near
        ? (el.closest("[data-move-clip]")?.getBoundingClientRect() ?? null)
        : null,
      svg: svg && { el: svg, rect: places(svg) },
      path: el.hasAttribute("data-move-path")
        ? { d: el.getAttribute("d") ?? "", stroke: style?.stroke ?? "" }
        : null,
    });
  }
  return looks;
}

/** All that can have the focus, or hold something that can, in order. */
const results = () => [
  ...document.querySelectorAll<HTMLElement>(
    "[data-move-area] [data-move],[data-move-area] [data-move-focus]"
  ),
];
const idOf = (el: HTMLElement) =>
  el.dataset.move ?? `focus ${el.dataset.moveFocus}`;

/**
 * Runs `apply`, which must set React state, and draws the result at once. If
 * the focused item left, the focus goes to the nearest one that stayed, or to
 * the results themselves. Never to the search box: that opens its list.
 */
export function applyNow(apply: () => void) {
  const focused = document.activeElement;
  const area = areaOf();
  const inside = !!focused && focused !== area && !!area?.contains(focused);
  let order: string[] = [];
  let at = 0;
  if (inside) {
    const item = focused.closest<HTMLElement>("[data-move],[data-move-focus]");
    order = results().map(idOf);
    at = item ? order.indexOf(idOf(item)) : 0;
  }

  flushSync(apply);

  // Still focused, or something new has taken the focus.
  if (!inside || focused.isConnected || document.activeElement !== document.body) {
    return;
  }
  const now = new Map(results().map((el) => [idOf(el), el]));
  for (const id of [...order.slice(at), ...order.slice(0, at).reverse()]) {
    const el = now.get(id);
    // The language tabs are items too, but not results.
    if (!el || el.hasAttribute("data-move-box") || el.closest("nav")) continue;
    const target = el.matches("button") ? el : el.querySelector("button");
    if (!target) continue;
    target.focus({ preventScroll: true });
    return;
  }
  areaOf()?.focus({ preventScroll: true });
}

/**
 * Runs `apply`, which must set React state, and moves what is on screen to its
 * new place. A movement in progress goes on from where everything is now.
 */
export function move(apply: () => void, scope: Scope = "page") {
  if (isCalm()) {
    finishMovement();
    const isReading =
      scope === "page" && (areaOf()?.getBoundingClientRect().top ?? 0) < 0;
    const before = isReading ? look(scope) : null;
    const drawings = isReading ? [...movers].map((mover) => mover()) : [];
    if (isReading) setScrollAnchoring(false);
    try {
      applyNow(apply);
      if (before) keepPlace(before, drawings);
    } finally {
      setScrollAnchoring(true);
    }
    return;
  }

  const before = look(scope);
  const scrolled = { x: scrollX, y: scrollY };
  const area = areaOf();
  const top = area?.getBoundingClientRect().top ?? 0;
  if (scope === "below") {
    applyNow(apply);
    // Nearly always: a movement in progress is left alone.
    if (Math.abs((areaOf()?.getBoundingClientRect().top ?? 0) - top) < 1) return;
    apply = () => {};
  }
  if (scope === "around") [...copies.keys()].forEach(dropCopy);
  const drawings = scope === "around" ? [] : [...movers].map((mover) => mover());
  // Copies that are still fading count as the old look of their item.
  for (const [id, { el }] of copies) {
    const opacity = Number(getComputedStyle(el).opacity);
    if (before.has(id) || opacity < 0.02) continue;
    before.set(id, {
      el,
      rect: el.getBoundingClientRect(),
      opacity,
      text: null,
      busy: false,
      parent: undefined,
      clip: null,
      svg: null,
      path: null,
    });
  }
  const fading = new Set([...copies].map(([, copy]) => copy.fade));
  for (const animation of running) {
    if (fading.has(animation)) continue;
    running.delete(animation);
    animation.cancel();
  }
  // A view that opens at a row still needs the browser's, while fonts load.
  setScrollAnchoring(scope === "around");
  endTweens();
  clock = null;
  undo.forEach((restore) => restore());
  undo = [];
  const wasMoving = moving;
  moving = false;

  try {
    applyNow(apply);
    if (top < 0 && scope === "page") keepPlace(before, drawings);
    // Copies stay where they are in the window, however the page scrolled.
    origin.x += scrollX - scrolled.x;
    origin.y += scrollY - scrolled.y;
    followScroll();
    setPageEnd(true);
    moving = scope !== "around";
    if (wasMoving && !moving) listeners.forEach((listener) => listener());
    animate(before, scope, drawings);
    clearTimeout(timer);
    // Not the animations' own end: cleaning up must not depend on them.
    timer = setTimeout(finishMovement, MOVEMENT_MS + 40);
    addEventListener("scroll", followScroll, { passive: true });
    addEventListener("resize", finishMovement);
    document.addEventListener("visibilitychange", finishMovement);
  } catch (error) {
    finishMovement();
    throw error;
  }
}

/**
 * Scrolls so that the first result in view that is still there stays put. Goes
 * by the innermost items: a language's row stays while the words in it move.
 */
function keepPlace(
  before: Map<string, Look>,
  drawings: ReturnType<Mover>[]
) {
  for (const el of document.querySelectorAll<HTMLElement>(
    "[data-move-area] [data-move]"
  )) {
    const was = before.get(el.dataset.move!)?.rect;
    if (!was || was.bottom <= 0 || was.top >= innerHeight) continue;
    const drawing = drawings.find(({ region }) => region === el);
    if (
      !drawing &&
      (!(el instanceof HTMLElement) || el.querySelector("[data-move]"))
    ) {
      continue;
    }
    const off = drawing
      ? drawing.offset()
      : el.getBoundingClientRect().top - was.top;
    if (off === null) continue;
    if (Math.abs(off) >= 1) scrollBy({ top: off, behavior: "instant" });
    return;
  }
}

function animate(
  before: Map<string, Look>,
  scope: Scope,
  drawings: ReturnType<Mover>[]
) {
  const run = (
    el: Element,
    frames: PropertyIndexedKeyframes,
    timing: KeyframeAnimationOptions
  ) => {
    const animation = play(el, frames, { fill: "backwards", ...timing });
    if (animation) running.add(animation);
  };

  // All places first, then all animations: one layout, not one per item.
  const places = placesOfDrawings();
  const items = itemsOn(scope).map((el) => ({
    el,
    path: el.hasAttribute("data-move-path")
      ? {
          d: el.getAttribute("d") ?? "",
          stroke: getComputedStyle(el).stroke,
          svg: places((el as SVGElement).ownerSVGElement!),
        }
      : null,
    id: el.dataset.move!,
    rect: el.getBoundingClientRect(),
    busy: isBusy(el),
  }));

  const elements = new Map(items.map(({ id, el }) => [id, el]));
  /** How far from its place each moving item starts, for the items inside it. */
  const starts = new Map<Element, { x: number; y: number }>();
  const seen = new Set<string>();
  /** New items, which fade in with all that is in them. */
  const fading = new Set<Element>();
  /** Items with a copy that fades out, with all that was in them. */
  const copied = new Set<string>();
  const leave = (id: string, was: Look) => {
    if (was.parent !== undefined && copied.has(was.parent)) copied.add(id);
    else {
      addCopy(id, was);
      if (!was.el.hasAttribute("data-move-box")) copied.add(id);
    }
  };
  // Lines last: they do as the item at their end does.
  const inOrder = [
    ...items.filter((item) => !item.path),
    ...items.filter((item) => item.path),
  ];
  for (const { el, id, rect, busy, path } of inOrder) {
    seen.add(id);
    const was = before.get(id);
    if (busy || was?.busy) continue;

    // An item inside one that moves is carried along.
    const box = parentOf(el);
    const isBox = el.hasAttribute("data-move-box");
    if (box && fading.has(box) && !box.hasAttribute("data-move-box")) {
      fading.add(el);
      if (was) leave(id, was);
      continue;
    }
    const carried = (box && starts.get(box)) || { x: 0, y: 0 };
    const dx = was ? was.rect.left - rect.left : 0;
    const dy = was ? was.rect.top - rect.top : 0;
    const isSeen =
      isNear(rect) || isNear(rect, carried.x, carried.y) || (was && isNear(was.rect));
    if (!isSeen) {
      starts.set(el, carried);
      continue;
    }

    if (path) {
      movePath(el, id, path, was, carried);
      continue;
    }

    const stays = was && Math.hypot(dx, dy) <= innerHeight;
    const from = stays ? { x: dx, y: dy } : { x: 0, y: 0 };
    starts.set(el, from);
    slide(el, from.x - carried.x, from.y - carried.y);
    if (stays) {
      dropCopy(id);
      if (was.opacity < 1) {
        run(el, { opacity: [was.opacity, 1] }, { duration: ARRIVE.duration });
      }
    } else {
      if (was) leave(id, was);
      const withBox = !!box && fading.has(box);
      // Not if an item in it was on screen before: that one stays visible.
      const holdsOld =
        isBox &&
        [...el.querySelectorAll<Item>("[data-move]")].some(
          (item) => before.get(item.dataset.move!)?.text
        );
      if (withBox || !holdsOld) fading.add(el);
      if (!withBox && !holdsOld) run(el, { opacity: [0, 1] }, ARRIVE);
    }
  }
  // In the page's order, so an item comes before what was in it.
  for (const [id, was] of before) {
    if (!seen.has(id) && !was.busy) leave(id, was);
  }

  for (const drawing of drawings) {
    drawing.animate({
      run,
      tween,
      style(el, name, value) {
        setPageStyles(el, { [name]: value });
        undo.push(() => setPageStyles(el, { [name]: null }));
      },
      fadeOut: (el, rect, clip) =>
        addGhost(`drawing ${++ghostCount}`, el, rect, clip, 1),
      isNew: (item) => fading.has(item),
    });
  }

  const area = areaOf();
  if (area && (tweens.length > 0 || drawings.length > 0)) {
    clock = play(area, [], { ...SLIDE, fill: "both" });
    if (clock) running.add(clock);
  }
  if (clock) runTweens();
  else endTweens();

  function tween(el: Item, at: Tween["at"], target: string) {
    tweens.push({ el, at, target, last: el.getAttribute("d") ?? "" });
  }

  function slide(el: Item, x: number, y: number) {
    if (Math.abs(x) < 0.1 && Math.abs(y) < 0.1) return;
    run(el, { transform: [`translate(${x}px,${y}px)`, "translate(0,0)"] }, SLIDE);
  }

  function movePath(
    el: Item,
    id: string,
    now: { d: string; stroke: string; svg: DOMRect },
    was: Look | undefined,
    carried: { x: number; y: number }
  ) {
    const old = was?.path;
    const end = elements.get(el.dataset.movePath!);
    // The drawing itself may have moved, by more or less than what carries it.
    const from = was?.svg?.rect ?? now.svg;
    const x = from.left - now.svg.left - carried.x;
    const y = from.top - now.svg.top - carried.y;
    const at =
      old && !(end && fading.has(end))
        ? slidePath(old.d, now.d, (p) => ({ x: p.x + x, y: p.y + y }))
        : null;
    if (!old || !at) {
      if (was) leave(id, was);
      const box = parentOf(el);
      if (!box || !fading.has(box)) {
        // In its place from the start, as new words are.
        slide(el, -carried.x, -carried.y);
        run(el, { opacity: [0, 1] }, ARRIVE);
      }
      return;
    }
    if (was.opacity < 1) {
      run(el, { opacity: [was.opacity, 1] }, { duration: ARRIVE.duration });
    }
    if (old.stroke && old.stroke !== now.stroke) {
      run(el, { stroke: [old.stroke, now.stroke] }, SLIDE);
    }
    if (old.d !== now.d || Math.abs(x) >= 0.1 || Math.abs(y) >= 0.1) {
      tween(el, at, now.d);
    }
  }
}

function dropCopy(id: string) {
  const copy = copies.get(id);
  if (!copy) return;
  running.delete(copy.fade);
  copy.fade.cancel();
  copy.el.remove();
  copies.delete(id);
}

/** Fades an item out where it was, although the page no longer has it there. */
function addCopy(id: string, was: Look) {
  const { el, opacity, text, svg, clip } = was;
  const rect = svg?.rect ?? was.rect;
  if (copies.get(id)?.el === el || !text || !isNear(was.rect)) return;
  // React has let go of an element that left, but it is still as it looked.
  const part = el.cloneNode(!el.hasAttribute("data-move-box")) as Item;
  // As it was last drawn, perhaps on its way.
  if (was.path) part.setAttribute("d", was.path.d);
  let copy = part;
  if (svg) {
    // A shape needs its drawing around it, which is otherwise empty.
    copy = svg.el.cloneNode(false) as SVGSVGElement;
    copy.append(part);
    Object.assign(part.style, text);
    copy.style.overflow = "visible";
  }
  for (const part of [copy, ...copy.querySelectorAll("*")]) {
    for (const name of ["id", "data-move", "data-move-box", "data-move-path", "aria-controls"]) {
      part.removeAttribute(name);
    }
  }
  if (!svg) Object.assign(copy.style, text);
  addGhost(id, copy, rect, clip, opacity);
}

let ghostCount = 0;

/** Puts a copy in the layer, over where its item was, and fades it out. */
function addGhost(
  id: string,
  copy: Item,
  rect: DOMRect,
  clip: DOMRect | null,
  opacity: number
) {
  const area = areaOf();
  if (!area) return;
  if (!layer) {
    layer = document.createElement("div");
    layer.inert = true;
    layer.ariaHidden = "true";
    layer.dataset.moveLayer = "";
    layer.style.cssText =
      "position:fixed;inset:0;overflow:visible;pointer-events:none";
    origin.x = scrollX;
    origin.y = scrollY;
    area.append(layer);
  }
  if (clip) {
    const cut = [
      clip.top - rect.top,
      rect.right - clip.right,
      rect.bottom - clip.bottom,
      clip.left - rect.left,
    ];
    copy.style.clipPath = `inset(${cut.map((n) => `${n}px`).join(" ")})`;
  }
  Object.assign(copy.style, {
    position: "absolute",
    boxSizing: "border-box",
    margin: "0",
    left: `${rect.left + scrollX - origin.x}px`,
    top: `${rect.top + scrollY - origin.y}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
  });
  dropCopy(id);
  layer.append(copy);
  const fade = play(copy, [{ opacity }, { opacity: 0 }], {
    duration: LEAVE_MS,
    fill: "forwards",
  });
  if (!fade) {
    copy.remove();
    return;
  }
  running.add(fade);
  copies.set(id, { el: copy, fade });
}
