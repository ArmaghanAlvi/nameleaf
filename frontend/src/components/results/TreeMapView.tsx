"use client";

import { useMemo } from "react";
import type { ResultsViewProps } from "@/features/generator/view-model";
import { round } from "./tree/layout-shared";
import { layoutMap } from "./tree/map-layout";
import { TreeStage } from "./tree/TreeStage";
import { useTextMeasure } from "./tree/useTextMeasure";

/** The drawing may shrink to this much of its own size; then it scrolls. */
const SMALLEST = 1000 / 1200;

/** Tree (Map): branches left and right of a trunk, one shelf per word. */
export function TreeMapView({ model, arrivalNumber, showLanguageList }: ResultsViewProps) {
  const measure = useTextMeasure();
  const { trees, searchedWord } = model;
  const drawing = useMemo(
    () => layoutMap(trees, { searchedWord, measure }),
    [trees, searchedWord, measure]
  );
  const { trunk, plate, width } = drawing;
  const behind = useMemo(
    () => <path data-part="trunk" d={trunk} fill="var(--limb2)" />,
    [trunk]
  );
  const front = useMemo(
    () => (
      <g data-part="pivot">
        <rect
          x={round(plate.x)}
          y={round(plate.y)}
          width={round(plate.width)}
          height={plate.height}
          rx={6}
          fill="var(--btn)"
        />
        <text
          x={round(plate.x + plate.width / 2)}
          y={round(plate.y + 28)}
          textAnchor="middle"
          fontSize={25}
          fontWeight={700}
          fill="var(--btn-ink)"
        >
          {plate.text}
        </text>
      </g>
    ),
    // `plate` is new after every layout, like the drawing itself.
    [plate]
  );

  if (trees.length === 0) return null;
  return (
    <TreeStage
      model={model}
      drawing={drawing}
      label={`A tree of ${trees.length} ${trees.length === 1 ? "language" : "languages"}. Words and names branch left and right from a trunk marked ${searchedWord}.`}
      size={{ width: "100%", minWidth: width * SMALLEST, maxWidth: width }}
      arrivalNumber={arrivalNumber}
      behind={behind}
      front={front}
      showLanguageList={showLanguageList}
    />
  );
}
