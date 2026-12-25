// Plugin discovery, version checks, and safe updates for self-installed Antigravity plugins.
// Pure Node >= 22 built-ins, zero external dependencies.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const PLUGIN_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}$/;
const GITHUB_REPO_RE = /^(?:git\+)?https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i;
const GITHUB_SSH_RE = /^git@github\.com:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/i;
const UNC_RE = /^\\\\|^\/\/[^/]/;

export function getDefaultPaths() {
  const home = os.homedir();
  const configDir = path.join(home, '.gemini', 'config');
  return {
    configDir,
    pluginsDir: path.join(configDir, 'plugins'),
    configPath: path.join(configDir, 'config.json'),
    updaterConfigPath: path.join(configDir, 'plugin-updater-config.json'),
  };
}

export function isValidPluginId(id) {
  return typeof id === 'string' && PLUGIN_ID_RE.test(id);
}

export function isAllowedExternalUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    if (u.port && u.port !== '443') return false;
    return u.hostname.toLowerCase() === 'github.com';
  } catch {
    return false;
  }
}

export function parseSemver(raw) {
  if (typeof raw !== 'string') return null;
  const m = SEMVER_RE.exec(raw.trim());
  if (!m) return null;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  const pre = m[4] ? m[4].split('.').filter(Boolean) : [];
  if (m[4] && pre.length === 0) return null;
  return { major, minor, patch, pre };
}

function comparePrereleaseId(a, b) {
  const aNum = /^\d+$/.test(a);
  const bNum = /^\d+$/.test(b);
  if (aNum && bNum) {
    const na = Number(a);
    const nb = Number(b);
    return na < nb ? -1 : na > nb ? 1 : 0;
  }
  if (aNum && !bNum) return -1;
  if (!aNum && bNum) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  const aPre = pa.pre.length > 0;
  const bPre = pb.pre.length > 0;
  if (!aPre && !bPre) return 0;
  if (!aPre && bPre) return 1;
  if (aPre && !bPre) return -1;
  const len = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < len; i++) {
    if (i >= pa.pre.length) return -1;
    if (i >= pb.pre.length) return 1;
    const cmp = comparePrereleaseId(pa.pre[i], pb.pre[i]);
    if (cmp !== 0) return cmp;
  }
  return 0;
}

export function normalizeVersion(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  return s.replace(/^v(?=\d)/i, '');
}

export function parseGitHubRepoUrl(raw) {
  if (!raw) return null;
  const s = typeof raw === 'string' ? raw.trim() : typeof raw?.url === 'string' ? raw.url.trim() : '';
  if (!s) return null;
  const m = GITHUB_REPO_RE.exec(s) || GITHUB_SSH_RE.exec(s);
  if (!m) return null;
  const owner = m[1];
  const repo = m[2];
  return {
    owner,
    repo,
    url: `https://github.com/${owner}/${repo}`,
    releasesUrl: `https://github.com/${owner}/${repo}/releases`,
  };
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const st = fs.lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 2 * 1024 * 1024) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

export function resolveNodeBinary() {
  const envPath = process.env.PATH || process.env.Path || '';
  const exeName = process.platform === 'win32' ? 'node.exe' : 'node';
  for (const dir of envPath.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, exeName);
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return { cmd: candidate, needsElectronAsNode: false };
      }
    } catch {}
  }
  const winFallbacks = process.platform === 'win32'
    ? [
        path.join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe'),
        process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'nodejs', 'node.exe') : '',
      ].filter(Boolean)
    : ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node'];
  for (const candidate of winFallbacks) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return { cmd: candidate, needsElectronAsNode: false };
      }
    } catch {}
  }
  return { cmd: process.execPath, needsElectronAsNode: true };
}

export function execFileText(cmd, args, { cwd, timeoutMs = 30000, env = process.env } = {}) {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      {
        cwd,
        env,
        timeout: timeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
        encoding: 'utf8',
      },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
          killed: Boolean(err?.killed),
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          error: err ? String(err.message || stderr || 'command failed') : null,
        });
      }
    );
  });
}

function runNodeScript(scriptPath, args, opts = {}) {
  const { cmd, needsElectronAsNode } = resolveNodeBinary();
  const env = { ...process.env, ...(opts.env || {}) };
  if (needsElectronAsNode) env.ELECTRON_RUN_AS_NODE = '1';
  else delete env.ELECTRON_RUN_AS_NODE;
  return execFileText(cmd, [scriptPath, ...args], {
    cwd: opts.cwd,
    timeoutMs: opts.timeoutMs ?? 60000,
    env,
  });
}

function runGit(args, cwd, timeoutMs = 20000) {
  const safeArgs = [
    '-c', 'protocol.ext.allow=never',
    '-c', 'submodule.recurse=false',
    '-c', 'core.fsmonitor=false',
    ...args,
  ];
  return execFileText('git', safeArgs, { cwd, timeoutMs });
}

function isSafeLocalRepoDir(dirPath) {
  if (typeof dirPath !== 'string' || !dirPath.trim()) return false;
  const trimmed = dirPath.trim();
  if (!path.isAbsolute(trimmed) || UNC_RE.test(trimmed)) return false;
  try {
    const gitEntry = path.join(trimmed, '.git');
    return fs.existsSync(trimmed) && fs.statSync(trimmed).isDirectory() && fs.existsSync(gitEntry);
  } catch {
    return false;
  }
}

export function discoverPlugins({ pluginsDir, configPath, selfDirName = 'plugin-updater' } = getDefaultPaths()) {
  const hostCfg = readJsonSafe(configPath) || {};
  const pluginCfgMap = hostCfg.plugins && typeof hostCfg.plugins === 'object' ? hostCfg.plugins : {};
  const userPlugins = [];
  const officialPlugins = [];
  const localOnlyPlugins = [];

  let entries = [];
  try {
    entries = fs.readdirSync(pluginsDir, { withFileTypes: true });
  } catch {
    return { userPlugins, officialPlugins, localOnlyPlugins };
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const id = entry.name;
    if (!isValidPluginId(id)) continue;
    const dir = path.join(pluginsDir, id);
    const meta = readJsonSafe(path.join(dir, 'plugin.json')) || {};
    const displayName = String(meta.displayName || meta.name || id);
    const version = normalizeVersion(meta.version || '');
    const cfgEntry = pluginCfgMap[id] || {};
    const enabled = cfgEntry.enabled !== false && meta.disabled !== true;
    const installedFrom = cfgEntry.installedFrom || null;

    if (id === selfDirName) {
      continue;
    }

    if (installedFrom && installedFrom.marketplace) {
      officialPlugins.push({
        id,
        displayName,
        version: version || normalizeVersion(installedFrom.version || ''),
        enabled,
        marketplace: String(installedFrom.marketplace),
        strategy: 'official',
      });
      continue;
    }

    const installScript = path.join(dir, 'scripts', 'install.mjs');
    const repoMeta = readJsonSafe(path.join(dir, 'repo-meta.json'));
    const pluginConfig = readJsonSafe(path.join(dir, 'config.json'));
    const updateChannel = pluginConfig?.updateChannel === 'beta' ? 'beta' : 'stable';
    const hasDirectGit = fs.existsSync(path.join(dir, '.git'));
    const ghFromMeta = parseGitHubRepoUrl(meta.repository) || parseGitHubRepoUrl(meta.homepage);

    let strategy = 'local';
    let sourceRepoDir = null;
    let installerScript = null;
    let github = ghFromMeta;

    if (fs.existsSync(installScript)) {
      strategy = 'install-script';
      installerScript = installScript;
    } else if (repoMeta?.sourceRepoDir && isSafeLocalRepoDir(repoMeta.sourceRepoDir)) {
      strategy = 'local-git-repo';
      sourceRepoDir = path.resolve(repoMeta.sourceRepoDir);
      const pluginInstaller = path.join(sourceRepoDir, 'tools', 'install-plugin.cjs');
      if (fs.existsSync(pluginInstaller)) {
        installerScript = pluginInstaller;
      }
    } else if (hasDirectGit) {
      strategy = 'direct-git';
      sourceRepoDir = dir;
    } else if (ghFromMeta) {
      strategy = 'github-release';
    }

    const record = {
      id,
      dir,
      displayName,
      version,
      enabled,
      strategy,
      updateChannel,
      sourceRepoDir,
      installerScript,
      github,
    };

    if (strategy === 'local') {
      localOnlyPlugins.push(record);
    } else {
      userPlugins.push(record);
    }
  }

  userPlugins.sort((a, b) => a.displayName.localeCompare(b.displayName));
  officialPlugins.sort((a, b) => a.displayName.localeCompare(b.displayName));
  localOnlyPlugins.sort((a, b) => a.displayName.localeCompare(b.displayName));
  return { userPlugins, officialPlugins, localOnlyPlugins };
}

export function parseAgyFastCheckOutput(text, fallbackVersion = '') {
  const out = String(text || '').trim();
  const availMatch = /Update available:\s*v?([\d.]+(?:-[0-9A-Za-z.-]+)?)\s*->\s*v?([\d.]+(?:-[0-9A-Za-z.-]+)?)/i.exec(out);
  if (availMatch) {
    const releaseMatch = /Release notes:\s*(https:\/\/\S+)/i.exec(out);
    const compareMatch = /Compare diff\s*:\s*(https:\/\/\S+)/i.exec(out);
    return {
      status: 'update-available',
      updateAvailable: true,
      currentVersion: normalizeVersion(availMatch[1]),
      latestVersion: normalizeVersion(availMatch[2]),
      releaseUrl: releaseMatch && isAllowedExternalUrl(releaseMatch[1]) ? releaseMatch[1] : null,
      compareUrl: compareMatch && isAllowedExternalUrl(compareMatch[1]) ? compareMatch[1] : null,
      canUpdate: true,
      message: '',
    };
  }
  if (/already up to date/i.test(out)) {
    const verMatch = /v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(out);
    return {
      status: 'up-to-date',
      updateAvailable: false,
      currentVersion: normalizeVersion(verMatch?.[1] || fallbackVersion),
      latestVersion: normalizeVersion(verMatch?.[1] || fallbackVersion),
      releaseUrl: null,
      canUpdate: false,
      message: '已是最新',
    };
  }
  if (/skipped/i.test(out)) {
    return {
      status: 'up-to-date',
      updateAvailable: false,
      currentVersion: normalizeVersion(fallbackVersion),
      latestVersion: normalizeVersion(fallbackVersion),
      releaseUrl: null,
      canUpdate: false,
      message: '已跳过该版本',
    };
  }
  return {
    status: 'error',
    updateAvailable: false,
    currentVersion: normalizeVersion(fallbackVersion),
    latestVersion: '',
    releaseUrl: null,
    canUpdate: false,
    message: out.slice(0, 180) || '无法解析检查结果',
  };
}

async function fetchLatestGitHubRelease(github, channel = 'stable', fetchFn = fetch) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'agy-plugin-updater/1.0',
  };
  if (channel === 'beta') {
    const res = await fetchFn(
      `https://api.github.com/repos/${github.owner}/${github.repo}/releases?per_page=15`,
      { headers, signal: AbortSignal.timeout(8000) }
    );
    if (!res.ok) throw new Error(`GitHub API HTTP ${res.status}`);
    const list = await res.json();
    if (!Array.isArray(list)) return null;
    let best = null;
    for (const rel of list) {
      if (!rel || rel.draft || !rel.tag_name) continue;
      if (!parseSemver(rel.tag_name)) continue;
      if (!best || compareSemver(rel.tag_name, best.tag_name) > 0) best = rel;
    }
    return best
      ? {
          tag: String(best.tag_name),
          version: normalizeVersion(best.tag_name),
          url: isAllowedExternalUrl(best.html_url) ? best.html_url : github.releasesUrl,
        }
      : null;
  }

  const res = await fetchFn(
    `https://api.github.com/repos/${github.owner}/${github.repo}/releases/latest`,
    { headers, signal: AbortSignal.timeout(8000) }
  );
  if (!res.ok) throw new Error(`GitHub API HTTP ${res.status}`);
  const rel = await res.json();
  if (!rel || !rel.tag_name) return null;
  return {
    tag: String(rel.tag_name),
    version: normalizeVersion(rel.tag_name),
    url: isAllowedExternalUrl(rel.html_url) ? rel.html_url : github.releasesUrl,
  };
}

async function resolveGitHubFromRepoDir(repoDir, gitFn = runGit) {
  const res = await gitFn(['remote', 'get-url', 'origin'], repoDir, 5000);
  if (!res.ok) return null;
  return parseGitHubRepoUrl(res.stdout.trim());
}

async function checkLatestTagViaGit(repoDir, channel = 'stable', gitFn = runGit) {
  const res = await gitFn(['ls-remote', '--tags', '--refs', 'origin'], repoDir, 15000);
  if (!res.ok) return null;
  let best = null;
  for (const line of res.stdout.split(/\r?\n/)) {
    const m = /refs\/tags\/(\S+)$/.exec(line.trim());
    if (!m) continue;
    const tag = m[1];
    const parsed = parseSemver(tag);
    if (!parsed) continue;
    if (channel !== 'beta' && parsed.pre.length > 0) continue;
    if (!best || compareSemver(tag, best) > 0) best = tag;
  }
  return best ? { tag: best, version: normalizeVersion(best), url: null } : null;
}

async function checkGitBehindCommits(repoDir, gitFn = runGit) {
  const fetchRes = await gitFn(['fetch', '--quiet', 'origin'], repoDir, 20000);
  if (!fetchRes.ok) {
    throw new Error(fetchRes.stderr.trim() || fetchRes.error || 'git fetch 失败');
  }
  const headRes = await gitFn(['rev-parse', '--short', 'HEAD'], repoDir, 5000);
  const upRes = await gitFn(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], repoDir, 5000);
  const upstream = upRes.ok ? upRes.stdout.trim() : 'origin/HEAD';
  const countRes = await gitFn(['rev-list', '--count', `HEAD..${upstream}`], repoDir, 5000);
  const remoteRes = await gitFn(['rev-parse', '--short', upstream], repoDir, 5000);
  const behind = countRes.ok ? Number(countRes.stdout.trim()) : 0;
  return {
    behind: Number.isFinite(behind) && behind > 0 ? behind : 0,
    head: headRes.ok ? headRes.stdout.trim() : '',
    remote: remoteRes.ok ? remoteRes.stdout.trim() : '',
  };
}

function isTempRepoDir(dirPath) {
  if (typeof dirPath !== 'string' || !dirPath.trim()) return false;
  const norm = path.resolve(dirPath.trim()).replace(/\\/g, '/').toLowerCase();
  const sysTmp = path.resolve(os.tmpdir()).replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '');
  if (sysTmp && (norm === sysTmp || norm.startsWith(`${sysTmp}/`))) return true;
  const rawNorm = dirPath.trim().replace(/\\/g, '/').toLowerCase();
  return /^\/(?:private\/)?tmp(?:\/|$)|^\/var\/tmp(?:\/|$)/.test(rawNorm);
}

function withTempDirHint(message, repoDir) {
  if (!isTempRepoDir(repoDir)) return message;
  const hint = '源码位于临时目录，可能被系统清理';
  return message ? `${message}（${hint}）` : hint;
}

export async function checkPluginUpdate(plugin, deps = {}) {
  const fetchFn = deps.fetchFn || fetch;
  const gitFn = deps.gitFn || runGit;
  const nodeScriptFn = deps.nodeScriptFn || runNodeScript;
  const base = {
    id: plugin.id,
    displayName: plugin.displayName,
    strategy: plugin.strategy,
    enabled: plugin.enabled,
    updateChannel: plugin.updateChannel || 'stable',
    currentVersion: plugin.version || '',
    checkedAt: new Date().toISOString(),
    releaseUrl: plugin.github?.releasesUrl || null,
    canUpdate: false,
    updateAvailable: false,
    latestVersion: plugin.version || '',
    status: 'up-to-date',
    message: '',
  };

  try {
    if (plugin.strategy === 'install-script') {
      const res = await nodeScriptFn(plugin.installerScript, ['update', '--check'], {
        cwd: plugin.dir,
        timeoutMs: 30000,
      });
      const combined = `${res.stdout}\n${res.stderr}`.trim();
      if (!res.ok && !/Update available:/i.test(combined)) {
        return {
          ...base,
          status: 'error',
          message: combined.slice(0, 180) || res.error || '检查失败',
        };
      }
      const parsed = parseAgyFastCheckOutput(combined, plugin.version);
      return {
        ...base,
        ...parsed,
        releaseUrl: parsed.releaseUrl || base.releaseUrl,
      };
    }

    if (plugin.strategy === 'local-git-repo') {
      const gh = plugin.github || (await resolveGitHubFromRepoDir(plugin.sourceRepoDir, gitFn));
      let latest = null;
      let apiError = null;
      if (gh) {
        try {
          latest = await fetchLatestGitHubRelease(gh, plugin.updateChannel, fetchFn);
        } catch (err) {
          apiError = err;
        }
      }
      if (!latest) {
        latest = await checkLatestTagViaGit(plugin.sourceRepoDir, plugin.updateChannel, gitFn);
      }
      if (latest && parseSemver(plugin.version) && parseSemver(latest.version)) {
        const cmp = compareSemver(latest.version, plugin.version);
        const releaseUrl = latest.url || gh?.releasesUrl || null;
        if (cmp > 0) {
          return {
            ...base,
            status: 'update-available',
            updateAvailable: true,
            latestVersion: latest.version,
            releaseUrl,
            canUpdate: true,
            message: withTempDirHint(plugin.updateChannel === 'beta' ? 'Beta 新版本' : '新版本可用', plugin.sourceRepoDir),
          };
        }
        return {
          ...base,
          status: 'up-to-date',
          updateAvailable: false,
          latestVersion: plugin.version,
          releaseUrl,
          message: withTempDirHint('已是最新', plugin.sourceRepoDir),
        };
      }
      // Fallback for tagless git repos: check commit count ahead on upstream
      try {
        const gitInfo = await checkGitBehindCommits(plugin.sourceRepoDir, gitFn);
        if (gitInfo.behind > 0) {
          return {
            ...base,
            status: 'update-available',
            updateAvailable: true,
            currentVersion: plugin.version || gitInfo.head,
            latestVersion: `${gitInfo.remote} (+${gitInfo.behind})`,
            releaseUrl: gh?.releasesUrl || null,
            canUpdate: true,
            message: withTempDirHint(`落后 ${gitInfo.behind} 个提交`, plugin.sourceRepoDir),
          };
        }
        return {
          ...base,
          status: 'up-to-date',
          latestVersion: plugin.version || gitInfo.head,
          releaseUrl: gh?.releasesUrl || null,
          message: withTempDirHint('已是最新', plugin.sourceRepoDir),
        };
      } catch (gitErr) {
        throw apiError || gitErr;
      }
    }

    if (plugin.strategy === 'direct-git') {
      const gh = plugin.github || (await resolveGitHubFromRepoDir(plugin.sourceRepoDir, gitFn));
      const gitInfo = await checkGitBehindCommits(plugin.sourceRepoDir, gitFn);
      if (gitInfo.behind > 0) {
        return {
          ...base,
          status: 'update-available',
          updateAvailable: true,
          currentVersion: plugin.version || gitInfo.head,
          latestVersion: `${gitInfo.remote} (+${gitInfo.behind})`,
          releaseUrl: gh?.releasesUrl || null,
          canUpdate: true,
          message: `落后 ${gitInfo.behind} 个提交`,
        };
      }
      return {
        ...base,
        status: 'up-to-date',
        latestVersion: plugin.version || gitInfo.head,
        releaseUrl: gh?.releasesUrl || null,
        message: '已是最新',
      };
    }

    if (plugin.strategy === 'github-release' && plugin.github) {
      const latest = await fetchLatestGitHubRelease(plugin.github, plugin.updateChannel, fetchFn);
      if (!latest) {
        return { ...base, status: 'up-to-date', message: '未找到 Release' };
      }
      if (parseSemver(plugin.version) && compareSemver(latest.version, plugin.version) > 0) {
        return {
          ...base,
          status: 'update-available',
          updateAvailable: true,
          latestVersion: latest.version,
          releaseUrl: latest.url,
          canUpdate: false,
          message: '需手动更新',
        };
      }
      return {
        ...base,
        status: 'up-to-date',
        latestVersion: latest.version,
        releaseUrl: latest.url,
        message: '已是最新',
      };
    }

    return { ...base, status: 'local', message: '无远程源' };
  } catch (err) {
    return {
      ...base,
      status: 'error',
      message: String(err?.message || err || '检查失败').slice(0, 180),
    };
  }
}

export async function updatePlugin(plugin, deps = {}) {
  const gitFn = deps.gitFn || runGit;
  const nodeScriptFn = deps.nodeScriptFn || runNodeScript;
  const readJsonFn = deps.readJsonFn || readJsonSafe;

  try {
    if (plugin.strategy === 'install-script') {
      const beforeMeta = readJsonFn(path.join(plugin.dir, 'plugin.json')) || {};
      const beforeVersion = normalizeVersion(beforeMeta.version || plugin.version);
      const res = await nodeScriptFn(plugin.installerScript, ['update'], {
        cwd: plugin.dir,
        timeoutMs: 180000,
      });
      if (!res.ok) {
        const msg = `${res.stderr}\n${res.stdout}`.trim().slice(0, 260) || res.error || '更新失败';
        return { ok: false, error: msg };
      }
      const nextMeta = readJsonFn(path.join(plugin.dir, 'plugin.json')) || {};
      const newVersion = normalizeVersion(nextMeta.version || plugin.version);
      if (
        parseSemver(beforeVersion) &&
        parseSemver(newVersion) &&
        compareSemver(newVersion, beforeVersion) <= 0
      ) {
        return {
          ok: false,
          error: `更新后版本仍为 v${newVersion}（未实际升级），请手动运行更新脚本检查。`,
        };
      }
      return {
        ok: true,
        newVersion,
        needsReload: true,
        message: `已更新至 v${newVersion}，建议重载窗口生效`,
      };
    }

    if (plugin.strategy === 'local-git-repo' || plugin.strategy === 'direct-git') {
      const statusRes = await gitFn(['status', '--porcelain'], plugin.sourceRepoDir, 10000);
      if (!statusRes.ok) {
        return { ok: false, error: statusRes.stderr.trim() || '无法读取 Git 状态' };
      }
      if (statusRes.stdout.trim()) {
        return {
          ok: false,
          error: '本地源码仓库有未提交的修改，已跳过自动覆盖，请手动处理。',
        };
      }

      // Guard against detached HEAD or missing upstream (e.g. single-tag shallow clone)
      // so git pull cannot silently report "Already up to date."
      const branchRes = await gitFn(['symbolic-ref', '--quiet', '--short', 'HEAD'], plugin.sourceRepoDir, 5000);
      const branch = branchRes.ok ? branchRes.stdout.trim() : '';
      if (!branch) {
        return {
          ok: false,
          error: '本地源码仓库处于 detached HEAD 状态（可能是单标签浅克隆），无法自动 pull 更新，请切换到跟踪分支或重新克隆。',
        };
      }
      const upstreamRes = await gitFn(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], plugin.sourceRepoDir, 5000);
      if (!upstreamRes.ok || !upstreamRes.stdout.trim()) {
        return {
          ok: false,
          error: `当前分支 ${branch} 未设置 upstream 跟踪分支，无法自动 pull 更新。`,
        };
      }

      const beforeMeta = readJsonFn(path.join(plugin.dir, 'plugin.json')) || {};
      const beforeVersion = normalizeVersion(beforeMeta.version || plugin.version);
      const headBeforeRes = await gitFn(['rev-parse', 'HEAD'], plugin.sourceRepoDir, 5000);
      const headBefore = headBeforeRes.ok ? headBeforeRes.stdout.trim() : '';

      const fetchRes = await gitFn(['fetch', '--tags', 'origin'], plugin.sourceRepoDir, 45000);
      if (!fetchRes.ok) {
        return { ok: false, error: fetchRes.stderr.trim() || 'git fetch 失败' };
      }
      const pullRes = await gitFn(['pull', '--ff-only'], plugin.sourceRepoDir, 60000);
      if (!pullRes.ok) {
        return { ok: false, error: pullRes.stderr.trim() || 'git pull --ff-only 失败' };
      }

      const headAfterRes = await gitFn(['rev-parse', 'HEAD'], plugin.sourceRepoDir, 5000);
      const headAfter = headAfterRes.ok ? headAfterRes.stdout.trim() : '';
      const headUnchanged = Boolean(headBefore && headAfter && headBefore === headAfter);

      if (plugin.strategy === 'local-git-repo' && plugin.installerScript) {
        // Avoid pointless reinstall / daemon restart when neither HEAD nor source version moved.
        const sourceMeta = readJsonFn(path.join(plugin.sourceRepoDir, 'plugin.json')) || {};
        const sourceVersion = normalizeVersion(sourceMeta.version || '');
        const sourceVersionNewer = Boolean(
          parseSemver(beforeVersion) &&
          parseSemver(sourceVersion) &&
          compareSemver(sourceVersion, beforeVersion) > 0
        );
        if (headUnchanged && !sourceVersionNewer) {
          return {
            ok: false,
            error: beforeVersion
              ? `更新后版本仍为 v${beforeVersion}（源码提交未变化），请检查仓库 remote/fetch 配置。`
              : '源码提交未变化，请检查仓库 remote/fetch 配置。',
          };
        }

        const instRes = await nodeScriptFn(plugin.installerScript, [], {
          cwd: plugin.sourceRepoDir,
          timeoutMs: 120000,
        });
        if (!instRes.ok) {
          const msg = `${instRes.stderr}\n${instRes.stdout}`.trim().slice(0, 260) || instRes.error || '安装脚本失败';
          return { ok: false, error: msg };
        }
      }

      const nextMeta = readJsonFn(path.join(plugin.dir, 'plugin.json')) || {};
      const newVersion = normalizeVersion(nextMeta.version || plugin.version);

      const hasSemverPair = Boolean(parseSemver(beforeVersion) && parseSemver(newVersion));
      const versionUnchanged = hasSemverPair && compareSemver(newVersion, beforeVersion) <= 0;
      if (headUnchanged && (versionUnchanged || !hasSemverPair)) {
        return {
          ok: false,
          error: newVersion
            ? `更新后版本仍为 v${newVersion}（源码提交未变化），请检查仓库 remote/fetch 配置。`
            : '源码提交未变化，请检查仓库 remote/fetch 配置。',
        };
      }

      return {
        ok: true,
        newVersion,
        needsReload: true,
        message: newVersion ? `已更新至 v${newVersion}，建议重载窗口生效` : '已更新，建议重载窗口生效',
      };
    }

    return {
      ok: false,
      error: '此插件不支持自动更新，请前往 Release 页面手动更新。',
      manualUrl: plugin.github?.releasesUrl || null,
    };
  } catch (err) {
    return { ok: false, error: String(err?.message || err || '更新失败').slice(0, 240) };
  }
}
