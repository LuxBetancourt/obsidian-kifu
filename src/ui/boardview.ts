/** One rendered board block: the drawing, the lock, the caption and (while editing) the tools. */

import { Component, MarkdownPostProcessorContext, MarkdownRenderChild, Menu } from 'obsidian';
import type KifuPlugin from '../main';
import { BASE_CELL, HANDBACK } from '../config';
import { Rect, parseBool, parseScale } from '../options';
import type { Area, Line, Model, Session, SessionView, Shape, Tool } from '../session';
import { isArea, isLine, isShape } from '../session';
import { BLACK, WHITE, getMove } from '../sgf';
import { ARROW_STYLES, BoardSvg, HIGHLIGHTS, MarkGhost, fitCell, roomFor } from './boardsvg';
import { addLookItems } from './lookmenu';
import { clear, el, icon, iconButton, renderComment, setIcon, textButton } from './dom';
import { fromShown, orientModel, shownColor } from '../orient';
import { keyBindings, keyLabel, keyName } from '../keys';
import { language, msg, t } from '../i18n';

/**
 * The tool buttons: id, icon, title, and the actions whose keys the title ends with (see
 * keys.ts). Five of them have a palette of choices (see CHOICES and #pick): who plays next,
 * the shape, the label series, line segment or arrow, highlight or dim.
 */
const TOOLS: [string, string, string, string[]][] = [
	['play', 'playB', msg('Play moves, and who plays next: black or white'), ['play']],
	['black', 'black', msg('Black stone'), ['black']],
	['white', 'white', msg('White stone'), ['white']],
	['shape', 'TR', msg('Triangle, square, circle or cross'), ['TR', 'SQ', 'CR', 'MA']],
	['label', 'label', msg('Letter or number: a, A or 1'), ['label', 'capitals']],
	['line', 'arrow', msg('Line segment or arrow: drag from one point to another'), ['line']],
	['area', 'highlight', msg('Highlight, dim or territory: click a point, or drag across a rectangle'), ['area']],
	['erase', 'erase', msg('Eraser'), ['erase']],
	['crop', 'crop', msg('Choose the part of the board to show: drag; double-click or double-tap for the default'), ['crop']],
];

/**
 * The tools with a key (see keys.ts), on an unlocked board that has the keyboard (or whose move
 * tree panel has it): the key takes up its tool as last used, and pressed again while the tool
 * is in hand goes on to its next choice (who plays next, the label series, line segment or
 * arrow, highlight or dim), as a click again on the button does. The shapes have a key each,
 * and capital letters one of their own. (Other keys: toolKey, and #onKey for Enter.)
 */
const TOOL_ACTIONS = new Set(['play', 'black', 'white', 'label', 'line', 'area', 'erase', 'crop']);
const SHAPE_ACTIONS = new Set<string>(['TR', 'SQ', 'CR', 'MA']);

/** One choice in a palette: its key, an icon (or a character or two, `text`), and its name. */
interface Choice {
	key: string;
	icon?: string;
	text?: string;
	title: string;
}

/** The palettes, by button: their choices, in the order a click on the button goes through them. */
const CHOICES: Record<string, Choice[]> = {
	play: [
		{ key: 'B', icon: 'playB', title: msg('Black plays next') },
		{ key: 'W', icon: 'playW', title: msg('White plays next') },
	],
	shape: [
		{ key: 'TR', icon: 'TR', title: msg('Triangle') },
		{ key: 'SQ', icon: 'SQ', title: msg('Square') },
		{ key: 'CR', icon: 'CR', title: msg('Circle') },
		{ key: 'MA', icon: 'MA', title: msg('Cross') },
	],
	label: [
		{ key: 'a', text: 'a', title: msg('Small letters (a, b, c…)') },
		{ key: 'A', text: 'A', title: msg('Capital letters (A, B, C…)') },
		{ key: '1', text: '1', title: msg('Numbers (1, 2, 3…)') },
	],
	line: [
		{ key: 'AR', icon: 'arrow', title: msg('Arrow') },
		{ key: 'LN', icon: 'line', title: msg('Line segment') },
	],
	area: [
		{ key: 'SL', icon: 'highlight', title: msg('Highlight') },
		{ key: 'DD', icon: 'dim', title: msg('Dim') },
		{ key: 'TB', icon: 'territoryB', title: msg("Black's territory") },
		{ key: 'TW', icon: 'territoryW', title: msg("White's territory") },
		{ key: 'territory', icon: 'territory', title: msg('Territory, worked out: a click on stones makes them dead or alive (with Shift, one chain)') },
	],
};

/** The choice after `current` in button `id`'s palette, round past the end. */
function nextChoice(id: string, current: string): string {
	const list = CHOICES[id];
	return list[(list.findIndex((c) => c.key === current) + 1) % list.length].key;
}

/**
 * For a button with a palette: whether its tool is in hand, which choice is in force (the
 * kind last used, while another tool is in hand), how to take the tool up, how to choose.
 */
function choiceOf(s: Session, id: string): { inHand: boolean; current: string; takeUp: () => void; choose: (key: string) => void } | null {
	switch (id) {
		case 'play':
			return { inHand: s.tool === 'play', current: s.toPlay() === BLACK ? 'B' : 'W', takeUp: () => s.setTool('play'), choose: (k) => s.setPlayer(k === 'B' ? BLACK : WHITE) };
		case 'shape':
			return { inHand: isShape(s.tool), current: isShape(s.tool) ? s.tool : s.shape, takeUp: () => s.setTool(s.shape), choose: (k) => s.setTool(k as Shape) };
		case 'label':
			return { inHand: s.tool === 'label', current: s.labelStyle, takeUp: () => s.setTool('label'), choose: (k) => s.setLabelStyle(k as 'a' | 'A' | '1') };
		case 'line':
			return { inHand: isLine(s.tool), current: isLine(s.tool) ? s.tool : s.lineKind, takeUp: () => s.setTool(s.lineKind), choose: (k) => s.setTool(k as Line) };
		case 'area':
			return { inHand: isArea(s.tool), current: isArea(s.tool) ? s.tool : s.areaKind, takeUp: () => s.setTool(s.areaKind), choose: (k) => s.setTool(k as Area) };
		default:
			return null;
	}
}

/**
 * A tool's key (see TOOL_ACTIONS), as a click on its button but with no palette: the tool
 * taken up as last used, or, in hand already, its next choice.
 */
function keyTool(s: Session, id: string): void {
	const p = choiceOf(s, id);
	if (!p) {
		s.setTool(id as Tool);
	} else if (!p.inHand) {
		p.takeUp();
	} else {
		// (going on past territory worked out, untouched, takes its count back)
		if (p.current === 'territory') s.takeBackScore();
		p.choose(nextChoice(id, p.current));
	}
}

/**
 * A key for a tool or a button of the strip, on an unlocked board (see keys.ts): was it one?
 * The same with the keyboard on the board or on the move tree panel, which is the board's too:
 * a click on a move in the tree must not leave the tools' keys behind.
 */
export function toolKey(s: Session, ev: KeyboardEvent, custom: Record<string, string>): boolean {
	const k = keyName(ev);
	if (!k) return false;
	const { keyOf, actionOf } = keyBindings(custom);
	// ("=" is "+" without Shift, where they share a key)
	const action = actionOf.get(k) ?? (k === '=' && keyOf.get('correct') === '+' ? 'correct' : null);
	if (!action) return false;
	// (a key held down does its work once)
	if (ev.repeat) return true;
	if (TOOL_ACTIONS.has(action)) {
		// (the crop is not for an SGF file shown by itself: no button, no key)
		if (!(action === 'crop' && s.fileView)) keyTool(s, action);
	} else if (SHAPE_ACTIONS.has(action)) {
		s.setTool(action as Shape);
	} else if (action === 'capitals') {
		// the labels, in capital letters at once (from the first one not on the board yet)
		if (s.tool !== 'label') s.setTool('label');
		if (s.labelStyle !== 'A') s.setLabelStyle('A');
	} else if (action === 'pass') {
		s.pass();
	} else if (action === 'figure') {
		if (!s.fileView) s.setFigure(!s.figure);
	} else if (action === 'correct' || action === 'incorrect') {
		if (s.cur.parent) s.mark(action);
	} else if (action === 'start') {
		if (!s.fileView && ((s.hasStart && s.cur === s.home) || s.canSetStart)) s.toggleStart();
	}
	return true;
}

/** The tools a click-drag paints a run of points with: play alternates and crop drags out a box, so not those. */
const PAINT_TOOLS = new Set<Tool>(['black', 'white', 'TR', 'SQ', 'CR', 'MA', 'label', 'erase']);

/**
 * The tools that draw from one point to another by a drag: lines and arrows, and highlighting,
 * dimming or marking territory over a rectangle. (Territory worked out takes a click only: on a
 * touch screen a finger moving with it scrolls the note.)
 */
const stretches = (t: Tool): boolean => isLine(t) || (isArea(t) && t !== 'territory');

/**
 * A board beside others in its block (see boardSpans) is drawn smaller to keep beside them,
 * but no smaller than lines this many pixels apart: below that its numbers can not be read,
 * and it goes on to the next line instead (see .kifu-cell in styles.css).
 */
const ROW_LEAST = 14;
/** As in styles.css: the room on the right of a board for its lock, and the padding of its sheet of paper. */
const LOCK_ROOM = 30;
const PAPER_PAD = 12;

/**
 * Under a row of boards there is one strip of tools, however many of its boards are unlocked:
 * the tools of the board in use, which is the one pressed, given the keyboard or unlocked
 * last (see #toolsForward). Each unlocked board has its own tools all the while (see
 * #toolsPlace); a session's turn says whose are shown, and stays with it when its row is
 * drawn again.
 */
const toolsTurn = new WeakMap<Session, number>();
let turn = 0;
/** What puts away the palette of the tools held in an element under a row. */
const putAway = new WeakMap<HTMLElement, () => void>();

/** Show the tools last asked for of those held under a row, and put the others away. */
function oneStrip(row: Element | null): void {
	if (!row) return;
	const hosts = Array.from(row.querySelectorAll<HTMLElement>(':scope > .kifu-row-tools'));
	const shown = hosts.reduce<HTMLElement | null>((a, h) => (a && Number(a.dataset.turn) >= Number(h.dataset.turn) ? a : h), null);
	for (const h of hosts) {
		if (h.hidden === (h !== shown)) continue;
		h.hidden = h !== shown;
		if (h.hidden) putAway.get(h)?.();
	}
}

/** When an undo or redo was last carried out, and whether a key asked for it (see undoAsked). */
let undone = { at: 0, key: false };

/** Undo or redo: unlocked, an edit; locked, what was played is taken back or made again. */
function undoOrRedo(s: Session, redo: boolean, key: boolean): void {
	const now = Date.now();
	// (one press that arrives both ways, as a key and as the system's own undo, counts once)
	if (undone.key !== key && now - undone.at < 100) return;
	undone = { at: now, key };
	if (s.edit) {
		if (redo) s.redo();
		else s.undo();
	} else if (redo) s.stepForth();
	else s.stepBack();
}

/** Ctrl/Cmd+Z, or +Shift+Z or +Y: carried out on the board. Whether the key was one of them. */
export function undoKey(s: Session, ev: KeyboardEvent): boolean {
	const key = ev.key.toLowerCase();
	if (ev.altKey || (key !== 'z' && key !== 'y')) return false;
	undoOrRedo(s, key === 'y' || ev.shiftKey, true);
	return true;
}

/**
 * The system's own undo (on an iPad: Cmd+Z when the system takes the key before the page
 * sees it, or the three-finger swipe; on a Mac: the Edit menu). The browser offers it to the
 * text it last edited, the note's, wherever the keyboard is. While a board or the move tree
 * has the keyboard, it is meant for `s`. Whether it was taken.
 */
export function undoAsked(s: Session, ev: InputEvent): boolean {
	if (ev.inputType !== 'historyUndo' && ev.inputType !== 'historyRedo') return false;
	undoOrRedo(s, ev.inputType === 'historyRedo', false);
	return true;
}

/** Events that stay inside a board (see the constructor). */
const CONTAINED = [
	'keydown',
	'keyup',
	'keypress',
	'beforeinput',
	'input',
	'paste',
	'cut',
	'copy',
	'compositionstart',
	'compositionupdate',
	'compositionend',
];

/** The lock and the buttons under it, once they are built. */
interface Ctl {
	el: HTMLElement;
	lock: HTMLButtonElement;
	back: HTMLButtonElement;
	forward: HTMLButtonElement;
	solution: HTMLButtonElement;
	play: HTMLButtonElement;
	reset: HTMLButtonElement;
	problem: HTMLButtonElement;
	random: HTMLButtonElement;
	options: HTMLButtonElement;
	beside: HTMLButtonElement;
}

/** Is this a touch screen, with nothing to hover? (Asked once: the screen does not change.) */
let hoverless: boolean | null = null;
function noHover(win: Window): boolean {
	// (hover: none) catches phones and most tablets; (pointer: coarse) also catches an iPad whose
	// Safari, in its desktop-class mode, claims it can hover though a finger is all there is.
	return (hoverless ??= win.matchMedia('(hover: none)').matches || win.matchMedia('(pointer: coarse)').matches);
}

// Members are #private throughout: this class extends one of Obsidian's, and a
// plain property could silently shadow something the app keeps there.
export class BoardView extends MarkdownRenderChild implements SessionView {
	session: Session | null = null;
	/** The block text this board was drawn from. (An SGF file's own tab puts the file's new name in it when the file is renamed.) */
	source: string;
	/** Which board of its block this is: 0, unless the block holds several side by side. */
	readonly part: number;
	/** Is it beside others (in a .kifu-cell of a .kifu-row)? */
	readonly #inRow: boolean;
	#plugin: KifuPlugin;
	#ctx: MarkdownPostProcessorContext;
	#root: HTMLElement;
	#frame: HTMLElement;
	#board: BoardSvg;
	/**
	 * The lock and the buttons under it. Not built with the board but when they are first
	 * wanted (see #ensureCtl): a note of hundreds of boards shows hundreds of boards, and
	 * at most a few of their buttons.
	 */
	#ctl: Ctl | null = null;
	#cap: HTMLElement;
	/** The caption's rendered-markdown comment, its element and the text it was rendered from. */
	#capComment: Component | null = null;
	#capCommentEl: HTMLElement | null = null;
	#capText: string | null = null;
	/** Whether the cached caption comment was built plain (being typed) rather than as markdown. */
	#capPlain = false;
	#msg: HTMLElement;
	#tools: HTMLElement | null = null;
	#toolBtns = new Map<string, HTMLButtonElement>();
	/** The box in the open palette, typed in: the next label, or the next move's number. */
	#box: HTMLInputElement | null = null;
	#drag: [number, number] | null = null;
	/** The current move's stone being dragged to another point: where from, where to, and whether it has left its point. */
	#stoneDrag: { from: [number, number]; to: [number, number]; color: number; moved: boolean; touch: boolean; under: number } | null = null;
	/** A click that follows a drag of the stone is part of the drag, not a click of its own. */
	#noClickUntil = 0;
	/** A press with an edit tool that may grow into a drag that paints: where it began, the last point painted, and whether it has become a drag. */
	#paint: { down: [number, number]; last: [number, number]; began: boolean; touch: boolean } | null = null;
	/**
	 * A line or arrow (line) or a rectangle to highlight or dim being dragged out, between
	 * points as shown; `began` once the press has left its point (until then it is a click).
	 */
	#stretch: { line: boolean; from: [number, number]; to: [number, number]; began: boolean; touch: boolean } | null = null;
	/** When the last plain tap with the crop tool ended, and when a double tap last reset the crop. */
	#lastTap = 0;
	#tapReset = 0;
	#hover = '';
	#pressed = false;

	/** Is a press on this board being held? (Writing now would swap the board out from under it.) */
	get pressed(): boolean {
		return this.#pressed;
	}
	/** The ✓ or ✗ shown over the board when a line ends, and the move it was shown for. */
	#stamp: HTMLElement | null = null;
	#stampAt: object | null = null;
	/** Reached with the Tab key (then, and only then, a focus ring is shown). */
	#keyFocus = false;
	#onChange = (): void => this.#render();

	/** `row`: for a board of a block that holds several side by side, which it is and how many there are. */
	constructor(containerEl: HTMLElement, plugin: KifuPlugin, ctx: MarkdownPostProcessorContext, source: string, row: { part: number; count: number } | null = null) {
		super(containerEl);
		this.#plugin = plugin;
		this.#ctx = ctx;
		this.source = source;
		this.part = row?.part ?? 0;
		this.#inRow = (row?.count ?? 1) > 1;

		const root = (this.#root = el(containerEl, 'div', 'kifu'));
		root.tabIndex = 0;
		this.#msg = el(root, 'div', 'kifu-msg');
		this.#msg.hidden = true;
		this.#frame = el(root, 'div', 'kifu-frame');
		this.#board = new BoardSvg(this.#frame);
		this.#cap = el(root, 'div', 'kifu-cap');

		const svgEl = this.#board.el;
		this.#own(root);
		// (taken off the page in the middle of a press: nothing is left listening)
		this.register(this.#release);
		svgEl.addEventListener('click', (ev) => this.#onClick(ev));
		svgEl.addEventListener('dblclick', () => {
			// (a double tap that the browser reports as a double click too was dealt with already)
			if (this.#cropping() && Date.now() - this.#tapReset > 600) this.session?.setCrop(null);
		});
		svgEl.addEventListener('pointerdown', (ev) => this.#onDown(ev));
		svgEl.addEventListener('pointermove', (ev) => this.#onMove(ev));
		svgEl.addEventListener('pointerup', (ev) => this.#onUp(ev));
		svgEl.addEventListener('pointercancel', () => {
			this.#endDrag();
			this.#endStoneDrag();
			if (this.#paint) {
				this.session?.endStroke();
				this.#paint = null;
			}
			if (this.#stretch) {
				this.#stretch = null;
				this.#board.setAreaGhost(null);
			}
		});
		// On a touch screen a finger that starts on the stone that can be dragged drags it, and
		// with a tool that draws (stones, shapes, labels, the eraser, lines, highlights) it draws
		// wherever it starts, rather than scrolling the note (otherwise it scrolls as usual). The
		// browser then makes no click of a tap either: #onUp deals with taps itself.
		svgEl.addEventListener(
			'touchstart',
			(ev) => {
				const t = ev.touches[0];
				if (ev.touches.length === 1 && t && (this.#onCurrentStone(t.clientX, t.clientY) || this.#drawing())) ev.preventDefault();
			},
			{ passive: false },
		);
		svgEl.addEventListener('pointerleave', () => {
			this.#hover = '';
			this.#board.setGhost(-1, -1, 0);
			this.#board.setMarkGhost(-1, -1, null, '', 0);
		});
	}

	/**
	 * What happens in `target` is the board's: its root, and for a board beside others the
	 * element that holds its tools, which is not inside the root (see #toolsPlace).
	 */
	#own(target: HTMLElement): void {
		const root = this.#root;
		// Keep the press to ourselves: no text selection, and in Live Preview the
		// editor ignores a mouse press whose default has been prevented. That goes for
		// the label box too, so a press there is acted on here.
		target.addEventListener('mousedown', (ev) => {
			this.#setKeyFocus(false);
			ev.preventDefault();
			const field = this.#box;
			if (field && ev.target === field) {
				field.focus({ preventScroll: true });
				field.select();
			} else if (root.ownerDocument.activeElement !== root) {
				root.focus({ preventScroll: true });
			}
		});
		// A click that reaches Obsidian with its default prevented is one Obsidian leaves
		// alone (inside a callout, an unclaimed click would open the callout for editing).
		target.addEventListener('click', (ev) => ev.preventDefault());
		// What is typed or pasted while the board or its label box has the keyboard is
		// meant for the board. In Live Preview the board sits inside the editor's own
		// element, so none of it may travel on to the editor.
		for (const type of CONTAINED) target.addEventListener(type, (ev) => ev.stopPropagation());
		// The lock and its buttons are made the moment they could be seen or reached: the
		// pointer comes over the board, it gets the keyboard, or it is pressed. (While
		// editing, and on a touch screen where nothing hovers, #render makes them.)
		target.addEventListener('pointerenter', () => this.#ensureCtl());
		target.addEventListener('pointerdown', () => {
			this.#ensureCtl();
			this.#activate();
			this.#toolsForward();
			if (this.session && this.readOnlyPane()) this.#plugin.lockIfOnlyRead(this.session);
			if (!this.#pressed) {
				this.#pressed = true;
				const doc = root.ownerDocument;
				doc.addEventListener('pointerup', this.#release, true);
				doc.addEventListener('pointercancel', this.#release, true);
			}
			// (a press is work going on: the write waits for a pause after it)
			if (this.session) this.#plugin.stillBusy(this.session);
		});
		target.addEventListener('contextmenu', () => {
			if (this.session) this.#plugin.menuOn(this.session);
		});
		target.addEventListener('focusin', () => {
			this.#ensureCtl();
			this.#activate();
			if (!this.#handingBack) this.#toolsForward();
		});
		target.addEventListener('focusout', () => this.#setKeyFocus(false));
		target.addEventListener('keyup', (ev) => {
			if (ev.key === 'Tab' && ev.target === root) this.#setKeyFocus(true);
		});
		target.addEventListener('keydown', (ev) => this.#onKey(ev));
	}

	/**
	 * Let go anywhere, even off the board. Listened for on the document only while a
	 * press lasts: a note full of boards must not leave hundreds of listeners there.
	 */
	#release = (): void => {
		this.#pressed = false;
		const doc = this.#root.ownerDocument;
		doc.removeEventListener('pointerup', this.#release, true);
		doc.removeEventListener('pointercancel', this.#release, true);
	};

	/* ------------------------------------------------------------ SessionView */

	connected(): boolean {
		return this.#root.isConnected;
	}

	/**
	 * Is this board in the reading view while its block is unlocked in an editor pane? Then
	 * it shows the block as it is being edited, and nothing more: no tools, no buttons, and
	 * it takes no clicks or keys.
	 */
	#away(s: Session): boolean {
		return s.edit && this.readOnlyPane();
	}

	readOnlyPane(): boolean {
		const r = this.#root;
		// the reading view, and the previews that are not part of an editor (a hover preview)
		return !!r.closest('.markdown-reading-view') || (!!r.closest('.markdown-preview-view') && !r.closest('.markdown-source-view'));
	}

	sectionInfo(): { text: string; lineStart: number; lineEnd: number } | null {
		try {
			const info = this.#ctx.getSectionInfo(this.containerEl);
			if (!info || typeof info.text !== 'string') return null;
			return { text: info.text, lineStart: info.lineStart, lineEnd: info.lineEnd };
		} catch {
			return null;
		}
	}

	/** The pane this board sits in (or, outside any pane, its document). */
	pane(): unknown {
		return this.#root.closest('.workspace-leaf') ?? this.#root.ownerDocument;
	}

	/** The pane this board was last seen in, if it was ever seen on the page (asked once it has left it). */
	lastPane(): unknown {
		if (this.#root.isConnected) this.#lastPane = this.pane();
		return this.#lastPane;
	}
	#lastPane: unknown = null;

	focusState(): { pane: unknown; label: boolean; typed?: string } | null {
		const root = this.#root;
		const active = root.ownerDocument.activeElement;
		if (!root.isConnected || !active || !(root.contains(active) || this.#tools?.contains(active))) return null;
		// (in a palette's box: with what is typed in it, for the box of the board drawn in its place)
		const box = active === this.#box ? this.#box : null;
		return { pane: this.pane(), label: !!box, typed: box?.value };
	}

	/** Take the keyboard back: locking put the move tree away with it, or Obsidian gave it to the note's text (see the plugin's #panelDone). */
	takeKeyboard(): void {
		if (this.#root.isConnected && !this.readOnlyPane()) this.#root.focus({ preventScroll: true });
	}

	/* -------------------------------------------------------------- lifecycle */

	attach(s: Session): void {
		if (this.session === s) return;
		// (tools made for another session act on that one: these are made again for this one)
		if (this.#tools) {
			this.#closePalette();
			this.#palette = null;
			this.#dropTools();
		}
		this.#detach();
		this.session = s;
		s.rowPart = this.#inRow ? this.part : null;
		s.views.add(this);
		s.on(this.#onChange);
		this.#render();
		this.#whenShown(s);
		const want = s.refocus;
		if (want && Date.now() < want.until) {
			// We rewrote the block while its board had the keyboard, and this is the
			// replacement: take the keyboard back once we are on the page. That is the moment
			// the drawing going on now is over, not a frame later: the old board has left the
			// page in this same moment, and a key pressed before the next frame (which comes
			// late when the computer is busy) would go to the body and be lost.
			const root = this.#root;
			let tries = 20;
			const take = (): void => {
				if (this.session !== s || s.refocus !== want) return;
				// (looked up now, not earlier: the board may be shown in another window by now)
				const doc = root.ownerDocument;
				if (!root.isConnected) {
					if (tries-- > 0) (doc.defaultView ?? window).requestAnimationFrame(take);
					return;
				}
				if (this.pane() !== want.pane) return;
				s.refocus = null;
				// unless the keyboard has gone somewhere else meanwhile
				if (doc.activeElement !== doc.body && doc.activeElement !== null) return;
				// (the box typed in is in its tool's palette: up again, with the keyboard in it)
				const boxed = s.tool === 'label' || s.tool === 'play' ? s.tool : null;
				if (want.label && s.edit && boxed && this.#paletteFor !== boxed) this.#openPalette(s, boxed, false, false);
				const input = want.label ? this.#box : null;
				// (the keyboard given back is not the board taken up: under a row, the tools shown stay the ones that were)
				this.#handingBack = true;
				if (input) {
					// (a number half typed counts nothing yet, and is nowhere but in its box)
					if (want.typed !== undefined) input.value = want.typed;
					input.focus({ preventScroll: true });
					input.setSelectionRange(input.value.length, input.value.length);
				} else {
					root.focus({ preventScroll: true });
				}
				this.#handingBack = false;
			};
			// (the editor puts the new drawing on the page after this, in the same step)
			queueMicrotask(take);
		}
	}

	/**
	 * Once on the page (which pane a board is in can only be told then): no lock in the
	 * reading view, and a board left unlocked elsewhere (the note was switched from
	 * editing to reading) is locked, unless it is still being edited in another pane.
	 * (A little later, not at once: a board being edited is redrawn when its block is
	 * written, and for a moment the old drawing is gone and the new one not there yet.)
	 */
	#whenShown(s: Session): void {
		const root = this.#root;
		let tries = 60;
		const look = (): void => {
			if (this.session !== s) return;
			const win = root.ownerDocument.defaultView ?? window;
			if (!root.isConnected) {
				if (tries-- > 0) win.requestAnimationFrame(look);
				return;
			}
			// (on a touch screen the buttons are always faintly shown: now that the pane is
			// known, those that are due can be made)
			if (noHover(win)) this.#ctlIfDue(s);
			if (!this.readOnlyPane()) return;
			// All the reading view changes about a locked board is that it has no lock: that
			// alone is cheaper than drawing the board again. (One being edited in another
			// pane is drawn again, without its tools.)
			if (s.edit) this.#render();
			else if (this.#ctl) this.#ctl.lock.hidden = true;
			win.setTimeout(() => {
				if (this.session === s) this.#plugin.lockIfOnlyRead(s);
			}, 500);
		};
		look();
	}

	#detach(): void {
		const s = this.session;
		if (!s) return;
		s.off(this.#onChange);
		s.lastPane = this.lastPane();
		s.views.delete(this);
		if (s.lastView === this) s.lastView = null;
		this.session = null;
	}

	onunload(): void {
		const s = this.session;
		// A board beside others is drawn again whenever one of them is written. Should it have
		// the keyboard then (an editor may unload it while its drawing is still on the page, as
		// here, or only after: see #keepKeyboard in main.ts), its session notes that, and the
		// board that goes on with the session takes the keyboard back (see attach), as the
		// board that was written does (see refocus in store.ts).
		if (s && this.#inRow && !s.refocus) {
			const f = this.focusState();
			if (f) s.refocus = { pane: f.pane, label: f.label, typed: f.typed, until: Date.now() + HANDBACK };
		}
		this.#closePalette();
		this.#detach();
		if (s) this.#plugin.sessionReleased(s);
	}

	/** The plugin is being switched off: stay on the page as a picture, but do nothing any more. */
	freeze(): void {
		this.#detach();
		this.#dropTools();
		this.#ctl?.el.remove();
		this.#ctl = null;
		this.#board.setGhost(-1, -1, 0);
		this.#board.setMarkGhost(-1, -1, null, '', 0);
		this.#root.classList.remove('is-editing', 'is-crop');
	}

	#setKeyFocus(on: boolean): void {
		this.#keyFocus = on;
		this.#root.classList.toggle('is-keyfocus', on);
	}

	/** Tell the plugin this is the board being used. */
	#activate(): void {
		if (this.session) this.#plugin.useSession(this);
	}

	/** The lock and its buttons, built now if they are not yet, and shown as the board stands. */
	#ensureCtl(): void {
		if (this.#ctl) return;
		const c = this.#buildCtl();
		const s = this.session;
		if (!s || !s.ready || s.error) return;
		const readOnly = this.readOnlyPane();
		const away = s.edit && readOnly;
		this.#updateCtl(c, s, readOnly, away, s.edit && !away);
	}

	#buildCtl(): Ctl {
		const ctl = el(this.#frame, 'div', 'kifu-ctl');
		const lock = iconButton(ctl, 'lock', t('Unlock to edit (Enter)'), () => this.#toggleLock());
		// On a locked board: step through its moves, or on a problem only through what was
		// played (see Session.canGoBack). Unlocked, the toolbar has its own buttons.
		const back = iconButton(ctl, 'prev', '', () => this.session?.goBack());
		const forward = iconButton(ctl, 'next', '', () => this.session?.goForth());
		const solution = iconButton(ctl, 'eye', t('Show the solution'), () => this.session?.showSolution());
		// a locked board that is not a problem: play its record through, a move at a time
		const play = iconButton(ctl, 'play', t('Play through the game'), () => {
			const s = this.session;
			if (s) s.playThrough(!s.playing);
		});
		play.hidden = true;
		const reset = iconButton(ctl, 'reset', t('Back to the starting position'), () => this.session?.reset());
		const problem = iconButton(ctl, 'problem', t('Problem: judge the moves played on this board'), () => {
			const s = this.session;
			if (s) s.setProblem(!s.problem);
		});
		problem.hidden = true;
		const random = iconButton(ctl, 'shuffle', t('Shuffle: each time the note is opened, show this board turned or mirrored, and perhaps with the colors swapped'), () => {
			const s = this.session;
			if (s) s.setRandomize(!s.randomized);
		});
		random.hidden = true;
		// (and the look of this board apart from the settings: coordinates, size, colors…)
		const options = iconButton(ctl, 'options', t("This board's own look: coordinates, size, colors…"), () => this.#lookMenu(options));
		options.hidden = true;
		// (and a board beside this one: an empty one, at once; the right-click menu has the copy)
		const beside = iconButton(ctl, 'beside', t('Add a board beside'), () => {
			if (this.session) this.#plugin.addBeside(this.session);
		});
		beside.hidden = true;
		return (this.#ctl = { el: ctl, lock, back, forward, solution, play, reset, problem, random, options, beside });
	}

	/** The menu of this board's own look, under its button. */
	#lookMenu(b: HTMLElement): void {
		const s = this.session;
		if (!s) return;
		const menu = new Menu();
		addLookItems(menu, s, this.#plugin.settings, 'look');
		const r = b.getBoundingClientRect();
		menu.showAtPosition({ x: r.left, y: r.bottom }, b.ownerDocument);
	}

	/** On a touch screen, where the buttons are always faintly shown: make them as soon as one is due. */
	#ctlIfDue(s: Session): void {
		if (this.#ctl || !s.ready || s.error) return;
		const readOnly = this.readOnlyPane();
		const away = s.edit && readOnly;
		const editing = s.edit && !away;
		if (this.#buttonDue(s, readOnly, away, editing)) this.#updateCtl(this.#buildCtl(), s, readOnly, away, editing);
	}

	/** Would any of the buttons be shown, as the board stands? (Asked before they are built.) */
	#buttonDue(s: Session, readOnly: boolean, away: boolean, editing: boolean): boolean {
		if (!readOnly) return true; // the lock
		if (!s.edit && (s.moved || s.canGoBack || s.canGoForth || s.solution() !== null)) return true;
		if (!away && s.playable) return true;
		return editing && !s.fileView;
	}

	/** Show the buttons as the board stands: which are there, which are lit, what they say. */
	#updateCtl(c: Ctl, s: Session, readOnly: boolean, away: boolean, editing: boolean): void {
		setIcon(c.lock.firstChild as SVGSVGElement, s.edit ? 'unlock' : 'lock');
		c.lock.setAttribute('aria-label', s.edit ? t('Lock, stop editing (Esc)') : t('Unlock to edit (Enter)'));
		c.lock.classList.toggle('is-active', s.edit);
		// (in the reading view a board is only played, never edited)
		c.lock.hidden = readOnly;
		c.reset.hidden = s.edit || !s.moved;
		// (there while there is a step to make, one way or the other: on a problem, once something has been played)
		c.back.hidden = c.forward.hidden = s.edit || !(s.canGoBack || s.canGoForth);
		c.back.disabled = !s.canGoBack;
		c.forward.disabled = !s.canGoForth;
		c.back.setAttribute('aria-label', s.problem ? t('Take back your last move') : t('Previous move (←)'));
		c.forward.setAttribute('aria-label', s.problem ? t('Play it again') : t('Next move (→)'));
		// a locked problem that has an answer saved can show it
		const answer = s.edit ? null : s.solution();
		c.solution.hidden = !answer;
		c.solution.disabled = !!answer && s.cur === answer;
		c.play.hidden = away || !s.playable;
		setIcon(c.play.firstChild as SVGSVGElement, s.playing ? 'pause' : 'play');
		c.play.setAttribute('aria-label', s.playing ? t('Pause') : t('Play through the game'));
		c.play.classList.toggle('is-active', s.playing);
		// (while editing, under the lock: is this board a problem?)
		c.problem.hidden = !editing || s.fileView;
		c.problem.classList.toggle('is-active', s.problem);
		c.problem.setAttribute('aria-pressed', String(s.problem));
		c.random.hidden = !editing || s.fileView;
		c.options.hidden = !editing || s.fileView;
		// (an SGF file in a tab of its own is in no note: there is no block to put another board in)
		c.beside.hidden = !editing || s.fileView;
		c.random.classList.toggle('is-active', s.randomized);
		c.random.setAttribute('aria-pressed', String(s.randomized));
	}

	/* ----------------------------------------------------------------- render */

	/** Show a message in place of the board ('' shows nothing at all, null shows the board). */
	#message(text: string | null): void {
		this.#msg.textContent = text ?? '';
		this.#msg.hidden = !text;
		this.#frame.hidden = text !== null;
		if (text !== null) {
			this.#cap.hidden = true;
			this.#dropTools();
		}
	}

	#render(): void {
		const s = this.session;
		if (!s) return;
		if (this.#drag && !this.#cropping()) this.#endDrag();
		const root = this.#root;
		if (s.error || !s.ready) {
			root.className = 'kifu';
			// (while a file is being read there is nothing to say yet: stay blank)
			this.#message(s.error ? `Kifu: ${s.error}` : '');
			// (beside other boards, a message takes the room a message takes)
			if (this.#inRow) this.#rowSize(null);
			return;
		}
		this.#message(null);
		const set = this.#plugin.settings;
		const usual = Math.max(6, Math.round(BASE_CELL * (parseScale(s.opts.scale) ?? set.scale)));
		const coords = parseBool(s.opts.coords) ?? set.coords;
		const style = /^(paper|theme)$/.test(s.opts.style ?? '') ? s.opts.style : set.style;
		const align = /^(left|center|right)$/.test(s.opts.align ?? '') ? s.opts.align : set.align;
		const asked = (s.opts.highlight ?? '').toLowerCase().replace(/^gray$/, 'grey').replace(/\s+/g, '-');
		const highlight = HIGHLIGHTS.find((h) => h === asked) ?? set.highlight;
		const arrows = ARROW_STYLES.find((a) => a === (s.opts.arrows ?? '').trim().toLowerCase()) ?? set.arrows;
		const readOnly = this.readOnlyPane();
		const away = s.edit && readOnly;
		const editing = s.edit && !away;
		// on a touch screen the lock and its buttons are always faintly shown (see noHover and the CSS)
		const touch = noHover(root.ownerDocument.defaultView ?? window);
		root.className =
			`kifu kifu-${style} kifu-${align}` +
			(editing ? ' is-editing' : '') +
			(editing && s.tool === 'crop' ? ' is-crop' : '') +
			(editing && (PAINT_TOOLS.has(s.tool) || stretches(s.tool)) ? ' is-drawing' : '') +
			(touch ? ' kifu-touch' : '') +
			(this.#keyFocus ? ' is-keyfocus' : '') +
			(this.#pointed ? ' is-pointed' : '');

		// (a randomized board is drawn turned and recoloured; the session itself knows nothing of it)
		const o = s.orientation;
		const m = o ? orientModel(s.model(), o) : s.model();
		// "scale: fit" (a card in a base): as large as the space allows, with lines, outlines
		// and coordinates as on a board of the usual size (coordinates no larger than fit
		// between the lines, though, and none too small to read: see fitCell)
		const cols = m.view.x1 - m.view.x0 + 1;
		// (beside other boards: what its cell in the row is told, see #rowSize)
		const pad = LOCK_ROOM + (style === 'paper' ? PAPER_PAD : 0);
		if (/^fit$/i.test(s.opts.scale ?? '')) {
			const lineCell = Math.max(6, Math.round(BASE_CELL * set.scale));
			if (this.#inRow) this.#rowSize({ most: 0, least: Math.ceil(roomFor(Math.min(lineCell, ROW_LEAST), cols, lineCell, coords)), pad });
			const { cell, coordCell } = this.#fitCell(m, coords, lineCell);
			this.#look = { cell, coords: coordCell > 0, lineCell, coordCell, highlight, arrows };
		} else if (this.#inRow) {
			// Beside other boards: at its usual size where the row has room for that, and drawn
			// smaller to fit where it has not, with lines and coordinates as at its usual size
			// (as "scale: fit" draws a board), down to where it would no longer be read.
			this.#rowSize({
				most: Math.ceil(roomFor(usual, cols, usual, coords)),
				least: Math.ceil(roomFor(Math.min(usual, ROW_LEAST), cols, usual, coords)),
				pad,
			});
			const { cell, coordCell } = this.#rowCell(cols, coords, usual, style === 'paper');
			this.#look = cell >= usual ? { cell: usual, coords, highlight, arrows } : { cell, coords: coordCell > 0, lineCell: usual, coordCell, highlight, arrows };
		} else {
			this.#look = { cell: usual, coords, highlight, arrows };
		}
		if (this.#inRow && this.part === 0) this.#alignRow(align);
		this.#board.draw(m, this.#look);
		this.#hover = '';

		// (the language was changed in the settings: the buttons are made again, in it; at
		// once if they were made, for the pointer may be resting on the board)
		if (this.#lang !== language()) {
			this.#lang = language();
			if (this.#ctl) {
				this.#ctl.el.remove();
				this.#ctl = null;
				this.#buildCtl();
			}
			if (this.#tools) {
				this.#closePalette();
				this.#palette = null;
				this.#dropTools();
			}
		}

		// The lock and its buttons: while editing they are in plain sight, and on a touch
		// screen (nothing hovers; they are always faintly shown) as soon as one is due, once
		// the board is on the page and which pane it is in can be told. Otherwise they wait
		// for the pointer or the keyboard to come to the board.
		if (!this.#ctl && (editing || (root.isConnected && touch && this.#buttonDue(s, readOnly, away, editing)))) this.#buildCtl();
		if (this.#ctl) this.#updateCtl(this.#ctl, s, readOnly, away, editing);

		// (an answer that was shown rather than found gets no stamp: the caption says enough)
		this.#renderStamp(!s.edit && s.cur !== s.solutionShown ? m.status : null, s.cur);
		this.#renderCaption(m);
		if (editing) this.#renderTools(s, m);
		else if (this.#tools) {
			this.#closePalette();
			this.#palette = null;
			this.#dropTools();
		}
	}

	/**
	 * A line that has just ended says so over the board as well as in the caption.
	 * It is shown once per ending (redrawing the same position does not show it again)
	 * and fades by itself, so the final position can be read.
	 */
	#renderStamp(status: Model['status'], at: object): void {
		if (!status) {
			this.#stamp?.remove();
			this.#stamp = this.#stampAt = null;
			return;
		}
		if (this.#stamp && this.#stampAt === at && this.#stamp.classList.contains(`is-${status}`)) return;
		this.#stamp?.remove();
		this.#stamp = el(this.#frame, 'div', `kifu-stamp is-${status}`);
		this.#stamp.setAttribute('aria-hidden', 'true');
		icon(this.#stamp, status === 'correct' ? 'check' : 'cross');
		this.#stampAt = at;
	}

	/** The language the buttons were made in. */
	#lang = language();

	#fitObserver: ResizeObserver | null = null;
	#fitWidth = 0;

	/** The cell that makes the board fill the width it has (and redraw when that changes), and its coordinates' (see fitCell). */
	#fitCell(m: Model, coords: boolean, lineCell: number): { cell: number; coordCell: number } {
		if (!this.#fitObserver) {
			this.#fitObserver = new ResizeObserver(() => {
				const width = this.#root.clientWidth;
				if (width && width !== this.#fitWidth) this.#render();
			});
			this.#fitObserver.observe(this.#root);
			this.register(() => this.#fitObserver?.disconnect());
		}
		const root = getComputedStyle(this.#root);
		const frame = getComputedStyle(this.#frame);
		this.#fitWidth = this.#root.clientWidth;
		const room =
			this.#fitWidth -
			parseFloat(root.paddingLeft) - parseFloat(root.paddingRight) -
			parseFloat(frame.paddingLeft) - parseFloat(frame.paddingRight);
		// (not laid out yet: the usual size, until the observer says how wide it is)
		if (!(room > 0)) return { cell: lineCell, coordCell: coords ? lineCell : 0 };
		return fitCell(room, m.view.x1 - m.view.x0 + 1, lineCell, coords);
	}

	/** The sizes last given to the cell of a board beside others (see #rowSize). */
	#rowKey = '';

	/**
	 * Tell the cell of a board beside others (see .kifu-cell in styles.css) how wide the board
	 * is at its usual size (`most`; 0: as wide as there is room for) and the least it can be
	 * read at (`least`), both with `pad`, the room around the board itself (its lock's, its
	 * sheet's margin). Null: it shows a message, not a board. (Only when they change: each is a
	 * change of style.)
	 */
	#rowSize(sizes: { most: number; least: number; pad: number } | null): void {
		const key = sizes ? `${sizes.most} ${sizes.least} ${sizes.pad}` : '';
		if (key === this.#rowKey) return;
		this.#rowKey = key;
		const cell = this.containerEl.style;
		if (!sizes) {
			for (const v of ['--kifu-most', '--kifu-least', '--kifu-grow']) cell.removeProperty(v);
			return;
		}
		cell.setProperty('--kifu-least', `${sizes.least + sizes.pad}px`);
		// The room to spare goes to the boards in proportion to the boards themselves: boards of
		// one size of line spacing keep it the same as each other, whatever their sizes in lines.
		cell.setProperty('--kifu-grow', String(sizes.most || sizes.least));
		if (sizes.most) cell.setProperty('--kifu-most', `${sizes.most + sizes.pad}px`);
		else cell.removeProperty('--kifu-most');
	}

	#rowObserver: ResizeObserver | null = null;
	/** The width a board beside others has in its row (inside its root's padding), once laid out; 0 before. */
	#rowWidth = 0;

	/** The cell of a board beside others: its usual one where it has the room for that, else the one that fills the room it has (see fitCell). */
	#rowCell(cols: number, coords: boolean, usual: number, paper: boolean): { cell: number; coordCell: number } {
		if (!this.#rowObserver) {
			// (the width comes with the observer's word: no drawing has to wait for the page to be laid out)
			this.#rowObserver = new ResizeObserver((entries) => {
				const width = entries[entries.length - 1]?.contentRect.width ?? 0;
				if (this.#root.isConnected) this.#lastPane = this.pane();
				if (width > 0 && Math.abs(width - this.#rowWidth) >= 0.5) {
					this.#rowWidth = width;
					this.#render();
				}
			});
			this.#rowObserver.observe(this.#root);
			this.register(() => this.#rowObserver?.disconnect());
		}
		const room = this.#rowWidth - (paper ? PAPER_PAD : 0);
		// (not laid out yet: the usual size, until the observer says how wide it is)
		if (!(room > 0) || room >= roomFor(usual, cols, usual, coords)) return { cell: usual, coordCell: coords ? usual : 0 };
		return fitCell(room, cols, usual, coords);
	}

	/** The first board of a row says where the row stands: where it would stand alone (see .kifu-row in styles.css). */
	#alignRow(align: string): void {
		const row = this.containerEl.parentElement;
		row?.classList.toggle('kifu-row-left', align === 'left');
		row?.classList.toggle('kifu-row-right', align === 'right');
	}

	#renderCaption(m: Model): void {
		const cap = this.#cap;
		clear(cap);
		const doc = cap.ownerDocument;
		const stone = (parent: HTMLElement, color: number, text = ''): void => {
			el(parent, 'span', `kifu-st ${color === 1 ? 'kifu-st-b' : 'kifu-st-w'}`, text);
		};
		if (m.status) {
			const v = el(cap, 'span', `kifu-verdict is-${m.status}`);
			icon(v, m.status === 'correct' ? 'check' : 'cross');
			// (many files already say it in the comment)
			if (!/^\s*(correct|right|wrong|incorrect|fail)/i.test(m.text)) {
				v.appendChild(doc.createTextNode(m.status === 'correct' ? t('Correct') : t('Incorrect')));
			}
			if (!this.session?.edit) iconButton(cap, 'reset', t('Try again'), () => this.session?.reset());
		} else if (m.hint) {
			const h = el(cap, 'span', 'kifu-hint');
			stone(h, m.toPlay);
			h.appendChild(doc.createTextNode(m.hint));
		}
		for (const n of m.notes) {
			const s = el(cap, 'span', 'kifu-note');
			stone(s, n.color, n.label);
			// (on a stone that has no number, what the move did says more than a coordinate)
			if (n.how !== 'at') {
				s.appendChild(doc.createTextNode(n.how === 'takes-ko' ? t('takes ko') : n.how === 'captures' ? t('captures') : t('connects')));
				continue;
			}
			s.appendChild(doc.createTextNode(t('at') + ' '));
			if (n.atColor) stone(s, n.atColor, n.at);
			else s.appendChild(doc.createTextNode(n.at));
		}
		// the comment: on its own line below the verdict, its markdown rendered, unlocked or not.
		// While it is being typed in the panel it is plain text, until the edit is written after a
		// pause: the comment is set on every keystroke, and rendering markdown each time cleared
		// and refilled the caption, jittering the board's height (see Session.typingCaption).
		// The rendered node is kept and re-used while the text and the way it is shown are
		// unchanged (a board is redrawn often).
		const plain = this.session?.typingCaption() ?? false;
		if (m.text && m.text === this.#capText && this.#capPlain === plain && this.#capCommentEl) {
			cap.appendChild(this.#capCommentEl);
		} else {
			if (this.#capComment) {
				this.removeChild(this.#capComment);
				this.#capComment = null;
			}
			this.#capCommentEl = null;
			this.#capText = m.text || null;
			this.#capPlain = plain;
			if (m.text) {
				const span = el(cap, 'span', 'kifu-comment');
				this.#capCommentEl = span;
				if (plain) span.textContent = m.text;
				else this.#capComment = renderComment(this.#plugin.app, this, span, m.text, this.session?.notePath ?? '');
			}
		}
		cap.hidden = !cap.firstChild;
	}

	/** Is the keyboard being given back to this board after its block was written (see attach)? */
	#handingBack = false;

	/** Is the mouse over this board's tools under a row where several boards are unlocked? (The board is marked: see .is-pointed in styles.css.) */
	#pointed = false;

	#setPointed(on: boolean): void {
		this.#pointed = on;
		this.#root.classList.toggle('is-pointed', on);
	}

	/** For a board beside others: what holds its tools, under the whole row (see #toolsPlace). */
	#toolsHost: HTMLElement | null = null;

	/**
	 * Where the tools go: under the board, in its root. A board beside others has no room for
	 * them there (they would be boxed up in the width of its cell), so they stand under the whole
	 * row, as they stand under a board alone (see .kifu-row-tools in styles.css). Each unlocked
	 * board of the row has its own there, and one board's are shown at a time (see oneStrip).
	 * What happens in them is the board's all the same (see #own).
	 */
	#toolsPlace(s: Session): HTMLElement {
		const row = this.#inRow ? this.containerEl.parentElement : null;
		if (!row) return this.#root;
		const host = (this.#toolsHost = el(row, 'div', 'kifu-row-tools'));
		// (a board nobody has used yet, one a command put in unlocked: the latest)
		if (!toolsTurn.has(s)) toolsTurn.set(s, ++turn);
		host.dataset.turn = String(toolsTurn.get(s));
		putAway.set(host, () => this.#closePalette());
		this.#own(host);
		// Where several boards of the row are unlocked, the mouse over the tools shows which
		// board they are for (see .is-pointed in styles.css)
		host.addEventListener('pointerenter', () => this.#setPointed(row.querySelectorAll(':scope > .kifu-row-tools').length > 1));
		host.addEventListener('pointerleave', () => this.#setPointed(false));
		oneStrip(row);
		return host;
	}

	/**
	 * This board of a row is the one in use: its tools are the ones shown under the row, now
	 * if it is unlocked, or once it is.
	 */
	#toolsForward(): void {
		const s = this.session;
		if (!s) return;
		// (a board alone as well: once a board is put beside it, its turn was before the new board's)
		toolsTurn.set(s, ++turn);
		const host = this.#toolsHost;
		if (!host) return;
		host.dataset.turn = String(turn);
		oneStrip(host.parentElement);
	}

	/** Take the tools away, and what held them under a row (where another board's then show). */
	#dropTools(): void {
		this.#tools?.remove();
		this.#tools = null;
		const row = this.#toolsHost?.parentElement ?? null;
		this.#toolsHost?.remove();
		this.#toolsHost = null;
		this.#setPointed(false);
		oneStrip(row);
	}

	#buildTools(s: Session): void {
		const bar = (this.#tools = el(this.#toolsPlace(s), 'div', 'kifu-tools'));
		this.#toolBtns.clear();
		this.#keyed = [];
		let group = el(bar, 'div', 'kifu-group');
		for (const [tool, ic, title, keys] of TOOLS) {
			if (tool === 'shape' || tool === 'crop') group = el(bar, 'div', 'kifu-group');
			const b = iconButton(group, ic, t(title), () => this.#pick(s, tool));
			this.#toolBtns.set(tool, b);
			this.#keyed.push([b, t(title), keys]);
			if (CHOICES[tool]) {
				// (a corner notch says it has a palette)
				b.classList.add('has-palette');
				// The mouse over the button of the tool in hand shows its palette, and leaving
				// both puts it away again. (A click opens it to stay, as on a touch screen.)
				b.addEventListener('pointerenter', (ev) => {
					if (ev.pointerType !== 'mouse') return;
					this.#keepPalette();
					if (this.#paletteFor !== tool && choiceOf(s, tool)?.inHand) this.#openPalette(s, tool, true);
				});
				b.addEventListener('pointerleave', (ev) => {
					if (ev.pointerType === 'mouse') this.#leavePalette();
				});
			}
			// (beside the play tool: passing is playing too)
			if (tool === 'play') {
				const pass = iconButton(group, 'pass', t('Pass, for the side to play'), () => s.pass());
				this.#toolBtns.set('pass', pass);
				this.#keyed.push([pass, t('Pass, for the side to play'), ['pass']]);
			}
		}
		// (the keys of the last four can be changed in the settings; the others' cannot)
		const more: [string, string, string, () => void][] = [
			['figure', 'figure', t('When locked, show the moves as a numbered figure'), () => s.setFigure(!s.figure)],
			['start', 'flag', t('Open the board at this position when the note is shown'), () => s.toggleStart()],
			['undo', 'undo', t('Undo, Ctrl/Cmd+Z (redo: Ctrl/Cmd+Shift+Z)'), () => s.undo()],
			['prev', 'prev', t('Previous move (←)'), () => s.prev()],
			['next', 'next', t('Next move (→)'), () => s.next()],
			['correct', 'check', t('Mark this line as correct'), () => s.mark('correct')],
			['incorrect', 'cross', t('Mark this line as incorrect'), () => s.mark('incorrect')],
			['promote', 'up', t('Move this variation up'), () => s.promote()],
			['delete', 'trash', t('Delete this move and what follows (Delete or Backspace)'), () => s.deleteNode()],
		];
		for (const [id, ic, title, fn] of more) {
			if (id === 'undo' || id === 'prev' || id === 'correct' || id === 'promote') group = el(bar, 'div', 'kifu-group');
			// (the figure and start switches sit with the crop tool: they all decide what the locked board shows)
			const b = iconButton(group, ic, title, fn);
			this.#toolBtns.set(id, b);
			if (id === 'figure' || id === 'start' || id === 'correct' || id === 'incorrect') this.#keyed.push([b, title, [id]]);
		}
		this.#keysShown = '';
		this.#showKeys();
	}

	/** The buttons whose titles end with their keys: the button, its title, the actions whose keys it shows. */
	#keyed: [HTMLElement, string, string[]][] = [];
	/** The keys the titles show now (the settings' own keys, as text). */
	#keysShown = '';

	/** Each button's title, with its keys as the settings have them now (again only when they have changed). */
	#showKeys(): void {
		const custom = this.#plugin.settings.keys;
		const sig = JSON.stringify(custom);
		if (sig === this.#keysShown) return;
		this.#keysShown = sig;
		const { keyOf } = keyBindings(custom);
		for (const [b, title, ids] of this.#keyed) {
			// (an action can be without a key: see keyBindings)
			const keys = ids.map((id) => keyOf.get(id) ?? '').filter((k) => k !== '');
			b.setAttribute('aria-label', keys.length ? `${title} (${keys.map(keyLabel).join(', ')})` : title);
		}
	}

	/**
	 * A tool button pressed. One with a palette (see CHOICES) takes up its tool, as last used,
	 * and shows the palette, the choice in force marked; pressed again while the palette is
	 * open, it goes on to the next choice. Any other button takes up its tool.
	 */
	#pick(s: Session, id: string): void {
		const p = choiceOf(s, id);
		if (!p) {
			s.setTool(id as Tool);
			return;
		}
		if (this.#paletteFor === id) {
			// (going on past territory worked out, untouched, takes its count back)
			if (p.current === 'territory') s.takeBackScore();
			p.choose(nextChoice(id, p.current));
			// (shown by the mouse coming over, it stays now that it is being used)
			this.#paletteHover = false;
			return;
		}
		if (!p.inHand) p.takeUp();
		this.#openPalette(s, id);
	}

	/**
	 * The palette, over the button it belongs to (`#paletteFor`, while it is open); what takes
	 * away its listener for presses elsewhere; whether the mouse showed it by coming over
	 * (then it goes when the mouse leaves, a moment later: `#paletteTimer`).
	 */
	#palette: HTMLElement | null = null;
	#paletteFor: string | null = null;
	#paletteOff: (() => void) | null = null;
	#paletteHover = false;
	#paletteTimer = 0;

	/** Show the palette of button `id`: `hover`, shown by the mouse coming over; `rise`, with a moment's rise. */
	#openPalette(s: Session, id: string, hover = false, rise = true): void {
		this.#closePalette();
		const bar = this.#tools;
		const anchor = this.#toolBtns.get(id);
		if (!bar || !anchor) return;
		let pal = this.#palette;
		if (!pal) {
			pal = this.#palette = el(bar, 'div', 'kifu-palette');
			pal.addEventListener('pointerenter', (ev) => {
				if (ev.pointerType === 'mouse') this.#keepPalette();
			});
			pal.addEventListener('pointerleave', (ev) => {
				if (ev.pointerType === 'mouse') this.#leavePalette();
			});
		}
		this.#paletteHover = hover;
		clear(pal);
		for (const c of CHOICES[id]) {
			const choose = (): void => {
				choiceOf(s, id)?.choose(c.key);
				this.#closePalette();
			};
			const b = c.icon ? iconButton(pal, c.icon, t(c.title), choose) : textButton(pal, c.text ?? c.key, t(c.title), choose);
			b.dataset.choice = c.key;
		}
		// The labels' palette also holds the next label, to be typed over: each click on the
		// board counts on from it. (A press in it is taken by the board's root, see there.)
		if (id === 'label') {
			const input = (this.#box = el(pal, 'input', 'kifu-label'));
			input.type = 'text';
			input.maxLength = 4;
			input.value = s.nextLabel;
			input.setAttribute('aria-label', t('Next label'));
			input.addEventListener('input', () => {
				s.nextLabel = input.value;
			});
			// (typed in, it stays up, even when it was the mouse coming over that showed it)
			input.addEventListener('focus', () => {
				this.#paletteHover = false;
				this.#keepPalette();
			});
			// Enter or Esc: done, back to the board
			input.addEventListener('keydown', (ev) => {
				if (ev.key !== 'Enter' && ev.key !== 'Escape') return;
				ev.preventDefault();
				this.#closePalette();
			});
		}
		// The palette of the moves holds the number of the next move from here, to be typed
		// over as well: the move takes it, and the moves after it count on (see setNextNo).
		// It counts once the box is left (Enter, a press elsewhere, a move played), not while
		// it is typed: on the way from 51 to 60 the moves are not to be 5 and 6. An empty box
		// changes nothing, nor does Esc.
		if (id === 'play') {
			const input = (this.#box = el(pal, 'input', 'kifu-label kifu-next-no'));
			input.type = 'text';
			input.inputMode = 'numeric';
			input.maxLength = 4;
			input.value = String(s.nextNo);
			input.setAttribute('aria-label', t('Number of the next move'));
			let dropped = false;
			input.addEventListener('focus', () => {
				this.#paletteHover = false;
				this.#keepPalette();
			});
			input.addEventListener('blur', () => {
				const v = input.value.trim();
				const drop = dropped;
				// Once what took the keyboard away is through, and before anything else is
				// acted on. A box that went with its board, drawn again, counts nothing: the
				// typing goes on in the new one.
				queueMicrotask(() => {
					if (!input.isConnected) return;
					if (!drop && /^\d+$/.test(v)) s.setNextNo(parseInt(v));
					input.value = String(s.nextNo);
				});
			});
			input.addEventListener('keydown', (ev) => {
				if (ev.key !== 'Enter' && ev.key !== 'Escape') return;
				ev.preventDefault();
				dropped = ev.key === 'Escape';
				this.#closePalette();
				dropped = false;
			});
		}
		this.#paletteFor = id;
		pal.hidden = false;
		this.#markPalette(s);
		// centred over the button, kept inside the strip
		const x = anchor.offsetLeft + anchor.offsetWidth / 2 - pal.offsetWidth / 2;
		pal.style.setProperty('--kifu-palette-x', `${Math.round(Math.max(0, Math.min(bar.clientWidth - pal.offsetWidth, x)))}px`);
		// it comes up out of the button: a moment's fade and rise (none for a reader who asks for
		// less motion, nor when it is only put back on a board drawn again)
		const doc = this.#root.ownerDocument;
		if (rise && !doc.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches) {
			pal.animate(
				[
					{ opacity: 0, transform: 'translateY(6px) scale(0.92)' },
					{ opacity: 1, transform: 'none' },
				],
				{ duration: 140, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1.2)' },
			);
		}
		// a press anywhere else puts it away (on the button itself, it goes on to the next choice)
		const away = (ev: PointerEvent): void => {
			const t = ev.target as Node;
			if (!pal.contains(t) && !anchor.contains(t)) this.#closePalette();
		};
		doc.addEventListener('pointerdown', away, true);
		this.#paletteOff = () => doc.removeEventListener('pointerdown', away, true);
	}

	#closePalette(): void {
		this.#keepPalette();
		this.#paletteOff?.();
		this.#paletteOff = null;
		this.#paletteFor = null;
		this.#paletteHover = false;
		const pal = this.#palette;
		if (!pal) return;
		// (the keyboard was in it, in the label box: it goes back to the board, not to the page)
		if (pal.contains(pal.ownerDocument.activeElement)) this.#root.focus({ preventScroll: true });
		pal.hidden = true;
		this.#box = null;
	}

	/** The mouse left the button or its palette: one the mouse showed goes, unless it comes back within a moment. */
	#leavePalette(): void {
		if (!this.#paletteHover || !this.#paletteFor) return;
		window.clearTimeout(this.#paletteTimer);
		this.#paletteTimer = window.setTimeout(() => this.#closePalette(), 350);
	}

	/** The mouse is back (or the palette is put away anyway): it stays. */
	#keepPalette(): void {
		window.clearTimeout(this.#paletteTimer);
		this.#paletteTimer = 0;
	}

	/** The choice in force, marked in the palette. */
	#markPalette(s: Session): void {
		const p = this.#paletteFor ? choiceOf(s, this.#paletteFor) : null;
		if (!p) return;
		for (const b of this.#palette?.querySelectorAll<HTMLButtonElement>('.kifu-btn') ?? []) b.classList.toggle('is-active', b.dataset.choice === p.current);
	}

	#renderTools(s: Session, m: Model): void {
		if (!this.#tools) this.#buildTools(s);
		// (keys changed in the settings while the strip is up)
		this.#showKeys();
		const btn = (id: string) => this.#toolBtns.get(id) as HTMLButtonElement;
		for (const [tool] of TOOLS) {
			const on = tool === 'shape' ? isShape(s.tool) : tool === 'line' ? isLine(s.tool) : tool === 'area' ? isArea(s.tool) : s.tool === tool;
			btn(tool).classList.toggle('is-active', on);
		}
		// (each of the three shows the kind it stands for)
		setIcon(btn('shape').firstChild as SVGSVGElement, isShape(s.tool) ? s.tool : s.shape);
		setIcon(btn('line').firstChild as SVGSVGElement, (isLine(s.tool) ? s.tool : s.lineKind) === 'LN' ? 'line' : 'arrow');
		const area = isArea(s.tool) ? s.tool : s.areaKind;
		setIcon(btn('area').firstChild as SVGSVGElement, CHOICES.area.find((c) => c.key === area)?.icon ?? 'highlight');
		// a palette stays open while its tool is in hand, the choice in force marked
		const open = this.#paletteFor ? choiceOf(s, this.#paletteFor) : null;
		if (open && !open.inHand) this.#closePalette();
		else if (open) this.#markPalette(s);
		setIcon(btn('play').firstChild as SVGSVGElement, m.toPlay === 1 ? 'playB' : 'playW');
		// (the next label in the open palette counts on as labels are put down, unless it is being typed in)
		// (so does the next move's number, as moves are played or stepped through)
		const input = this.#box;
		const boxed = this.#paletteFor === 'play' ? String(s.nextNo) : s.nextLabel;
		if (input && input.ownerDocument.activeElement !== input && input.value !== boxed) input.value = boxed;
		// (what only an option line can hold: not for an SGF file shown by itself)
		btn('crop').hidden = btn('figure').hidden = btn('start').hidden = s.fileView;
		btn('figure').classList.toggle('is-active', s.figure);
		const isStart = s.hasStart && s.cur === s.home;
		btn('start').classList.toggle('is-active', isStart);
		btn('start').disabled = !isStart && !s.canSetStart;
		const mark = s.ownMark();
		btn('correct').classList.toggle('is-active', mark === 'correct');
		btn('incorrect').classList.toggle('is-active', mark === 'incorrect');
		btn('undo').disabled = !s.canUndo;
		btn('prev').disabled = !s.cur.parent;
		btn('next').disabled = !s.cur.children.length;
		btn('correct').disabled = btn('incorrect').disabled = btn('delete').disabled = !s.cur.parent;
		btn('promote').disabled = !s.canPromote;
	}

	/* ------------------------------------------------------------ interaction */

	#toggleLock(): void {
		// (first: being used can change which session this board shows)
		this.#activate();
		const s = this.session;
		if (s) this.#plugin.toggleLock(s);
	}

	#onKey(ev: KeyboardEvent): void {
		const s = this.session;
		if (!s || !s.ready || this.#away(s) || (ev.target as Element).closest('input, textarea')) return;
		let handled = true;
		if (ev.ctrlKey || ev.metaKey) {
			// Undo and redo are always ours while the board has the keyboard: left alone,
			// the browser would carry them out on the note's text behind the board's back.
			handled = undoKey(s, ev);
		} else if (ev.altKey) {
			handled = false;
		} else {
			switch (ev.key) {
				case 'ArrowLeft':
					s.prev();
					break;
				case 'ArrowRight':
					s.next();
					break;
				case 'ArrowUp':
					s.sibling(-1);
					break;
				case 'ArrowDown':
					s.sibling(1);
					break;
				case 'Home':
					s.first();
					break;
				case 'End':
					s.last();
					break;
				case 'Escape':
					if (this.#paletteOff) this.#closePalette();
					else if (this.#drag) this.#endDrag(); // (a crop that was being dragged out: never mind)
					else if (s.edit) this.#toggleLock();
					else if (s.moved) s.reset();
					else handled = false;
					break;
				case 'Delete':
				case 'Backspace':
					// unlocked: the current move goes, and what follows it, as with the trash button.
					// One press, one move: a key held down does not wipe out the line.
					if (!s.edit) handled = false;
					else if (!ev.repeat) s.deleteNode();
					break;
				case 'Enter':
					// locked: unlock, as the lock does (Esc locks again); not where there is no lock
					if (s.edit || this.readOnlyPane()) handled = false;
					else if (!ev.repeat) this.#toggleLock();
					break;
				default:
					// unlocked: the tools' keys and a few of the strip's buttons
					handled = s.edit && toolKey(s, ev, this.#plugin.settings.keys);
			}
		}
		if (handled) {
			ev.preventDefault();
			ev.stopPropagation();
		}
	}

	#cropping(): boolean {
		const s = this.session;
		return !!s && s.edit && s.tool === 'crop' && !this.#away(s);
	}

	/** Is the tool in hand one that draws on the board, by a click or a drag? */
	#drawing(): boolean {
		const s = this.session;
		return !!s && s.ready && s.edit && !this.#away(s) && (PAINT_TOOLS.has(s.tool) || stretches(s.tool));
	}

	#onClick(ev: MouseEvent): void {
		const s = this.session;
		if (!s || !s.ready || ev.button !== 0 || this.#cropping() || this.#away(s)) return;
		if (Date.now() < this.#noClickUntil) return;
		const p = this.#board.pointAt(ev.clientX, ev.clientY);
		if (!p) return;
		// (new to Kifu and clicking a locked board that has a lock: what the lock is for, rather than a move)
		if (!s.edit && !this.readOnlyPane() && this.#plugin.unlockHint(s)) return;
		s.click(...this.#toGame(s, p), ev.shiftKey);
	}

	/** The point of the game under a point of the picture (they differ on a randomized board). */
	#toGame(s: Session, p: [number, number]): [number, number] {
		const o = s.orientation;
		return o ? fromShown(o, p[0], p[1], s.w, s.h) : p;
	}

	#between(a: [number, number], b: [number, number]): Rect {
		return { x0: Math.min(a[0], b[0]), y0: Math.min(a[1], b[1]), x1: Math.max(a[0], b[0]), y1: Math.max(a[1], b[1]) };
	}

	#rectTo(p: [number, number]): Rect {
		const d = this.#drag as [number, number];
		return { x0: Math.min(d[0], p[0]), y0: Math.min(d[1], p[1]), x1: Math.max(d[0], p[0]), y1: Math.max(d[1], p[1]) };
	}

	/** The stone of the current move, while editing: it can be dragged to another point. */
	#currentStone(): { x: number; y: number; color: number } | null {
		const s = this.session;
		// (not for the tools that draw by dragging: a line may well start on the last move)
		if (!s || !s.ready || !s.edit || s.tool === 'crop' || isLine(s.tool) || isArea(s.tool) || this.#away(s)) return null;
		const n = s.draggable;
		const m = n ? getMove(n, s.w, s.h) : null;
		return m && !m.pass ? m : null;
	}

	/** The look the board was last drawn with (a dragged stone is drawn with it too). */
	#look: Parameters<BoardSvg['draw']>[1] | null = null;

	/**
	 * The board as it would be with the dragged stone on `to`: the stone, its number and the
	 * latest-move flag go there. (Only a picture: captures are worked out when it is dropped.)
	 */
	#drawDragged(from: [number, number], to: [number, number] | null): void {
		const s = this.session;
		if (!s || !this.#look) return;
		const m = s.model();
		const a = from[1] * m.w + from[0];
		const b = to ? to[1] * m.w + to[0] : -1;
		if (b < 0 || b === a || m.grid[b]) {
			this.#board.draw(m, this.#look);
			return;
		}
		const grid = m.grid.slice();
		grid[b] = grid[a];
		// reveal whatever sits under the lifted stone in the SGF (usually nothing)
		grid[a] = this.#stoneDrag?.under ?? 0;
		const labels = new Map(m.labels);
		const text = labels.get(a);
		if (text !== undefined) {
			labels.delete(a);
			labels.set(b, text);
		}
		this.#board.draw({ ...m, grid, labels, last: m.last === a ? b : m.last }, this.#look);
	}

	#onCurrentStone(clientX: number, clientY: number): boolean {
		const st = this.#currentStone();
		const p = st ? this.#board.pointAt(clientX, clientY) : null;
		return !!st && !!p && p[0] === st.x && p[1] === st.y;
	}

	#endStoneDrag(): void {
		const sd = this.#stoneDrag;
		if (!sd) return;
		this.#stoneDrag = null;
		this.#board.setGhost(-1, -1, 0);
		// (back to the board as it is; a drop that moved the stone draws it again anyway)
		if (sd.moved) this.#drawDragged(sd.from, null);
	}

	#onDown(ev: PointerEvent): void {
		if (ev.button === 0 && !this.#cropping() && this.#onCurrentStone(ev.clientX, ev.clientY)) {
			const st = this.#currentStone() as { x: number; y: number; color: number };
			this.#stoneDrag = { from: [st.x, st.y], to: [st.x, st.y], color: st.color, moved: false, touch: ev.pointerType !== 'mouse', under: this.session?.underStone() ?? 0 };
			this.#board.el.setPointerCapture(ev.pointerId);
			return;
		}
		// a line, an arrow, a rectangle to highlight or dim: drawn from where the press began
		const s = this.session;
		if (s && s.edit && ev.button === 0 && stretches(s.tool) && !this.#away(s)) {
			const p = this.#board.pointAt(ev.clientX, ev.clientY);
			if (p) {
				this.#stretch = { line: isLine(s.tool), from: p, to: p, began: false, touch: ev.pointerType !== 'mouse' };
				return;
			}
		}
		// an edit tool (not play, not crop): the press may stay a click or grow into a drag that paints
		if (s && s.edit && ev.button === 0 && PAINT_TOOLS.has(s.tool)) {
			const p = this.#board.pointAt(ev.clientX, ev.clientY);
			if (p) {
				this.#paint = { down: p, last: p, began: false, touch: ev.pointerType !== 'mouse' };
				return;
			}
		}
		if (!this.#cropping() || ev.button !== 0) return;
		const p = this.#board.pointAt(ev.clientX, ev.clientY, true);
		if (!p) return;
		this.#drag = p;
		this.#board.el.setPointerCapture(ev.pointerId);
		this.#board.setSelection(this.#rectTo(p));
	}

	#onMove(ev: PointerEvent): void {
		const s = this.session;
		if (!s || !s.ready) return;
		const st = this.#stretch;
		if (st) {
			const p = this.#board.pointAt(ev.clientX, ev.clientY, true);
			if (p && (p[0] !== st.to[0] || p[1] !== st.to[1])) {
				st.to = p;
				if (!st.began) {
					// the press has become a drag: the pointer is ours until it is let go
					st.began = true;
					this.#board.el.setPointerCapture(ev.pointerId);
				}
				if (st.line) this.#board.setLineGhost(st.from, p, s.tool === 'AR');
				else this.#board.setAreaGhost(this.#between(st.from, p));
			}
			return;
		}
		if (this.#paint) {
			const p = this.#board.pointAt(ev.clientX, ev.clientY);
			if (p && (p[0] !== this.#paint.last[0] || p[1] !== this.#paint.last[1])) {
				if (!this.#paint.began) {
					// the press has become a drag: take over the pointer, open one undo step, paint where it began
					this.#paint.began = true;
					this.#board.el.setPointerCapture(ev.pointerId);
					s.startStroke();
					this.#paintAt(s, this.#paint.down);
				}
				this.#paintAt(s, p);
				this.#paint.last = p;
			}
			return;
		}
		const sd = this.#stoneDrag;
		if (sd) {
			const p = this.#board.pointAt(ev.clientX, ev.clientY, true);
			if (p && (p[0] !== sd.to[0] || p[1] !== sd.to[1])) {
				sd.to = p;
				sd.moved = true;
				// the stone itself goes where it would land (onto another stone, it stays put)
				this.#drawDragged(sd.from, p);
			}
			return;
		}
		if (this.#drag) {
			const p = this.#board.pointAt(ev.clientX, ev.clientY, true);
			if (p) this.#board.setSelection(this.#rectTo(p));
			return;
		}
		if (ev.pointerType !== 'mouse' || this.#away(s)) return;
		const p = this.#board.pointAt(ev.clientX, ev.clientY);
		const key = p ? `${p[0]},${p[1]}` : '';
		if (key === this.#hover) return;
		this.#hover = key;
		let color = 0;
		let mark: MarkGhost = null;
		let markText = '';
		let under = 0;
		if (p) {
			const [x, y] = this.#toGame(s, p);
			under = s.position().board.g[p[1] * s.w + p[0]];
			if (!s.edit || s.tool === 'play') color = s.canPlay(x, y) ? shownColor(s.orientation, s.toPlay()) : 0;
			else if (s.tool === 'black' || s.tool === 'white') color = under ? 0 : s.tool === 'black' ? 1 : 2;
			else if (s.tool === 'TR' || s.tool === 'SQ' || s.tool === 'CR' || s.tool === 'MA') mark = s.tool;
			else if (s.tool === 'label') {
				mark = 'label';
				markText = s.nextLabel;
			}
		}
		this.#board.setGhost(p ? p[0] : -1, p ? p[1] : -1, color);
		this.#board.setMarkGhost(p ? p[0] : -1, p ? p[1] : -1, mark, markText, under);
	}

	#onUp(ev: PointerEvent): void {
		const s = this.session;
		// A finger that drew, dragged or cropped made no mouse press, which is what gives a board
		// the keyboard (see #own): without it Cmd+Z on an iPad's keyboard would go to the note's
		// text. (At the end of the press: an on-screen keyboard that goes away moves the note.)
		if (ev.pointerType !== 'mouse' && (this.#stretch || this.#paint || this.#stoneDrag || this.#drag)) {
			this.#setKeyFocus(false);
			this.takeKeyboard();
		}
		const st = this.#stretch;
		if (st) {
			this.#stretch = null;
			// A press that stayed on its point is a click: the click event deals with it. A tap
			// made none (see the touchstart listener): it is clicked here.
			if (!st.began) {
				if (st.touch && s) this.#tap(s, st.from);
				return;
			}
			this.#noClickUntil = Date.now() + 400;
			this.#board.setAreaGhost(null);
			try {
				this.#board.el.releasePointerCapture(ev.pointerId);
			} catch {
				// the pointer was not captured
			}
			if (!s || !s.edit) return;
			const [x0, y0] = this.#toGame(s, st.from);
			const [x1, y1] = this.#toGame(s, st.to);
			if (st.line) s.connect(x0, y0, x1, y1);
			else s.areaDrag(x0, y0, x1, y1);
			return;
		}
		if (this.#paint) {
			const { began, touch, down } = this.#paint;
			this.#paint = null;
			if (!began && touch && s) this.#tap(s, down);
			if (began) {
				s?.endStroke();
				this.#noClickUntil = Date.now() + 400;
				try {
					this.#board.el.releasePointerCapture(ev.pointerId);
				} catch {
					// the pointer was not captured
				}
			}
			// a plain press that never became a drag falls through to the click event, which toggles
			return;
		}
		const sd = this.#stoneDrag;
		if (sd) {
			this.#endStoneDrag();
			if (!s) return;
			const [x, y] = sd.to;
			if (sd.moved) {
				// dropped somewhere else: the stone goes there, if it may (if not, it stays)
				this.#noClickUntil = Date.now() + 400;
				if (x !== sd.from[0] || y !== sd.from[1]) s.moveCurrent(x, y);
			} else if (sd.touch) {
				// a tap on it (the touch that might have been a drag kept the browser from clicking)
				this.#noClickUntil = Date.now() + 400;
				s.click(x, y);
			}
			return;
		}
		if (!this.#drag || !s) return;
		// (the board may have been locked, or the tool changed, while the mouse was down)
		const still = this.#cropping();
		const p = still ? this.#board.pointAt(ev.clientX, ev.clientY, true) : null;
		const rect = p ? this.#rectTo(p) : null;
		this.#endDrag();
		// a plain click is not a selection
		if (rect && (rect.x1 > rect.x0 || rect.y1 > rect.y0)) {
			s.setCrop(rect);
			this.#lastTap = 0;
			return;
		}
		// Touch screens (iPad Safari among them) do not reliably report a double tap
		// as a double click, so two quick taps are spotted here.
		if (!still || ev.pointerType === 'mouse') return;
		const now = Date.now();
		if (now - this.#lastTap < 400) {
			this.#lastTap = 0;
			this.#tapReset = now;
			s.setCrop(null);
		} else {
			this.#lastTap = now;
		}
	}

	#endDrag(): void {
		this.#drag = null;
		this.#board.setSelection(null);
	}

	#paintAt(s: Session, p: [number, number]): void {
		s.paint(...this.#toGame(s, p));
	}

	/**
	 * A tap with a tool that draws: the browser made no click of it (see the touchstart
	 * listener), so it is clicked here, and a click that comes all the same is not taken twice.
	 */
	#tap(s: Session, p: [number, number]): void {
		this.#noClickUntil = Date.now() + 400;
		s.click(...this.#toGame(s, p));
	}
}
