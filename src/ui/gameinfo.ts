/**
 * The game's details (players, ranks, komi, result…) in a form: what an SGF file keeps
 * in its first node. Saved as one edit of the board; empty fields are left out.
 */

import { App, Modal, Setting } from 'obsidian';
import { GAME_INFO } from '../session';
import { t } from '../i18n';

export class GameInfoPrompt extends Modal {
	#info: Record<string, string>;
	#done: (info: Record<string, string>) => void;

	constructor(app: App, info: Record<string, string>, done: (info: Record<string, string>) => void) {
		super(app);
		this.#info = { ...info };
		this.#done = done;
	}

	onOpen(): void {
		this.setTitle(t('Game info'));
		const el = this.contentEl;
		el.addClass('kifu-game-info');
		const save = (): void => {
			this.close();
			this.#done(this.#info);
		};
		let first: HTMLInputElement | null = null;
		for (const [id, name] of GAME_INFO) {
			new Setting(el).setName(t(name)).addText((field) => {
				field.setValue(this.#info[id] ?? '').onChange((v) => {
					this.#info[id] = v;
				});
				if (id === 'KM') field.setPlaceholder('6.5');
				if (id === 'DT') field.setPlaceholder('2026-10-21');
				if (id === 'RE') field.setPlaceholder('B+R, W+3.5');
				field.inputEl.dataset.prop = id;
				field.inputEl.addEventListener('keydown', (ev) => {
					if (ev.key === 'Enter') {
						ev.preventDefault();
						save();
					}
				});
				first ??= field.inputEl;
			});
		}
		const row = el.createDiv({ cls: 'modal-button-container' });
		row.createEl('button', { text: t('Cancel') }).addEventListener('click', () => this.close());
		row.createEl('button', { cls: 'mod-cta', text: t('Save') }).addEventListener('click', save);
		const focus = first as HTMLInputElement | null;
		if (focus) window.setTimeout(() => focus.focus(), 0);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
