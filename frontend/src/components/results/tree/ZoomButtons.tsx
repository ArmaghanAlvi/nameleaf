import type { Ref } from "react";
import { controlBox } from "@/components/search/controls";
import type { ZoomLimit } from "./zoom";

const BUTTONS = [
  { what: "in", label: "Zoom in", icon: "M4 10H16M10 4V16" },
  { what: "out", label: "Zoom out", icon: "M4 10H16" },
  {
    what: "whole",
    label: "Show the whole wheel",
    icon: "M7.5 3.5H3.5V7.5M12.5 3.5H16.5V7.5M7.5 16.5H3.5V12.5M12.5 16.5H16.5V12.5",
  },
] as const;

/**
 * In the corner of the Wheel's box. On a phone they follow the round edge of
 * the wheel, because a row or a column of three would cover words.
 */
export function ZoomButtons({
  ref,
  limit,
  onPress,
}: {
  ref: Ref<HTMLDivElement>;
  limit: ZoomLimit;
  onPress(what: "in" | "out" | "whole"): void;
}) {
  return (
    <div
      ref={ref}
      role="group"
      aria-label="Zoom"
      data-move="tree-zoom"
      data-move-box=""
      className="absolute top-1 right-0 z-10 grid gap-1.5 max-sm:grid-cols-2 max-sm:gap-0"
    >
      {BUTTONS.map(({ what, label, icon }) => {
        // Not `disabled`, which would take the focus away.
        const isOff = limit === (what === "in" ? "largest" : "fitted");
        return (
          <button
            key={what}
            type="button"
            aria-label={label}
            title={label}
            aria-disabled={isOff}
            onClick={() => {
              if (!isOff) onPress(what);
            }}
            className={`${controlBox} grid w-10 place-items-center ${
              { in: "max-sm:order-2", out: "max-sm:order-1", whole: "max-sm:order-3 max-sm:col-start-2" }[what]
            } ${isOff ? "cursor-default" : "cursor-pointer"}`}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 20 20"
              width="20"
              height="20"
              className={`fill-none stroke-ink ${isOff ? "opacity-35" : ""}`}
              strokeWidth="1.8"
              strokeLinecap="round"
            >
              <path d={icon} />
            </svg>
          </button>
        );
      })}
    </div>
  );
}
