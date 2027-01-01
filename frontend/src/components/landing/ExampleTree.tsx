import { memo } from "react";
import { TREES, type ExampleWord } from "./landing-data";

const LOOKS = {
  wide: { leaf: 13, text: 23, sub: 13, topText: 27, topSub: 14 },
  narrow: { leaf: 11, text: 20, sub: 13, topText: 20, topSub: 13 },
};

// An almond leaf pointing right from its stalk, `s` units of size.
function leafPath(s: number) {
  const n = (factor: number) => +(s * factor).toFixed(1);
  return `M0 0C${n(0.35)} ${n(-0.42)} ${n(0.9)} ${n(-0.36)} ${n(1.45)} 0C${n(0.9)} ${n(0.36)} ${n(0.35)} ${n(0.42)} 0 0Z`;
}

/**
 * The tree at rest, fully grown for `example`. useExampleCycle animates the
 * `data-limb` and `data-tip` elements over it, matching them to the geometry by
 * position, so keep one element per limb and per tip, in order.
 */
export const ExampleTree = memo(function ExampleTree({
  shape,
  example,
  className,
}: {
  shape: keyof typeof TREES;
  example: ExampleWord;
  className: string;
}) {
  const tree = TREES[shape];
  const look = LOOKS[shape];
  const middle = (tree.tips.length - 1) / 2;
  return (
    <svg
      data-tree={shape}
      viewBox={tree.viewBox}
      role="img"
      aria-label="A tree growing from the search box. Each branch ends in a name or word from a different language."
      className={`h-auto w-full overflow-visible ${className}`}
    >
      <g fill="none">
        {tree.limbs.map((limb) => (
          <path
            key={limb.tip}
            data-limb=""
            d={limb.d}
            pathLength={1}
            strokeWidth={limb.width}
            strokeDasharray="1 1.4"
            style={{
              stroke: `var(${limb.color})`,
              strokeDashoffset: example.labels[tree.tips[limb.tip].code] ? 0 : 1,
            }}
          />
        ))}
      </g>
      {tree.tips.map(({ code, leaf, label }, i) => {
        const entry = example.labels[code];
        const top = i === middle;
        return (
          <g key={code} data-tip="">
            {entry && (
              <>
                <path
                  d={leafPath(look.leaf)}
                  transform={`translate(${leaf.x} ${leaf.y}) rotate(${leaf.rotate})`}
                  className={entry.isName ? "fill-name-leaf" : "fill-word-leaf"}
                />
                {/* The outline in the page's colour keeps the text clear of
                    branches behind it. */}
                <text
                  textAnchor={label.anchor}
                  className="fill-ink stroke-bg [paint-order:stroke]"
                  strokeWidth={6}
                  strokeLinejoin="round"
                >
                  <tspan
                    x={label.x}
                    y={label.y}
                    className="font-serif font-medium"
                    fontSize={top ? look.topText : look.text}
                  >
                    {entry.text}
                  </tspan>
                  <tspan
                    x={label.x}
                    y={label.y + 18}
                    className="fill-mute font-sans"
                    fontSize={top ? look.topSub : look.sub}
                  >
                    {entry.sub}
                  </tspan>
                </text>
              </>
            )}
          </g>
        );
      })}
    </svg>
  );
});
