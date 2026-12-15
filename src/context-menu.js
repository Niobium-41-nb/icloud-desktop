'use strict';

/**
 * Browser-style right-click menu for the hosted CloudOS pages.
 *
 * Electron renders no context menu of its own, so without this a text field
 * inside the site cannot be pasted into with the mouse and a link cannot be
 * copied — the two things users expect from a desktop client.
 *
 * `buildTemplate` is a pure function (handlers are lazy closures) so the menu
 * shape can be asserted in plain Node.
 */

const { BrowserWindow, Menu, clipboard, shell } = require('electron');
const { isSafeExternalUrl } = require('./navigation');

const MAX_SUGGESTIONS = 5;

/** Drops leading, trailing and doubled separators so every menu looks sane. */
function trimSeparators(items) {
  const out = items.filter(
    (item, index) => !(item.type === 'separator' && items[index - 1] && items[index - 1].type === 'separator')
  );
  while (out.length && out[0].type === 'separator') out.shift();
  while (out.length && out[out.length - 1].type === 'separator') out.pop();
  return out;
}

/**
 * @param {object} params  the `context-menu` event payload from WebContents
 * @param {object} contents the WebContents the menu acts on
 */
function buildTemplate(params, contents) {
  const items = [];
  const editable = !!params.isEditable;
  const flags = params.editFlags || {};
  const selection = typeof params.selectionText === 'string' ? params.selectionText.trim() : '';

  if (params.misspelledWord && Array.isArray(params.dictionarySuggestions) && params.dictionarySuggestions.length) {
    for (const word of params.dictionarySuggestions.slice(0, MAX_SUGGESTIONS)) {
      items.push({ label: word, click: () => contents.replaceMisspelling(word) });
    }
    items.push({ type: 'separator' });
  }

  if (params.linkURL) {
    const url = params.linkURL;
    if (isSafeExternalUrl(url)) {
      items.push({ label: '在默认浏览器中打开链接', click: () => shell.openExternal(url).catch(() => {}) });
    }
    items.push(
      { label: '复制链接地址', click: () => clipboard.writeText(url) },
      { type: 'separator' }
    );
  }

  if (editable) {
    items.push(
      { label: '撤销', enabled: flags.canUndo !== false, click: () => contents.undo() },
      { label: '重做', enabled: flags.canRedo !== false, click: () => contents.redo() },
      { type: 'separator' },
      { label: '剪切', enabled: flags.canCut !== false, click: () => contents.cut() },
      { label: '复制', enabled: flags.canCopy !== false, click: () => contents.copy() },
      { label: '粘贴', enabled: flags.canPaste !== false, click: () => contents.paste() },
      { label: '全选', enabled: flags.canSelectAll !== false, click: () => contents.selectAll() },
      { type: 'separator' }
    );
  } else if (selection) {
    items.push({ label: '复制', click: () => contents.copy() }, { type: 'separator' });
  }

  if (params.mediaType === 'image' && Number.isFinite(params.x) && Number.isFinite(params.y)) {
    items.push({ label: '复制图片', click: () => contents.copyImageAt(params.x, params.y) }, { type: 'separator' });
  }

  items.push(
    { label: '重新加载', click: () => contents.reload() },
    { label: '检查元素', click: () => contents.inspectElement(params.x || 0, params.y || 0) }
  );

  return trimSeparators(items);
}

function attach(contents) {
  contents.on('context-menu', (_event, params) => {
    // The local settings window is a form, not a document — no menu there.
    if (!/^https?:/i.test(contents.getURL())) return;
    const template = buildTemplate(params, contents);
    if (!template.length) return;
    const window = BrowserWindow.fromWebContents(contents);
    try {
      Menu.buildFromTemplate(template).popup(window ? { window } : {});
    } catch {
      /* window vanished between click and popup */
    }
  });
}

module.exports = { attach, buildTemplate, MAX_SUGGESTIONS };
