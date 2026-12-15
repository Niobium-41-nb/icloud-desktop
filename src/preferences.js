'use strict';

const api = window.desktopSettings;
const $ = (id) => document.getElementById(id);
const status = $('status');
let statusTimer = null;
let lastMeta = null;

function flash(message) {
  status.textContent = message;
  if (statusTimer) clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    status.textContent = '';
  }, 2600);
}

function render(settings, meta) {
  if (meta) lastMeta = meta;

  $('startPage').value = settings.startPage === 'home' ? 'home' : 'last';
  $('launchAtLogin').checked = !!settings.launchAtLogin;
  $('closeToTray').checked = !!settings.closeToTray;
  $('notifications').checked = !!settings.notifications;
  $('askWhereToSave').checked = !!settings.askWhereToSave;
  $('zoom').value = String(Math.round(settings.zoomFactor * 100));
  $('zoomLabel').textContent = Math.round(settings.zoomFactor * 100) + '%';

  if (lastMeta) {
    $('meta').textContent =
      `版本 ${lastMeta.version} · Chromium ${lastMeta.chrome} · ` +
      `Electron ${lastMeta.electron} · ${lastMeta.platform}`;
  }
}

/**
 * Persists one toggle/select and re-renders from the main process' answer.
 * The answer is authoritative: the main process clamps the zoom range and may
 * normalize any value, so showing the UI from local state would make the
 * controls drift from what is actually stored.
 */
async function save(patch, message) {
  try {
    const settings = await api.set(patch);
    render(settings);
    flash(message);
    return true;
  } catch (err) {
    flash('保存失败：' + (err && err.message ? err.message : String(err)));
    return false;
  }
}

async function init() {
  const payload = await api.get();
  render(payload.settings, payload.meta);

  $('startPage').addEventListener('change', (e) => {
    save({ startPage: e.target.value }, '启动页面已更新');
  });

  $('launchAtLogin').addEventListener('change', (e) => {
    save(
      { launchAtLogin: e.target.checked },
      e.target.checked ? '将在登录时自动启动' : '已取消自动启动'
    );
  });

  $('closeToTray').addEventListener('change', (e) => {
    save(
      { closeToTray: e.target.checked },
      e.target.checked ? '关闭窗口后将保留在托盘' : '关闭窗口将退出应用'
    );
  });

  $('notifications').addEventListener('change', (e) => {
    save({ notifications: e.target.checked }, e.target.checked ? '已允许通知' : '已关闭通知');
  });

  $('askWhereToSave').addEventListener('change', (e) => {
    save(
      { askWhereToSave: e.target.checked },
      e.target.checked ? '下载前会询问保存位置' : '下载将直接保存到「下载」文件夹'
    );
  });

  const zoom = $('zoom');
  zoom.addEventListener('input', () => {
    $('zoomLabel').textContent = zoom.value + '%';
  });
  zoom.addEventListener('change', () => {
    save({ zoomFactor: Number(zoom.value) / 100 }, '缩放已更新');
  });

  $('clear').addEventListener('click', async () => {
    const button = $('clear');
    button.disabled = true;
    try {
      const result = await api.clearData();
      if (result && result.ok) flash('网站数据已清除，请重新登录');
      else if (result && result.canceled) flash('已取消');
      else flash('清除失败');
    } catch (err) {
      flash('清除失败：' + (err && err.message ? err.message : String(err)));
    } finally {
      button.disabled = false;
    }
  });

  const close = () => {
    api.close().catch(() => {
      /* the window is already closing */
    });
  };
  $('done').addEventListener('click', close);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
  });
}

init().catch((err) => {
  $('meta').textContent = '设置界面加载失败：' + err.message;
});
