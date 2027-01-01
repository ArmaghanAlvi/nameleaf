// Pure functions shared by all five result views. No React, no DOM.
import type { NameResult } from "./types";

export type ResultKind = "name" | "word" | "both";

export function kindOf(r: NameResult): ResultKind {
  if (r.category === "word-established") return "both";
  return r.category === "established" ? "name" : "word";
}
export const isName = (r: NameResult) => kindOf(r) !== "word";

/**
 * A romanisation as we show it. Sanskrit ones mark the Vedic pitch accent on a
 * vowel ("vīrá"), which ordinary romanisation leaves out and our font can't
 * always stack, so it is dropped. The accent in "ś" is part of the letter and
 * stays. Other languages are never changed. Called once, where API results come
 * in (lib/api/explore.ts), so every view shows the same text.
 */
export function shownRomanization(
  romanization: string | null | undefined,
  languageCode: string | null | undefined
): string | null {
  if (!romanization) return null;
  if (languageCode !== "sa") return romanization;
  // Decomposed: a vowel (or vocalic r, l), its length or nasal marks, the accent.
  return romanization
    .normalize("NFD")
    .replace(
      /((?:[aeiou]|[rl][\u0323\u0325])[\u0303\u0304\u0306]*)[\u0300\u0301]/gi,
      "$1"
    )
    .normalize("NFC");
}

const NON_LATIN = /[^\u0000-\u024f\u0300-\u036f\u1e00-\u1eff\s'\u2019-]/;
const capitalize = (s: string) => s.charAt(0).toLocaleUpperCase("en") + s.slice(1);

/**
 * What a NAME is titled in Cards, Collapsed, the hover card and Compact's name
 * column: "Hikari (光)". A name in another script leads with its romanisation;
 * with no trustworthy romanisation the native form stands alone, never a guess.
 */
export function nameTitle(r: NameResult): { title: string; native: string | null } {
  if (!NON_LATIN.test(r.name)) return { title: capitalize(r.name), native: null };
  const latin = r.romanization?.replace(/[\u0294\u0295\u02be\u02bf\u02bb\u02bc]/g, "").trim();
  return latin ? { title: capitalize(latin), native: r.name } : { title: r.name, native: null };
}

const NAME_TYPES = { given: "Given name", surname: "Surname", patronymic: "Patronymic" } as const;
const GENDERS = { m: "masculine", f: "feminine", x: "unisex", u: "" } as const;
/** "Given name, feminine" | "Surname" */
export function typeLabel(r: NameResult): string {
  if (!r.green) return "Word";
  const gender = GENDERS[r.green.gender];
  return NAME_TYPES[r.green.nameType] + (gender ? `, ${gender}` : "");
}

/** The word this one was reached from, or null at the top of a tree. */
export function parentWord(r: NameResult): string | null {
  const path = r.path ?? [];
  return path.length > 1 ? path[path.length - 2].word : null;
}

// ---------- trees
export interface WordNode {
  result: NameResult;
  depth: number;
  children: WordNode[];
}
export interface LanguageTree {
  /** Language code, or "__other__:<label>" for an origin outside the 21. */
  key: string;
  label: string;
  /** null when the language returned names but no word. */
  root: WordNode | null;
  /** Names that are not also a word in this tree. */
  names: NameResult[];
  /** Every name of this language: the tree's own "both" cards first, then `names`. */
  allNames: NameResult[];
}

/** Depth-first, parents before children: the order the mocks list words in. */
export function flatten(node: WordNode | null): WordNode[] {
  return node ? [node, ...node.children.flatMap(flatten)] : [];
}

/**
 * One tree per language, in `languages` order, then other origins A to Z.
 * `groupOf` is groupOf() from result-rules.ts:
 * the language a standalone name is shown under.
 * A word whose parent is missing hangs off its nearest ancestor that is present,
 * so filtering can never make a word vanish from the trees.
 */
export function buildTrees(
  results: NameResult[],
  languages: { code: string; name: string }[],
  groupOf: (r: NameResult) => { key: string; label: string }
): LanguageTree[] {
  const trees = new Map<string, LanguageTree>();
  for (const l of languages) {
    trees.set(l.code, { key: l.code, label: l.name, root: null, names: [], allNames: [] });
  }
  const treeFor = (key: string, label: string) => {
    let tree = trees.get(key);
    if (!tree) trees.set(key, (tree = { key, label, root: null, names: [], allNames: [] }));
    return tree;
  };

  const nodes = new Map<string, WordNode>();
  const words = results
    .filter((r) => kindOf(r) !== "name")
    .map((r, index) => ({ r, index }))
    .sort((a, b) => (a.r.depth ?? 0) - (b.r.depth ?? 0) || a.index - b.index);

  for (const { r } of words) {
    const code = r.languageCode ?? "unknown";
    const tree = treeFor(code, r.language);
    const at = (id: number) => nodes.get(`${code}:${id}`);
    const node: WordNode = { result: r, depth: 0, children: [] };
    const ancestors = (r.path ?? []).slice(0, -1).map((step) => step.senseId).reverse();
    const parent =
      (r.parentSenseId != null ? at(r.parentSenseId) : undefined) ??
      ancestors.map(at).find(Boolean) ??
      tree.root ??
      undefined;
    if (parent) {
      node.depth = parent.depth + 1;
      parent.children.push(node);
    } else tree.root = node;
    if (r.matchedSenseId !== undefined) nodes.set(`${code}:${r.matchedSenseId}`, node);
  }

  for (const r of results) {
    if (kindOf(r) !== "name") continue;
    const { key, label } = groupOf(r);
    treeFor(key, label).names.push(r);
  }
  for (const tree of trees.values()) {
    const both = flatten(tree.root).map((n) => n.result).filter(isName);
    tree.allNames = [...both, ...tree.names];
  }

  const known = new Set(languages.map((l) => l.code));
  const all = [...trees.values()].filter((t) => t.root || t.names.length > 0);
  return [
    ...all.filter((t) => known.has(t.key)),
    ...all.filter((t) => !known.has(t.key)).sort((a, b) => a.label.localeCompare(b.label, "en")),
  ];
}
