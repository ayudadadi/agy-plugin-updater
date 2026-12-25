import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  checkPluginUpdate,
  compareSemver,
  discoverPlugins,
  isAllowedExternalUrl,
  isValidPluginId,
  parseAgyFastCheckOutput,
  parseGitHubRepoUrl,
  updatePlugin,
} from '../sidecars/updater/checker.mjs';
import { isEligibleTarget } from '../sidecars/updater/cdp.mjs';

test('compareSemver handles release and prerelease versions', () => {
  assert.equal(compareSemver('1.1.1', '1.1.0'), 1);
  assert.equal(compareSemver('v0.4.0', '0.4.0'), 0);
  assert.equal(compareSemver('1.1.0-beta.6', '1.1.0-beta.5'), 1);
  assert.equal(compareSemver('1.1.0', '1.1.0-beta.9'), 1);
  assert.equal(compareSemver('0.3.4', '0.4.0'), -1);
});

test('URL & pluginId validation blocks unsafe values', () => {
  assert.equal(isAllowedExternalUrl('https://github.com/INK-Q/agy-fast/releases/tag/v0.4.0'), true);
  assert.equal(isAllowedExternalUrl('http://github.com/INK-Q/agy-fast'), false);
  assert.equal(isAllowedExternalUrl('javascript:alert(1)'), false);
  assert.equal(isAllowedExternalUrl('https://evil.example.com/github.com'), false);
  assert.equal(isValidPluginId('agy-fast'), true);
  assert.equal(isValidPluginId('../evil'), false);
  assert.equal(isValidPluginId('foo;rm -rf'), false);
});

test('parseGitHubRepoUrl handles https, git+, and ssh', () => {
  assert.equal(parseGitHubRepoUrl('https://github.com/INK-Q/agy-fast').repo, 'agy-fast');
  assert.equal(parseGitHubRepoUrl('git+https://github.com/RMvdesi/obsidian-prism.git').owner, 'RMvdesi');
  assert.equal(parseGitHubRepoUrl('git@github.com:foo/bar.git').url, 'https://github.com/foo/bar');
  assert.equal(parseGitHubRepoUrl('https://gitlab.com/foo/bar'), null);
});

test('parseAgyFastCheckOutput parses available and up-to-date messages', () => {
  const avail = parseAgyFastCheckOutput(
    'Update available: v0.3.4 -> v0.4.0 (notify mode).\nCompare diff : https://github.com/INK-Q/agy-fast/compare/v0.3.4...v0.4.0\nRelease notes: https://github.com/INK-Q/agy-fast/releases/tag/v0.4.0',
    '0.3.4'
  );
  assert.equal(avail.status, 'update-available');
  assert.equal(avail.updateAvailable, true);
  assert.equal(avail.currentVersion, '0.3.4');
  assert.equal(avail.latestVersion, '0.4.0');
  assert.equal(avail.releaseUrl, 'https://github.com/INK-Q/agy-fast/releases/tag/v0.4.0');

  const ok = parseAgyFastCheckOutput('agy-fast v0.4.0 is already up to date.', '0.4.0');
  assert.equal(ok.status, 'up-to-date');
  assert.equal(ok.updateAvailable, false);
});

test('discoverPlugins classifies official, user, local-only, and self correctly', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pu-test-'));
  try {
    const pluginsDir = path.join(tmp, 'plugins');
    const configPath = path.join(tmp, 'config.json');
    fs.mkdirSync(path.join(pluginsDir, 'official-p'), { recursive: true });
    fs.mkdirSync(path.join(pluginsDir, 'fast-p', 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(pluginsDir, 'local-p'), { recursive: true });
    fs.mkdirSync(path.join(pluginsDir, 'plugin-updater'), { recursive: true });
    fs.writeFileSync(path.join(pluginsDir, 'official-p', 'plugin.json'), JSON.stringify({ name: 'official-p', version: '1.0.0' }));
    fs.writeFileSync(path.join(pluginsDir, 'fast-p', 'plugin.json'), JSON.stringify({ name: 'fast-p', version: '0.4.0' }));
    fs.writeFileSync(path.join(pluginsDir, 'fast-p', 'scripts', 'install.mjs'), '// stub');
    fs.writeFileSync(path.join(pluginsDir, 'local-p', 'plugin.json'), JSON.stringify({ name: 'local-p' }));
    fs.writeFileSync(path.join(pluginsDir, 'plugin-updater', 'plugin.json'), JSON.stringify({ name: 'plugin-updater' }));
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        plugins: {
          'official-p': { installedFrom: { marketplace: 'antigravity-plugins-official', version: '1.0.0' } },
        },
      })
    );
    const res = discoverPlugins({ pluginsDir, configPath });
    assert.deepEqual(res.officialPlugins.map((p) => p.id), ['official-p']);
    assert.deepEqual(res.userPlugins.map((p) => p.id), ['fast-p']);
    assert.equal(res.userPlugins[0].strategy, 'install-script');
    assert.deepEqual(res.localOnlyPlugins.map((p) => p.id), ['local-p']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('updatePlugin refuses to clobber dirty git working tree', async () => {
  const res = await updatePlugin(
    {
      id: 'obsidian-prism',
      dir: '/tmp/fake',
      displayName: 'Obsidian Prism',
      version: '1.1.1',
      strategy: 'local-git-repo',
      sourceRepoDir: '/tmp/fake-repo',
      installerScript: null,
    },
    {
      gitFn: async (args) => {
        if (args[0] === 'status') return { ok: true, stdout: ' M README.md\n', stderr: '' };
        throw new Error('should not fetch or pull on dirty repo');
      },
    }
  );
  assert.equal(res.ok, false);
  assert.match(res.error, /未提交/);
});

test('updatePlugin fails cleanly on detached HEAD without running fetch/pull/installer', async () => {
  let installerCalled = false;
  let fetchCalled = false;
  const res = await updatePlugin(
    {
      id: 'obsidian-prism',
      dir: '/tmp/fake',
      displayName: 'Obsidian Prism',
      version: '1.1.1',
      strategy: 'local-git-repo',
      sourceRepoDir: '/private/tmp/obsidian-prism-repo',
      installerScript: '/private/tmp/obsidian-prism-repo/tools/install-plugin.cjs',
    },
    {
      gitFn: async (args) => {
        if (args[0] === 'status') return { ok: true, stdout: '', stderr: '' };
        if (args[0] === 'symbolic-ref') return { ok: false, stdout: '', stderr: '' };
        if (args[0] === 'fetch') fetchCalled = true;
        throw new Error(`unexpected git call: ${args.join(' ')}`);
      },
      nodeScriptFn: async () => {
        installerCalled = true;
        return { ok: true, stdout: '', stderr: '' };
      },
    }
  );
  assert.equal(res.ok, false);
  assert.match(res.error, /detached HEAD/);
  assert.equal(fetchCalled, false);
  assert.equal(installerCalled, false);
});

test('updatePlugin fails cleanly when branch has no upstream tracking branch', async () => {
  let installerCalled = false;
  const res = await updatePlugin(
    {
      id: 'obsidian-prism',
      dir: '/tmp/fake',
      displayName: 'Obsidian Prism',
      version: '1.1.1',
      strategy: 'local-git-repo',
      sourceRepoDir: '/tmp/fake-repo',
      installerScript: '/tmp/fake-repo/tools/install-plugin.cjs',
    },
    {
      gitFn: async (args) => {
        if (args[0] === 'status') return { ok: true, stdout: '', stderr: '' };
        if (args[0] === 'symbolic-ref') return { ok: true, stdout: 'main\n', stderr: '' };
        if (args[0] === 'rev-parse' && args[3] === '@{u}') return { ok: false, stdout: '', stderr: 'no upstream' };
        throw new Error(`unexpected git call: ${args.join(' ')}`);
      },
      nodeScriptFn: async () => {
        installerCalled = true;
        return { ok: true, stdout: '', stderr: '' };
      },
    }
  );
  assert.equal(res.ok, false);
  assert.match(res.error, /upstream/);
  assert.equal(installerCalled, false);
});

test('updatePlugin rejects no-op pull when HEAD and version are unchanged', async () => {
  let installerCalled = false;
  const res = await updatePlugin(
    {
      id: 'obsidian-prism',
      dir: '/tmp/fake',
      displayName: 'Obsidian Prism',
      version: '1.1.1',
      strategy: 'local-git-repo',
      sourceRepoDir: '/tmp/fake-repo',
      installerScript: '/tmp/fake-repo/tools/install-plugin.cjs',
    },
    {
      gitFn: async (args) => {
        if (args[0] === 'status') return { ok: true, stdout: '', stderr: '' };
        if (args[0] === 'symbolic-ref') return { ok: true, stdout: 'main\n', stderr: '' };
        if (args[0] === 'rev-parse' && args[3] === '@{u}') return { ok: true, stdout: 'origin/main\n', stderr: '' };
        if (args[0] === 'rev-parse' && args[1] === 'HEAD') return { ok: true, stdout: '438dad0e\n', stderr: '' };
        if (args[0] === 'fetch') return { ok: true, stdout: '', stderr: '' };
        if (args[0] === 'pull') return { ok: true, stdout: 'Already up to date.\n', stderr: '' };
        throw new Error(`unexpected git call: ${args.join(' ')}`);
      },
      readJsonFn: () => ({ version: '1.1.1' }),
      nodeScriptFn: async () => {
        installerCalled = true;
        return { ok: true, stdout: '', stderr: '' };
      },
    }
  );
  assert.equal(res.ok, false);
  assert.match(res.error, /v1\.1\.1/);
  assert.match(res.error, /源码提交未变化/);
  assert.equal(installerCalled, false);
});

test('updatePlugin succeeds when HEAD is unchanged but source repo version is newer than installed', async () => {
  let installerCalled = false;
  let installedVersion = '1.1.1';
  const res = await updatePlugin(
    {
      id: 'obsidian-prism',
      dir: path.join('installed', 'obsidian-prism'),
      displayName: 'Obsidian Prism',
      version: '1.1.1',
      strategy: 'local-git-repo',
      sourceRepoDir: path.join('repo', 'obsidian-prism'),
      installerScript: path.join('repo', 'obsidian-prism', 'tools', 'install-plugin.cjs'),
    },
    {
      gitFn: async (args) => {
        if (args[0] === 'status') return { ok: true, stdout: '', stderr: '' };
        if (args[0] === 'symbolic-ref') return { ok: true, stdout: 'main\n', stderr: '' };
        if (args[0] === 'rev-parse' && args[3] === '@{u}') return { ok: true, stdout: 'origin/main\n', stderr: '' };
        if (args[0] === 'rev-parse' && args[1] === 'HEAD') return { ok: true, stdout: 'abcdef12\n', stderr: '' };
        if (args[0] === 'fetch') return { ok: true, stdout: '', stderr: '' };
        if (args[0] === 'pull') return { ok: true, stdout: 'Already up to date.\n', stderr: '' };
        throw new Error(`unexpected git call: ${args.join(' ')}`);
      },
      readJsonFn: (p) => {
        if (String(p).includes(path.join('repo', 'obsidian-prism'))) return { version: '1.1.3' };
        return { version: installedVersion };
      },
      nodeScriptFn: async () => {
        installerCalled = true;
        installedVersion = '1.1.3';
        return { ok: true, stdout: '', stderr: '' };
      },
    }
  );
  assert.equal(installerCalled, true);
  assert.equal(res.ok, true);
  assert.equal(res.newVersion, '1.1.3');
});

test('updatePlugin succeeds when HEAD advances and version upgrades', async () => {
  let revCalls = 0;
  let installedVersion = '1.1.1';
  const res = await updatePlugin(
    {
      id: 'obsidian-prism',
      dir: '/tmp/installed',
      displayName: 'Obsidian Prism',
      version: '1.1.1',
      strategy: 'local-git-repo',
      sourceRepoDir: '/tmp/repo',
      installerScript: '/tmp/repo/tools/install-plugin.cjs',
    },
    {
      gitFn: async (args) => {
        if (args[0] === 'status') return { ok: true, stdout: '', stderr: '' };
        if (args[0] === 'symbolic-ref') return { ok: true, stdout: 'main\n', stderr: '' };
        if (args[0] === 'rev-parse' && args[3] === '@{u}') return { ok: true, stdout: 'origin/main\n', stderr: '' };
        if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
          revCalls += 1;
          return { ok: true, stdout: revCalls === 1 ? '438dad0e\n' : '9999aaaa\n', stderr: '' };
        }
        if (args[0] === 'fetch') return { ok: true, stdout: '', stderr: '' };
        if (args[0] === 'pull') return { ok: true, stdout: 'Updating 438dad0e..9999aaaa\n', stderr: '' };
        throw new Error(`unexpected git call: ${args.join(' ')}`);
      },
      readJsonFn: () => ({ version: installedVersion }),
      nodeScriptFn: async () => {
        installedVersion = '1.1.3';
        return { ok: true, stdout: '', stderr: '' };
      },
    }
  );
  assert.equal(res.ok, true);
  assert.equal(res.newVersion, '1.1.3');
});

test('updatePlugin rejects install-script exit 0 when version did not advance', async () => {
  const res = await updatePlugin(
    {
      id: 'agy-fast',
      dir: '/tmp/agy-fast',
      displayName: 'agy-fast',
      version: '0.4.0',
      strategy: 'install-script',
      installerScript: '/tmp/agy-fast/scripts/install.mjs',
    },
    {
      readJsonFn: () => ({ version: '0.4.0' }),
      nodeScriptFn: async () => ({ ok: true, stdout: 'done', stderr: '' }),
    }
  );
  assert.equal(res.ok, false);
  assert.match(res.error, /未实际升级/);
});

test('checkPluginUpdate respects stable channel for local-git-repo', async () => {
  const res = await checkPluginUpdate(
    {
      id: 'obsidian-prism',
      dir: '/tmp/fake',
      displayName: 'Obsidian Prism',
      version: '1.1.1',
      enabled: true,
      strategy: 'local-git-repo',
      updateChannel: 'stable',
      sourceRepoDir: '/tmp/fake-repo',
      github: {
        owner: 'RMvdesi',
        repo: 'obsidian-prism',
        url: 'https://github.com/RMvdesi/obsidian-prism',
        releasesUrl: 'https://github.com/RMvdesi/obsidian-prism/releases',
      },
    },
    {
      fetchFn: async () => ({
        ok: true,
        json: async () => ({
          tag_name: 'v1.2.0',
          html_url: 'https://github.com/RMvdesi/obsidian-prism/releases/tag/v1.2.0',
        }),
      }),
    }
  );
  assert.equal(res.status, 'update-available');
  assert.equal(res.updateAvailable, true);
  assert.equal(res.latestVersion, '1.2.0');
  assert.equal(res.canUpdate, true);
  assert.match(res.message, /临时目录/);
});

test('isEligibleTarget matches Antigravity main page and skips data/devtools/plugin targets', () => {
  assert.equal(
    isEligibleTarget({
      type: 'page',
      url: 'http://127.0.0.1:56174/c/abc',
      title: 'Chat - Antigravity',
      webSocketDebuggerUrl: 'ws://127.0.0.1:56172/devtools/page/1',
    }),
    true
  );
  assert.equal(
    isEligibleTarget({
      type: 'page',
      url: 'data:text/html,hi',
      title: 'data',
      webSocketDebuggerUrl: 'ws://127.0.0.1:56172/devtools/page/2',
    }),
    false
  );
  assert.equal(
    isEligibleTarget({
      type: 'page',
      url: 'plugin://swarm--swarm_board-1/',
      title: 'Swarm',
      webSocketDebuggerUrl: 'ws://127.0.0.1:56172/devtools/page/3',
    }),
    false
  );
});
