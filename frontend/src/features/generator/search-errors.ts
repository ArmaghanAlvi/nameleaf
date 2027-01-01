import { ApiError } from "@/lib/api/explore";

// A fetch that fails after this long is most likely the browser or a proxy
// closing a long search's connection rather than the network. Heuristic from
// B-5.4's browser limits (~300 s, unverified), not a measured value.
const LONG_SEARCH_CUTOFF_MS = 240_000;

export type ErrorTone = "error" | "busy";

// How a failed search reads on the page (trace-E3). Backend messages for
// 422/503/504 (B-5.1's {"detail": {code, message, retryAfter}}) are written
// for users and shown as they are; everything else gets plain wording.
export function searchErrorView(
  error: unknown,
  elapsedMs: number
): { text: string; tone: ErrorTone } {
  if (error instanceof ApiError) {
    if (error.userMessage) {
      if (error.status === 503) {
        const retry =
          error.retryAfter !== null
            ? ` You can try again in about ${error.retryAfter} seconds.`
            : "";
        return { text: `${error.userMessage}${retry}`, tone: "busy" };
      }
      return { text: error.userMessage, tone: "error" };
    }
    if (error.status === 502 || error.status === 503 || error.status === 504) {
      return {
        text: "NameLeaf's search isn't responding right now. Please try again in a minute.",
        tone: "error",
      };
    }
    return {
      text: "Something went wrong on our side. Please try again; if it keeps happening, email contact@nameleaf.app.",
      tone: "error",
    };
  }
  if (error instanceof TypeError) {
    // fetch() rejects with a TypeError when no response arrived at all.
    return elapsedMs >= LONG_SEARCH_CUTOFF_MS
      ? {
          text: "The search ran too long and the connection closed. Try a smaller search (lower breadth or depth).",
          tone: "error",
        }
      : {
          text: "Couldn't reach NameLeaf. Check your connection and keep this page open while a search runs, then try again.",
          tone: "error",
        };
  }
  return {
    text: "Something went wrong on our side. Please try again; if it keeps happening, email contact@nameleaf.app.",
    tone: "error",
  };
}
