/** The settings page. Everything here is a default that a single board can override. */

import { App, PluginSettingTab, Scope, SecretComponent, Setting, SettingDefinitionItem } from 'obsidian';
import type KifuPlugin from './main';
import { BASE_CELL, DEFAULT_SETTINGS, KifuSettings } from './config';
import { KEY_ACTIONS, keyBindings, keyLabel, keyName, rebind, validKey } from './keys';
import { Session } from './session';
import { ARROW_STYLES, BoardSvg, HIGHLIGHTS } from './ui/boardsvg';
import { el } from './ui/dom';
import { LANGUAGES, obsidianLanguage, setLanguage, t } from './i18n';

// A classic (star point, knight's approach; then knight's answer, slide, 3-3, extension),
// as a position with four moves played on it, so that the numbering has something to show;
// with white's base highlighted and an arrow down the right side, for the looks of those.
const SAMPLE = 'view: top-right 11x9\n(;SZ[19]AB[pd]AW[nc];B[qf];W[pb];B[qc];W[kc]SL[lb:mc]AR[qf:qi])';

/** Bring stored data back into shape: unknown keys dropped, wrong types replaced by defaults. */
export function sanitize(data: unknown): KifuSettings {
	const out: KifuSettings = { ...DEFAULT_SETTINGS, keys: {} };
	if (!data || typeof data !== 'object') return out;
	const d = data as Record<string, unknown>;
	const pick = <K extends keyof KifuSettings>(key: K, ok: (v: unknown) => boolean): void => {
		if (ok(d[key])) out[key] = d[key] as KifuSettings[K];
	};
	const bool = (v: unknown) => typeof v === 'boolean';
	const oneOf = (...opts: unknown[]) => (v: unknown) => opts.includes(v);
	pick('language', (v) => v === 'auto' || LANGUAGES.some(([c]) => c === v));
	pick('scale', (v) => typeof v === 'number' && v >= 0.25 && v <= 4);
	pick('style', oneOf('paper', 'theme'));
	pick('coords', bool);
	pick('view', oneOf('auto', 'full'));
	pick('numberPlayed', bool);
	pick('lastMove', bool);
	pick('align', oneOf('left', 'center', 'right'));
	pick('boardSize', (v) => typeof v === 'number' && Number.isInteger(v) && v >= 2 && v <= 52);
	pick('showComments', bool);
	pick('highlight', oneOf(...HIGHLIGHTS));
	pick('arrows', oneOf(...ARROW_STYLES));
	pick('reply', oneOf('first', 'random'));
	pick('replyDelay', (v) => typeof v === 'number' && v >= 0 && v <= 5000);
	pick('treePlace', oneOf('right', 'left', 'main'));
	pick('revealPanel', bool);
	pick('playedMoves', oneOf('ask', 'discard'));
	// (only actions there are, with keys that can be; the defaults are not kept)
	if (d.keys && typeof d.keys === 'object') {
		const keys: Record<string, string> = {};
		for (const a of KEY_ACTIONS) {
			const k = (d.keys as Record<string, unknown>)[a.id];
			if (validKey(k) && k !== a.key) keys[a.id] = k;
		}
		out.keys = keys;
	}
	pick('hideAnswers', bool);
	pick('autoProblem', bool);
	pick('goproblemsKey', (v) => typeof v === 'string');
	pick('whatsNew', bool);
	pick('seenVersion', (v) => typeof v === 'string');
	pick('unlockHint', bool);
	return out;
}

export class KifuSettingTab extends PluginSettingTab {
	#plugin: KifuPlugin;
	/** Redraws the sample board, while it is on screen. */
	#redraw: (() => void) | null = null;

	constructor(app: App, plugin: KifuPlugin) {
		super(app, plugin);
		this.#plugin = plugin;
		this.icon = 'kifu-tree';
	}

	/*
	 * Obsidian draws the page from these definitions and indexes them for its settings
	 * search. They are asked for once when the plugin starts, so building them reads
	 * nothing: the settings themselves are read when the page is first shown.
	 */
	getSettingDefinitions(): SettingDefinitionItem[] {
		// (Obsidian's own language, as far as there is a translation into it)
		const obsidians = LANGUAGES.find(([c]) => c === obsidianLanguage())?.[1] ?? 'English';
		return [
			{
				name: t('Language'),
				desc: t("The language of Kifu's buttons, menus, messages and settings. All but English are AI translations, and may have mistakes."),
				control: { type: 'dropdown', key: 'language', options: { auto: t('Same as Obsidian ({language})', { language: obsidians }), ...Object.fromEntries(LANGUAGES) } },
			},
			{
				name: t('Preview'),
				desc: t('A board drawn with the settings below.'),
				searchable: false,
				render: (setting) => this.#sample(setting.controlEl),
			},
			{
				name: t('Board scale'),
				desc: t('How big boards are drawn, in percent. One board can differ with a line such as "scale: 80%".'),
				control: { type: 'slider', key: 'scale', min: 50, max: 250, step: 5 },
			},
			{
				name: t('Colors'),
				desc: t('Black ink on white paper like a book, or the colors of your theme. Per board: "style: paper" or "style: theme".'),
				control: { type: 'dropdown', key: 'style', options: { paper: t('White paper'), theme: t('Follow the theme') } },
			},
			{
				name: t('Highlighted points'),
				desc: t('How points marked with the highlight tool (SGF "SL") look. Per board: "highlight: grey", "highlight: stripes", "highlight: stripes-border", "highlight: stripes-animated", "highlight: stripes-border-animated" or "highlight: square".'),
				control: {
					type: 'dropdown',
					key: 'highlight',
					options: {
						grey: t('Light grey'),
						stripes: t('Diagonal stripes'),
						'stripes-border': t('Diagonal stripes with a border'),
						'stripes-animated': t('Animated stripes'),
						'stripes-border-animated': t('Animated stripes with a border'),
						square: t('Small square'),
					},
				},
			},
			{
				name: t('Arrows'),
				desc: t('How arrows drawn with the arrow tool (SGF "AR") look. Per board: "arrows: filled", "arrows: open" or "arrows: double".'),
				control: { type: 'dropdown', key: 'arrows', options: { filled: t('Filled head'), open: t('Open head'), double: t('Double line') } },
			},
			{
				name: t('Part of the board shown'),
				desc: t('Crop to where the stones are, or always show the whole board. Per board: "view: top-right", "view: full", and so on.'),
				control: { type: 'dropdown', key: 'view', options: { auto: t('Crop to the stones'), full: t('Whole board') } },
			},
			{
				name: t('Coordinates'),
				desc: t('Letters and numbers along the edge. Per board: "coords: on" or "coords: off".'),
				control: { type: 'toggle', key: 'coords' },
			},
			{
				name: t('Last move'),
				desc: t('A thin ring round the stone of the move just played, numbered or not, on a board at rest too. Per board: "last: off".'),
				control: { type: 'toggle', key: 'lastMove' },
			},
			{
				name: t('Alignment'),
				desc: t('Where a board sits in the note. Per board: "align: left".'),
				control: { type: 'dropdown', key: 'align', options: { center: t('Center'), left: t('Left'), right: t('Right') } },
			},
			{
				name: t('New board size'),
				desc: t('Size of a board that has nothing on it yet. Per board: "size: 13" or "size: 13x9".'),
				control: { type: 'dropdown', key: 'boardSize', options: { '19': '19 × 19', '13': '13 × 13', '9': '9 × 9' } },
			},
			{
				type: 'group',
				heading: t('Playing a position out'),
				items: [
					{
						name: t('Number the moves you play'),
						desc: t('Stones played on a locked board are numbered from 1. Per board: "numbers: on" or "numbers: off".'),
						control: { type: 'toggle', key: 'numberPlayed' },
					},
					{
						name: t('Show comments under the board'),
						desc: t('The comment saved with the current move. It is always shown in the move tree panel. Per board: "comments: off".'),
						control: { type: 'toggle', key: 'showComments' },
					},
					{
						name: t('Replies'),
						desc: t('When a saved line has more than one answer to your move: always play the first, or pick one at random.'),
						control: { type: 'dropdown', key: 'reply', options: { first: t('First saved answer'), random: t('Random') } },
					},
					{
						name: t('Reply delay'),
						desc: t('Pause before the answer is played, in milliseconds.'),
						control: { type: 'slider', key: 'replyDelay', min: 0, max: 1500, step: 50 },
					},
					{
						name: t('Keep answers out of the move tree'),
						desc: t('While a problem is locked, the panel shows only the moves played so far. Its eye button shows the saved lines.'),
						control: { type: 'toggle', key: 'hideAnswers' },
					},
					{
						name: t('Recognize problems'),
						desc: t('A board with stones of both colors set up and moves saved from that position is treated as a problem. Turned off, a board in a note is a problem only when its block says "problem: yes", which the graduation cap under the lock writes.'),
						control: { type: 'toggle', key: 'autoProblem' },
					},
				],
			},
			{
				type: 'group',
				heading: t('Importing from goproblems.com'),
				items: [
					{
						name: t('API token'),
						desc: t("Not needed for public problems. With a token from your goproblems.com account, problems that are not public can be imported too. It is kept in Obsidian's secret storage, not with these settings."),
						render: (setting) => {
							setting.addComponent((el) =>
								new SecretComponent(this.app, el).setValue(this.#plugin.settings.goproblemsKey).onChange(async (name) => {
									await this.#plugin.settingsLoaded();
									this.#plugin.settings.goproblemsKey = name;
									await this.#plugin.saveSettings();
								}),
							);
						},
					},
				],
			},
			{
				type: 'group',
				heading: t('Editing'),
				items: [
					{
						name: t('Where the move tree opens'),
						desc: t('In the right or the left sidebar, or in a pane of its own beside the note.'),
						control: { type: 'dropdown', key: 'treePlace', options: { right: t('Right sidebar'), left: t('Left sidebar'), main: t('Beside the note') } },
					},
					{
						name: t('Open the move tree when a board is unlocked'),
						desc: t('Brings the panel forward, where comments are written. Locking the board again, or closing its note, puts back what was there before.'),
						control: { type: 'toggle', key: 'revealPanel' },
					},
					{
						name: t('Moves played on a locked board'),
						desc: t('When you unlock a board you have played moves on: ask whether to save them as part of its moves, or discard them without asking.'),
						control: { type: 'dropdown', key: 'playedMoves', options: { ask: t('Ask'), discard: t('Discard them') } },
					},
					{
						type: 'page',
						name: t('Keys'),
						desc: t('The keys for the tools while a board is unlocked and has the keyboard.'),
						displayValue: () => (Object.keys(this.#plugin.settings.keys).length ? t('Changed') : ''),
						items: [
							{
								type: 'group',
								heading: t('Keys on an unlocked board'),
								extraButtons: [
									(b) =>
										b
											.setIcon('rotate-ccw')
											.setTooltip(t('Restore the usual keys'))
											.onClick(() => void this.#setKeys({})),
								],
								items: KEY_ACTIONS.map((a) => ({ name: t(a.name), render: (setting: Setting) => this.#keyButton(setting, a.id) })),
							},
						],
					},
				],
			},
			{
				type: 'group',
				heading: t('Updates'),
				items: [
					{
						name: t("Show what's new after an update"),
						desc: t('Once after each update, a window with the new features and a short animation of each. The animations are loaded from the plugin\'s page on GitHub when the window opens.'),
						control: { type: 'toggle', key: 'whatsNew' },
					},
				],
			},
		];
	}

	getControlValue(key: string): unknown {
		const plugin = this.#plugin;
		if (!plugin.settingsReady) {
			// First time the page is on screen: read the settings, then draw it again with
			// them. (When Obsidian only indexes the page, nothing is on screen and nothing is read.)
			window.setTimeout(() => {
				if (this.containerEl.isConnected) void plugin.settingsLoaded().then(() => this.update());
			}, 0);
		}
		const s = plugin.settings;
		// (the slider counts in percent, the dropdown in text)
		if (key === 'scale') return Math.round(s.scale * 100);
		if (key === 'boardSize') return String(s.boardSize);
		return s[key as keyof KifuSettings];
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		const plugin = this.#plugin;
		await plugin.settingsLoaded();
		const v = key === 'scale' ? Number(value) / 100 : key === 'boardSize' ? parseInt(String(value)) : value;
		const checked = sanitize({ ...plugin.settings, [key]: v });
		// a value that does not fit (or a key we do not have) leaves the settings as they were
		if (!(key in checked) || checked[key as keyof KifuSettings] !== v) return;
		Object.assign(plugin.settings, checked);
		if (key === 'language') {
			setLanguage(plugin.settings.language);
			// (the page in the new language; and the panel and the boards' buttons)
			this.update();
			plugin.languageChanged();
		}
		this.#redraw?.();
		if (key === 'treePlace') void plugin.panelMoved();
		await plugin.saveSettings();
	}

	/**
	 * A key's button on the Keys page: it shows the key, and once clicked it waits for the next
	 * key pressed and gives it to this action (an action that had it takes this one's old key).
	 * Esc, or a click elsewhere, leaves it as it was.
	 */
	#keyButton(setting: Setting, id: string): () => void {
		let stop = (): void => undefined;
		setting.addButton((b) => {
			// (a dash for an action without a key: see keyBindings)
			const shown = (): string => keyLabel(keyBindings(this.#plugin.settings.keys).keyOf.get(id) ?? '') || '—';
			b.setButtonText(shown());
			b.buttonEl.addClass('kifu-key-button');
			b.onClick(() => {
				stop();
				const btn = b.buttonEl;
				b.setButtonText(t('Press a key…'));
				btn.addClass('is-listening');
				// A scope above every other, as Obsidian's own hotkey recorder has: the key goes to
				// nothing else (Esc does not close the settings, a letter sets off no hotkey).
				const scope = new Scope();
				scope.register([], 'Escape', () => {
					stop();
					return false;
				});
				scope.register(null, null, (ev) => {
					const k = keyName(ev);
					// (a key that names no character, or one with Ctrl, Cmd or Alt: still waiting)
					if (k) {
						stop();
						void this.#setKeys(rebind(this.#plugin.settings.keys, id, k));
					}
					return false;
				});
				this.app.keymap.pushScope(scope);
				stop = () => {
					this.app.keymap.popScope(scope);
					btn.removeEventListener('blur', stop);
					btn.removeClass('is-listening');
					b.setButtonText(shown());
					stop = () => undefined;
				};
				btn.addEventListener('blur', stop);
			});
		});
		return () => stop();
	}

	/** The settings' own keys changed: written, and the page drawn again (the keys of every action, "Changed" or not). */
	async #setKeys(keys: Record<string, string>): Promise<void> {
		const plugin = this.#plugin;
		await plugin.settingsLoaded();
		plugin.settings.keys = keys;
		this.update();
		await plugin.saveSettings();
	}

	/** A sample board that follows the settings as they change. */
	#sample(parent: HTMLElement): () => void {
		const s = this.#plugin.settings;
		const sampleBox = el(parent, 'div', 'kifu kifu-sample');
		const frame = el(sampleBox, 'div', 'kifu-frame');
		const board = new BoardSvg(frame);
		// (it is only ever looked at: nothing to save, nothing to wait for)
		const sample = new Session({ settings: s, requestSave: () => undefined, later: () => () => undefined }, '', SAMPLE);
		const redraw = (): void => {
			sampleBox.className = `kifu kifu-sample kifu-${s.style} kifu-${s.align}`;
			sample.refresh();
			sample.last();
			board.draw(sample.model(), { cell: Math.max(6, Math.round(BASE_CELL * s.scale)), coords: s.coords, highlight: s.highlight, arrows: s.arrows });
		};
		redraw();
		this.#redraw = redraw;
		return () => {
			if (this.#redraw === redraw) this.#redraw = null;
		};
	}
}
