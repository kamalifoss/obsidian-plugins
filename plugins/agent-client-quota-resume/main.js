const { Notice, Plugin } = require("obsidian");

const CODEX = "codex-acp";
const MINUTE = 60_000;
const WINDOW = 5 * 60 * MINUTE;
const RESET_BUFFER = MINUTE + 5_000;
const RESET_RETRIES = 3;
const CONTINUE = "请继续本会话中因额度用完而中断的用户任务。根据已有进度和当前状态完成剩余步骤，避免重复执行已经成功的操作，再向用户汇报结果。";

function getResetTime(error, now) {
  const data = error?.data;
  if (data?.codexErrorInfo !== "usageLimitExceeded") return null;
  // Codex gives time-only deadlines for the short window and dates for longer limits.
  for (const text of [data.message, data.additionalDetails, error.message]) {
    if (typeof text !== "string") continue;
    const match = text.trim().match(/\btry again at (\d{1,2}):([0-5]\d)\s*(AM|PM)\.?$/i);
    if (!match) continue;
    const hour = Number(match[1]);
    if (hour < 1 || hour > 12) return null;
    const reset = new Date(now);
    reset.setHours(hour % 12 + (match[3].toUpperCase() === "PM" ? 12 : 0), Number(match[2]), 0, 0);
    if (now - reset.getTime() > 5 * MINUTE) reset.setDate(reset.getDate() + 1);
    return reset.getTime() - now <= WINDOW ? reset.getTime() : null;
  }
  return null;
}

function waitUntil(deadline, signal) {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    let timer;
    function finish(ready) {
      window.clearTimeout(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
      signal.removeEventListener("abort", cancel);
      resolve(ready);
    }
    function cancel() {
      finish(false);
    }
    function check() {
      window.clearTimeout(timer);
      const remaining = deadline - Date.now();
      if (remaining <= 0) finish(true);
      else timer = window.setTimeout(check, remaining);
    }
    signal.addEventListener("abort", cancel, { once: true });
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    check();
  });
}

function hook(object, method, wrap) {
  const original = object[method];
  const own = Object.hasOwn(object, method);
  const wrapped = wrap(original);
  object[method] = wrapped;
  return () => {
    if (object[method] !== wrapped) return;
    if (own) object[method] = original;
    else delete object[method];
  };
}

module.exports = class AgentClientQuotaResume extends Plugin {
  onload() {
    this.clients = new Map();
    this.agent = null;
    this.restoreAgent = [];
    this.stopped = false;
    this.refresh = this.refresh.bind(this);
    this.registerEvent(this.app.workspace.on("layout-change", this.refresh));
    this.app.workspace.onLayoutReady(this.refresh);
    this.registerInterval(window.setInterval(this.refresh, 5_000));
    this.refresh();
  }

  refresh() {
    if (this.stopped) return;
    const agent = this.app.plugins.getPlugin("agent-client");
    if (agent === this.agent) return;
    this.detach();
    if (!(agent?._acpClients instanceof Map) ||
        typeof agent.getOrCreateAcpClient !== "function" ||
        typeof agent.removeAcpClient !== "function" ||
        typeof agent.viewRegistry?.get !== "function") return;
    this.agent = agent;
    const plugin = this;
    this.restoreAgent = [
      hook(agent, "getOrCreateAcpClient", (original) => function (viewId) {
        const client = original.call(this, viewId);
        plugin.watch(client, viewId);
        return client;
      }),
      hook(agent, "removeAcpClient", (original) => function (viewId) {
        plugin.unwatch(this._acpClients.get(viewId));
        return original.call(this, viewId);
      }),
    ];
    for (const [viewId, client] of agent._acpClients) this.watch(client, viewId);
  }

  watch(client, viewId) {
    const invalidatesSession = ["disconnect", "initialize", "newSession", "loadSession", "resumeSession"];
    if (!client || this.clients.has(client) ||
        !["sendPrompt", "cancel", "isInitialized", "getCurrentAgentId", ...invalidatesSession]
          .every((method) => typeof client[method] === "function")) return;

    const state = { client, viewId, task: null, restore: [] };
    this.clients.set(client, state);
    state.restore.push(hook(client, "sendPrompt", (original) => (sessionId, blocks) =>
      this.runPrompt(state, original, sessionId, blocks)));
    state.restore.push(hook(client, "cancel", (original) => function (sessionId) {
      if (state.task?.sessionId === sessionId) state.task.controller.abort();
      return original.call(this, sessionId);
    }));
    for (const method of invalidatesSession) {
      state.restore.push(hook(client, method, (original) => function (...args) {
        state.task?.controller.abort();
        return original.apply(this, args);
      }));
    }
  }

  isCurrent(state, task) {
    const { client, viewId } = state;
    const view = this.agent?.viewRegistry.get(viewId);
    return !this.stopped && !task.controller.signal.aborted && state.task === task &&
      this.agent?._acpClients.get(viewId) === client && view?.getSessionId?.() === task.sessionId &&
      client.isInitialized() && client.getCurrentAgentId() === CODEX &&
      client.currentSessionId === task.sessionId && client.connection === task.connection;
  }

  async runPrompt(state, send, sessionId, blocks) {
    const { client } = state;
    if (state.task) {
      state.task.controller.abort();
      state.task = null;
    }
    if (client.getCurrentAgentId() !== CODEX) return send.call(client, sessionId, blocks);

    const task = { sessionId, connection: client.connection, controller: new AbortController() };
    const { signal } = task.controller;
    state.task = task;
    let resetAt = null;
    let attempts = 0;
    let notice;
    try {
      for (;;) {
        try {
          return await send.call(client, sessionId, blocks);
        } catch (error) {
          if (signal.aborted) return;
          if (!this.isCurrent(state, task)) throw error;
          const now = Date.now();
          const reportedReset = getResetTime(error, now);
          if (reportedReset === null) throw error;
          if (reportedReset !== resetAt) {
            resetAt = reportedReset;
            attempts = 0;
          }
          if (attempts >= RESET_RETRIES) throw error;
          const deadline = Math.max(resetAt + RESET_BUFFER, now + (attempts ? MINUTE : 0));
          const time = new Date(deadline).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
          const view = this.agent.viewRegistry.get(state.viewId);
          const title = view?.getSessionTitle?.();
          notice = new Notice(`Codex 五小时额度已用完${title ? ` · ${title}` : ""}。预计 ${time} 自动续跑，可在原会话点停止取消。`, 0);
          const ready = await waitUntil(deadline, signal);
          notice.hide();
          notice = null;
          if (!ready || signal.aborted) return;
          if (!this.isCurrent(state, task)) {
            throw new Error("原会话连接已变化，自动续跑已停止。");
          }
          attempts += 1;
          blocks = [{ type: "text", text: CONTINUE }];
        }
      }
    } finally {
      notice?.hide();
      if (state.task === task) state.task = null;
    }
  }

  unwatch(client) {
    const state = this.clients.get(client);
    if (!state) return;
    state.task?.controller.abort();
    for (const restore of state.restore.reverse()) restore();
    this.clients.delete(client);
  }

  detach() {
    for (const client of this.clients.keys()) this.unwatch(client);
    for (const restore of this.restoreAgent) restore();
    this.restoreAgent = [];
    this.agent = null;
  }

  onunload() {
    this.stopped = true;
    this.detach();
  }
};
