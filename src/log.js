'use strict';

/**
 * Tiny append-only diagnostics log in the user data directory.
 *
 * A desktop shell has no terminal attached, so lifecycle and failure events are
 * written to `<userData>/shell.log` (rotated at ~256 KB) to keep support and
 * crash reports actionable.
 *
 * The size of the file is tracked in memory instead of being stat'ed on every
 * line: this runs on the main process' hot path (navigation, downloads), where
 * a synchronous stat per event is pure overhead.
 */

const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const MAX_BYTES = 256 * 1024;
const FILE = path.join(app.getPath('userData'), 'shell.log');

let ready = false;
/** Bytes currently in the file; -1 until the first write measures it. */
let written = -1;

function ensureDir() {
  if (ready) return;
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    ready = true;
  } catch {
    /* logging must never break startup */
  }
}

function rotate() {
  try {
    fs.renameSync(FILE, FILE + '.1');
  } catch {
    /* nothing to rotate yet */
  }
  written = 0;
}

function log(...parts) {
  ensureDir();
  if (written < 0) {
    try {
      written = fs.statSync(FILE).size;
    } catch {
      written = 0;
    }
  }

  const line =
    new Date().toISOString() +
    ' ' +
    parts
      .map((p) => {
        if (p instanceof Error) return p.stack || p.message;
        if (typeof p === 'object') {
          try {
            return JSON.stringify(p);
          } catch {
            return String(p);
          }
        }
        return String(p);
      })
      .join(' ');

  const payload = Buffer.from(line + '\n', 'utf8');
  try {
    if (written + payload.length > MAX_BYTES) rotate();
    fs.appendFileSync(FILE, payload);
    written += payload.length;
  } catch {
    /* ignore */
  }

  if (process.env.ICLOUD_DESKTOP_DEBUG) {
    // eslint-disable-next-line no-console
    console.error('[shell]', line);
  }
}

module.exports = { log, FILE };
