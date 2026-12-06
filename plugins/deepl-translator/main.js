'use strict';

const { Plugin, Modal, Setting, PluginSettingTab, Notice } = require('obsidian');

const DEFAULT_SETTINGS = {
    apiKey: '',
    targetLang: 'ZH'
};

class TranslationModal extends Modal {
    constructor(app, translated, original) {
        super(app);
        this.translated = translated;
        this.original = original;
    }

    onOpen() {
        const { contentEl } = this;
        contentEl.addClass('deepl-modal');

        contentEl.createEl('h3', { text: '翻译结果' });

        const resultEl = contentEl.createDiv({ cls: 'deepl-result' });
        resultEl.setText(this.translated);

        const btnRow = contentEl.createDiv({ cls: 'deepl-btn-row' });
        const copyBtn = btnRow.createEl('button', { text: '复制译文' });
        copyBtn.addEventListener('click', () => {
            navigator.clipboard.writeText(this.translated);
            new Notice('已复制');
        });
        const closeBtn = btnRow.createEl('button', { text: '关闭' });
        closeBtn.addEventListener('click', () => this.close());
    }

    onClose() {
        this.contentEl.empty();
    }
}

class DeepLTranslatorPlugin extends Plugin {
    async onload() {
        await this.loadSettings();

        this.addCommand({
            id: 'translate-selection',
            name: '翻译选中文字',
            editorCallback: async (editor) => {
                const selection = editor.getSelection();
                if (!selection.trim()) {
                    new Notice('请先选中要翻译的文字');
                    return;
                }
                await this.translate(selection);
            }
        });

        this.addCommand({
            id: 'translate-note',
            name: '翻译整篇笔记',
            editorCallback: async (editor) => {
                const content = editor.getValue();
                if (!content.trim()) {
                    new Notice('笔记内容为空');
                    return;
                }
                await this.translate(content);
            }
        });

        this.addSettingTab(new DeepLSettingTab(this.app, this));
    }

    async translate(text) {
        if (!this.settings.apiKey.trim()) {
            new Notice('请先在插件设置中填写 DeepL API Key');
            return;
        }

        const loadingNotice = new Notice('翻译中…', 0);

        try {
            const response = await fetch('https://api-free.deepl.com/v2/translate', {
                method: 'POST',
                headers: {
                    'Authorization': `DeepL-Auth-Key ${this.settings.apiKey.trim()}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    text: [text],
                    target_lang: this.settings.targetLang
                })
            });

            loadingNotice.hide();

            if (!response.ok) {
                if (response.status === 403) {
                    new Notice('API Key 无效，请检查设置');
                } else if (response.status === 456) {
                    new Notice('本月免费额度已用完');
                } else {
                    new Notice(`翻译失败 (${response.status})`);
                }
                return;
            }

            const data = await response.json();
            const translated = data.translations[0].text;
            new TranslationModal(this.app, translated, text).open();

        } catch (err) {
            loadingNotice.hide();
            new Notice(`网络错误: ${err.message}`);
        }
    }

    async loadSettings() {
        this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    }

    async saveSettings() {
        await this.saveData(this.settings);
    }
}

class DeepLSettingTab extends PluginSettingTab {
    constructor(app, plugin) {
        super(app, plugin);
        this.plugin = plugin;
    }

    display() {
        const { containerEl } = this;
        containerEl.empty();
        containerEl.createEl('h2', { text: 'DeepL 翻译设置' });

        new Setting(containerEl)
            .setName('DeepL API Key')
            .setDesc('密钥保存在当前知识库的插件本地设置中。')
            .addText(text => {
                text.inputEl.setAttribute('type', 'password');
                text.setValue(this.plugin.settings.apiKey)
                    .onChange(async value => {
                        this.plugin.settings.apiKey = value.trim();
                        await this.plugin.saveSettings();
                    });
            });

        new Setting(containerEl)
            .setName('目标语言')
            .setDesc('翻译结果显示的语言')
            .addDropdown(drop => drop
                .addOption('ZH', '中文（简体）')
                .addOption('EN-US', '英文')
                .addOption('JA', '日文')
                .addOption('FR', '法文')
                .addOption('DE', '德文')
                .setValue(this.plugin.settings.targetLang)
                .onChange(async (value) => {
                    this.plugin.settings.targetLang = value;
                    await this.plugin.saveSettings();
                }));
    }
}

module.exports = DeepLTranslatorPlugin;
