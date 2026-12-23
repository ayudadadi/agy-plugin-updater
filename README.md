# agy-plugin-updater

面向 **Google Antigravity** 的轻量级**自装插件更新检查器**（零外部依赖，纯 Node.js + Shadow DOM）。

每次启动 Antigravity 自动检查你自己安装的插件是否有新版本，发现更新时在**右下角弹出浮窗提示并支持一键更新**；同时在窗口右下角提供一个可拖拽的**检查更新按钮**，随时打开更新中心查看状态。

> **English summary:** A zero-dependency Antigravity sidecar plugin that checks updates for your self-installed plugins on startup, shows a bottom-right floating toast notification with one-click update, and adds a draggable update-check button inside the app. Automatically skips official Marketplace plugins.

---

## 功能特点

- **右下角可拖拽更新按钮**：默认停靠在右下角（`34×34` 磨砂玻璃图标按钮），可拖拽至任意位置并自动记忆；自动跟随深/浅色主题；有更新时显示数字角标，检查/更新时旋转。
- **启动自动检查 + 定时复检**：Antigravity 启动约 6 秒后自动检查一次，之后每 6 小时后台静默复检一次。**全部最新时完全静默不打扰**。
- **右下角浮窗提醒**：发现新版本时，右下角弹出浮窗展示 `旧版本 → 新版本`，提供 **「立即更新」**、**「查看详情」** 与关闭按钮；更新完成后会提示重载窗口或新建会话以生效。
- **插件更新中心面板**：点击悬浮按钮展开，支持「立即检查」「全部更新」、单个插件「更新」/「查看 Release」、开关「启动时自动检查」、以及「重置位置」。
- **自动识别自装插件，跳过官方市场插件**：只读解析 `~/.gemini/config/config.json`，自动忽略官方市场插件（`installedFrom.marketplace`），并将无远程源的本地插件单独折叠显示。
- **零侵入、零依赖**：使用 Shadow DOM 样式隔离，不污染宿主样式、不修改 Antigravity 客户端文件，也不依赖任何第三方 npm 包。

---

## 支持的更新策略

会自动扫描 `~/.gemini/config/plugins/` 下所有自装插件（跳过自身与官方市场插件），按插件目录结构自动匹配策略：

| 策略 | 识别条件 | 检查方式 | 一键更新 |
| :--- | :--- | :--- | :---: |
| **安装脚本 (`install-script`)** | 存在 `scripts/install.mjs`（如 `agy-fast`） | 运行 `node scripts/install.mjs update --check` | ✅ 调用 `update` |
| **本地 Git 仓库 (`local-git-repo`)** | 存在 `repo-meta.json` 且 `sourceRepoDir` 含 `.git`（如 `obsidian-prism`） | GitHub Release API（遵循插件 `config.json` 的 `updateChannel`），失败回退 `git ls-remote --tags` | ✅ 校验工作区干净后 `git pull --ff-only`，若存在 `tools/install-plugin.cjs` 则自动执行同步 |
| **直连 Git (`direct-git`)** | 插件目录自身含 `.git` | `git fetch` 并对比 `HEAD..@{u}` 提交数 | ✅ 校验工作区干净后 `git pull --ff-only` |
| **GitHub Release (`github-release`)** | `plugin.json` 的 `repository` / `homepage` 指向 GitHub | GitHub Releases API 对比 SemVer | ↗ 提供 Release 链接手动更新 |
| **纯本地 (`local`)** | 以上皆无 | 折叠显示为「无远程源」，不弹窗打扰 | — |

---

## 环境要求

1. **Google Antigravity**（桌面端）
2. **Node.js >= 22**（且 `git` 在 `PATH` 中；更新脚本类或 Git 仓库类插件会调用它们）
3. **Antigravity 启用了远程调试端口（`--remote-debugging-port=0`）**
   - 本插件与 `obsidian-prism` 等 UI 插件相同，通过本地 `DevToolsActivePort` 连接渲染窗口以注入悬浮按钮与右下角浮窗。
   - 如果你已经安装了 `obsidian-prism`，通常**已经配置好**，可直接安装本插件。
   - 如果尚未配置：
     - **Windows**：右键 Antigravity 快捷方式（桌面 / 开始菜单 / 任务栏）→ 属性 → 在「目标」末尾空格后加上 `--remote-debugging-port=0`，保存后重启 Antigravity。
     - **macOS**：通过终端启动或编写启动器附带 `--remote-debugging-port=0` 参数。
     - **Linux**：在 `.desktop` 文件的 `Exec=` 命令末尾加上 `--remote-debugging-port=0`。

---

## 安装方法

### 方式一：Git 克隆安装（推荐，方便后续更新）

**Windows（PowerShell）：**

```powershell
git clone https://github.com/ayudadadi/agy-plugin-updater.git "$env:USERPROFILE\.gemini\config\plugins\plugin-updater"
```

**macOS / Linux：**

```bash
git clone https://github.com/ayudadadi/agy-plugin-updater.git ~/.gemini/config/plugins/plugin-updater
```

> **提示**：克隆完成后，Antigravity 通常会自动发现并启动后台托管进程（无需重启）；如果未立即出现右下角按钮，请重启 Antigravity，或在侧边栏 **Customizations → Installed** 中确认 **Plugin Updater** 已开启。

### 方式二：手动下载安装

1. 前往 [GitHub 仓库](https://github.com/ayudadadi/agy-plugin-updater) 点击 **Code → Download ZIP** 并解压。
2. 将解压后的文件夹重命名为 `plugin-updater`，移动到：
   - Windows：`%USERPROFILE%\.gemini\config\plugins\plugin-updater`
   - macOS / Linux：`~/.gemini/config/plugins/plugin-updater`
3. 确保目录结构如下：
   ```text
   ~/.gemini/config/plugins/plugin-updater/
   ├── plugin.json
   ├── assets/logo.svg
   └── sidecars/updater/
       ├── sidecar.json
       ├── main.mjs
       ├── checker.mjs
       ├── cdp.mjs
       └── overlay.js
   ```
4. 重启 Antigravity 即可生效。

### 方式三：让 Antigravity 帮你安装

直接对 Antigravity 说：

> 帮我把 https://github.com/ayudadadi/agy-plugin-updater 安装到 `~/.gemini/config/plugins/plugin-updater`

---

## 配置与数据文件

- **插件配置**：`~/.gemini/config/plugin-updater-config.json`（自动生成，目前保存 `autoCheckOnStartup` 开关）
- **运行日志**：`~/.gemini/config/plugins/plugin-updater/updater.log`（自动限制在 256 KB 以内）
- **按钮位置**：保存在渲染进程 `localStorage`（键名 `agy-plugin-updater-btn-pos-v1`），可在更新中心右下角点击「重置位置」恢复默认。

> 本插件**不会修改** `~/.gemini/config/config.json`，仅做只读解析以区分官方市场插件。

---

## 更新与卸载

### 更新本插件

如果通过 **Git 克隆**安装：

**Windows（PowerShell）：**
```powershell
git -C "$env:USERPROFILE\.gemini\config\plugins\plugin-updater" pull --ff-only
```

**macOS / Linux：**
```bash
git -C ~/.gemini/config/plugins/plugin-updater pull --ff-only
```

更新后重启 Antigravity（或重新加载窗口/插件）即可生效。

### 卸载

1. 在 Antigravity 的 **Customizations → Installed** 中关闭或卸载 **Plugin Updater**；或直接删除插件目录：
   - Windows：`Remove-Item -Recurse -Force "$env:USERPROFILE\.gemini\config\plugins\plugin-updater"`
   - macOS / Linux：`rm -rf ~/.gemini/config/plugins/plugin-updater`
2. （可选）删除配置文件 `~/.gemini/config/plugin-updater-config.json`。

---

## 常见问题

**Q：安装后右下角没有出现按钮？**
1. 检查 Antigravity 启动参数是否包含 `--remote-debugging-port=0`，以及对应数据目录下是否生成了 `DevToolsActivePort` 文件：
   - Windows：`%APPDATA%\Antigravity\DevToolsActivePort`
   - macOS：`~/Library/Application Support/Antigravity/DevToolsActivePort`
   - Linux：`~/.config/Antigravity/DevToolsActivePort`
2. 查看日志 `~/.gemini/config/plugins/plugin-updater/updater.log` 是否有报错。
3. 确认 **Customizations → Installed** 中 `Plugin Updater` 处于开启状态，尝试重启 Antigravity。

**Q：Git 检查或更新失败怎么办？**
- 若网络访问 GitHub 不畅，请确保系统代理 / TUN 模式正常工作，或为 Git 配置代理。
- 若提示「本地源码仓库有未提交的修改」，插件会主动跳过以免覆盖你的改动，请先在对应仓库提交或暂存修改后再点更新。

**Q：为什么没有检测 `chrome-devtools-plugin`、`gemini-api` 等插件？**
- 这些属于 Antigravity 官方市场插件（由 Antigravity 自身管理更新），本插件默认只针对你自己安装的插件检查更新。

**Q：与 `obsidian-prism` 同时使用会冲突吗？**
- 不会。本插件是完全独立的目录，使用独立的 CDP 绑定名（`__agyPluginUpdaterRpc`）、Shadow DOM 根节点（`#agy-plugin-updater-host`）与配置文件，升级 `obsidian-prism` 也不会覆盖本插件。

---

## 安全说明

- 渲染层 CDP 绑定校验顶层主 Frame 上下文，拒绝子 `<iframe>` 越权调用。
- 仅允许打开 `https://github.com/...` 外链。
- `execFile` 全程禁用 `shell: true`；Git 调用强制附加 `-c protocol.ext.allow=never -c submodule.recurse=false -c core.fsmonitor=false`。
- 自动更新 Git 仓库前检查 `git status --porcelain`，绝不执行 `git reset --hard` 或覆盖未提交改动。
- 严格校验插件 ID 与本地路径（拒绝 UNC 路径与路径穿越）。

---

## 开发与测试

```bash
npm test
```

或直接运行：

```bash
node --test test/updater.test.mjs
```

## License

[MIT](./LICENSE)
