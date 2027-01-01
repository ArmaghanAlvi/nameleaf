// The rules that decide which results are shown, in what order and under which
// language. The comments record decisions, so don't simplify them. Pure functions: no React, no DOM.
import type { LanguageInfo } from "@/lib/api/explore";
import { isName, nameTitle } from "./result-model";
import type { GenerationFlavor, NameResult, ResultCategory } from "./types";

export type CategoryFilter = ResultCategory | "all";
export type SortOption =
  | "az"
  | "za"
  | "shortest"
  | "longest"
  | "relevance"
  | "language"
  // 9d. A SORT, not a filter: CategoryFilter already exists and removes;
  // this groups. Green first, then words, with the third section reserved
  // for generated names.
  | "cardtype";

// Phase A6: length filtering removed from the UI. 30 is multi_hop_expand's
// own default; the prototype's 20 was arbitrary. Measured delta recorded in
// IMPORT_PREP_FINDINGS.md (scripts/eval/length_filter_delta.py).
export const MIN_LENGTH = 0;
export const MAX_LENGTH = 30;

/**
 * A GRADIENT card is a yellow row wearing a green tag -- it IS the word's
 * node, with the word's children hanging off it -- so it must never be
 * moved. Only standalone green cards get anchored.
 */
export function isStandaloneGreen(result: NameResult): boolean {
  return Boolean(result.green) && result.category === "established";
}

// Stage 21. The bucket every origin that is not a corpus language lands
// in. Prefixed so it can never collide with a real ISO code, the same
// reasoning as 11e's `cardtype-` section keys.
export const OTHER_ORIGIN = "__other__";

/**
 * The language a card should DISPLAY and GROUP under.
 *
 * Deliberately NOT `languageCode`. That keeps its existing meaning -- the
 * tree the card was retrieved from -- because `dirFor` reads it for script
 * direction, and `Amal` is Arabic-origin but Latin-script and must render
 * LTR.
 *
 * FALLBACK ORDER, and why each:
 *   displayOrigin present   the resolved answer, whatever tier produced it
 *                           (category, gloss_etym, or the ledger). When it
 *                           names a language outside the 21 -- French and
 *                           Italian lead that tail -- the card keeps the
 *                           REAL language on its badge and groups under
 *                           Other. §23.3 measured that at 12.5% of resolved
 *                           rows, so it is a section, not a curiosity.
 *   llm_unknown             the model was asked and declined, or three
 *                           passes reached no majority. G5 measured this at
 *                           2.3-5.6% per stratum, under the 10% ceiling, so
 *                           it goes to Other as designed rather than
 *                           falling back to English.
 *   anything else           PENDING (origin_source null), llm_error, or
 *                           disagreed. Falls back to the tree label.
 *                           Pending recurs after every repopulate cascade,
 *                           and showing "Unknown" on those rows would make
 *                           an ordinary rebuild look like the English
 *                           section had broken.
 */
export function originGroup(
  green: NameResult["green"] | null | undefined,
  codeByName: Map<string, string>
): { code: string; label: string } | null {
  if (!green) return null;
  if (green.displayOrigin) {
    const code = codeByName.get(green.displayOrigin.toLowerCase());
    return code
      ? { code, label: green.displayOrigin }
      : { code: OTHER_ORIGIN, label: green.displayOrigin };
  }
  if (green.originSource === "llm_unknown") {
    return { code: OTHER_ORIGIN, label: "Other" };
  }
  return null;
}

/**
 * The code a result sorts, groups and filters on. A gradient card is a
 * name and a word of the SAME language by construction, so origin is not a
 * separate fact about it and it keeps its tree code.
 */
export function effectiveCode(
  result: NameResult,
  codeByName: Map<string, string>
): string | null {
  if (!isStandaloneGreen(result)) return result.languageCode ?? null;
  return (
    originGroup(result.green, codeByName)?.code ??
    result.languageCode ??
    null
  );
}

/**
 * The language section or tree a result belongs to. Used for every key in the
 * view model, so sections, trees and jump targets always agree.
 *
 * Code alone is not unique for Other-bucket groups: every out-of-vocabulary
 * language shares OTHER_ORIGIN as its code but carries its OWN label
 * (Armenian, Meitei, Hungarian...). Merging on code alone would fold cards
 * from different languages into one section wearing whichever label came
 * first, so the label is part of the key there.
 */
export function groupOf(
  result: NameResult,
  codeByName: Map<string, string>
): { key: string; label: string } {
  // Origin cards fold into the EXISTING per-language sections rather
  // than getting their own "Arabic origin" ones.
  const origin = isStandaloneGreen(result)
    ? originGroup(result.green, codeByName)
    : null;
  const code = effectiveCode(result, codeByName);
  const label = origin?.label ?? result.language;
  if (code === OTHER_ORIGIN) return { key: `${OTHER_ORIGIN}:${label}`, label };
  return { key: code ?? "unknown", label };
}

/**
 * 9e's anchoring rule, which the roadmap states as one behaviour but which
 * is really two.
 *
 * `tree`: green cards follow their triggering yellow card, unconditionally.
 * Cards whose trigger came from the HIDDEN English pass (parentSenseId
 * null) sit at top level, immediately after the root band -- they matched
 * the query itself, not any displayed word.
 *
 * `language`: a green card belongs in ITS OWN language group; that is what
 * the sort means. But its trigger is frequently English and sits in a
 * different group entirely, so "follow the trigger" is only well-defined
 * for same-language triggers -- i.e. mechanism-2 and gradient cards.
 * Everything else keeps the position the language sort already gave it,
 * which is at the end of its own group.
 */
export function anchorGreenCards(
  rows: NameResult[],
  mode: "tree" | "language",
  codeByName: Map<string, string>
): NameResult[] {
  if (!rows.some(isStandaloneGreen)) return rows;

  const anchors = new Map<number, NameResult>();
  for (const row of rows) {
    if (row.matchedSenseId === undefined) continue;
    if (!anchors.has(row.matchedSenseId)) anchors.set(row.matchedSenseId, row);
  }

  function canAnchor(green: NameResult): boolean {
    if (green.parentSenseId === null || green.parentSenseId === undefined) {
      return false;
    }
    const anchor = anchors.get(green.parentSenseId);
    if (!anchor || isStandaloneGreen(anchor)) return false;
    // In language mode a green card whose origin differs from its tree
    // must NOT anchor: anchoring pins it beside a trigger that now lives
    // in a different section, which fights the grouping below. In tree
    // mode the anchor relationship is about the TRIGGER, so origin is
    // irrelevant and the original comparison stands.
    return (
      mode === "tree" ||
      anchor.languageCode === effectiveCode(green, codeByName)
    );
  }

  const byAnchor = new Map<number, NameResult[]>();
  const floating: NameResult[] = [];
  const base: NameResult[] = [];

  for (const row of rows) {
    if (!isStandaloneGreen(row)) {
      base.push(row);
      continue;
    }
    if (canAnchor(row)) {
      const parent = row.parentSenseId as number;
      const list = byAnchor.get(parent) ?? [];
      list.push(row);
      byAnchor.set(parent, list);
      continue;
    }
    if (mode === "language") base.push(row);
    else floating.push(row);
  }

  const out: NameResult[] = [];
  let placed = floating.length === 0;
  for (const row of base) {
    if (!placed && (row.depth ?? 0) > 0) {
      out.push(...floating);
      placed = true;
    }
    out.push(row);
    const children =
      row.matchedSenseId === undefined
        ? undefined
        : byAnchor.get(row.matchedSenseId);
    if (children) out.push(...children);
  }
  if (!placed) out.push(...floating);
  return out;
}

export function sortResults(
  results: NameResult[],
  sort: SortOption,
  languageOrder: Map<string, number>,
  codeByName: Map<string, string>
) {
  if (sort === "relevance") {
    // Depth-ascending lineage structure (root first, then each hop level
    // outward) is preserved as the PRIMARY key -- it's already ascending in
    // the server's order, so this is a no-op on that axis. The SECONDARY key
    // is the languages panel's order, which breaks ties across languages at a
    // given depth. Because Array.sort is stable, two same-depth cards from
    // the SAME language keep their original relative order, so the server's
    // parent-grouping within that language's tree is untouched -- only the
    // interleave order across different languages changes.
    const ordered = [...results].sort((first, second) => {
      const depthDelta = (first.depth ?? 0) - (second.depth ?? 0);
      if (depthDelta !== 0) return depthDelta;

      const firstIndex =
        languageOrder.get(effectiveCode(first, codeByName) ?? "") ??
        Number.MAX_SAFE_INTEGER;
      const secondIndex =
        languageOrder.get(effectiveCode(second, codeByName) ?? "") ??
        Number.MAX_SAFE_INTEGER;
      return firstIndex - secondIndex;
    });
    return anchorGreenCards(ordered, "tree", codeByName);
  }

  if (sort === "language") {
    // Sort on the language index ALONE, with no secondary key. The server
    // returns each tree in lineage order and parallel_expand's interleave
    // preserves within-tree relative order, so a stable sort on language
    // leaves each language's hop-tree ordering intact for free.
    // Array.prototype.sort is stable in every engine since ES2019.
    //
    // What this actually does is un-interleave the parallel expansion back
    // into per-tree groups.
    const ordered = [...results].sort((first, second) => {
      const firstIndex =
        languageOrder.get(effectiveCode(first, codeByName) ?? "") ??
        Number.MAX_SAFE_INTEGER;
      const secondIndex =
        languageOrder.get(effectiveCode(second, codeByName) ?? "") ??
        Number.MAX_SAFE_INTEGER;
      return firstIndex - secondIndex;
    });
    return anchorGreenCards(ordered, "language", codeByName);
  }

  if (sort === "cardtype") {
    // Deliberately a PASS-THROUGH as of 11e. view-model.ts builds the
    // sections and orders each one itself.
    return [...results];
  }

  // Alphabetical and length: green cards MIX IN, per 9e. No anchoring --
  // "under its trigger" is meaningless in an A-Z list. Names sort by the
  // title people see ("Hikari" for 光), words by the word itself.
  const spelling = (result: NameResult) =>
    isName(result) ? nameTitle(result).title : result.name;
  return [...results].sort((first, second) => {
    if (sort === "za") {
      return spelling(second).localeCompare(spelling(first));
    }

    if (sort === "shortest") {
      return first.name.length - second.name.length;
    }

    if (sort === "longest") {
      return second.name.length - first.name.length;
    }

    return spelling(first).localeCompare(spelling(second));
  });
}

export function getNameLength(name: string) {
  return Array.from(name.replace(/[-\s']/g, "")).length;
}

export interface ResultFilters {
  category: CategoryFilter;
  /** null when /languages failed: there are no boxes, so nothing is hidden. */
  enabledCodes: string[] | null;
  includeOtherOrigins: boolean;
  flavor: GenerationFlavor;
}

/** Does this result pass the Show, Languages, length and flavour filters? */
export function passesFilters(
  result: NameResult,
  { category, enabledCodes, includeOtherOrigins, flavor }: ResultFilters,
  codeByName: Map<string, string>
): boolean {
  // A gradient card IS an established name, so the "Established names"
  // filter must keep it. 9d's card-type SORT is what separates the two;
  // CategoryFilter removes, and removing a name because it also happens
  // to be a word would be wrong.
  const matchesCategory =
    category === "all" ||
    result.category === category ||
    (category === "established" && result.category === "word-established");

  // Stage 21. A standalone green card filters on its ORIGIN, not on
  // the tree that produced it: a name whose origin is Arabic belongs
  // to the Arabic selection even though it was retrieved from the
  // English pass. retrieve_green_cards scopes the query the same way,
  // so this is the client half of one rule rather than a second one.
  const cardCode = effectiveCode(result, codeByName);
  const matchesLanguage =
    enabledCodes === null ||
    !cardCode ||
    (cardCode === OTHER_ORIGIN
      ? includeOtherOrigins
      : enabledCodes.includes(cardCode));

  const resultLength = getNameLength(result.name);

  const matchesLength =
    resultLength >= MIN_LENGTH && resultLength <= MAX_LENGTH;

  const resultFlavors: GenerationFlavor[] =
    result.flavors ?? ["default"];

  const matchesFlavor =
    result.category !== "generated" ||
    flavor === "default" ||
    resultFlavors.includes(flavor);

  return (
    matchesCategory &&
    matchesLanguage &&
    matchesLength &&
    matchesFlavor
  );
}

/**
 * 11d. Should a word-name card print a separate "As a name" line?
 *
 * On a gradient card `result.meaning` is the WORD's definition, so the
 * NAME's meaning is a genuinely different fact and belongs under its own
 * label -- except in the two cases where printing it is noise:
 *
 *   * meaningChannel === "HOMOGRAPH". The name's meaning IS the word's
 *     gloss, copied verbatim by inherit_homographs(). Printing the same
 *     string twice under two labels invents a distinction the data does not
 *     have. Per findings 19.2 this is currently the DOMINANT case among
 *     gradient-eligible rows, so expect this branch to fire often.
 *   * The strings match anyway. Catches the same thing structurally, in case
 *     a future channel arrives at an identical string by another route.
 *
 * Returns null rather than "" so the caller's falsiness check is unambiguous.
 */
export function nameMeaningToShow(result: NameResult): string | null {
  const green = result.green;
  if (!green) return null;
  if (green.meaningChannel === "HOMOGRAPH") return null;
  const value = green.nameMeaning?.trim() ?? "";
  if (!value) return null;
  if (value === result.meaning.trim()) return null;
  return value;
}

// Fallback seed only, for when /languages has not resolved (backend down at
// mount). The authoritative source is LanguageInfo.rtl, which the route
// derives from script in {Arab, Hebr} (languages.py:20) -- today that is
// exactly {ar, he, fa}, so this seed is equivalent, not a second opinion.
// Nothing may read this directly; rtlCodesOf() is the single consumer.
const RTL_FALLBACK_CODES = ["ar", "he", "fa"];

export function rtlCodesOf(languages: LanguageInfo[]): ReadonlySet<string> {
  const set = new Set(RTL_FALLBACK_CODES);
  for (const l of languages) if (l.rtl) set.add(l.code);
  return set;
}

// Language NAME -> code. displayOrigin is a name, not a code, because
// it is a display column shared by three tiers (category, gloss_etym,
// ledger) and only the ledger ever knew about codes. Anything that fails
// to map here is an origin outside the 21 and belongs in Other.
export function codeByNameOf(languages: LanguageInfo[]): Map<string, string> {
  return new Map(languages.map((l) => [l.name.toLowerCase(), l.code]));
}
