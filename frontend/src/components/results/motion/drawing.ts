// Moves the drawings of Map and Wheel. A drawing can change its size, scale and
// scroll position together with its words, and words in Wheel turn, so this
// works from the layouts' numbers and compares places on the screen.
//
// The parts of a drawing are the elements with a `data-part`, per kind in the
// order of the layout:
//   leaf, label   at a point, perhaps turned
//   limb, rim     lines, which follow the word or language they belong to
//   trunk         a line that follows nothing
//   pivot         drawn around the pivot: the centre, its growth rings, the plate
import type { Part, TreeDrawing } from "../tree/layout-shared";
import { nearest, slidePath, turnPath, boxOf, type Point } from "./paths";
import { movementProgress, type Mover, type MoveTools } from "./movement";
import { ARRIVE, NEAR_PX, SLIDE } from "./timing";

/** Words are placed by where they start, and are at most this long. */
const TEXT_PX = 220;

/**
 * Wheel: with more words than this on the screen, all of it fades instead. A
 * fitted wheel changes its scale with every filter, and then the browser lays
 * out each word again in each frame: 20 to 30 ms for 300 of them, 45 to 90 for
 * 950.
 */
const MOST_WORDS = 400;

/** Where a drawing is in the window, and its scale. */
interface Frame {
  drawing: TreeDrawing;
  rect: DOMRect;
  scale: number;
  /** What shows of it: its scroll box. */
  box: DOMRect;
}

/** In a drawing's own units. `scale` is not 1 while the drawing's changes. */
interface Spot extends Point {
  turn: number;
  scale: number;
}

interface Drawn {
  id: string;
  el: SVGElement;
  /** The group around it, for what it inherits. */
  group: SVGElement | null;
  part: Part | null;
  /** One of the two. */
  spot: Spot | null;
  d: string | null;
  /** Drawn around the pivot, with no place of its own. */
  isPivot: boolean;
}

/** As it is on screen before a change, perhaps on its way. */
interface Was extends Drawn {
  frame: Frame;
  opacity: number;
  /** Already on its way out. */
  copy: SVGElement | null;
}

interface Moving {
  spot?: (progress: number) => Spot;
  d?: (progress: number) => string;
  /** What fades in: the part itself, or the whole drawing. */
  fader?: Element;
}

/** Parts that fade out together, in a drawing of their own. */
interface Ghost {
  svg: SVGSVGElement;
  frame: Frame;
  parts: Map<string, Was>;
}

const DEGREES = 180 / Math.PI;
const between = (a: number, b: number, progress: number) =>
  a + (b - a) * progress;

const frameOf = (region: HTMLElement, svg: SVGSVGElement, drawing: TreeDrawing) => {
  const rect = svg.getBoundingClientRect();
  return {
    drawing,
    rect,
    scale: rect.width / drawing.width,
    box: region.getBoundingClientRect(),
  };
};

const onScreen = ({ drawing, rect, scale }: Frame, { x, y }: Point): Point => ({
  x: rect.left + (x - drawing.minX) * scale,
  y: rect.top + (y - drawing.minY) * scale,
});

function partsOf(svg: SVGSVGElement, drawing: TreeDrawing): Drawn[] {
  const counts: Record<string, number> = {};
  return [...svg.querySelectorAll<SVGElement>("[data-part]")].map((el) => {
    const kind = el.dataset.part!;
    const index = (counts[kind] = (counts[kind] ?? -1) + 1);
    const parent = el.parentElement as unknown as SVGElement;
    const group = parent === svg ? null : parent;
    const drawn = { el, group, isPivot: false, spot: null, d: null };
    if (kind === "pivot" || kind === "trunk") {
      const isPivot = kind === "pivot";
      return {
        ...drawn,
        id: `${kind} ${index}`,
        part: null,
        isPivot,
        spot: isPivot ? { ...drawing.pivot, turn: 0, scale: 1 } : null,
        d: isPivot ? null : el.getAttribute("d"),
      };
    }
    const part =
      kind === "leaf"
        ? drawing.leaves[index]
        : kind === "label"
          ? drawing.labels[index]
          : kind === "rim"
            ? drawing.rim![index]
            : drawing.limbs[index];
    const id = `${kind} ${part.key} ${part.facing ?? ""}`;
    if ("d" in part) return { ...drawn, id, part, d: part.d };
    const turn = "angle" in part ? part.angle : (part.rotate ?? 0);
    return { ...drawn, id, part, spot: { x: part.x, y: part.y, turn, scale: 1 } };
  });
}

/** Close enough to the window, and to what its scroll box shows, to be seen. */
function isNear({ spot, d, isPivot }: Drawn, frame: Frame): boolean {
  if (isPivot) return true;
  const own = spot
    ? { left: spot.x, top: spot.y, right: spot.x, bottom: spot.y }
    : boxOf(d!);
  const a = onScreen(frame, { x: own.left, y: own.top });
  const b = onScreen(frame, { x: own.right, y: own.bottom });
  const room = spot ? TEXT_PX : NEAR_PX;
  const { box } = frame;
  return (
    b.x > Math.max(box.left, 0) - room &&
    a.x < Math.min(box.right, innerWidth) + room &&
    b.y > Math.max(box.top, 0) - room &&
    a.y < Math.min(box.bottom, innerHeight) + room
  );
}

/** More words to move, before or after, than a browser can in time. */
function isCrowded(was: Iterable<Was>, parts: Drawn[], frame: Frame): boolean {
  const isWord = ({ id }: Drawn) => id.startsWith("label ");
  const before = [...was].filter((old) => isWord(old) && isNear(old, old.frame));
  const after = parts.filter((part) => isWord(part) && isNear(part, frame));
  return Math.max(before.length, after.length) > MOST_WORDS;
}

/** As a CSS transform. Parts at the pivot have their place in their shape. */
const toCss = ({ x, y, turn, scale }: Spot, origin: Point | null) =>
  `translate(${x}px,${y}px) rotate(${turn}deg) scale(${scale})` +
  (origin ? ` translate(${-origin.x}px,${-origin.y}px)` : "");

/**
 * `region` is the scroll box around the drawing and an item of its own, so the
 * movement of the page is not this module's business.
 */
export function createDrawingMover(
  region: HTMLElement,
  drawingNow: () => TreeDrawing,
  onStart: () => void
): Mover {
  let moving = new Map<string, Moving>();
  let ghosts: Ghost[] = [];

  const read = () => {
    const svg = region.querySelector<SVGSVGElement>("svg[data-drawing]")!;
    const drawing = drawingNow();
    return { svg, drawing, frame: frameOf(region, svg, drawing) };
  };

  const before = () => {
    onStart();
    const { svg, drawing, frame } = read();
    const empty = svg.cloneNode(false) as SVGSVGElement;
    const progress = movementProgress();
    const was = new Map<string, Was>();
    // Still fading from the last change. Newer ones win.
    for (const ghost of ghosts) {
      const opacity = ghost.svg.isConnected
        ? Number(getComputedStyle(ghost.svg).opacity)
        : 0;
      if (opacity < 0.02) continue;
      const rect = ghost.svg.getBoundingClientRect();
      for (const [id, part] of ghost.parts) {
        if (!part.copy?.isConnected) continue;
        was.set(id, {
          ...part,
          frame: { ...ghost.frame, rect },
          opacity: opacity * part.opacity,
        });
      }
    }
    for (const drawn of partsOf(svg, drawing)) {
      const now = progress < 1 ? moving.get(drawn.id) : undefined;
      was.set(drawn.id, {
        ...drawn,
        spot: now?.spot?.(progress) ?? drawn.spot,
        d: now?.d?.(progress) ?? drawn.d,
        opacity: now?.fader ? Number(getComputedStyle(now.fader).opacity) : 1,
        frame,
        copy: null,
      });
    }

    return {
      region,
      /** How far the first word in view that is still there has moved down. */
      offset() {
        if (!region.isConnected || !region.querySelector("[data-drawing]")) {
          return null;
        }
        const next = read();
        const regionMoved = next.frame.box.top - frame.box.top;
        // A wheel stays where it is, and only what is in it turns.
        if (drawing.turns) return regionMoved;
        const places = new Map(next.drawing.labels.map((l) => [l.key, l]));
        const first = drawing.labels
          .filter((l) => l.key === l.owner && places.has(l.key))
          .map((l) => ({ key: l.key, y: onScreen(frame, l).y }))
          .filter(({ y }) => y > 0 && y < innerHeight)
          .sort((a, b) => a.y - b.y)[0];
        return first
          ? onScreen(next.frame, places.get(first.key)!).y - first.y
          : regionMoved;
      },
      animate(tools: MoveTools) {
        moving = new Map();
        ghosts = ghosts.filter((ghost) => ghost.svg.isConnected);
        const isGone = !region.isConnected || !region.querySelector("[data-drawing]");
        if (isGone) leave([...was.values()], empty, frame, tools);
        else animateTo(read(), was, empty, frame, tools);
        if (region.isConnected) onStart();
      },
    };
  };

  function animateTo(
    { svg, drawing, frame }: ReturnType<typeof read>,
    was: Map<string, Was>,
    empty: SVGSVGElement,
    oldFrame: Frame,
    tools: MoveTools
  ) {
    const parts = partsOf(svg, drawing);
    if (tools.isNew(region)) {
      // All of it fades in.
      leave([...was.values()], empty, oldFrame, tools);
      return;
    }
    // A bigger wheel's words start outside a smaller one's drawing.
    if (drawing.turns) tools.style(svg, "overflow", "visible");

    // From an old drawing's units to the new one's. If the region slides, it
    // is at its start already, and `frame` with it.
    const placeFrom = (old: Frame) => (point: Point) => {
      const { x, y } = onScreen(old, point);
      return {
        x: (x - frame.rect.left) / frame.scale + drawing.minX,
        y: (y - frame.rect.top) / frame.scale + drawing.minY,
      };
    };
    const { pivot } = drawing;

    if (drawing.turns && isCrowded(was.values(), parts, frame)) {
      // All of it fades, as one picture.
      leave([...was.values()], empty, oldFrame, tools);
      tools.style(svg, "will-change", "opacity");
      tools.run(svg, { opacity: [0, 1] }, ARRIVE);
      for (const { id } of parts) moving.set(id, { fader: svg });
      return;
    }

    // Or the browser gives each word a layer of its own, and with hundreds of
    // them takes 50 ms per frame to sort them.
    tools.style(svg, "will-change", "contents");

    /** How far a word turns, and whether that is too far to follow. */
    const trips = new Map<string, { turn: number; isFar: boolean }>();
    const labels = new Map<string, Was>();
    for (const old of was.values()) {
      if (old.part && old.spot && old.id.startsWith("label ")) {
        labels.set(old.part.key, old);
      }
    }
    for (const label of drawing.labels) {
      const old = labels.get(label.key);
      if (!old) continue;
      const place = placeFrom(old.frame);
      const from = place(old.spot!);
      let turn = 0;
      let distance = Math.hypot(from.x - label.x, from.y - label.y);
      if (drawing.turns) {
        const centre = place(old.frame.drawing.pivot);
        const r = Math.hypot(label.x - pivot.x, label.y - pivot.y);
        turn = nearest(
          Math.atan2(label.y - pivot.y, label.x - pivot.x) -
            Math.atan2(from.y - centre.y, from.x - centre.x)
        );
        distance =
          Math.abs(turn) * r + Math.hypot(centre.x - pivot.x, centre.y - pivot.y);
      }
      trips.set(label.key, { turn, isFar: distance * frame.scale > innerHeight });
    }

    const left = new Map(was);
    for (const drawn of parts) {
      const { id, el, part, isPivot } = drawn;
      const old = was.get(id);
      left.delete(id);
      const isHere = isNear(drawn, frame);
      if (!isHere && !(old && isNear(old, old.frame))) {
        old?.copy?.remove();
        continue;
      }
      const trip = part ? trips.get(part.owner) : undefined;
      const turn = trip?.turn ?? 0;
      const place = old && placeFrom(old.frame);
      let spot: Moving["spot"];
      let d: Moving["d"];

      if (old && place && !trip?.isFar) {
        if (drawn.d !== null) {
          const isStill = old.d === drawn.d && isSame(old.frame, frame);
          const path = drawing.turns
            ? turnPath(old.d!, drawn.d, place, old.frame.drawing.pivot, pivot, turn)
            : slidePath(old.d!, drawn.d, place);
          if (path) {
            d = path;
            if (!isStill) tools.tween(el, path, drawn.d);
          }
        } else {
          const scale = (old.spot!.scale * old.frame.scale) / frame.scale;
          const from = { ...place(old.spot!), turn: old.spot!.turn, scale };
          const origin = isPivot ? pivot : null;
          if (drawing.turns && !isPivot) {
            const go = turnSpot(
              from,
              drawn.spot!,
              place(old.frame.drawing.pivot),
              pivot,
              turn
            );
            spot = go.at;
            if (go.distance * frame.scale >= 0.1) {
              tools.run(el, { transform: go.css }, SLIDE);
            }
          } else {
            const to = drawn.spot!;
            spot = (progress) => slideSpot(from, to, progress);
            if (
              Math.hypot(from.x - to.x, from.y - to.y) * frame.scale >= 0.1 ||
              Math.abs(scale - 1) > 0.0005
            ) {
              tools.run(el, { transform: [toCss(from, origin), toCss(to, origin)] }, SLIDE);
            }
          }
        }
      }

      if (spot || d) {
        old!.copy?.remove();
        const isFaint = old!.opacity < 1;
        if (isFaint) {
          tools.run(
            el,
            { opacity: [old!.opacity, 1] },
            { duration: ARRIVE.duration }
          );
        }
        moving.set(id, { spot, d, fader: isFaint ? el : undefined });
      } else {
        if (old) left.set(id, old);
        tools.run(el, { opacity: [0, 1] }, ARRIVE);
        moving.set(id, { fader: el });
      }
    }
    leave([...left.values()], empty, oldFrame, tools);
  }

  /** Fades parts out where they were. */
  function leave(
    parts: Was[],
    empty: SVGSVGElement,
    frame: Frame,
    tools: MoveTools
  ) {
    const leaving = parts.filter((part) => !part.copy && isNear(part, part.frame));
    if (leaving.length === 0) return;
    const ghost: Ghost = { svg: empty, frame, parts: new Map() };
    let group: SVGElement | null = null;
    let groupCopy: Element = empty;
    for (const part of leaving) {
      if (part.group !== group || part.group === null) {
        group = part.group;
        groupCopy = empty;
        if (group) {
          groupCopy = group.cloneNode(false) as Element;
          empty.append(groupCopy);
        }
      }
      const copy = part.el.cloneNode(true) as SVGElement;
      // The element may be in the new drawing already, in its new place.
      if (part.d !== null) copy.setAttribute("d", part.d);
      else {
        copy.style.transform = toCss(
          part.spot!,
          part.isPivot ? part.frame.drawing.pivot : null
        );
      }
      if (part.opacity < 1) copy.style.opacity = String(part.opacity);
      groupCopy.append(copy);
      ghost.parts.set(part.id, { ...part, copy });
    }
    for (const el of [empty, ...empty.querySelectorAll("*")]) {
      for (const { name } of [...el.attributes]) {
        if (name === "id" || name === "role" || /^(data|aria)-/.test(name)) {
          el.removeAttribute(name);
        }
      }
    }
    ghosts.push(ghost);
    tools.fadeOut(empty, frame.rect, frame.box);
  }

  return before;
}

/** The same place and scale on the screen. */
const isSame = (a: Frame, b: Frame) =>
  Math.abs(a.scale - b.scale) < 0.0001 &&
  Math.abs(a.rect.left - b.rect.left) < 0.1 &&
  Math.abs(a.rect.top - b.rect.top) < 0.1 &&
  a.drawing.pivot.x === b.drawing.pivot.x &&
  a.drawing.pivot.y === b.drawing.pivot.y;

const slideSpot = (from: Spot, to: Spot, progress: number): Spot => ({
  x: between(from.x, to.x, progress),
  y: between(from.y, to.y, progress),
  turn: between(from.turn, to.turn, progress),
  scale: between(from.scale, to.scale, progress),
});

/** Around the centre, never across it. */
function turnSpot(
  from: Spot,
  to: Spot,
  oldCentre: Point,
  centre: Point,
  turn: number
) {
  const angle = Math.atan2(to.y - centre.y, to.x - centre.x);
  const was = Math.atan2(from.y - oldCentre.y, from.x - oldCentre.x);
  const start = angle - (turn + nearest(angle - was - turn));
  const near = Math.hypot(from.x - oldCentre.x, from.y - oldCentre.y);
  const far = Math.hypot(to.x - centre.x, to.y - centre.y);
  // What is left of its own turn, once it has turned with its place.
  const tilt = to.turn / DEGREES - angle;
  const oldTilt = tilt - nearest(tilt - (from.turn / DEGREES - start));
  const css = (c: Point, a: number, r: number, t: number, scale: number) =>
    `translate(${c.x}px,${c.y}px) rotate(${a * DEGREES}deg) translate(${r}px,0px) ` +
    `rotate(${t * DEGREES}deg) scale(${scale})`;
  return {
    css: [
      css(oldCentre, start, near, oldTilt, from.scale),
      css(centre, angle, far, tilt, to.scale),
    ],
    distance:
      Math.hypot(from.x - to.x, from.y - to.y) +
      Math.hypot(oldCentre.x - centre.x, oldCentre.y - centre.y) +
      Math.abs(from.scale - 1) * far,
    at(progress: number): Spot {
      const a = between(start, angle, progress);
      const r = between(near, far, progress);
      return {
        x: between(oldCentre.x, centre.x, progress) + Math.cos(a) * r,
        y: between(oldCentre.y, centre.y, progress) + Math.sin(a) * r,
        turn: (a + between(oldTilt, tilt, progress)) * DEGREES,
        scale: between(from.scale, to.scale, progress),
      };
    },
  };
}
