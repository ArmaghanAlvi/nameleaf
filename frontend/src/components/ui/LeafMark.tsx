const BLADE = "M0 0C4.9 -5.9 12.6 -5 20.3 0C12.6 5 4.9 5.9 0 0Z";

/**
 * The small leaf that marks a result: green for a name, gold for a word, gold
 * then green for something that is both. Decorative, so always say the same
 * thing in text nearby. `size` is the height in pixels.
 */
export function LeafMark({
  kind,
  size = 12,
}: {
  kind: "name" | "word" | "both";
  size?: number;
}) {
  const leaf = (colour: string) => (
    <svg
      aria-hidden="true"
      viewBox="0 -6.5 21 13"
      width={size * 1.6}
      height={size}
      className={`shrink-0 ${colour}`}
    >
      <path d={BLADE} />
    </svg>
  );

  if (kind === "name") return leaf("fill-name-leaf");
  if (kind === "word") return leaf("fill-word-leaf");
  return (
    <span className="inline-flex shrink-0 gap-[3px]">
      {leaf("fill-word-leaf")}
      {leaf("fill-name-leaf")}
    </span>
  );
}
