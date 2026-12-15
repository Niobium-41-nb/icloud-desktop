'use strict';

/**
 * Unit checks for the pure shell logic: zoom stepping, window fitting,
 * context-menu shape and route accelerators.
 *
 * None of it needs an Electron runtime — the modules only touch `electron` from
 * inside functions that the tests never call.
 *
 *   node tools/test-shell.js
 */

const assert = require('assert');
const path = require('path');

const zoom = require(path.join(__dirname, '..', 'src', 'zoom.js'));
const windowState = require(path.join(__dirname, '..', 'src', 'window-state.js'));
const contextMenu = require(path.join(__dirname, '..', 'src', 'context-menu.js'));
const permissions = require(path.join(__dirname, '..', 'src', 'permissions.js'));
const apps = require(path.join(__dirname, '..', 'src', 'apps.js'));

let pass = 0;
function check(label, actual, expected) {
  assert.deepStrictEqual(
    actual,
    expected,
    `${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
  );
  pass++;
}

// --- zoom stepping ---------------------------------------------------------
check('zoom in from 100%', zoom.stepZoom(1, 1), 1.1);
check('zoom out from 100%', zoom.stepZoom(1, -1), 0.9);
check('off-grid zoom out lands on 100%', zoom.stepZoom(1.05, -1), 1);
check('off-grid zoom in lands on 110%', zoom.stepZoom(1.05, 1), 1.1);
check('cannot zoom past the top', zoom.stepZoom(2.5, 1), 2.5);
check('cannot zoom below the bottom', zoom.stepZoom(0.5, -1), 0.5);
check('clamps above the range', zoom.clampZoom(9), 2.5);
check('clamps below the range', zoom.clampZoom(0.1), 0.5);
check('invalid factor falls back to 100%', zoom.clampZoom('abc'), 1);

let factor = zoom.MIN_ZOOM;
const visited = [factor];
while (factor < zoom.MAX_ZOOM) {
  factor = zoom.stepZoom(factor, 1);
  visited.push(factor);
}
check('every step is reachable exactly once', visited, zoom.ZOOM_STEPS);

// --- window fitting --------------------------------------------------------
const primary = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
const secondary = { workArea: { x: -1600, y: 0, width: 1600, height: 860 } };

check(
  'keeps a window that already fits',
  windowState.fitToWorkArea({ width: 1000, height: 700, x: 100, y: 100 }, [primary]),
  { width: 1000, height: 700, x: 100, y: 100 }
);
check(
  'shrinks a window larger than the screen',
  windowState.fitToWorkArea({ width: 3000, height: 2000, x: 0, y: 0 }, [primary]),
  { width: 1920, height: 1040, x: 0, y: 0 }
);
check(
  'pulls a window back on screen',
  windowState.fitToWorkArea({ width: 800, height: 600, x: 1800, y: 1000 }, [primary]),
  { width: 800, height: 600, x: 1120, y: 440 }
);
check(
  'keeps negative coordinates on a left-hand monitor',
  windowState.fitToWorkArea({ width: 1200, height: 800, x: -1500, y: 20 }, [primary, secondary]),
  { width: 1200, height: 800, x: -1500, y: 20 }
);
check(
  'forgets a monitor that no longer exists',
  windowState.fitToWorkArea({ width: 800, height: 600, x: 9000, y: 9000 }, [primary]),
  { width: 800, height: 600 }
);
check(
  'enforces the minimum size',
  windowState.fitToWorkArea({ width: 100, height: 100 }, [primary]),
  { width: 380, height: 300 }
);

// --- context menu ----------------------------------------------------------
function stubContents() {
  const calls = [];
  const record = (name) => (...args) => calls.push([name, ...args]);
  return {
    calls,
    undo: record('undo'),
    redo: record('redo'),
    cut: record('cut'),
    copy: record('copy'),
    paste: record('paste'),
    selectAll: record('selectAll'),
    reload: record('reload'),
    copyImageAt: record('copyImageAt'),
    inspectElement: record('inspectElement'),
    replaceMisspelling: record('replaceMisspelling')
  };
}

const labelsOf = (template) => template.filter((item) => item.type !== 'separator').map((item) => item.label);
const hasDoubledSeparator = (template) =>
  template.some((item, index) => item.type === 'separator' && template[index - 1] && template[index - 1].type === 'separator');

const blank = contextMenu.buildTemplate({}, stubContents());
check('blank page menu', labelsOf(blank), ['重新加载', '检查元素']);
check('blank page menu has no doubled separator', hasDoubledSeparator(blank), false);

const selection = contextMenu.buildTemplate({ selectionText: '  hello  ' }, stubContents());
check('selected text menu', labelsOf(selection), ['复制', '重新加载', '检查元素']);

const link = contextMenu.buildTemplate({ linkURL: 'https://example.com/a' }, stubContents());
check('link menu', labelsOf(link), ['在默认浏览器中打开链接', '复制链接地址', '重新加载', '检查元素']);

const unsafeLink = contextMenu.buildTemplate({ linkURL: 'javascript:alert(1)' }, stubContents());
check('unsafe link is copy-only', labelsOf(unsafeLink), ['复制链接地址', '重新加载', '检查元素']);
check('unsafe link has no doubled separator', hasDoubledSeparator(unsafeLink), false);

const editable = contextMenu.buildTemplate(
  { isEditable: true, editFlags: { canPaste: false, canUndo: true } },
  stubContents()
);
check('editable menu', labelsOf(editable), ['撤销', '重做', '剪切', '复制', '粘贴', '全选', '重新加载', '检查元素']);
check('paste disabled when the clipboard is empty', editable.find((i) => i.label === '粘贴').enabled, false);
check('undo enabled by editFlags', editable.find((i) => i.label === '撤销').enabled, true);
check('edit items default to enabled', editable.find((i) => i.label === '复制').enabled, true);
check('editable menu has no doubled separator', hasDoubledSeparator(editable), false);

const copyItem = editable.find((i) => i.label === '复制');
check('copy is a click handler, not a separator', typeof copyItem.click, 'function');

const spell = contextMenu.buildTemplate(
  {
    misspelledWord: 'helo',
    dictionarySuggestions: ['hello', 'help', 'held', 'helm', 'hell', 'hello there'],
    isEditable: true,
    editFlags: {}
  },
  stubContents()
);
check(
  'spelling suggestions come first and are capped',
  labelsOf(spell).slice(0, contextMenu.MAX_SUGGESTIONS),
  ['hello', 'help', 'held', 'helm', 'hell']
);
check('separator follows the suggestions', spell[contextMenu.MAX_SUGGESTIONS].type, 'separator');

const image = contextMenu.buildTemplate({ mediaType: 'image', x: 10, y: 20 }, stubContents());
check('image menu', labelsOf(image), ['复制图片', '重新加载', '检查元素']);

const stub = stubContents();
const wired = contextMenu.buildTemplate({ isEditable: true, editFlags: {} }, stub);
wired.find((i) => i.label === '全选').click();
check('click reaches the WebContents', stub.calls, [['selectAll']]);
check('editable template is stable', labelsOf(editable), labelsOf(wired));

// --- permission policy -----------------------------------------------------
const appOrigin = 'https://www.icloud.com.cn/';
check('notifications granted on an app page', permissions.permissionDecision('notifications', appOrigin, true), true);
check('notifications follow the user setting', permissions.permissionDecision('notifications', appOrigin, false), false);
check('fullscreen granted on an app page', permissions.permissionDecision('fullscreen', appOrigin, true), true);
check(
  'clipboard granted inside Apple auth frame',
  permissions.permissionDecision(
    'clipboard-sanitized-write',
    'https://idmsa.apple.com/appleauth/auth/authorize/signin',
    true
  ),
  true
);
check('unknown permission denied', permissions.permissionDecision('geolocation', appOrigin, true), false);
check('external origin denied', permissions.permissionDecision('fullscreen', 'https://example.com/', true), false);
check('missing origin denied', permissions.permissionDecision('fullscreen', '', true), false);
check('blank frame inherits app permission', permissions.permissionDecision('fullscreen', 'about:blank', true), true);

// --- route accelerators ----------------------------------------------------
check('first route uses Alt+0', apps.appAccelerator(0), 'Alt+0');
check('tenth route uses Alt+9', apps.appAccelerator(9), 'Alt+9');
check('eleventh route gets no accelerator', apps.appAccelerator(10), null);
check('negative index gets no accelerator', apps.appAccelerator(-1), null);
check('non-integer index gets no accelerator', apps.appAccelerator(1.5), null);
check(
  'accelerators are unique',
  new Set(apps.APPS.map((_, index) => apps.appAccelerator(index)).filter(Boolean)).size,
  Math.min(apps.APPS.length, 10)
);

console.log(`ok — ${pass} shell assertions passed`);
