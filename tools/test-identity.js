'use strict';

/**
 * Checks for the Windows application identity rules (no Electron runtime).
 *
 *   node tools/test-identity.js
 */

const assert = require('assert');
const path = require('path');

const identity = require(path.join(__dirname, '..', 'src', 'identity.js'));

let pass = 0;
function check(label, actual, expected) {
  assert.strictEqual(actual, expected, `${label}: expected ${expected}, got ${actual}`);
  pass++;
}

// --- AppUserModelID isolation ---------------------------------------------
check('packaged build uses the production AUMID', identity.appUserModelId(true), 'com.icloud.desktop');
check('development run uses a separate AUMID', identity.appUserModelId(false), 'com.icloud.desktop.dev');
check('production and development IDs differ', identity.PROD_APP_ID !== identity.DEV_APP_ID, true);

// --- versioned AUMID icon name -------------------------------------------
check('icon name includes the version', identity.aumidIconName('1.0.5'), 'app-icon-1.0.5.ico');
check('icon name sanitises path separators', identity.aumidIconName('../1.0/5 beta'), 'app-icon-.._1.0_5_beta.ico');

// --- stale development shortcut detection ---------------------------------
const stale = {
  target: 'C:\\dev\\icloud\\node_modules\\electron\\dist\\electron.exe',
  appUserModelId: 'com.icloud.desktop'
};

check('detects a stale electron.exe shortcut', identity.isStaleDevShortcut(stale), true);
check('matches electron.exe case-insensitively', identity.isStaleDevShortcut({
  target: 'C:\\dev\\node_modules\\electron\\dist\\ELECTRON.EXE',
  appUserModelId: 'com.icloud.desktop'
}), true);
check('keeps the installed app shortcut', identity.isStaleDevShortcut({
  target: 'C:\\Users\\me\\AppData\\Local\\Programs\\iCloud\\iCloud.exe',
  appUserModelId: 'com.icloud.desktop'
}), false);
check('keeps a shortcut with the development AUMID', identity.isStaleDevShortcut({
  target: 'C:\\dev\\node_modules\\electron\\dist\\electron.exe',
  appUserModelId: 'com.icloud.desktop.dev'
}), false);
check('keeps lookalike targets', identity.isStaleDevShortcut({
  target: 'C:\\tools\\my-electron.exe',
  appUserModelId: 'com.icloud.desktop'
}), false);
check('ignores missing details', identity.isStaleDevShortcut(null), false);
check('ignores an object without a target', identity.isStaleDevShortcut({ appUserModelId: 'com.icloud.desktop' }), false);

console.log(`ok — ${pass} identity assertions passed`);
