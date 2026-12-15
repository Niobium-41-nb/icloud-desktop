'use strict';

const path = require('path');

/**
 * Identity shared with Windows through the AppUserModelID.
 *
 * Production and development runs must never share one: Explorer groups
 * taskbar buttons, toasts and jump lists by this ID, and the icon/name of the
 * first shortcut that claims it stick to the installed app. A development
 * shortcut (`Electron.lnk` → electron.exe) that inherited the production ID is
 * exactly what made the taskbar show the Electron atom.
 */
const PROD_APP_ID = 'com.icloud.desktop';
const DEV_APP_ID = 'com.icloud.desktop.dev';

function appUserModelId(isPackaged) {
  return isPackaged ? PROD_APP_ID : DEV_APP_ID;
}

/**
 * Stable, per-version file name for the AUMID icon copy under userData.
 * A new name per version also busts Explorer's icon cache.
 */
function aumidIconName(version) {
  const safe = String(version).replace(/[^0-9A-Za-z._-]/g, '_');
  return `app-icon-${safe}.ico`;
}

/**
 * True only for the stale development shortcut that impersonates the installed
 * app: production AUMID, target `electron.exe`. The icon file name may use any
 * casing; unrelated shortcuts are left untouched.
 */
function isStaleDevShortcut(details) {
  if (!details || typeof details !== 'object') return false;
  if (details.appUserModelId !== PROD_APP_ID) return false;
  const target = typeof details.target === 'string' ? details.target : '';
  return path.basename(target).toLowerCase() === 'electron.exe';
}

module.exports = { PROD_APP_ID, DEV_APP_ID, appUserModelId, aumidIconName, isStaleDevShortcut };
