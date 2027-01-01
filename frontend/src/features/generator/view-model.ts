// What the five result views render, built from the API's results plus the
// controls. Pure functions: no React, no DOM.
import type { LanguageInfo } from "@/lib/api/explore";
import { ENDONYMS, sortLanguages } from "./language-display";
import {
  buildTrees,
  flatten,
  isName,
  kindOf,
  type LanguageTree,
  type WordNode,
} from "./result-model";
import {
  codeByNameOf,
  groupOf,
  nameMeaningToShow,
  passesFilters,
  rtlCodesOf,
  sortResults,
  type CategoryFilter,
  type SortOption,
} from "./result-rules";
import type { GenerationFlavor, NameResult } from "./types";

export type ViewMode = "cards" | "collapsed" | "compact" | "map" | "wheel";

export interface ResultSection {
  /** "names" | "words" | "generated" | language key | "all" */
  key: string;
  label: string;
  kind: "names" | "words" | "mixed";
  items: NameResult[];
}

export interface ResultsModel {
  searchedWord: string;
  sort: SortOption;
  /** After the Show and Languages filters. */
  results: NameResult[];
  /** Sorted; Cards and Collapsed render these in order. */
  sections: ResultSection[];
  /**
   * The three tree views render these. With Show set to "Names" they still
   * hold the words that lead to a name, which `results` does not. With "Words"
   * they hold no standalone names.
   */
  trees: LanguageTree[];
  nameCount: number;
  wordCount: number;
  languageKeyOf(r: NameResult): string;
  languageLabelOf(r: NameResult): string;
  /** null for English and for origins outside the 21 languages. */
  endonymOf(languageKey: string): string | null;
  dirFor(languageCode?: string | null): "rtl" | undefined;
}

export interface ResultsViewProps {
  model: ResultsModel;
  /** Another number whenever a search has brought new results. */
  arrivalNumber: number;
  /** Shared by Cards and Collapsed. */
  expandedIds: ReadonlySet<string>;
  toggleExpanded(id: string): void;
  /** Collapsed: jump here on arrival. */
  focusLanguage: string | null;
  /** Opens Collapsed at a language. */
  showLanguageList(languageKey: string): void;
}

/** Everything a detail panel or hover card says, in one place. */
export interface ResultFacts {
  meaning: string | null;
  meaningSource: string | null;
  /** Only when it differs from `meaning`. */
  nameMeaning: string | null;
  /**
   * Set on every both-card, also when `nameMeaning` is null: it is then the
   * only place that says how the name and the word are connected.
   */
  nameMeaningSource: string | null;
  /** From the searched word to this one. */
  chain: { word: string; isName: boolean }[];
  matchNote: string | null;
  isWeakMatch: boolean;
  /** "From Sanskrit" | "Ukrainian rendering" */
  origin: string | null;
  alsoSurname: boolean;
  alsoWord: boolean;
  /** English word, not on screen, that found this name. */
  hiddenTrigger: string | null;
  relatedFormCount: number;
}

export interface ModelInput {
  searchedWord: string;
  results: NameResult[];
  /** From /languages, in any order. Empty when that request failed. */
  languages: LanguageInfo[];
  enabledCodes: string[];
  includeOtherOrigins: boolean;
  category: CategoryFilter;
  flavor: GenerationFlavor;
  sort: SortOption;
  generatedNamesEnabled: boolean;
}

/**
 * The trees with only what leads to a name: both-cards, the words that found a
 * name, every word above those, and the root of any language that has names.
 */
function treesForNames(trees: LanguageTree[]): LanguageTree[] {
  const triggers = new Set(
    trees.flatMap((t) => t.names.map((n) => n.parentSenseId))
  );
  const keep = (node: WordNode, always: boolean): WordNode | null => {
    const children = node.children
      .map((child) => keep(child, false))
      .filter((child) => child !== null);
    const id = node.result.matchedSenseId;
    return always ||
      children.length > 0 ||
      isName(node.result) ||
      (id !== undefined && triggers.has(id))
      ? { ...node, children }
      : null;
  };
  return trees
    .map((t) => ({ ...t, root: t.root && keep(t.root, t.names.length > 0) }))
    .filter((t) => t.root || t.names.length > 0);
}

// Stands in for /languages when it fails: the search then runs in English only.
const ENGLISH_ONLY: LanguageInfo[] = [
  { code: "en", name: "English", nativeName: null, script: "Latn", rtl: false },
];

export function buildModel(input: ModelInput): ResultsModel {
  const { results, category, sort } = input;
  const failed = input.languages.length === 0;
  const languages = failed ? ENGLISH_ONLY : input.languages;
  const enabledCodes = failed ? null : input.enabledCodes;
  // The languages panel's order IS the sort order: alphabetical, English first. Decoupled
  // from the backend's display_order, which drives its parallel interleave --
  // a different concern with a different correct answer.
  const ordered = sortLanguages(languages);
  const languageOrder = new Map(ordered.map((l, index) => [l.code, index]));
  const codeByName = codeByNameOf(languages);
  const rtlCodes = rtlCodesOf(languages);

  const passes = (r: NameResult, show: CategoryFilter) =>
    passesFilters(r, { ...input, enabledCodes, category: show }, codeByName);
  const group = (r: NameResult) => groupOf(r, codeByName);

  const shown = results.filter((r) => passes(r, category));

  // Generated names come from no tree.
  const inTrees = results.filter(
    (r) => r.category !== "generated" && passes(r, "all")
  );
  const allTrees = buildTrees(inTrees, ordered, group);
  const trees =
    category === "established"
      ? treesForNames(allTrees)
      : category === "translation"
        ? buildTrees(
            inTrees.filter((r) => kindOf(r) !== "name"),
            ordered,
            group
          )
        : category === "generated"
          ? []
          : allTrees;

  // Names and words by language, other origins last: the order of the trees.
  const treeOrder = new Map(allTrees.map((t, index) => [t.key, index]));
  const byLanguage = (a: NameResult, b: NameResult) =>
    (treeOrder.get(group(a).key) ?? 0) - (treeOrder.get(group(b).key) ?? 0);

  const sorted = sortResults(shown, sort, languageOrder, codeByName);
  let sections: ResultSection[];
  if (sort === "cardtype") {
    const ofKind = (kind: "both" | "name") =>
      shown
        .filter((r) => r.category !== "generated" && kindOf(r) === kind)
        .sort(byLanguage);
    const shownIds = new Set(shown.map((r) => r.id));
    sections = [
      {
        key: "names",
        label: "Names",
        kind: "names",
        items: [...ofKind("both"), ...ofKind("name")],
      },
      {
        key: "words",
        label: "Words",
        kind: "words",
        items: allTrees
          .flatMap((t) => flatten(t.root))
          .map((node) => node.result)
          .filter((r) => kindOf(r) === "word" && shownIds.has(r.id)),
      },
    ];
    if (input.generatedNamesEnabled) {
      sections.push({
        key: "generated",
        label: "Generated names",
        kind: "mixed",
        items: shown.filter((r) => r.category === "generated"),
      });
    }
  } else if (sort === "language") {
    const byKey = new Map<string, ResultSection>();
    for (const r of sorted) {
      const { key, label } = group(r);
      const section = byKey.get(key);
      if (section) section.items.push(r);
      else byKey.set(key, { key, label, kind: "mixed", items: [r] });
    }
    sections = [...byKey.values()].sort(
      (a, b) => (treeOrder.get(a.key) ?? 0) - (treeOrder.get(b.key) ?? 0)
    );
  } else {
    sections = [
      { key: "all", label: "All results", kind: "mixed", items: sorted },
    ];
  }

  const counted = shown.filter((r) => r.category !== "generated");
  const nameCount = counted.filter(isName).length;
  return {
    searchedWord: input.searchedWord,
    sort,
    results: shown,
    sections: sections.filter((s) => s.items.length > 0),
    trees,
    nameCount,
    wordCount: counted.length - nameCount,
    languageKeyOf: (r) => group(r).key,
    languageLabelOf: (r) => group(r).label,
    endonymOf: (key) => (key === "en" ? null : (ENDONYMS[key] ?? null)),
    dirFor: (code) => (code && rtlCodes.has(code) ? "rtl" : undefined),
  };
}

/**
 * ⚠️ HAND-MAINTAINED MIRROR of the rung strings emitted by
 * backend/app/services/root_selection.py and parallel_expansion.py. Nothing
 * enforces the correspondence: `ili_override` was once added to the resolver
 * and not to the UI, and showed as bare snake_case for a whole release cycle.
 * A rung that is missing here shows UNKNOWN_RUNG_NOTE.
 *
 * The `llm` sentence is a licensing requirement: llm-root content is machine
 * generated and must be labelled as such. Never drop it.
 *
 * `fallback` (nearest neighbour, no hard evidence) is the weakest root and a
 * wrong root spoils its whole tree. This note is the only place a visitor can
 * see that, so it must stay reachable.
 */
const ROOT_RUNG_NOTES: Record<string, string> = {
  selected: "This is the word you searched for.",
  corroborated: "Matched through a dictionary translation.",
  primary: "Matched through a dictionary translation.",
  ili: "Matched through linked wordnets.",
  ili_override: "Matched through linked wordnets.",
  llm: "Matched by AI rather than taken from a dictionary link.",
  pivoted_root: "Matched through an English synonym.",
  fallback: "Closest match by meaning only, with no dictionary link.",
};
const UNKNOWN_RUNG_NOTE = "Matched automatically.";

function wordMatchNote(r: NameResult): string | null {
  if ((r.depth ?? 0) > 0) {
    return r.provenance === "pivoted" ? "Reached through an English word." : null;
  }
  // The English-only search (used when /languages fails) sends no rung; its
  // root is the searched word itself.
  const rung =
    r.rootRung ?? ((r.languageCode ?? "en") === "en" ? "selected" : "");
  return ROOT_RUNG_NOTES[rung] ?? UNKNOWN_RUNG_NOTE;
}

/**
 * ⚠️ Mirrors MECH_TOKEN and MECH_HOMOGRAPH in
 * backend/app/services/green_card_retrieval.py.
 */
function nameMatchNote(r: NameResult, languageOfTrigger: string): string | null {
  const green = r.green;
  // hiddenTrigger already says how a name with a hidden trigger was found.
  if (!green || !green.triggerVisible) return null;
  if (green.mechanisms.includes("meaning_token")) {
    return green.matchTier === 0
      ? "The name's own recorded meaning matches your search."
      : `The name's own recorded meaning matches the related word “${green.triggerWord}”.`;
  }
  if (green.mechanisms.includes("homograph")) {
    const article = /^[AEIOU]/.test(languageOfTrigger) ? "an" : "a";
    return `Spelled the same as ${article} ${languageOfTrigger} word in these results.`;
  }
  return null;
}

// 14e. Two shapes, two sentences. "From Sanskrit" says borrowed;
// "Ukrainian rendering" says this spelling is an English way of writing a
// Ukrainian name. Collapsing them into one string would make the line
// assert something the categories did not.
function originText(green: NameResult["green"]): string | null {
  if (!green?.originLanguage) return null;
  return green.originShape === "rendering"
    ? `${green.originLanguage} rendering`
    : `From ${green.originLanguage}`;
}

// factsFor() is called once per card, so the lookup is built once per model.
const nodeIndex = new WeakMap<ResultsModel, Map<number, NameResult>>();
function wordsById(model: ResultsModel): Map<number, NameResult> {
  let index = nodeIndex.get(model);
  if (!index) {
    index = new Map();
    for (const tree of model.trees) {
      for (const { result } of flatten(tree.root)) {
        if (result.matchedSenseId !== undefined) {
          index.set(result.matchedSenseId, result);
        }
      }
    }
    nodeIndex.set(model, index);
  }
  return index;
}

function chainFor(r: NameResult, model: ResultsModel): ResultFacts["chain"] {
  const words = wordsById(model);
  const standalone = kindOf(r) === "name";
  const last = standalone
    ? r.parentSenseId != null
      ? words.get(r.parentSenseId)
      : undefined
    : r;

  const steps = (last?.path ?? []).map((step) => {
    const word = words.get(step.senseId);
    return { word: step.word, isName: word ? isName(word) : false };
  });
  if (last && steps.length === 0) {
    steps.push({ word: last.name, isName: isName(last) });
  }

  // The searched language's own tree already starts at the searched word.
  const first = last?.path?.[0]
    ? words.get(last.path[0].senseId)
    : last;
  const startsAtSearch =
    first?.rootRung === "selected" ||
    ((last?.languageCode ?? "en") === "en" &&
      steps[0]?.word.toLowerCase() === model.searchedWord.toLowerCase());
  if (!startsAtSearch) {
    const searched = [...words.values()].find((w) => w.rootRung === "selected");
    steps.unshift({
      word: model.searchedWord,
      isName: searched ? isName(searched) : false,
    });
  }
  if (standalone) steps.push({ word: r.name, isName: true });
  return steps;
}

export function factsFor(r: NameResult, model: ResultsModel): ResultFacts {
  const green = r.green ?? null;
  const kind = kindOf(r);
  const triggerTree = model.trees.find(
    (t) => t.key === green?.triggerLanguageCode
  );
  // On a both-card the label describes the NAME's meaning, while `meaning` is
  // the WORD's definition, so it must not be attached to `meaning`.
  const source = green?.provenanceLabel ?? null;
  return {
    meaning: r.meaning.trim() || null,
    meaningSource: kind === "both" ? null : source,
    nameMeaning: kind === "both" ? nameMeaningToShow(r) : null,
    nameMeaningSource: kind === "both" ? source : null,
    chain: chainFor(r, model),
    matchNote:
      r.category === "generated"
        ? null
        : kind === "name"
          ? nameMatchNote(r, triggerTree?.label ?? r.language)
          : wordMatchNote(r),
    isWeakMatch: kind !== "name" && r.rootRung === "fallback",
    origin: originText(green),
    alsoSurname: green?.isAlsoSurname ?? false,
    alsoWord: kind === "both",
    hiddenTrigger: green && !green.triggerVisible ? green.triggerWord : null,
    relatedFormCount: green ? green.variantTotal + green.cognateTotal : 0,
  };
}
