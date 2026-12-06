/**
 * Notebook Navigator Focus Mode
 * Dims all folders except the currently focused one when expanded.
 */
const { Plugin } = require("obsidian");

// ============================================================
// CSS Styles
// ============================================================

const STYLES = `
/* NN Focus Mode - dimmed folders */
.nn-navitem.nn-focus-dimmed {
  opacity: 0.28 !important;
  transition: opacity 0.3s ease;
}
.nn-navitem.nn-focus-dimmed:hover {
  opacity: 0.55 !important;
}
`;

// ============================================================
// Plugin
// ============================================================

class NNFocusModePlugin extends Plugin {
  constructor(app, manifest) {
    super(app, manifest);
    this._focusedPath = null;
    this._observer = null;
    this._scroller = null;
    this._clickHandler = null;
    this._rafPending = false;
    this._styleEl = null;
    this._pendingAction = null;
    this._pendingTimer = null;
  }

  // ========================
  // Lifecycle
  // ========================

  async onload() {
    this._injectStyles();

    this.addCommand({
      id: "nn-focus-clear",
      name: "Clear folder focus",
      callback: () => this.clearFocus(),
    });

    this.app.workspace.onLayoutReady(() => this._tryBind());

    this.registerEvent(
      this.app.workspace.on("layout-change", () => {
        setTimeout(() => this._tryBind(), 200);
      })
    );
  }

  onunload() {
    this._cancelPending();
    this._removeDimming();
    this._cleanupBindings();
    if (this._styleEl) {
      this._styleEl.remove();
      this._styleEl = null;
    }
  }

  // ========================
  // CSS
  // ========================

  _injectStyles() {
    const el = document.createElement("style");
    el.id = "nn-focus-mode-styles";
    el.textContent = STYLES;
    document.head.appendChild(el);
    this._styleEl = el;
  }

  // ========================
  // DOM Binding
  // ========================

  _tryBind() {
    const scroller = document.querySelector(".nn-navigation-pane-scroller");
    if (!scroller) {
      this._cleanupBindings();
      return;
    }
    if (scroller === this._scroller) return;

    this._removeDimming();
    this._cleanupBindings();
    this._scroller = scroller;
    this._bind(scroller);
  }

  _bind(scroller) {
    this._clickHandler = this._onClick.bind(this);
    scroller.addEventListener("click", this._clickHandler, { capture: true });

    this._observer = new MutationObserver(() => {
      if (!this._rafPending) {
        this._rafPending = true;
        requestAnimationFrame(() => {
          this._rafPending = false;

          // Execute any pending focus action AFTER DOM has settled
          this._executePending();

          // Re-apply dimming for virtual scroll rerenders
          if (this._focusedPath) this._applyDimming();
        });
      }
    });
    this._observer.observe(scroller, { childList: true, subtree: true });
  }

  _cleanupBindings() {
    if (this._clickHandler && this._scroller) {
      this._scroller.removeEventListener("click", this._clickHandler, {
        capture: true,
      });
    }
    this._clickHandler = null;

    if (this._observer) {
      this._observer.disconnect();
      this._observer = null;
    }
    this._scroller = null;
  }

  // ========================
  // Click Handling
  // ========================

  _onClick(e) {
    const navItem = e.target.closest(".nn-navitem[data-drag-path]");
    if (!navItem) {
      this._schedulePending({ type: "clear" });
      return;
    }

    const path = navItem.getAttribute("data-drag-path");
    if (!path) return;

    const hasChildren = navItem.querySelector(
      ".nn-navitem-chevron--has-children"
    );
    if (!hasChildren) {
      this._schedulePending({ type: "clear" });
      return;
    }

    if (this._focusedPath === path) {
      this._schedulePending({ type: "clear" });
    } else {
      this._schedulePending({ type: "focus", path });
    }
  }

  // ========================
  // Pending Action Queue
  // ========================

  _schedulePending(action) {
    this._pendingAction = action;

    // Fallback: if MutationObserver doesn't fire (no DOM change),
    // apply after 300ms anyway
    if (this._pendingTimer) clearTimeout(this._pendingTimer);
    this._pendingTimer = setTimeout(() => {
      this._executePending();
    }, 300);
  }

  _executePending() {
    if (!this._pendingAction) return;
    const action = this._pendingAction;
    this._pendingAction = null;

    if (this._pendingTimer) {
      clearTimeout(this._pendingTimer);
      this._pendingTimer = null;
    }

    if (action.type === "clear") {
      this.clearFocus();
    } else if (action.type === "focus") {
      this._setFocus(action.path);
    }
  }

  _cancelPending() {
    if (this._pendingTimer) {
      clearTimeout(this._pendingTimer);
      this._pendingTimer = null;
    }
    this._pendingAction = null;
  }

  // ========================
  // Focus / Dimming
  // ========================

  _setFocus(path) {
    this._focusedPath = path;
    this._applyDimming();
  }

  clearFocus() {
    this._focusedPath = null;
    this._removeDimming();
  }

  _applyDimming() {
    const focused = this._focusedPath;
    const scroller = this._scroller;
    if (!focused || !scroller) return;

    const items = scroller.querySelectorAll(".nn-navitem[data-drag-path]");
    for (const item of items) {
      const path = item.getAttribute("data-drag-path");
      const inFocus = path === focused || path.startsWith(focused + "/");
      item.classList.toggle("nn-focus-dimmed", !inFocus);
    }
  }

  _removeDimming() {
    if (!this._scroller) return;
    const items = this._scroller.querySelectorAll(".nn-focus-dimmed");
    for (const item of items) {
      item.classList.remove("nn-focus-dimmed");
    }
  }
}

module.exports = NNFocusModePlugin;
