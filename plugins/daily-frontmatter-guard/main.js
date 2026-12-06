const { Modal, Plugin, Notice, TFile, Setting, PluginSettingTab, normalizePath, setIcon } = require("obsidian");

const DEFAULT_SETTINGS = {
  noteFolder: "Daily",
  templatePath: "Templates/Daily.md",
  organizeCommand: "",
  lastAutoOrganizePromptDate: "",
};
const NORMALIZE_DELAY_MS = 250;
const AUTO_ORGANIZE_BUTTON_SELECTOR = ".auto-organize-and-link-button";
const AUTO_ORGANIZE_AGENT_REQUEST_KEY = "__dailyAutoOrganizeAgentRequest";
const AUTO_ORGANIZE_MENU_HIDE_DELAY_MS = 220;
const AUTO_ORGANIZE_AGENTS = [
  { id: "codex-acp", name: "Codex", platform: "OpenAI", icon: "terminal" },
  { id: "claude-code-acp", name: "Claude Code", platform: "Anthropic", icon: "message-square" },
  { id: "deepseek-opencode", name: "OpenCode", platform: "DeepSeek", icon: "brain" },
];
const AUTO_ORGANIZE_CHECK_HOUR = 8;
const AUTO_ORGANIZED_MARKER = "## 自动关联";
const EMPTY_FIELD_REMINDER = "# ==待填写==";
const WEEKLY_REVIEW_REMINDER_TITLE = "周复盘提醒";
const WEEKLY_REVIEW_REMINDER_BLOCK = [
  "> [!tip] 周复盘提醒",
  "> 今天是周日。可以回顾上一个完整周日到周六周期的日记。",
  ""
].join("\n");
const CHECK_INTERVAL_MS = 60 * 1000;
const HIGHLIGHT_DEBOUNCE_MS = 180;

module.exports = class DailyFrontmatterGuardPlugin extends Plugin {
  async onload() {
    this.templateCache = null;
    this.pending = new Map();
    this.normalizing = new Set();
    this.highlightTimer = null;
    this.highlighting = false;
    this.lastHighlightSignature = "";
    this.autoOrganizeMenu = null;
    this.autoOrganizeMenuHideTimer = null;
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    this.addSettingTab(new DailySettingsTab(this.app, this));
    this.injectStyles();
    this.registerAutoOrganizeHoverMenu();

    this.addCommand({
      id: "normalize-daily-frontmatter-now",
      name: "Normalize daily note frontmatter",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const canRun = this.isDailyNote(file);
        if (!checking && canRun) {
          this.scheduleNormalize(file, 0);
        }
        return canRun;
      },
    });

    this.addCommand({
      id: "normalize-all-daily-frontmatter",
      name: "Normalize all daily note frontmatter",
      callback: async () => {
        const count = await this.normalizeAllDailyNotes();
        new Notice(`已校正 ${count} 篇每日日记的 frontmatter。`);
      },
    });

    this.registerEvent(
      this.app.vault.on("create", (file) => {
        this.scheduleNormalize(file);
        this.scheduleMissingFrontmatterHighlight(file, 500);
      })
    );

    this.registerEvent(
      this.app.workspace.on("file-open", (file) => {
        this.scheduleMissingFrontmatterHighlight(file, 120);
      })
    );

    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => {
        this.scheduleMissingFrontmatterHighlight(this.app.workspace.getActiveFile(), 180);
      })
    );

    this.app.workspace.onLayoutReady(() => {
      this.scheduleMissingFrontmatterHighlight(this.app.workspace.getActiveFile(), 250);
      this.checkYesterdayAutoOrganized().catch((error) => {
        console.error("[daily-frontmatter-guard] auto organize check failed", error);
      });
    });

    const interval = window.setInterval(() => {
      this.checkYesterdayAutoOrganized().catch((error) => {
        console.error("[daily-frontmatter-guard] auto organize check failed", error);
      });
    }, CHECK_INTERVAL_MS);
    this.registerInterval(interval);

    this.metadataObserver = new MutationObserver(() => {
      if (this.highlighting) return;
      this.scheduleMissingFrontmatterHighlight(this.app.workspace.getActiveFile(), HIGHLIGHT_DEBOUNCE_MS);
    });
    this.metadataObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-property-key"],
    });
    this.register(() => this.metadataObserver.disconnect());
  }

  onunload() {
    for (const handle of this.pending.values()) {
      window.clearTimeout(handle);
    }
    if (this.highlightTimer) {
      window.clearTimeout(this.highlightTimer);
    }
    if (this.autoOrganizeMenuHideTimer) {
      window.clearTimeout(this.autoOrganizeMenuHideTimer);
    }
    if (this.autoOrganizeMenu) {
      this.autoOrganizeMenu.remove();
      this.autoOrganizeMenu = null;
    }
    this.pending.clear();
    this.normalizing.clear();
    this.lastHighlightSignature = "";
  }

  scheduleNormalize(file, delay = NORMALIZE_DELAY_MS) {
    if (!this.isDailyNote(file)) return;

    const existing = this.pending.get(file.path);
    if (existing) {
      window.clearTimeout(existing);
    }

    const handle = window.setTimeout(async () => {
      this.pending.delete(file.path);
      try {
        await this.normalizeFile(file);
      } catch (error) {
        console.error("[daily-frontmatter-guard] normalize failed", file.path, error);
      }
    }, delay);

    this.pending.set(file.path, handle);
  }

  async normalizeAllDailyNotes() {
    const files = this.app.vault
      .getMarkdownFiles()
      .filter((file) => this.isDailyNote(file));

    let updatedCount = 0;
    for (const file of files) {
      const changed = await this.normalizeFile(file);
      if (changed) updatedCount += 1;
    }
    return updatedCount;
  }

  async normalizeFile(file) {
    if (!this.isDailyNote(file)) return false;

    const templateRaw = await this.readRenderedTemplate(file);
    if (!templateRaw) return false;

    const raw = await this.app.vault.read(file);
    let normalized = mergeFrontmatterByTemplate(raw, templateRaw);
    normalized = ensureWeeklyReviewReminder(normalized, file.basename);
    if (normalized === raw) return false;

    this.normalizing.add(file.path);
    try {
      await this.app.vault.modify(file, normalized);
    } finally {
      window.setTimeout(() => {
        this.normalizing.delete(file.path);
      }, 0);
    }
    return true;
  }

  scheduleMissingFrontmatterHighlight(file, delay = 300) {
    if (this.highlightTimer) {
      window.clearTimeout(this.highlightTimer);
    }
    this.highlightTimer = window.setTimeout(() => {
      this.highlightTimer = null;
      this.updateMissingFrontmatterHighlights(file).catch((error) => {
        console.error("[daily-frontmatter-guard] frontmatter highlight failed", error);
      });
    }, delay);
  }

  async updateMissingFrontmatterHighlights(file) {
    const activeFile = this.isDailyNote(file) ? file : this.app.workspace.getActiveFile();
    const activePath = activeFile ? activeFile.path : "";
    let missingKeys = new Set();

    if (this.isDailyNote(activeFile)) {
      const raw = await this.app.vault.cachedRead(activeFile);
      missingKeys = getMissingFrontmatterKeys(raw);
    }

    const signature = `${activePath}:${Array.from(missingKeys).sort().join("|")}`;
    if (signature === this.lastHighlightSignature && document.querySelector(".workspace-leaf.mod-active .daily-frontmatter-missing")) {
      return;
    }
    this.lastHighlightSignature = signature;
    this.highlighting = true;
    try {
      document.querySelectorAll(".daily-frontmatter-missing").forEach((el) => {
        el.classList.remove("daily-frontmatter-missing");
      });

      if (missingKeys.size === 0) return;

      document.querySelectorAll(".workspace-leaf.mod-active .metadata-property").forEach((propertyEl) => {
        const key = propertyEl.getAttribute("data-property-key") || "";
        if (missingKeys.has(key)) {
          propertyEl.classList.add("daily-frontmatter-missing");
        }
      });
    } finally {
      window.setTimeout(() => {
        this.highlighting = false;
      }, 0);
    }
  }

  get notePrefix() {
    const folder = normalizePath(this.settings.noteFolder.trim());
    return folder && folder !== "/" ? folder + "/" : "";
  }

  isDailyNote(file) {
    return file instanceof TFile && file.extension === "md" &&
      /^\d{4}-\d{2}-\d{2}$/.test(file.basename) && file.path.startsWith(this.notePrefix);
  }

  async checkYesterdayAutoOrganized() {
    if (!this.settings.organizeCommand) return;
    const now = window.moment();
    if (now.hour() < AUTO_ORGANIZE_CHECK_HOUR) return;

    const today = now.format("YYYY-MM-DD");
    if (this.settings.lastAutoOrganizePromptDate === today) return;

    const yesterday = now.clone().subtract(1, "day").format("YYYY-MM-DD");
    const yesterdayPath = `${this.notePrefix}${yesterday}.md`;
    const file = this.app.vault.getAbstractFileByPath(yesterdayPath);
    if (!(file instanceof TFile)) return;

    const raw = await this.app.vault.read(file);
    if (raw.includes(AUTO_ORGANIZED_MARKER)) return;

    this.settings.lastAutoOrganizePromptDate = today;
    await this.saveData(this.settings);

    new AutoOrganizeReminderModal(this.app, {
      date: yesterday,
      file,
      agents: AUTO_ORGANIZE_AGENTS,
      onSelectAgent: async (agent) => {
        await this.app.workspace.getLeaf(false).openFile(file);
        await this.launchAutoOrganizeForAgent(agent);
      },
    }).open();
  }

  registerAutoOrganizeHoverMenu() {
    this.registerDomEvent(document, "mouseover", (event) => {
      const trigger = findAutoOrganizeButton(event.target);
      if (trigger) {
        this.showAutoOrganizeMenu(trigger);
      }
    }, true);

    this.registerDomEvent(document, "mouseout", (event) => {
      const trigger = findAutoOrganizeButton(event.target);
      if (!trigger) return;
      if (event.relatedTarget instanceof Node && trigger.contains(event.relatedTarget)) return;
      this.scheduleHideAutoOrganizeMenu();
    }, true);

    this.registerDomEvent(document, "click", (event) => {
      const trigger = findAutoOrganizeButton(event.target);
      if (!trigger) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      this.showAutoOrganizeMenu(trigger);
    }, true);
  }

  showAutoOrganizeMenu(trigger) {
    const menu = this.getOrCreateAutoOrganizeMenu();
    this.clearAutoOrganizeMenuHideTimer();
    menu.classList.add("is-open");

    const rect = trigger.getBoundingClientRect();
    const left = Math.min(
      Math.max(12, rect.left),
      Math.max(12, window.innerWidth - menu.offsetWidth - 12)
    );
    const top = Math.min(rect.bottom + 7, window.innerHeight - menu.offsetHeight - 12);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  getOrCreateAutoOrganizeMenu() {
    if (this.autoOrganizeMenu) return this.autoOrganizeMenu;

    const menu = document.createElement("div");
    menu.className = "daily-auto-organize-agent-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "选择自动整理日记的 Agent");

    for (const agent of AUTO_ORGANIZE_AGENTS) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `daily-auto-organize-agent-option daily-auto-organize-agent-${agent.id}`;
      button.setAttribute("role", "menuitem");
      populateAutoOrganizeAgentButton(button, agent);
      button.addEventListener("click", async (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.hideAutoOrganizeMenu();
        await this.launchAutoOrganizeForAgent(agent);
      });
      menu.appendChild(button);
    }

    menu.addEventListener("mouseenter", () => this.clearAutoOrganizeMenuHideTimer());
    menu.addEventListener("mouseleave", () => this.scheduleHideAutoOrganizeMenu());
    document.body.appendChild(menu);
    this.autoOrganizeMenu = menu;
    return menu;
  }

  scheduleHideAutoOrganizeMenu() {
    this.clearAutoOrganizeMenuHideTimer();
    this.autoOrganizeMenuHideTimer = window.setTimeout(() => {
      this.hideAutoOrganizeMenu();
    }, AUTO_ORGANIZE_MENU_HIDE_DELAY_MS);
  }

  clearAutoOrganizeMenuHideTimer() {
    if (!this.autoOrganizeMenuHideTimer) return;
    window.clearTimeout(this.autoOrganizeMenuHideTimer);
    this.autoOrganizeMenuHideTimer = null;
  }

  hideAutoOrganizeMenu() {
    this.clearAutoOrganizeMenuHideTimer();
    if (this.autoOrganizeMenu) {
      this.autoOrganizeMenu.classList.remove("is-open");
    }
  }

  async launchAutoOrganizeForAgent(agent) {
    if (!this.settings.organizeCommand) {
      new Notice("请先在设置中配置自动整理命令。");
      return;
    }
    window[AUTO_ORGANIZE_AGENT_REQUEST_KEY] = { id: agent.id, name: agent.name };
    await this.app.commands.executeCommandById(this.settings.organizeCommand);
  }

  async readRenderedTemplate(file) {
    const cacheKey = file.basename;
    if (this.templateCache && this.templateCache.key === cacheKey) {
      return this.templateCache.value;
    }

    const templateFile = this.app.vault.getAbstractFileByPath(normalizePath(this.settings.templatePath));
    if (!(templateFile instanceof TFile)) return null;

    const templateRaw = await this.app.vault.read(templateFile);
    const rendered = renderDailyTemplate(templateRaw, file.basename);
    this.templateCache = { key: cacheKey, value: rendered };
    return rendered;
  }

  injectStyles() {
    const style = document.createElement("style");
    style.textContent = `
.daily-auto-organize-reminder-modal {
  max-width: 520px;
}
.daily-auto-organize-reminder-actions {
  display: flex;
  justify-content: flex-end;
  gap: 12px;
  margin-top: 22px;
}
.daily-auto-organize-cancel {
  align-self: center;
  margin-left: 4px;
  padding: 9px 15px;
  border: 1px solid var(--background-modifier-border) !important;
  border-radius: 10px;
  background: var(--background-secondary) !important;
  color: var(--text-muted) !important;
  font-weight: 600;
}
.daily-auto-organize-agent-choices {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-start;
  gap: 7px;
  margin-top: 24px;
}
.daily-auto-organize-agent-menu {
  display: none;
  position: fixed;
  z-index: 1000;
  gap: 6px;
  padding: 6px;
  border: 1px solid rgba(156, 117, 60, 0.34);
  border-radius: 13px;
  background: linear-gradient(145deg, #eee2d0 0%, #e5d3b8 100%);
  box-shadow: 0 10px 26px rgba(76, 59, 35, 0.15), 0 1px 0 rgba(255, 253, 248, 0.7) inset;
}
.daily-auto-organize-agent-menu.is-open {
  display: flex;
}
.daily-auto-organize-agent-menu > button.daily-auto-organize-agent-option,
.daily-auto-organize-agent-choices > button.daily-auto-organize-agent-option {
  display: grid;
  grid-template-columns: 18px minmax(54px, auto);
  align-items: center;
  gap: 7px;
  min-width: 92px;
  min-height: 38px;
  padding: 5px 8px;
  border-radius: 9px;
  border: 1px solid rgba(181, 148, 92, 0.18) !important;
  background-color: #fffdf8 !important;
  background-image: linear-gradient(150deg, rgba(255, 254, 251, 1) 0%, rgba(250, 242, 229, 0.82) 100%) !important;
  box-shadow: 0 1px 1px rgba(117, 88, 45, 0.04) !important;
  color: #26332d !important;
  appearance: none;
  cursor: pointer;
  transition: background 140ms ease, border-color 140ms ease, box-shadow 140ms ease, transform 140ms ease;
}
.daily-auto-organize-agent-menu > button.daily-auto-organize-agent-option:hover,
.daily-auto-organize-agent-choices > button.daily-auto-organize-agent-option:hover {
  border-color: rgba(177, 133, 55, 0.36) !important;
  background-color: #f7ecd8 !important;
  background-image: linear-gradient(150deg, #fffaf1 0%, #f3e5ca 100%) !important;
  box-shadow: 0 4px 12px rgba(92, 68, 35, 0.11) !important;
  transform: translateY(-1px);
}
.daily-auto-organize-agent-icon {
  width: 17px;
  height: 17px;
  object-fit: contain;
  justify-self: center;
}
.daily-auto-organize-agent-copy {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  min-width: 0;
}
.daily-auto-organize-agent-name {
  color: #26332d;
  font-size: 12.5px;
  font-weight: 700;
  line-height: 1.22;
}
.daily-auto-organize-agent-platform {
  color: #8b7657;
  font-size: 9.5px;
  font-weight: 500;
  line-height: 1.15;
}
.daily-auto-organize-agent-choices > button.daily-auto-organize-agent-option {
  min-width: 104px;
}
@media (max-width: 600px) {
  .daily-auto-organize-agent-menu.is-open {
    flex-direction: column;
  }
  .daily-auto-organize-agent-menu > button.daily-auto-organize-agent-option,
  .daily-auto-organize-agent-choices > button.daily-auto-organize-agent-option {
    min-width: 112px;
  }
}
.metadata-property.daily-frontmatter-missing {
  border: 1px solid rgba(236, 112, 144, 0.28) !important;
  border-radius: 9px !important;
  background: rgba(255, 232, 238, 0.55) !important;
  box-shadow: none !important;
}
.metadata-property.daily-frontmatter-missing .metadata-property-key,
.metadata-property.daily-frontmatter-missing .metadata-property-value {
  color: #6f6673 !important;
  font-weight: 650 !important;
}
.metadata-property.daily-frontmatter-missing .metadata-property-value::after {
  content: "待填写";
  display: inline-flex;
  align-items: center;
  margin-left: 8px;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(248, 187, 201, 0.72);
  color: #8b4a5c;
  font-size: 12px;
  font-weight: 650;
}
.markdown-source-view.mod-cm6 .cm-line:has(.cm-hmd-frontmatter):has(.cm-formatting-highlight),
.markdown-source-view.mod-cm6 .cm-line:has(.cm-hmd-frontmatter):has(.cm-highlight),
.markdown-source-view.mod-cm6 .cm-line:has(.cm-hmd-frontmatter):has(.cm-strong) {
  background: rgba(255, 232, 238, 0.48) !important;
  border-left: 2px solid rgba(236, 112, 144, 0.22);
  padding-left: 6px;
}
`;
    document.head.appendChild(style);
    this.register(() => style.remove());
  }
};

class AutoOrganizeReminderModal extends Modal {
  constructor(app, options) {
    super(app);
    this.options = options;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("daily-auto-organize-reminder-modal");

    contentEl.createEl("h2", { text: "是否整理昨天日记？" });
    contentEl.createEl("p", {
      text: `${this.options.date} 的日记还没有检测到自动整理标记（## 自动关联）。请选择由谁整理昨天日记：`,
    });

    const buttonRow = contentEl.createDiv({ cls: "daily-auto-organize-agent-choices" });
    for (const agent of this.options.agents) {
      const agentButton = buttonRow.createEl("button", {
        cls: `daily-auto-organize-agent-option daily-auto-organize-agent-${agent.id}`,
      });
      populateAutoOrganizeAgentButton(agentButton, agent, "整理日记");
      agentButton.addEventListener("click", async () => {
        this.close();
        try {
          await this.options.onSelectAgent(agent);
        } catch (error) {
          console.error("[daily-frontmatter-guard] auto organize agent launch failed", error);
          new Notice(`自动整理日记启动失败：${error.message || error}`);
        }
      });
    }
    const cancelButton = buttonRow.createEl("button", {
      text: "取消",
      cls: "daily-auto-organize-cancel",
    });

    cancelButton.addEventListener("click", () => {
      this.close();
    });
  }
}

class DailySettingsTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl, plugin } = this;
    containerEl.empty();
    for (const [key, title] of [
      ["noteFolder", "日记目录"],
      ["templatePath", "模板路径"],
      ["organizeCommand", "自动整理命令 ID（可选）"],
    ]) {
      new Setting(containerEl).setName(title).addText(text => text
        .setValue(plugin.settings[key])
        .onChange(async value => {
          plugin.settings[key] = value.trim();
          plugin.templateCache = null;
          await plugin.saveData(plugin.settings);
        }));
    }
  }
}

function populateAutoOrganizeAgentButton(button, agent, platformSuffix = "") {
  const icon = document.createElement("span");
  icon.className = "daily-auto-organize-agent-icon";
  setIcon(icon, agent.icon);
  icon.setAttribute("aria-hidden", "true");

  const copy = document.createElement("span");
  copy.className = "daily-auto-organize-agent-copy";
  const name = document.createElement("span");
  name.className = "daily-auto-organize-agent-name";
  name.textContent = agent.name;
  const platform = document.createElement("span");
  platform.className = "daily-auto-organize-agent-platform";
  platform.textContent = platformSuffix ? `${agent.platform} · ${platformSuffix}` : agent.platform;

  copy.append(name, platform);
  button.append(icon, copy);
}

function findAutoOrganizeButton(target) {
  if (!(target instanceof Element)) return null;
  return target.closest(AUTO_ORGANIZE_BUTTON_SELECTOR);
}

function renderDailyTemplate(template, dateStr) {
  const m = window.moment(dateStr, "YYYY-MM-DD").locale("zh-cn");
  return template.replace(/{{date(?::([^}]+))?}}/g, (_match, format) => {
    const resolvedFormat = (format || "YYYY-MM-DD").trim();
    return m.format(resolvedFormat);
  });
}

function mergeFrontmatterByTemplate(content, renderedTemplate) {
  const currentFm = extractFrontmatter(content);
  const templateFm = extractFrontmatter(renderedTemplate);
  if (!templateFm) return content;

  const currentEntries = currentFm ? parseFrontmatterEntries(currentFm.body) : [];
  const templateEntries = parseFrontmatterEntries(templateFm.body);
  const currentMap = new Map(currentEntries.map((entry) => [entry.key, entry]));
  const mergedEntries = [];
  const seen = new Set();

  for (const templateEntry of templateEntries) {
    const currentEntry = currentMap.get(templateEntry.key);
    mergedEntries.push(mergeFrontmatterEntry(currentEntry, templateEntry));
    seen.add(templateEntry.key);
  }

  for (const entry of currentEntries) {
    if (!seen.has(entry.key)) {
      mergedEntries.push(entry);
    }
  }

  const mergedBody = mergedEntries.map((entry) => entry.raw).join("\n");
  const mergedBlock = `---\n${mergedBody}\n---`;

  if (!currentFm) {
    return `${mergedBlock}\n\n${content.replace(/^\s*/, "")}`;
  }

  return `${mergedBlock}${content.slice(currentFm.end)}`;
}

function ensureWeeklyReviewReminder(content, dateStr) {
  const noteDate = window.moment(dateStr, "YYYY-MM-DD", true);
  if (!noteDate.isValid() || noteDate.day() !== 0) return content;
  if (content.includes(WEEKLY_REVIEW_REMINDER_TITLE)) return content;

  const h1Match = /^# .+$/m.exec(content);
  if (!h1Match) {
    return `${WEEKLY_REVIEW_REMINDER_BLOCK}\n${content}`;
  }

  const insertAt = h1Match.index + h1Match[0].length;
  return `${content.slice(0, insertAt)}\n\n${WEEKLY_REVIEW_REMINDER_BLOCK}${content.slice(insertAt).replace(/^\n*/, "\n\n")}`;
}

function mergeFrontmatterEntry(currentEntry, templateEntry) {
  if (!currentEntry) return templateEntry;
  if (hasOnlyEmptyValue(currentEntry.raw) && templateEntry.raw.includes(EMPTY_FIELD_REMINDER)) {
    return templateEntry;
  }
  return currentEntry;
}

function extractFrontmatter(content) {
  if (!content.startsWith("---\n")) return null;
  const end = content.indexOf("\n---", 4);
  if (end === -1) return null;
  return {
    body: content.slice(4, end),
    end: end + 4,
  };
}

function parseFrontmatterEntries(body) {
  const lines = body.split("\n");
  const entries = [];
  let current = null;

  for (const line of lines) {
    const keyMatch = line.match(/^([^\s][^:]*):(.*)$/);
    if (keyMatch) {
      if (current) entries.push(current);
      current = { key: keyMatch[1].trim(), raw: line };
      continue;
    }

    if (current) {
      current.raw += `\n${line}`;
    }
  }

  if (current) entries.push(current);
  return entries;
}

function hasOnlyEmptyValue(raw) {
  const firstLine = raw.split("\n")[0] || "";
  const match = firstLine.match(/^[^\s][^:]*:(.*)$/);
  if (!match) return false;
  const withoutComment = match[1].replace(/\s+#.*$/, "").trim();
  return withoutComment === "";
}

function getMissingFrontmatterKeys(content) {
  const fm = extractFrontmatter(content);
  const missing = new Set();
  if (!fm) return missing;

  const entries = parseFrontmatterEntries(fm.body);
  for (const entry of entries) {
    if (isMissingFrontmatterEntry(entry.raw)) {
      missing.add(entry.key);
    }
  }
  return missing;
}

function isMissingFrontmatterEntry(raw) {
  const firstLine = raw.split("\n")[0] || "";
  const match = firstLine.match(/^([^\s][^:]*):(.*)$/);
  if (!match) return false;
  const key = match[1].trim();
  if (key === "日期" || key === "date" || key === "标签" || key === "tags") return false;
  const valueWithoutComment = match[2].replace(/\s+#.*$/, "").trim();
  return valueWithoutComment === "";
}
