"use strict";

const { Notice, Plugin } = require("obsidian");

const BODY_CLASS = "document-focus-mode-active";

class DocumentFocusModePlugin extends Plugin {
  async onload() {
    this.active = false;
    this.previousState = null;
    this.ribbonEl = this.addRibbonIcon("maximize", "进入文档专注模式", () => {
      this.enterFocusMode();
    });
    this.ribbonEl.addClass("document-focus-mode-ribbon-button");

    this.addCommand({
      id: "toggle-document-focus-mode",
      name: "切换文档专注模式",
      callback: () => this.toggleFocusMode(),
    });

    this.addCommand({
      id: "enter-document-focus-mode",
      name: "进入文档专注模式",
      callback: () => this.enterFocusMode(),
    });

    this.addCommand({
      id: "exit-document-focus-mode",
      name: "退出文档专注模式",
      callback: () => this.exitFocusMode(),
    });

    this.registerDomEvent(document, "keydown", (event) => {
      if (!this.active || event.key !== "Escape") return;
      if (this.hasBlockingOverlay()) return;

      event.preventDefault();
      event.stopPropagation();
      this.exitFocusMode();
    }, { capture: true });
  }

  onunload() {
    this.exitFocusMode({ silent: true });
  }

  toggleFocusMode() {
    if (this.active) {
      this.exitFocusMode();
    } else {
      this.enterFocusMode();
    }
  }

  async enterFocusMode() {
    if (this.active) return;

    this.previousState = this.captureState();
    this.active = true;
    document.body.classList.add(BODY_CLASS);
    this.setRibbonTooltip("退出请按 Esc");

    await this.setSideDockCollapsed("left", true);
    await this.setSideDockCollapsed("right", true);

    new Notice("已进入文档专注模式，按 Esc 退出");
  }

  async exitFocusMode(options = {}) {
    if (!this.active) return;

    const previousState = this.previousState;
    this.active = false;
    this.previousState = null;
    document.body.classList.remove(BODY_CLASS);
    this.setRibbonTooltip("进入文档专注模式");

    if (previousState) {
      await this.setSideDockCollapsed("left", previousState.leftCollapsed);
      await this.setSideDockCollapsed("right", previousState.rightCollapsed);
    }

    if (!options.silent) {
      new Notice("已退出文档专注模式");
    }
  }

  captureState() {
    return {
      leftCollapsed: this.isSideDockCollapsed("left"),
      rightCollapsed: this.isSideDockCollapsed("right"),
    };
  }

  isSideDockCollapsed(side) {
    const split = side === "left" ? this.app.workspace.leftSplit : this.app.workspace.rightSplit;
    return Boolean(split && split.collapsed);
  }

  async setSideDockCollapsed(side, collapsed) {
    const split = side === "left" ? this.app.workspace.leftSplit : this.app.workspace.rightSplit;
    if (!split) return;

    try {
      if (collapsed) {
        if (!split.collapsed && typeof split.collapse === "function") {
          await split.collapse();
        }
      } else if (split.collapsed && typeof split.expand === "function") {
        await split.expand();
      }
    } catch (error) {
      console.warn(`Document Focus Mode: failed to update ${side} side dock`, error);
    }
  }

  hasBlockingOverlay() {
    return Boolean(
      document.querySelector(".modal-container.mod-dim .modal")
        || document.querySelector(".suggestion-container")
        || document.querySelector(".menu")
        || document.querySelector(".prompt")
        || document.querySelector(".popover")
    );
  }

  setRibbonTooltip(text) {
    if (!this.ribbonEl) return;
    this.ribbonEl.setAttribute("aria-label", text);
    this.ribbonEl.setAttribute("data-tooltip-position", "right");
  }
}

module.exports = DocumentFocusModePlugin;
