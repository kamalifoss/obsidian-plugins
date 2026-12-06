# Obsidian Plugins · 收工键与小插件

## English

Ten standalone Obsidian plugins for saving a workspace, focusing on notes, translating text, guarding deletions, tidying daily-note properties and improving the Agent Client UI. Shougong also includes a native macOS menu bar helper.

**Screenshot placeholder** · Workspace snapshots, focus mode and Agent Client tab status.

Copy each desired folder from `plugins/` into `<vault>/.obsidian/plugins/`, then enable it in Obsidian's Community plugins settings. Check `manifest.json` in each folder for the minimum Obsidian version and desktop requirement. The Agent Client add-ons integrate with an existing Agent Client installation. Notebook Navigator Focus Mode uses Notebook Navigator.

| Plugin | Function and configuration |
| --- | --- |
| `shougong` | Snapshot and restore open notes and supported Agent Client sessions. Archives are stored in the installed plugin's `archives/`. Local Ollama summaries are optional. |
| `document-focus-mode`, `nn-focus-mode` | Focus the active document or the expanded Notebook Navigator folder. |
| `deepl-translator` | Configure a DeepL Free credential and target language in Obsidian. Translation sends the chosen text to DeepL. |
| `deletion-safety-guard` | Adds confirmation steps for deletes and writes its audit log to the installed plugin's `logs/`. |
| `daily-frontmatter-guard` | Set a daily-notes folder and template path, defaulting to `Daily` and `Templates/Daily.md`. The optional organize command ID must belong to a command registered in your vault. |
| `agent-client-branch-labels`, `agent-client-local-guard`, `agent-client-quota-resume`, `agent-client-tab-status` | Add branch labels, keep generic tab icons in place, resume eligible quota-paused sessions, and show tab status. |

Build the optional helper with Xcode Command Line Tools on macOS:

```sh
bash native/build-macos.sh
defaults write local.kamalifoss.shougong VaultName -string "My Vault"
```

The helper uses Obsidian's default vault when this preference is unset. Open the resulting `~/Applications/收工键.app`. Its shortcuts are Option+Shift+Command+S and Option+Shift+Command+R.

AI agents helped implement plugin behaviors, workspace restore and the native helper.

## 中文

十个可单独安装的 Obsidian 插件，包括收工键、文档和文件夹专注、DeepL 翻译、删除保护、日记属性维护，以及 Agent Client 的分支、图标、配额续跑和标签状态。收工键附带 macOS 菜单栏工具。

**截图占位** · 收工键存档列表、文档专注模式和 Agent Client 标签状态。

将所需插件文件夹从 `plugins/` 复制到目标库的 `.obsidian/plugins/`，并在「社区插件」里启用。每个插件的最低版本见 `manifest.json`。相关扩展依赖 Agent Client 或 Notebook Navigator 已在目标库安装。

DeepL 的密钥和目标语种在插件设置中填写，密钥存于本地插件数据。日记插件可设置日记目录、模板和可选自动整理命令。删除日志与收工存档保存在各自的插件目录。macOS 菜单栏工具可按上方命令编译，并设置希望打开的知识库名称。

AI 智能体协助实现了 Obsidian 扩展、工作区恢复逻辑和原生菜单栏工具。
