// Arithmetic on SVG paths, so that lines can follow what they are drawn to.
// Only for absolute commands, which is all the drawings use.

export interface Point {
  x: number;
  y: number;
}

interface Command {
  name: string;
  numbers: number[];
}

const NUMBER = /-?\d+(?:\.\d+)?/g;

const parse = (d: string): Command[] =>
  [...d.matchAll(/([A-Z])([^A-Z]*)/g)].map(([, name, rest]) => ({
    name,
    numbers: (rest.match(NUMBER) ?? []).map(Number),
  }));

const shapeOf = (commands: Command[]) =>
  commands.map(({ name, numbers }) => name + numbers.length).join("");

const write = (commands: Command[], numbers: number[]) => {
  let next = 0;
  let d = "";
  for (const command of commands) {
    d += command.name;
    for (let i = 0; i < command.numbers.length; i++) {
      d += `${i ? " " : ""}${Math.round(numbers[next++] * 100) / 100}`;
    }
  }
  return d;
};

const between = (a: number, b: number, progress: number) =>
  a + (b - a) * progress;

/** An angle as the same one between -180 and 180 degrees, in radians. */
export const nearest = (angle: number) =>
  angle - Math.round(angle / (2 * Math.PI)) * 2 * Math.PI;

/** From and to are the whole paths. Null if their commands differ. */
export type PathMovement = ((progress: number) => string) | null;

/** Straight from the old path to the new one. `place` gives an old point's place. */
export function slidePath(
  from: string,
  to: string,
  place: (point: Point) => Point
): PathMovement {
  const old = parse(from);
  const now = parse(to);
  if (shapeOf(old) !== shapeOf(now)) return null;
  const starts = old.flatMap(({ name, numbers }) =>
    numbers.map((n, i) => {
      const isX = name === "H" || (name !== "V" && i % 2 === 0);
      return isX ? place({ x: n, y: 0 }).x : place({ x: 0, y: n }).y;
    })
  );
  const ends = now.flatMap(({ numbers }) => numbers);
  return (progress) =>
    write(now, starts.map((n, i) => between(n, ends[i], progress)));
}

/**
 * Around a centre that may move too: each point by its angle and distance.
 * `turn` is how far the thing at the path's end turns; the points go the same
 * way round. For paths of points, and arcs around the centre.
 */
export function turnPath(
  from: string,
  to: string,
  place: (point: Point) => Point,
  oldCentre: Point,
  centre: Point,
  turn: number
): PathMovement {
  const old = parse(from);
  const now = parse(to);
  if (shapeOf(old) !== shapeOf(now)) return null;
  const start = place(oldCentre);
  const pointsOf = (commands: Command[]) =>
    commands.flatMap(({ name, numbers }) => {
      const points = name === "A" ? numbers.slice(5) : numbers;
      return Array.from({ length: points.length / 2 }, (_, i) => ({
        x: points[i * 2],
        y: points[i * 2 + 1],
      }));
    });
  const olds = pointsOf(old).map(place);
  const points = pointsOf(now).map((point, i) => {
    const angle = Math.atan2(point.y - centre.y, point.x - centre.x);
    const was = Math.atan2(olds[i].y - start.y, olds[i].x - start.x);
    return {
      angle,
      by: turn + nearest(angle - was - turn),
      distance: Math.hypot(point.x - centre.x, point.y - centre.y),
      was: Math.hypot(olds[i].x - start.x, olds[i].y - start.y),
    };
  });
  return (progress) => {
    const x = between(start.x, centre.x, progress);
    const y = between(start.y, centre.y, progress);
    const polar = points.map(({ angle, by, distance, was }) => ({
      angle: angle - by * (1 - progress),
      distance: between(was, distance, progress),
    }));
    const numbers: number[] = [];
    let next = 0;
    for (const command of now) {
      const isArc = command.name === "A";
      if (isArc) {
        const wide = polar[next].angle - polar[next - 1].angle > Math.PI;
        const { distance } = polar[next];
        numbers.push(distance, distance, 0, wide ? 1 : 0, 1);
      }
      const count = (command.numbers.length - (isArc ? 5 : 0)) / 2;
      for (let i = 0; i < count; i++) {
        const { angle, distance } = polar[next++];
        numbers.push(x + Math.cos(angle) * distance, y + Math.sin(angle) * distance);
      }
    }
    return write(now, numbers);
  };
}

/** The smallest box around a path's points, for "is it in view?". */
export function boxOf(d: string) {
  const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const { name, numbers } of parse(d)) {
    (name === "A" ? numbers.slice(5) : numbers).forEach((n, i) => {
      if (name === "H" || (name !== "V" && i % 2 === 0)) {
        box.left = Math.min(box.left, n);
        box.right = Math.max(box.right, n);
      } else {
        box.top = Math.min(box.top, n);
        box.bottom = Math.max(box.bottom, n);
      }
    });
  }
  return box;
}
