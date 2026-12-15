import { cubicOut } from 'svelte/easing';
import type { TransitionConfig } from 'svelte/transition';
import { duration } from '@yesid/motion/tokens';
import { isPrefersReducedMotion } from '@yesid/motion/stores/reducedMotion';

/**
 * A new step settles in with a short fade and rise. Mounting runs no intro, so the first paint never moves,
 * and reduced motion shows the step at once.
 */
export function arrive(_node: Element): TransitionConfig {
  if (isPrefersReducedMotion()) return { duration: 0 };
  return { duration: duration.normal, easing: cubicOut, css: t => `opacity: ${t}; transform: translateY(${(1 - t) * 6}px)` };
}
