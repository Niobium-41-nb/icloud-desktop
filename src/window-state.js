'use strict';

/**
 * Keeps the main window on screen across monitor changes and restarts.
 *
 * `fitToWorkArea` is pure — the display list is injected — so the geometry
 * rules can be unit tested without an Electron runtime.
 */

const { screen } = require('electron');

const MIN_WIDTH = 380;
const MIN_HEIGHT = 300;
const MAX_SIZE = 10000;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function intersectionArea(a, b) {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
}

/**
 * Fits a remembered rectangle into the work area it overlaps most.
 *
 * A window larger than the screen (saved on a 4K display, reopened on a laptop,
 * or left behind by a DPI change) is shrunk instead of hanging off the edge,
 * and one remembered from a monitor that no longer exists falls back to the
 * default size so Electron can center it.
 */
function fitToWorkArea(bounds, displays) {
  const width = clamp(Math.round(bounds.width) || MIN_WIDTH, MIN_WIDTH, MAX_SIZE);
  const height = clamp(Math.round(bounds.height) || MIN_HEIGHT, MIN_HEIGHT, MAX_SIZE);

  if (!Number.isFinite(bounds.x) || !Number.isFinite(bounds.y)) {
    return { width, height };
  }

  const rect = { x: bounds.x, y: bounds.y, width, height };
  let target = null;
  let best = 0;
  for (const display of displays || []) {
    const area = intersectionArea(rect, display.workArea);
    if (area > best) {
      best = area;
      target = display;
    }
  }
  if (!target) return { width, height };

  const wa = target.workArea;
  const fittedWidth = Math.min(width, wa.width);
  const fittedHeight = Math.min(height, wa.height);
  return {
    width: fittedWidth,
    height: fittedHeight,
    x: clamp(bounds.x, wa.x, wa.x + wa.width - fittedWidth),
    y: clamp(bounds.y, wa.y, wa.y + wa.height - fittedHeight)
  };
}

/**
 * Derives a comfortable first-run size from the actual work area instead of a
 * hard-coded pixel size, so the window never opens larger than the screen on a
 * scaled display.
 */
function defaultBounds() {
  const { workAreaSize } = screen.getPrimaryDisplay();
  return {
    width: Math.min(1280, Math.max(MIN_WIDTH, Math.round((workAreaSize.width || 1280) * 0.9))),
    height: Math.min(840, Math.max(MIN_HEIGHT, Math.round((workAreaSize.height || 840) * 0.9)))
  };
}

function restore(stored) {
  if (!stored || !Number.isFinite(stored.width) || !Number.isFinite(stored.height)) {
    return defaultBounds();
  }
  return fitToWorkArea(stored, screen.getAllDisplays());
}

function track(win, onChange) {
  let timer = null;

  const capture = () => {
    if (win.isDestroyed()) return;
    if (win.isMinimized() || win.isFullScreen()) return;
    const maximized = win.isMaximized();
    const normal = maximized ? win.getNormalBounds() : win.getBounds();
    onChange({
      bounds: { width: normal.width, height: normal.height, x: normal.x, y: normal.y },
      maximized
    });
  };

  const debounced = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(capture, 350);
  };

  win.on('resize', debounced);
  win.on('move', debounced);
  win.on('maximize', debounced);
  win.on('unmaximize', debounced);
  win.on('close', () => {
    if (timer) clearTimeout(timer);
    capture();
  });
}

module.exports = { restore, track, fitToWorkArea, MIN_WIDTH, MIN_HEIGHT };
