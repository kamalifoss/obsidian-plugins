const { Plugin, Notice } = require("obsidian");
const PREFIX = "【分支】";
const LEADING_PREFIXES = /^(?:(?:Fork:\s*)|(?:【分支】\s*))+/i;

function isBranchTitle(title) {
  return typeof title === "string" && LEADING_PREFIXES.test(title.trimStart());
}

function normalizeTitle(title, knownBranch = false) {
  if (typeof title !== "string" || (!knownBranch && !isBranchTitle(title))) return title;
  const body = title.trimStart().replace(LEADING_PREFIXES, "").trim();
  return PREFIX + (body || "未命名会话");
}

class AgentClientBranchLabels extends Plugin {
  async onload() {
    const data = (await this.loadData()) || {};
    this.branchIds = new Set((Array.isArray(data.branchSessionIds) ? data.branchSessionIds : [])
      .filter((id) => typeof id === "string" && id.length > 0));
    this.hooks = [];
    this.containers = new Set();
    this.migrating = new Set();
    this.service = null;
    this.unsubscribe = null;
    this.persistTimer = null;
    this.persistence = Promise.resolve();
    this.lastError = null;
    this.stopped = false;
    this.addCommand({
      id: "refresh-branch-labels",
      name: "刷新分支中文标记",
      callback: () => { this.refresh(); new Notice("分支中文标记已刷新。"); },
    });
    this.registerEvent(this.app.workspace.on("layout-change", () => this.refresh()));
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.refresh()));
    this.registerInterval(window.setInterval(() => this.refresh(), 750));
    this.app.workspace.onLayoutReady(() => this.refresh());
    this.refresh();
  }

  markBranch(sessionId) {
    if (typeof sessionId !== "string" || !sessionId || this.branchIds.has(sessionId)) return;
    this.branchIds.add(sessionId);
    this.schedulePersist();
  }

  schedulePersist() {
    if (this.stopped || this.persistTimer !== null) return;
    this.persistTimer = window.setTimeout(() => {
      this.persistTimer = null;
      this.persistIds();
    }, 100);
  }

  persistIds() {
    this.persistence = this.persistence.then(() => this.saveData({
      version: 1,
      branchSessionIds: Array.from(this.branchIds).sort(),
    })).catch((error) => this.reportError(error));
    return this.persistence;
  }

  normalizeRecord(record) {
    if (!record || typeof record !== "object") return record;
    if (isBranchTitle(record.title)) this.markBranch(record.sessionId);
    const title = normalizeTitle(record.title, this.branchIds.has(record.sessionId));
    return title === record.title ? record : { ...record, title };
  }

  hook(object, key, transform) {
    if (typeof object[key] !== "function") return false;
    const original = object[key];
    const wrapped = function (...args) {
      return original.apply(this, transform(args));
    };
    object[key] = wrapped;
    this.hooks.push({ object, key, original, wrapped });
    return true;
  }

  detachHooks() {
    if (this.unsubscribe) this.unsubscribe();
    this.unsubscribe = null;
    for (const { object, key, original, wrapped } of this.hooks.reverse()) {
      if (object[key] === wrapped) object[key] = original;
    }
    this.hooks = [];
    this.service = null;
  }

  attachService(client) {
    const service = client?.settingsService;
    if (!service || service === this.service) return;
    this.detachHooks();
    if (typeof service.getSnapshot !== "function" ||
        typeof service.updateSettings !== "function" ||
        typeof service.updateSessionTitle !== "function") {
      this.lastError = "Agent Client 的标题接口已变化，未挂接中文标题规则。";
      return;
    }
    this.service = service;
    // Only format local title metadata. No ACP requests or lifecycle methods are intercepted.
    this.hook(service, "updateSettings", (args) => {
      const patch = args[0];
      if (patch && Array.isArray(patch.savedSessions)) {
        args[0] = { ...patch, savedSessions: patch.savedSessions.map((r) => this.normalizeRecord(r)) };
      }
      return args;
    });
    this.hook(service, "updateSessionTitle", (args) => {
      const [sessionId, title] = args;
      if (isBranchTitle(title)) this.markBranch(sessionId);
      args[1] = normalizeTitle(title, this.branchIds.has(sessionId));
      return args;
    });
    if (typeof service.subscribe === "function") {
      this.unsubscribe = service.subscribe(() => this.refreshBadges(client));
    }
    this.lastError = null;
  }

  refresh() {
    if (this.stopped) return;
    try {
      const client = this.app.plugins.getPlugin("agent-client");
      if (!client) {
        this.detachHooks();
        this.clearBadges();
        return;
      }
      this.attachService(client);
      if (!this.service) return;
      this.normalizeExistingTitles();
      this.refreshBadges(client);
    } catch (error) { this.reportError(error); }
  }

  normalizeExistingTitles() {
    const service = this.service;
    const rows = service.getSnapshot().savedSessions || [];
    for (const record of rows) {
      const normalized = this.normalizeRecord(record);
      if (normalized === record || this.migrating.has(record.sessionId)) continue;
      this.migrating.add(record.sessionId);
      // Use Agent Client's existing serialized storage API; never rewrite its data.json externally.
      Promise.resolve().then(() => service.updateSessionTitle(record.sessionId, normalized.title))
        .catch((error) => this.reportError(error))
        .finally(() => this.migrating.delete(record.sessionId));
    }
  }

  getViews(client) {
    const views = client?.viewRegistry?.getAll?.() || [];
    const leaves = this.app.workspace.getLeavesOfType("agent-client-chat-view") || [];
    return [...new Set([...views, ...leaves.map((leaf) => leaf.view)])];
  }

  refreshBadges(client) {
    if (this.stopped) return;
    const titles = new Map((this.service?.getSnapshot().savedSessions || [])
      .map((row) => [row.sessionId, row.title]));
    const liveContainers = new Set();
    for (const view of this.getViews(client)) {
      const container = view?.getContainerEl?.() || view?.containerEl;
      if (!container?.classList) continue;
      liveContainers.add(container);
      const id = view.getSessionId?.();
      const title = view.getSessionTitle?.() || titles.get(id);
      if (isBranchTitle(title) || isBranchTitle(titles.get(id))) this.markBranch(id);
      const branch = !!id && this.branchIds.has(id);
      container.classList.toggle("agent-client-is-branch", branch);
      if (branch) container.setAttribute("data-agent-client-branch-label", PREFIX);
      else container.removeAttribute("data-agent-client-branch-label");
    }
    for (const container of this.containers) {
      if (!liveContainers.has(container)) {
        container.classList.remove("agent-client-is-branch");
        container.removeAttribute("data-agent-client-branch-label");
      }
    }
    this.containers = liveContainers;
  }

  clearBadges() {
    for (const container of this.containers) {
      container.classList.remove("agent-client-is-branch");
      container.removeAttribute("data-agent-client-branch-label");
    }
    this.containers.clear();
  }

  getStatus() {
    const client = this.app.plugins.getPlugin("agent-client");
    return {
      version: this.manifest.version,
      titleHooksInstalled: this.hooks.length === 2,
      knownBranches: this.branchIds.size,
      pendingTitleUpdates: this.migrating.size,
      views: this.getViews(client).map((view) => ({
        branch: this.branchIds.has(view.getSessionId?.()),
        markerApplied: !!(view.getContainerEl?.() || view.containerEl)?.classList?.contains("agent-client-is-branch"),
      })),
      error: this.lastError,
    };
  }

  reportError(error) {
    this.lastError = String(error?.message || error);
    console.error("[agent-client-branch-labels]", error);
  }

  onunload() {
    this.stopped = true;
    if (this.persistTimer !== null) window.clearTimeout(this.persistTimer);
    this.persistTimer = null;
    this.detachHooks();
    this.clearBadges();
    this.persistIds();
  }
}

module.exports = AgentClientBranchLabels;
module.exports.normalizeTitle = normalizeTitle;
module.exports.isBranchTitle = isBranchTitle;
