'use strict';

/**
 * Navigation policy for the embedded CloudOS client.
 *
 * The shell only hosts Apple's own origins. Everything else is handed to the
 * user's default browser so that the app never turns into a general purpose
 * browser with a stolen window (and so that phishing links cannot masquerade
 * inside the iCloud chrome).
 */

/** Top-level navigations that may stay inside the application window. */
const IN_APP_HOSTS = [
  'icloud.com.cn',
  'icloud.com',
  'idmsa.apple.com',
  'appleid.apple.com',
  'appleid.cdn-apple.com'
];

/**
 * Hosts that actually serve the CloudOS application. Authentication hosts are
 * deliberately excluded: they may open inside a popup, but they must never be
 * remembered as the page the next launch starts on.
 */
const APP_HOSTS = ['icloud.com.cn', 'icloud.com'];

/** Schemes the shell may hand to the user's default handlers. */
const EXTERNAL_SCHEMES = new Set(['http:', 'https:', 'mailto:', 'tel:', 'sms:']);

function parseUrl(rawUrl) {
  try {
    return new URL(rawUrl);
  } catch {
    return null;
  }
}

function hostOf(rawUrl) {
  const url = parseUrl(rawUrl);
  return url ? url.hostname.toLowerCase() : '';
}

function schemeOf(rawUrl) {
  const url = parseUrl(rawUrl);
  return url ? url.protocol : '';
}

function isTrustedHttpsUrl(url) {
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
  const host = url.hostname.toLowerCase();
  return IN_APP_HOSTS.some((h) => host === h || host.endsWith('.' + h));
}

function isInAppUrl(rawUrl) {
  if (!rawUrl) return false;
  if (rawUrl === 'about:blank') return true;

  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }

  if (url.protocol === 'blob:') {
    try {
      return isTrustedHttpsUrl(new URL(rawUrl.slice('blob:'.length)));
    } catch {
      return false;
    }
  }
  return isTrustedHttpsUrl(url);
}

/**
 * True for top-level pages that belong to the CloudOS application itself.
 *
 * Stricter than `isInAppUrl`: blob/about:blank documents and Apple's auth
 * hosts are valid inside the window, but restoring one of them on the next
 * launch would land the user on a dead or confusing page.
 */
function isAppPageUrl(rawUrl) {
  const url = parseUrl(rawUrl);
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) return false;
  const host = url.hostname.toLowerCase();
  return APP_HOSTS.some((h) => host === h || host.endsWith('.' + h));
}

/**
 * True when a URL is safe to hand to the OS default handler.
 *
 * The site is third-party code: a `javascript:` or `file:` "link" must never
 * reach `shell.openExternal`, which would execute it through the shell.
 */
function isSafeExternalUrl(rawUrl) {
  const url = parseUrl(rawUrl);
  if (!url || !EXTERNAL_SCHEMES.has(url.protocol)) return false;
  return !url.username && !url.password;
}

/** Links that should always open in the user's browser. */
function isExternalUrl(rawUrl) {
  if (!rawUrl) return false;
  const scheme = schemeOf(rawUrl);
  if (scheme === 'mailto:' || scheme === 'tel:' || scheme === 'sms:') return true;
  if (scheme !== 'https:' && scheme !== 'http:') return false;
  return !isInAppUrl(rawUrl);
}

module.exports = {
  IN_APP_HOSTS,
  APP_HOSTS,
  isInAppUrl,
  isAppPageUrl,
  isSafeExternalUrl,
  isExternalUrl,
  hostOf
};
