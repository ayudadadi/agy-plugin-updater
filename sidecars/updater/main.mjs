#!/usr/bin/env node
// Plugin Updater Sidecar Daemon for Antigravity.
// - Connects to Antigravity's existing DevToolsActivePort (CDP)
// - Injects a compact draggable "Plugin Updates" button + bottom-right notification toast
// - Automatically checks self-installed plugins shortly after startup (and every 6h)
// - Executes safe updates via each plugin's native installer or fast-forward git pull

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CdpSession, discoverActivePort, listEligiblePages } from './cdp.mjs';
import {
  checkPluginUpdate,
  discoverPlugins,
  getDefaultPaths,
  isAllowedExternalUrl,
  isValidPluginId,
  updatePlugin,
} from './checker.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');
const OVERLAY_PATH = path.join(__dirname, 'overlay.js');
const PID_FILE = path.join(PLUGIN_ROOT, '.daemon.pid');
const LOG_FILE = path.join(PLUGIN_ROOT, 'updater.log');
const RPC_BINDING = '__agyPluginUpdaterRpc';

const STARTUP_CHECK_DELAY_MS = 6000;
const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const MANUAL_COOLDOWN_MS = 8000;
const TARGET_SCAN_INTERVAL_MS = 2500;

const IS_MANAGED_SIDECAR = process.execArgv.some((a) => String(a).includes('sidecar_sdk'));

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 256 * 1024) {
      fs.writeFileSync(LOG_FILE, '');
    }
    fs.appendFileSync(LOG_FILE, line, 'utf8');
  } catch {}
}

function readUpdaterConfig(filePath) {
  const defaults = { autoCheckOnStartup: true };
  try {
    if (!fs.existsSync(filePath)) return defaults;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return {
      autoCheckOnStartup: raw?.autoCheckOnStartup !== false,
    };
  } catch {
    return defaults;
  }
}

function writeUpdaterConfig(filePath, cfg) {
  const tmp = `${filePath}.tmp.${process.pid}`;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function acquirePidLock() {
  try {
    if (fs.existsSync(PID_FILE)) {
      const prev = JSON.parse(fs.readFileSync(PID_FILE, 'utf8'));
      const prevPid = Number(prev?.pid);
      if (prevPid && prevPid !== process.pid && isPidAlive(prevPid)) {
        if (IS_MANAGED_SIDECAR && !prev?.managed) {
          // Managed Antigravity sidecar supersedes manual preview instance.
          try {
            process.kill(prevPid, 'SIGTERM');
          } catch {}
          log(`Superseding manual preview PID ${prevPid}`);
        } else if (!IS_MANAGED_SIDECAR && prev?.managed) {
          log(`Managed sidecar already running (PID ${prevPid}); exiting.`);
          return false;
        } else {
          log(`Another instance already running (PID ${prevPid}); exiting.`);
          return false;
        }
      }
    }
  } catch {}
  const lock = {
    pid: process.pid,
    managed: IS_MANAGED_SIDECAR,
    startedAt: Date.now(),
  };
  fs.writeFileSync(PID_FILE, JSON.stringify(lock), 'utf8');
  return true;
}

function releasePidLock() {
  try {
    if (!fs.existsSync(PID_FILE)) return;
    const cur = JSON.parse(fs.readFileSync(PID_FILE, 'utf8'));
    if (Number(cur?.pid) === process.pid) {
      fs.unlinkSync(PID_FILE);
    }
  } catch {}
}

function openExternalGitHubUrl(url) {
  if (!isAllowedExternalUrl(url)) return;
  if (process.platform === 'win32') {
    execFile('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true }, () => {});
  } else if (process.platform === 'darwin') {
    execFile('open', [url], () => {});
  } else {
    execFile('xdg-open', [url], () => {});
  }
}

function buildOverlaySource() {
  return fs.readFileSync(OVERLAY_PATH, 'utf8');
}

class PluginUpdaterDaemon {
  constructor() {
    this.paths = getDefaultPaths();
    this.config = readUpdaterConfig(this.paths.updaterConfigPath);
    this.sessions = new Map(); // targetId -> { session, mainFrameId, mainContextIds }
    this.activePort = null;
    this.discovered = { userPlugins: [], officialPlugins: [], localOnlyPlugins: [] };
    this.state = {
      checking: false,
      updatingId: null,
      updatingAll: false,
      autoCheckOnStartup: this.config.autoCheckOnStartup,
      lastCheckAt: null,
      toastVisible: false,
      toastDismissed: false,
      plugins: [],
      officialPlugins: [],
      localOnlyPlugins: [],
      notice: '',
      noticeTone: 'info',
    };
    this.lastManualCheckMs = 0;
    this.startupCheckScheduled = false;
    this.overlayScript = buildOverlaySource();
    this.stopping = false;
    this.scanTimer = null;
    this.periodicTimer = null;
    this.startupTimer = null;
    this.toastClearTimer = null;
  }

  refreshInventory() {
    this.discovered = discoverPlugins(this.paths);
    const prevById = new Map(this.state.plugins.map((p) => [p.id, p]));
    this.state.plugins = this.discovered.userPlugins.map((p) => {
      const prev = prevById.get(p.id);
      if (prev && prev.currentVersion === p.version && prev.strategy === p.strategy) {
        return { ...prev, displayName: p.displayName, enabled: p.enabled };
      }
      return {
        id: p.id,
        displayName: p.displayName,
        strategy: p.strategy,
        enabled: p.enabled,
        updateChannel: p.updateChannel,
        currentVersion: p.version,
        latestVersion: p.version,
        updateAvailable: false,
        canUpdate: false,
        releaseUrl: p.github?.releasesUrl || null,
        status: 'idle',
        message: '',
      };
    });
    this.state.officialPlugins = this.discovered.officialPlugins.map((o) => ({
      id: o.id,
      displayName: o.displayName,
      version: o.version,
      marketplace: o.marketplace,
    }));
    this.state.localOnlyPlugins = this.discovered.localOnlyPlugins.map((l) => ({
      id: l.id,
      displayName: l.displayName,
      version: l.version,
    }));
  }

  broadcastState() {
    const expr = `window.__agyPluginUpdaterUI && window.__agyPluginUpdaterUI.setState(${JSON.stringify(this.state)})`;
    for (const entry of this.sessions.values()) {
      if (entry.session.closed) continue;
      entry.session.evaluate(expr, false, 3000).catch(() => {});
    }
  }

  async checkUpdates({ manual = false, showToastOnUpdate = true } = {}) {
    if (this.state.checking || this.state.updatingId || this.state.updatingAll) return;
    if (manual) {
      const now = Date.now();
      if (now - this.lastManualCheckMs < MANUAL_COOLDOWN_MS) {
        this.state.notice = '刚刚已检查过，请稍后再试';
        this.state.noticeTone = 'info';
        this.broadcastState();
        return;
      }
      this.lastManualCheckMs = now;
    }

    this.refreshInventory();
    this.state.checking = true;
    this.state.notice = '';
    this.broadcastState();

    try {
      const results = await Promise.all(
        this.discovered.userPlugins.map((plugin) => checkPluginUpdate(plugin))
      );
      this.state.plugins = results;
      this.state.lastCheckAt = new Date().toISOString();
      const outdated = results.filter((r) => r.updateAvailable);
      const errors = results.filter((r) => r.status === 'error');
      if (outdated.length > 0) {
        this.state.toastVisible = showToastOnUpdate && !this.state.toastDismissed;
        if (manual) {
          this.state.toastDismissed = false;
          this.state.toastVisible = false; // panel already shows results on manual check
          this.state.notice = `发现 ${outdated.length} 个插件有新版本`;
          this.state.noticeTone = 'info';
        }
      } else {
        this.state.toastVisible = false;
        if (manual) {
          this.state.notice =
            errors.length > 0
              ? `检查完成，有 ${errors.length} 个插件检查失败`
              : '所有自装插件均已是最新版本';
          this.state.noticeTone = errors.length > 0 ? 'err' : 'ok';
        }
      }
      log(`Checked ${results.length} plugin(s): ${outdated.length} update(s), ${errors.length} error(s)`);
    } catch (err) {
      this.state.notice = `检查出错：${String(err?.message || err).slice(0, 120)}`;
      this.state.noticeTone = 'err';
      log(`checkUpdates error: ${err?.message || err}`);
    } finally {
      this.state.checking = false;
      this.broadcastState();
    }
  }

  async runSingleUpdate(pluginId) {
    if (!isValidPluginId(pluginId)) return;
    if (this.state.updatingId || this.state.updatingAll || this.state.checking) return;
    const plugin = this.discovered.userPlugins.find((p) => p.id === pluginId);
    if (!plugin) return;

    this.state.updatingId = pluginId;
    this.state.notice = `正在更新 ${plugin.displayName}…`;
    this.state.noticeTone = 'info';
    this.broadcastState();

    const res = await updatePlugin(plugin);
    this.state.updatingId = null;

    const idx = this.state.plugins.findIndex((p) => p.id === pluginId);
    if (res.ok) {
      if (idx >= 0) {
        this.state.plugins[idx] = {
          ...this.state.plugins[idx],
          currentVersion: res.newVersion || this.state.plugins[idx].latestVersion,
          latestVersion: res.newVersion || this.state.plugins[idx].latestVersion,
          updateAvailable: false,
          canUpdate: false,
          status: 'just-updated',
          message: res.message || '已更新，建议重载窗口生效',
        };
      }
      this.state.notice = `${plugin.displayName} ${res.message || '更新完成'}`;
      this.state.noticeTone = 'ok';
      log(`Updated ${pluginId} -> ${res.newVersion}`);
      if (!this.state.plugins.some((p) => p.updateAvailable)) {
        this.state.toastVisible = false;
      }
    } else {
      if (idx >= 0) {
        this.state.plugins[idx] = {
          ...this.state.plugins[idx],
          status: 'error',
          message: res.error || '更新失败',
        };
      }
      this.state.notice = `${plugin.displayName} 更新失败：${res.error || ''}`.slice(0, 180);
      this.state.noticeTone = 'err';
      log(`Update failed for ${pluginId}: ${res.error}`);
    }
    this.broadcastState();
  }

  async runUpdateAll() {
    if (this.state.updatingId || this.state.updatingAll || this.state.checking) return;
    const targets = this.state.plugins.filter((p) => p.updateAvailable && p.canUpdate);
    if (targets.length === 0) return;

    this.state.updatingAll = true;
    let okCount = 0;
    const failed = [];

    for (const item of targets) {
      const plugin = this.discovered.userPlugins.find((p) => p.id === item.id);
      if (!plugin) continue;
      this.state.updatingId = item.id;
      this.state.notice = `正在更新 ${plugin.displayName} (${okCount + failed.length + 1}/${targets.length})…`;
      this.state.noticeTone = 'info';
      this.broadcastState();

      const res = await updatePlugin(plugin);
      const idx = this.state.plugins.findIndex((p) => p.id === item.id);
      if (res.ok) {
        okCount += 1;
        if (idx >= 0) {
          this.state.plugins[idx] = {
            ...this.state.plugins[idx],
            currentVersion: res.newVersion || this.state.plugins[idx].latestVersion,
            latestVersion: res.newVersion || this.state.plugins[idx].latestVersion,
            updateAvailable: false,
            canUpdate: false,
            status: 'just-updated',
            message: res.message || '已更新，建议重载窗口生效',
          };
        }
        log(`Updated ${item.id} -> ${res.newVersion}`);
      } else {
        failed.push(plugin.displayName);
        if (idx >= 0) {
          this.state.plugins[idx] = {
            ...this.state.plugins[idx],
            status: 'error',
            message: res.error || '更新失败',
          };
        }
        log(`Update failed for ${item.id}: ${res.error}`);
      }
    }

    this.state.updatingId = null;
    this.state.updatingAll = false;
    if (failed.length === 0) {
      this.state.toastVisible = true;
      this.state.toastDismissed = false;
      this.state.notice = `已完成 ${okCount} 个插件更新，建议重载窗口或新建会话以生效`;
      this.state.noticeTone = 'ok';
      if (this.toastClearTimer) clearTimeout(this.toastClearTimer);
      this.toastClearTimer = setTimeout(() => {
        if (!this.state.plugins.some((p) => p.updateAvailable) && !this.state.updatingAll) {
          this.state.toastVisible = false;
          this.broadcastState();
        }
      }, 8000);
      if (typeof this.toastClearTimer.unref === 'function') this.toastClearTimer.unref();
    } else {
      this.state.notice = `成功 ${okCount} 个，失败 ${failed.length} 个（${failed.join('、')}）`;
      this.state.noticeTone = 'err';
    }
    this.broadcastState();
  }

  handleRpc(rawPayload) {
    let msg;
    try {
      if (typeof rawPayload !== 'string' || rawPayload.length > 8192) return;
      msg = JSON.parse(rawPayload);
    } catch {
      return;
    }
    if (!msg || typeof msg.action !== 'string') return;
    switch (msg.action) {
      case 'getState':
        this.broadcastState();
        break;
      case 'checkUpdates':
        this.checkUpdates({ manual: Boolean(msg.manual), showToastOnUpdate: false });
        break;
      case 'updatePlugin':
        if (typeof msg.id === 'string') this.runSingleUpdate(msg.id);
        break;
      case 'updateAll':
        this.runUpdateAll();
        break;
      case 'dismissToast':
        this.state.toastVisible = false;
        this.state.toastDismissed = true;
        this.broadcastState();
        break;
      case 'setAutoCheck': {
        const enabled = Boolean(msg.enabled);
        this.config.autoCheckOnStartup = enabled;
        this.state.autoCheckOnStartup = enabled;
        try {
          writeUpdaterConfig(this.paths.updaterConfigPath, this.config);
        } catch (err) {
          log(`Failed to persist config: ${err?.message || err}`);
        }
        this.broadcastState();
        break;
      }
      case 'openUrl':
        if (typeof msg.url === 'string' && isAllowedExternalUrl(msg.url)) {
          openExternalGitHubUrl(msg.url);
        }
        break;
      default:
        break;
    }
  }

  async attachTarget(target) {
    if (this.sessions.has(target.id)) return;
    let session;
    try {
      session = await CdpSession.connect(target.webSocketDebuggerUrl);
    } catch {
      return;
    }
    const entry = {
      session,
      mainFrameId: '',
      mainContextIds: new Set(),
    };
    this.sessions.set(target.id, entry);

    session.onClose = () => {
      this.sessions.delete(target.id);
    };

    try {
      // Register listeners BEFORE enabling domains so initial main-frame context is captured immediately.
      session.on('Page.frameNavigated', (params) => {
        if (params?.frame && !params.frame.parentId) {
          entry.mainFrameId = params.frame.id;
          entry.mainContextIds.clear();
        }
      });
      session.on('Runtime.executionContextCreated', (params) => {
        const ctx = params?.context;
        if (!ctx) return;
        const isDefault = Boolean(ctx.auxData?.isDefault);
        const frameId = ctx.auxData?.frameId || '';
        if (isDefault && (!entry.mainFrameId || frameId === entry.mainFrameId)) {
          entry.mainContextIds.add(ctx.id);
        }
      });
      session.on('Runtime.executionContextDestroyed', (params) => {
        if (params?.executionContextId) {
          entry.mainContextIds.delete(params.executionContextId);
        }
      });
      session.on('Runtime.executionContextsCleared', () => {
        entry.mainContextIds.clear();
      });
      session.on('Runtime.bindingCalled', (params) => {
        if (params?.name !== RPC_BINDING) return;
        // Strict top-level main frame check: reject calls from sub-iframes
        if (entry.mainContextIds.size > 0 && !entry.mainContextIds.has(params.executionContextId)) {
          return;
        }
        this.handleRpc(params.payload);
      });

      await session.send('Page.enable', {}, 4000);
      const tree = await session.send('Page.getFrameTree', {}, 4000);
      entry.mainFrameId = tree?.frameTree?.frame?.id || '';
      await session.send('Runtime.enable', {}, 4000);

      await session.send('Runtime.addBinding', { name: RPC_BINDING }, 4000);
      await session.send('Page.addScriptToEvaluateOnNewDocument', { source: this.overlayScript }, 4000);
      await session.evaluate(this.overlayScript, false, 5000);
      await session.evaluate(
        `window.__agyPluginUpdaterUI && window.__agyPluginUpdaterUI.setState(${JSON.stringify(this.state)})`,
        false,
        3000
      );
      log(`Attached overlay to target ${target.id} (${target.title || ''})`);

      if (!this.startupCheckScheduled && this.config.autoCheckOnStartup) {
        this.startupCheckScheduled = true;
        this.startupTimer = setTimeout(() => {
          if (!this.stopping) {
            this.checkUpdates({ manual: false, showToastOnUpdate: true });
          }
        }, STARTUP_CHECK_DELAY_MS);
        if (typeof this.startupTimer.unref === 'function') this.startupTimer.unref();
      }
    } catch (err) {
      log(`Attach failed for ${target.id}: ${err?.message || err}`);
      session.close();
      this.sessions.delete(target.id);
    }
  }

  async scan() {
    if (this.stopping) return;
    try {
      const port = await discoverActivePort();
      if (!port) return;
      if (this.activePort && this.activePort !== port) {
        // Antigravity restarted on a new port; reset connections & allow fresh startup check
        for (const entry of this.sessions.values()) entry.session.close();
        this.sessions.clear();
        this.startupCheckScheduled = false;
        this.state.toastDismissed = false;
      }
      this.activePort = port;
      const pages = await listEligiblePages(port);
      const aliveIds = new Set(pages.map((p) => p.id));
      for (const [id, entry] of this.sessions.entries()) {
        if (!aliveIds.has(id) || entry.session.closed) {
          entry.session.close();
          this.sessions.delete(id);
        }
      }
      for (const page of pages) {
        if (!this.sessions.has(page.id)) {
          await this.attachTarget(page);
        }
      }
    } catch {
      // ignore transient scan failures
    }
  }

  start() {
    this.refreshInventory();
    log(`Started PluginUpdaterDaemon (pid=${process.pid}, managed=${IS_MANAGED_SIDECAR}, plugins=${this.discovered.userPlugins.map((p) => p.id).join(',')})`);
    this.scan();
    this.scanTimer = setInterval(() => this.scan(), TARGET_SCAN_INTERVAL_MS);
    this.periodicTimer = setInterval(() => {
      if (!this.stopping && this.config.autoCheckOnStartup && this.sessions.size > 0) {
        this.checkUpdates({ manual: false, showToastOnUpdate: true });
      }
    }, AUTO_CHECK_INTERVAL_MS);
    if (typeof this.periodicTimer.unref === 'function') this.periodicTimer.unref();
  }

  stop() {
    if (this.stopping) return;
    this.stopping = true;
    if (this.scanTimer) clearInterval(this.scanTimer);
    if (this.periodicTimer) clearInterval(this.periodicTimer);
    if (this.startupTimer) clearTimeout(this.startupTimer);
    if (this.toastClearTimer) clearTimeout(this.toastClearTimer);
    for (const entry of this.sessions.values()) {
      entry.session.close();
    }
    this.sessions.clear();
    releasePidLock();
    log(`Stopped PluginUpdaterDaemon (pid=${process.pid})`);
  }
}

if (acquirePidLock()) {
  const daemon = new PluginUpdaterDaemon();
  daemon.start();
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(sig, () => {
      daemon.stop();
      process.exit(0);
    });
  }
  process.on('exit', releasePidLock);
}
