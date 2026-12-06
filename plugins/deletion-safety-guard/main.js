const { Plugin, Modal, Notice, TFolder } = require('obsidian');
const { AsyncLocalStorage } = require('node:async_hooks');

class DeleteConfirmation extends Modal {
  constructor(app, info, step, total) {
    super(app);
    Object.assign(this, { info, step, total, accepted: false });
    this.result = new Promise(resolve => { this.finish = resolve; });
  }
  onOpen() {
    const { contentEl } = this;
    const last = this.step === this.total;
    contentEl.createEl('h2', { text: `删除警告 · 第 ${this.step}/${this.total} 次确认` });
    contentEl.createEl('p', { text: this.info.permanent
      ? '本次将直接删除文件，可能绕过废纸篓。'
      : '本次将移入回收位置。清空废纸篓后可能需要备份才能恢复。' });
    contentEl.createEl('p', { text: this.info.path, cls: 'deletion-safety-path' });
    contentEl.createEl('p', { text: `涉及 ${this.info.count} 个文件。${this.info.reasons.join('；')}` });
    if (this.step === 2) contentEl.createEl('p', {
      text: '请再次核对：没有其他笔记引用，不代表文件没有价值。索引、台账中的附件可能是正式资料。'
    });
    if (this.info.preview.length) {
      const list = contentEl.createEl('ul');
      this.info.preview.forEach(path => list.createEl('li', { text: path }));
      if (this.info.count > this.info.preview.length) list.createEl('li', { text: '其余文件未逐项展示，请核对整个文件夹后再继续。' });
    }
    let input;
    if (last && this.total === 3) {
      contentEl.createEl('p', { text: '确认这些文件确实应删除后，输入“删除”。' });
      input = contentEl.createEl('input', { type: 'text', attr: { placeholder: '输入：删除', 'aria-label': '输入删除以确认' } });
    }
    const buttons = contentEl.createDiv({ cls: 'modal-button-container' });
    const cancel = buttons.createEl('button', { text: '取消，保留文件' });
    cancel.addEventListener('click', () => this.close());
    const proceed = buttons.createEl('button', { text: last ? '确认删除' : '已核对，继续确认', cls: 'mod-warning' });
    proceed.disabled = true;
    this.ready = false;
    const update = () => { proceed.disabled = !this.ready || (input && input.value.trim() !== '删除'); };
    if (input) input.addEventListener('input', update);
    this.timer = setTimeout(() => { this.ready = true; update(); }, 1500);
    proceed.addEventListener('click', () => {
      if (proceed.disabled) return;
      this.accepted = true;
      this.close();
    });
    cancel.focus();
  }
  onClose() {
    clearTimeout(this.timer);
    this.contentEl.empty();
    this.finish(this.accepted);
  }
}

module.exports = class DeletionSafetyGuard extends Plugin {
  async onload() {
    this.context = new AsyncLocalStorage();
    this.queue = Promise.resolve();
    this.dialogs = new Set();
    this.stopping = false;
    this.lastRequest = 0;
    this.wrap(this.app.fileManager, 'trashFile', false);
    this.wrap(this.app.vault, 'trash', false);
    this.wrap(this.app.vault, 'delete', true);
    this.addCommand({ id: 'check-deletion-protection', name: '检查删除保护状态', callback: () => {
      new Notice('删除保护已启用：普通笔记二次确认；附件、文件夹、连续删除和永久删除三次确认。');
    } });
    this.addCommand({ id: 'preview-deletion-protection', name: '演示三次删除确认（不会删除文件）', callback: async () => {
      const info = { path: '仅演示，不会删除任何文件', permanent: false, count: 1,
        reasons: ['模拟高风险附件删除'], preview: ['演示附件.pdf'] };
      for (let step = 1; step <= 3; step++) {
        if (this.stopping) return;
        const modal = new DeleteConfirmation(this.app, info, step, 3);
        this.dialogs.add(modal);
        modal.open();
        const accepted = await modal.result;
        this.dialogs.delete(modal);
        if (!accepted) return;
      }
      new Notice('演示完成，没有删除任何文件。');
    } });
    // Keep Navigator's in-memory settings and persisted setting aligned without reloading it.
    const navigator = this.app.plugins.getPlugin('notebook-navigator');
    if (navigator) {
      for (const key of ['settings', 'currentSettings']) {
        if (navigator[key] && typeof navigator[key] === 'object') navigator[key].deleteAttachments = 'never';
      }
    }
    new Notice('删除安全保护已启用。附件不会因删除台账而自动清理。');
  }
  wrap(owner, key, permanent) {
    const original = owner[key];
    if (typeof original !== 'function') throw new Error(`删除保护无法安装：${key}`);
    const guard = this;
    const wrapped = function(file, ...args) {
      if (guard.context.getStore()) return original.call(this, file, ...args);
      const now = Date.now();
      const repeated = now - guard.lastRequest < 60000;
      guard.lastRequest = now;
      const run = async () => {
        if (guard.stopping) throw new Error('删除保护已关闭，请重新发起操作。');
        const info = guard.describe(file, permanent, repeated);
        const total = info.reasons.length ? 3 : 2;
        for (let step = 1; step <= total; step++) {
          const modal = new DeleteConfirmation(guard.app, info, step, total);
          guard.dialogs.add(modal);
          modal.open();
          const accepted = await modal.result;
          guard.dialogs.delete(modal);
          if (!accepted || guard.stopping) {
            await guard.audit(info, 'cancelled');
            new Notice('已取消删除，文件保留。');
            throw new Error('删除已被安全保护取消');
          }
        }
        await guard.audit(info, 'confirmed');
        try {
          const value = await guard.context.run(true, () => original.call(this, file, ...args));
          await guard.audit(info, 'completed');
          return value;
        } catch (error) {
          await guard.audit(info, 'failed');
          throw error;
        }
      };
      const result = guard.queue.then(run);
      guard.queue = result.catch(() => {});
      return result;
    };
    owner[key] = wrapped;
    this.register(() => { if (owner[key] === wrapped) owner[key] = original; });
  }
  describe(file, permanent, repeated) {
    if (!file || typeof file.path !== 'string') throw new Error('无法识别删除目标，已阻止删除。');
    const folder = file instanceof TFolder;
    const files = [];
    const visit = item => {
      if (item instanceof TFolder) item.children.forEach(visit);
      else files.push(item);
    };
    visit(file);
    const reasons = [];
    if (permanent) reasons.push('永久删除');
    if (folder) reasons.push('删除整个文件夹');
    if (files.some(f => f.extension !== 'md')) reasons.push('包含附件或其他非 Markdown 文件');
    if (repeated) reasons.push('检测到连续或批量删除');
    if (files.some(f => /台账|索引|清单|备份|报告/.test(f.basename || f.name))) reasons.push('涉及索引、报告或备份资料');
    for (const f of files) {
      const cache = this.app.metadataCache.getFileCache(f);
      const links = [...(cache?.links || []), ...(cache?.embeds || []), ...(cache?.frontmatterLinks || [])];
      if (links.some(link => {
        const dest = this.app.metadataCache.getFirstLinkpathDest(link.link.split('|')[0].split('#')[0], f.path);
        return dest && !(dest instanceof TFolder) && dest.extension !== 'md';
      })) { reasons.push('笔记引用了附件；请保留仍有价值的原始材料'); break; }
    }
    return { path: file.path, permanent, count: files.length, reasons, preview: files.slice(0, 8).map(f => f.path) };
  }
  async audit(info, status) {
    try {
      const directory = `${this.app.vault.configDir}/plugins/${this.manifest.id}/logs`;
      const adapter = this.app.vault.adapter;
      if (!await adapter.exists(directory)) await adapter.mkdir(directory);
      await adapter.append(`${directory}/deletions.jsonl`, JSON.stringify({ time: new Date().toISOString(), path: info.path, count: info.count, reasons: info.reasons, status }) + '\n');
    } catch (error) { console.warn('[deletion-safety-guard] 无法写入记录', error); }
  }
  onunload() {
    this.stopping = true;
    for (const dialog of this.dialogs) dialog.close();
  }
};
