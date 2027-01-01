// Every time and easing of the transitions in the results, in one place, and
// what all of them share.

/** View and sort: the old results fade out, then the new ones fade in. */
export const FADE_OUT_MS = 120;
export const FADE_IN_MS = 200;

/** What leaves fades where it was. */
export const LEAVE_MS = 140;

/** What stays slides to its new place. */
export const SLIDE: KeyframeAnimationOptions = {
  duration: 320,
  delay: 40,
  easing: "cubic-bezier(.2,.7,.3,1)",
};

/** What is new fades in. */
export const ARRIVE: KeyframeAnimationOptions = { duration: 200, delay: 180 };

/** When the last of the above has ended. */
export const MOVEMENT_MS = 380;

/** Only what is this close to the window moves. The rest is simply in place. */
export const NEAR_PX = 200;

/**
 * Changes show at once: with reduced motion, and in a hidden tab, where the
 * browser neither paints nor runs animations.
 */
export const isCalm = () =>
  document.hidden || matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * `el.animate()`, or null if the browser refuses. An animation only covers a
 * page that is already right, so failing must not break the page.
 */
export function play(
  el: Element,
  frames: Keyframe[] | PropertyIndexedKeyframes,
  timing: KeyframeAnimationOptions
): Animation | null {
  try {
    return el.animate(frames, timing);
  } catch {
    return null;
  }
}
