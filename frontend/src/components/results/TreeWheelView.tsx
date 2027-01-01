"use client";

import { useMemo } from "react";
import type { LanguageTree } from "@/features/generator/result-model";
import type { ResultsViewProps } from "@/features/generator/view-model";
import { TreeStage } from "./tree/TreeStage";
import { useTextMeasure } from "./tree/useTextMeasure";
import { layoutWheel, MOCK_WHEEL_SIZE } from "./tree/wheel-layout";

/** Above this many words and names side by side, suggest another view. */
const MANY_SLOTS = 240;

/** The searched language's root word, else the first root, else the first name. */
function startIdOf(trees: LanguageTree[]): string | undefined {
  const roots = trees.flatMap((t) => (t.root ? [t.root.result] : []));
  const start =
    roots.find((r) => r.rootRung === "selected") ??
    roots[0] ??
    trees[0]?.names[0];
  return start?.id;
}

/** Tree (Wheel): the tree from above, one ring per step from the meaning. */
export function TreeWheelView({ model, showLanguageList }: ResultsViewProps) {
  const measure = useTextMeasure();
  const { trees, searchedWord } = model;
  const drawing = useMemo(
    () => layoutWheel(trees, { searchedWord, measure }),
    [trees, searchedWord, measure]
  );
  const behind = useMemo(
    () => (
      <g fill="none" stroke="var(--line)" strokeWidth={1} opacity={0.75}>
        {drawing.growthRings.map((d, index) => (
          <path key={index} data-part="pivot" d={d} />
        ))}
      </g>
    ),
    [drawing]
  );
  const front = useMemo(() => {
    const { centre, rim } = drawing;
    return (
      <>
        <g fill="none" strokeWidth={3}>
          {rim.map((arc) => (
            <path
              key={arc.key}
              data-part="rim"
              d={arc.d}
              stroke={arc.name ? "var(--name-leaf)" : "var(--word-leaf)"}
            />
          ))}
        </g>
        <circle data-part="pivot" cx={centre.x} cy={centre.y} r={centre.radius} fill="var(--btn)" />
        <text
          data-part="pivot"
          x={centre.x}
          y={centre.y}
          dy=".32em"
          textAnchor="middle"
          fontSize={25}
          fontWeight={700}
          fill="var(--btn-ink)"
        >
          {centre.text}
        </text>
      </>
    );
  }, [drawing]);

  if (trees.length === 0) return null;
  // The same scale as the mock's wheel in a box of this width, whatever the
  // size of this one, so text is never smaller than the design.
  const scale = drawing.width / MOCK_WHEEL_SIZE;
  return (
    <TreeStage
      model={model}
      drawing={drawing}
      label={`A wheel with ${searchedWord} at the centre and ${trees.length} ${trees.length === 1 ? "language" : "languages"} around it.`}
      hint="Each ring is one step further from your meaning."
      note={
        drawing.slots > MANY_SLOTS
          ? "This is a large search. Map or Collapsed may be easier to read."
          : undefined
      }
      size={{
        width: `clamp(${980 * scale}px, ${100 * scale}%, ${1200 * scale}px)`,
      }}
      boxed={scale > 1.001}
      startId={startIdOf(trees)}
      behind={behind}
      front={front}
      showLanguageList={showLanguageList}
    />
  );
}
