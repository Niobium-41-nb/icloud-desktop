'use strict';

/**
 * Permission policy for the embedded CloudOS origin.
 *
 * Electron grants permissions to the whole session, not to the trusted page
 * that happens to be on screen. The request origin is therefore part of the
 * decision: an Apple auth frame or a popup may ask, but a random subframe that
 * Apple's page embedded must not inherit the shell's clipboard/media powers.
 */

const { isInAppUrl } = require('./navigation');

/** Capabilities the hosted application legitimately uses. */
const GRANTED_PERMISSIONS = new Set([
  'notifications',
  'fullscreen',
  'pointerLock',
  'clipboard-sanitized-write',
  'mediaKeySystem'
]);

/**
 * @param {string} permission         Electron permission name
 * @param {string} requestingUrl      frame URL, origin or security origin
 * @param {boolean} notificationsEnabled user preference
 */
function permissionDecision(permission, requestingUrl, notificationsEnabled = true) {
  if (!requestingUrl || !isInAppUrl(requestingUrl)) return false;
  if (permission === 'notifications') return notificationsEnabled !== false;
  return GRANTED_PERMISSIONS.has(permission);
}

module.exports = { GRANTED_PERMISSIONS, permissionDecision };
