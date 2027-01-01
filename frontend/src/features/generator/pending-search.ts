import type { SenseOption } from "@/lib/api/explore";

// Carries a meaning picked on the landing page to /generate. In memory only:
// never in the address (it would stay in people's history and links) and never
// in browser storage (the privacy page promises that). A reload forgets it.

export interface PendingSearch {
  word: string;
  option: SenseOption;
}

let pending: PendingSearch | null = null;

export function setPendingSearch(pick: PendingSearch): void {
  pending = pick;
}

/** Returns the waiting pick and forgets it, so it can only run once. */
export function takePendingSearch(): PendingSearch | null {
  const pick = pending;
  pending = null;
  return pick;
}
