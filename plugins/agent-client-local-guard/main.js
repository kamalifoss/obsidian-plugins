const { Plugin, Notice, setIcon } = require("obsidian");

const AGENT_CLIENT_VIEW_TYPE = "agent-client-chat-view";
const ICONS = {
  codex: "terminal",
  claude: "message-square",
  gemini: "sparkles",
  deepseek: "brain",
};

module.exports = class AgentClientLocalGuardPlugin extends Plugin {
  async onload() {
    this.syncQueued = false;
    this.guardedIcons = new Map();

    this.addCommand({
      id: "refresh-agent-client-icons",
      name: "Refresh Agent Client icons",
      callback: () => {
        this.syncAllIcons();
        new Notice("Agent Client 标签图标已刷新。");
      },
    });

    this.registerEvent(this.app.workspace.on("layout-change", () => this.queueSync()));
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.queueSync()));
    this.registerInterval(window.setInterval(() => this.syncAllIcons(), 1500));

    this.app.workspace.onLayoutReady(() => {
      this.syncAllIcons();
    });
  }

  queueSync() {
    if (this.syncQueued) return;
    this.syncQueued = true;
    window.requestAnimationFrame(() => {
      if (!this.syncQueued) return;
      this.syncQueued = false;
      this.syncAllIcons();
    });
  }

  syncAllIcons() {
    const leaves = this.app.workspace.getLeavesOfType(AGENT_CLIENT_VIEW_TYPE);
    const openViews = new Set(leaves.map(leaf => leaf.view));
    for (const view of this.guardedIcons.keys()) {
      if (!openViews.has(view)) this.restoreIcon(view);
    }
    for (const leaf of leaves) this.syncLeafIcon(leaf);
  }

  syncLeafIcon(leaf) {
    const view = leaf && leaf.view;
    if (!view) return;

    const iconName = this.resolveIconName(view);
    if (!iconName) return;

    if (!this.guardedIcons.has(view)) {
      const original = view.getIcon;
      const replacement = () => this.resolveIconName(view) || original?.call(view) || "bot";
      this.guardedIcons.set(view, { original, replacement });
      view.getIcon = replacement;
    }

    const iconEl =
      leaf.tabHeaderInnerIconEl ||
      (leaf.tabHeaderEl && leaf.tabHeaderEl.querySelector(".workspace-tab-header-inner-icon"));
    if (iconEl instanceof HTMLElement) setIcon(iconEl, iconName);
  }

  restoreIcon(view) {
    const { original, replacement } = this.guardedIcons.get(view);
    if (view.getIcon === replacement) view.getIcon = original;
    this.guardedIcons.delete(view);
  }

  onunload() {
    this.syncQueued = false;
    for (const view of this.guardedIcons.keys()) this.restoreIcon(view);
  }

  resolveIconName(view) {
    const agentClient = this.app.plugins.getPlugin("agent-client");
    const settings = (agentClient && agentClient.settings) || {};
    const agentId = String(view.initialAgentId || settings.defaultAgentId || "").toLowerCase();

    const customAgent = Array.isArray(settings.customAgents)
      ? settings.customAgents.find((agent) => String(agent.id).toLowerCase() === agentId)
      : null;
    const identity = `${agentId} ${customAgent?.displayName || ""}`.toLowerCase();

    if (identity.includes("deepseek")) return ICONS.deepseek;
    if (identity.includes("claude") || identity.includes("anthropic")) return ICONS.claude;
    if (identity.includes("gemini") || identity.includes("google")) return ICONS.gemini;
    if (identity.includes("codex") || identity.includes("openai")) return ICONS.codex;
    return null;
  }
};
