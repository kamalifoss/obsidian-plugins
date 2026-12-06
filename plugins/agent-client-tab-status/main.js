const { Plugin } = require("obsidian");

const CHAT_VIEW = "agent-client-chat-view";
const SEND_BUTTON = ".agent-client-chat-send-button";
const MARK_CLASS = "agent-client-tab-status-mark";
const LABELS = {
  running: "正在生成",
  complete: "已完成，点击查看",
  unread: "已标为待处理，点击查看",
};

function nextPhase(phase, sending, status, failed) {
  if (sending) return phase === "stopped" || failed ? "stopped" : "running";
  if (phase === "running") return status === "ready" && !failed ? "complete" : "idle";
  return phase === "complete" ? phase : "idle";
}

function observeViewCall(view, method, observe) {
  const original = view[method];
  if (typeof original !== "function") return;
  const hadOwnMethod = Object.hasOwn(view, method);
  const observed = function (...args) {
    observe(...args);
    return original.apply(this, args);
  };
  view[method] = observed;
  return () => {
    if (view[method] !== observed) return;
    if (hadOwnMethod) view[method] = original;
    else delete view[method];
  };
}

module.exports = class AgentClientTabStatus extends Plugin {
  onload() {
    this.tabs = new Map();
    this.registry = null;
    this.unsubscribe = null;
    this.stopped = false;
    this.refreshQueued = false;
    this.queueRefresh = () => {
      if (this.stopped || this.refreshQueued) return;
      this.refreshQueued = true;
      queueMicrotask(() => {
        this.refreshQueued = false;
        if (!this.stopped) this.refresh();
      });
    };

    const workspace = this.app.workspace;
    this.registerEvent(workspace.on("layout-change", this.queueRefresh));
    this.registerEvent(workspace.on("active-leaf-change", this.queueRefresh));
    this.registerEvent(workspace.on("agent-client:cancel-message", (viewId) => {
      for (const tab of this.tabs.values()) {
        if (!viewId || tab.view.viewId === viewId) this.markStopped(tab);
      }
    }));
    workspace.onLayoutReady(this.queueRefresh);
    this.queueRefresh();
  }

  refresh() {
    const registry = this.app.plugins.getPlugin("agent-client")?.viewRegistry ?? null;
    if (registry !== this.registry) {
      this.unsubscribe?.();
      this.registry = registry;
      this.unsubscribe = registry?.subscribe?.(this.queueRefresh);
    }

    const liveViews = new Set();
    for (const leaf of this.app.workspace.getLeavesOfType(CHAT_VIEW)) {
      const { view, tabHeaderEl: header } = leaf;
      if (!header?.closest(".mod-right-split") || !view?.containerEl ||
          typeof view.getSessionId !== "function" || typeof view.getSessionStatus !== "function") continue;
      liveViews.add(view);
      const tab = this.tabs.get(view) ?? this.watchTab(view);
      if (tab.header !== header) {
        tab.header?.removeEventListener("click", tab.onHeaderClick, true);
        tab.header = header;
        header.addEventListener("click", tab.onHeaderClick, true);
      }
      this.refreshTab(tab);
    }
    for (const [view, tab] of this.tabs) {
      if (!liveViews.has(view)) this.unwatchTab(tab);
    }
  }

  watchTab(view) {
    const tab = { view, header: null, mark: null, sessionId: null, phase: "idle", unread: false };
    tab.onHeaderClick = (event) => {
      if (event.button !== 0 || event.ctrlKey || (!tab.unread && tab.phase !== "complete")) return;
      tab.unread = false;
      if (tab.phase === "complete") tab.phase = "idle";
      this.renderMark(tab);
    };
    tab.onStopClick = (event) => {
      if (event.button === 0 && event.target?.closest?.(`${SEND_BUTTON}.sending`)) this.markStopped(tab);
    };
    view.containerEl.addEventListener("click", tab.onStopClick, true);

    // Broadcast cancel calls the view directly.
    tab.restoreCancel = observeViewCall(view, "cancelOperation", () => this.markStopped(tab));
    // The tab menu runs for background tabs as well as the selected tab.
    tab.restoreTabMenu = observeViewCall(view, "onTabMenu", (menu) => this.addUnreadAction(menu, tab));

    this.tabs.set(view, tab);
    return tab;
  }

  addUnreadAction(menu, tab) {
    const { sessionId, view } = tab;
    if (!sessionId || view.getSessionId() !== sessionId) return;
    menu.addItem((item) => item
      .setSection("action")
      .setTitle("标为待处理")
      .setIcon("mail")
      .onClick(() => {
        if (this.tabs.get(view) !== tab || view.getSessionId() !== sessionId) return;
        tab.unread = true;
        this.renderMark(tab);
      }));
  }

  markStopped(tab) {
    if (this.stopped || tab.phase !== "running") return;
    tab.phase = "stopped";
    this.queueRefresh();
  }

  refreshTab(tab) {
    const { view } = tab;
    const sessionId = view.getSessionId();
    if (tab.sessionId !== sessionId) {
      tab.sessionId = sessionId;
      tab.phase = "idle";
      tab.unread = false;
    }
    const button = view.containerEl.querySelector(SEND_BUTTON);
    if (sessionId && button) {
      const status = view.getSessionStatus();
      const failed = status === "error" || status === "disconnected" ||
        !!view.containerEl.querySelector(".agent-client-error-overlay--error");
      tab.phase = nextPhase(tab.phase, button.classList.contains("sending"), status, failed);
    }
    this.renderMark(tab);
  }

  renderMark(tab) {
    const state = tab.unread && tab.phase !== "running" ? "unread" : tab.phase;
    const label = LABELS[state];
    if (!label) {
      tab.mark?.remove();
      return;
    }
    if (!tab.mark) {
      tab.mark = tab.header.ownerDocument.createElement("span");
      tab.mark.className = MARK_CLASS;
      tab.mark.setAttribute("role", "img");
    }
    if (tab.mark.dataset.state !== state) {
      tab.mark.dataset.state = state;
      tab.mark.setAttribute("aria-label", label);
    }
    if (tab.mark.parentElement !== tab.header) tab.header.appendChild(tab.mark);
  }

  unwatchTab(tab) {
    tab.header?.removeEventListener("click", tab.onHeaderClick, true);
    tab.view.containerEl.removeEventListener("click", tab.onStopClick, true);
    tab.restoreCancel?.();
    tab.restoreTabMenu?.();
    tab.mark?.remove();
    this.tabs.delete(tab.view);
  }

  onunload() {
    this.stopped = true;
    this.unsubscribe?.();
    for (const tab of this.tabs.values()) this.unwatchTab(tab);
  }
};
