import type { ReactNode } from "react";

/** "Show 67 more words", under a list that starts short. */
export function MoreButton({
  onClick,
  expanded,
  moveId,
  children,
}: {
  onClick(): void;
  expanded?: boolean;
  /** Its name for the movement engine (results/motion/movement.ts). */
  moveId?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={expanded}
      data-move={moveId}
      className="mt-[18px] min-h-[46px] cursor-pointer rounded-md border border-limb2 bg-panel px-[22px] font-sans text-base font-semibold text-ink"
    >
      {children}
    </button>
  );
}
