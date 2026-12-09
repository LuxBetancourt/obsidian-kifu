/**
 * After an update, once: what is new, each feature with a picture of it (an animation or a screenshot). Not on a
 * fresh install (everything is new then; the README says it better), and not at all
 * when the setting is off. The animations are fetched from the plugin's repository, at
 * the version's own tag, only when the window is shown: they are not in the plugin, so
 * every start of Obsidian does not carry them.
 */

import { App, Modal } from 'obsidian';
import { msg, t } from './i18n';

export interface News {
	/** The version that brought it. */
	version: string;
	title: string;
	text: string;
	/** Its picture (an animation or a screenshot): a file in docs/whatsnew of the repository. */
	image: string;
}

/**
 * Newest first. A feature belongs to the version that brought it. (1.8.0's keys went out when
 * 1.9.0 changed them: its picture, at its tag, shows the keys as they were.)
 */
export const NEWS: News[] = [
	{
		version: '1.10.0',
		title: msg('Boards side by side'),
		text: msg('A kifu block can hold several boards in a row. Unlock a board and press the button under its lock that shows a board with a plus: an empty board appears beside it. In the note\'s text, a line holding only --- comes between two boards. The tools of an unlocked board are under the whole row, and they are the tools of the board you clicked last. When the boards are too wide for the note they are all drawn smaller, and below a certain size the last ones go to the next line. Two blocks that follow each other can be joined with the commands "Combine with the board above" and "Combine with the board below".'),
		image: 'side.gif',
	},
	{
		version: '1.10.0',
		title: msg('Go on from the end of a game'),
		text: msg('"Duplicate board beside as starting position" puts a copy of a board next to it. The copy has the stones of the final position as setup and none of the moves, so it is a place to play on from, or to try a variation. The command is in the command palette and in the Kifu menu when you right-click a board. "Duplicate board as starting position" puts the copy under the board instead.'),
		image: 'duplicate.gif',
	},
	{
		version: '1.10.0',
		title: msg('Flip and rotate a board'),
		text: msg('Four commands turn the board you clicked last: "Flip board horizontally", "Flip board vertically", "Rotate board clockwise" and "Rotate board counterclockwise". They rewrite the game itself, with its variations and marks, and a "view:" line such as top-right is changed to match. One undo takes a turn back.'),
		image: 'turn.gif',
	},
	{
		version: '1.9.0',
		title: msg('Kifu in your language'),
		text: msg("Kifu's buttons, menus, messages and settings come in Japanese, Simplified and Traditional Chinese, Korean, French, German and Spanish as well as English. They follow Obsidian's language; Settings → Kifu → Language picks another. All but English are AI translations, and may have mistakes."),
		image: 'language.gif',
	},
	{
		version: '1.9.0',
		title: msg("A board's own look"),
		text: msg('While a board is unlocked, the sliders button under the lock lists what that board can have apart from the settings: coordinates, size, colors, alignment, the ring on the last move, comments, and how highlights and arrows look. Right-clicking a board in the editor gives the same list, under Kifu. A choice writes its line into the block, such as "coords: on".'),
		image: 'look.gif',
	},
	{
		version: '1.9.0',
		title: msg('Choose your keys'),
		text: msg('With the keyboard on a board, Enter unlocks it and a letter takes up a tool; press it again for the next choice. Labels are now on A, and lines and arrows on L. Settings → Kifu → Keys lists them, and gives any of them another key: click it, then press the new one.'),
		image: 'keys.gif',
	},
	{
		version: '1.9.0',
		title: msg('A ring on the last move'),
		text: msg('A ring marks the last move, on a board at rest too. Settings → Kifu → Last move turns it off, or "last: off" for one board. And a variation\'s moves are numbered from 1, from where it leaves the main line, on the board and in the move tree.'),
		image: 'lastmove.gif',
	},
	{
		version: '1.8.0',
		title: msg('Shapes, arrows and highlights'),
		text: msg('While a board is unlocked, put triangles, squares, circles and crosses on it, drag from point to point for an arrow or a line, and highlight or dim points: click one, or drag across a rectangle. The buttons with a notch in the corner show their choices above them.'),
		image: 'markup.gif',
	},
	{
		version: '1.8.0',
		title: msg('Count the territory'),
		text: msg('The highlight button\'s choices include territory: marked by hand for either side, or worked out for you. Taken up, it guesses which stones are dead and counts both sides at once, estimating what is still open in a game not over. A click on stones makes them dead or alive again.'),
		image: 'territory.gif',
	},
	{
		version: '1.7.0',
		title: msg('Open SGF files'),
		text: msg('Click an SGF file in the file explorer, or a link to one, and it opens in a tab of its own as a board: play through it, or unlock it and edit the file. A file of several games has a picker. To start one, right-click a folder: New SGF.'),
		image: 'viewer.png',
	},
	{
		version: '1.7.0',
		title: msg('Game info'),
		text: msg('While a board is unlocked, the info button beside the game\'s heading in the move tree panel opens a form for the game name, the players and their ranks, komi, handicap, result and the rest.'),
		image: 'gameinfo.png',
	},
	{
		version: '1.6.4',
		title: msg('Drag a stone to move it'),
		text: msg('While editing, drag the stone of the current move to another point. The moves after it stay as they are, and one undo puts it back.'),
		image: 'drag.gif',
	},
	{
		version: '1.6.4',
		title: msg('Embed an SGF file at a move'),
		text: msg('Embed an SGF file of your vault the way you embed an image: ![[game.sgf]]. Add #50 to open it at move 50, or a point, #Q16, to open it at the first move played there. Links to SGF files on the web take the same #.'),
		image: 'embed.gif',
	},
	{
		version: '1.6.4',
		title: msg('Josekipedia'),
		text: msg('Embed a link to a position on Josekipedia, or import one (right-click, Kifu): the moves that lead to it, the comments its contributors wrote, and the moves that may follow, to play through.'),
		image: 'josekipedia.gif',
	},
];

const REPO = 'https://raw.githubusercontent.com/LuxBetancourt/obsidian-kifu';

/** Is version `a` later than `b`? ("1.10.0" is later than "1.9.2"; "" is earlier than any.) */
export function later(a: string, b: string): boolean {
	const pa = a.split('.').map((n) => parseInt(n) || 0);
	const pb = b.split('.').map((n) => parseInt(n) || 0);
	for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
		const d = (pa[i] ?? 0) - (pb[i] ?? 0);
		if (d) return d > 0;
	}
	return false;
}

/** What is new for someone who last saw version `seen` and has `now`: brought after the one, up to the other. */
export function newsSince(seen: string, now: string): News[] {
	return NEWS.filter((n) => later(n.version, seen) && !later(n.version, now));
}

export class WhatsNew extends Modal {
	#version: string;
	#items: News[];
	#stop: () => void;

	/** `stop` turns these windows off (the link at the bottom). */
	constructor(app: App, version: string, items: News[], stop: () => void) {
		super(app);
		this.#version = version;
		this.#items = items;
		this.#stop = stop;
	}

	onOpen(): void {
		this.setTitle(t("What's new in Kifu {version}", { version: this.#version }));
		const el = this.contentEl;
		el.addClass('kifu-news');
		for (const n of this.#items) {
			const item = el.createDiv({ cls: 'kifu-news-item' });
			item.createEl('h3', { text: t(n.title) });
			item.createEl('p', { text: t(n.text) });
			const img = item.createEl('img', {
				cls: 'kifu-news-gif',
				attr: { src: `${REPO}/${n.version}/docs/whatsnew/${n.image}`, alt: t(n.title), loading: 'lazy' },
			});
			// (offline, say: a line instead of a broken picture)
			img.addEventListener('error', () => img.replaceWith(createDiv({ cls: 'kifu-news-missing', text: t('The animation could not be loaded.') })));
		}
		const foot = el.createDiv({ cls: 'modal-button-container' });
		const off = foot.createEl('button', { text: t("Don't show this after updates") });
		off.addEventListener('click', () => {
			this.#stop();
			this.close();
		});
		const ok = foot.createEl('button', { cls: 'mod-cta', text: t('Close') });
		ok.addEventListener('click', () => this.close());
		window.setTimeout(() => ok.focus(), 0);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
