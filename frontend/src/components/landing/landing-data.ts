import treeJson from "@/data/landing-tree.json";
import wordsJson from "@/data/landing-words.json";

// The 13 example meanings and the exact tree geometry. Both files are final:
// don't regenerate them, and don't reorder `limbs` (they are in paint order).

interface Timing {
  delay: number;
  duration: number;
}

export interface TreeGeometry {
  viewBox: string;
  limbs: {
    tip: number;
    d: string;
    width: number;
    color: string;
    grow: Timing;
    shrink: Timing;
  }[];
  tips: {
    code: string;
    leaf: { x: number; y: number; rotate: number };
    label: { x: number; y: number; anchor: "start" | "middle" | "end" };
    grow: Timing;
    shrink: Timing;
  }[];
}

export interface ChainStep {
  text: string;
  romanization: string | null;
  isName: boolean;
  caption: string;
  sub: string;
}

export interface ExampleWord {
  word: string;
  /** By language code. A language with no entry is missing. */
  labels: Partial<
    Record<string, { text: string; sub: string; isName: boolean }>
  >;
  chain: ChainStep[];
}

export const TREES = {
  wide: treeJson.wide as TreeGeometry,
  narrow: treeJson.narrow as TreeGeometry,
};

/** "light" is first: it is the word in the server's HTML. */
export const EXAMPLES: readonly ExampleWord[] = wordsJson;
