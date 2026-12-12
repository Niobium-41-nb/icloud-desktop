'use strict';

/**
 * Page-zoom arithmetic.
 *
 * Kept free of Electron so the stepping rules — the part that used to skip a
 * notch when the slider produced an off-grid value such as 105% — can be unit
 * tested with plain Node.
 */

const ZOOM_STEPS = [0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.5, 1.75, 2, 2.5];
const MIN_ZOOM = ZOOM_STEPS[0];
const MAX_ZOOM = ZOOM_STEPS[ZOOM_STEPS.length - 1];

/** Floating-point slack: zoom factors round-trip through the page as doubles. */
const EPSILON = 0.001;

function clampZoom(factor) {
  const value = Number(factor);
  if (!Number.isFinite(value)) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
}

/**
 * Returns the next stop in `direction` (+1 in, -1 out).
 *
 * The result is always strictly on the other side of `current`, so an
 * off-grid factor (105%) steps to 110% / 100% rather than jumping a notch.
 */
function stepZoom(current, direction) {
  const value = clampZoom(current);
  if (direction > 0) {
    return ZOOM_STEPS.find((step) => step > value + EPSILON) || MAX_ZOOM;
  }
  if (direction < 0) {
    for (let i = ZOOM_STEPS.length - 1; i >= 0; i -= 1) {
      if (ZOOM_STEPS[i] < value - EPSILON) return ZOOM_STEPS[i];
    }
    return MIN_ZOOM;
  }
  return value;
}

module.exports = { ZOOM_STEPS, MIN_ZOOM, MAX_ZOOM, clampZoom, stepZoom };
