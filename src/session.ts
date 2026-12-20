/**
 * One board's state: the game tree, where we are in it, and every way of
 * changing either. No DOM and no Obsidian in here, so it can be tested on its own.
 */

import { Orient, rollOrient } from './orient';
import { Turn, turnNode, turnView, turnedSize } from './turn';
import {
	BLACK,
	WHITE,
	Color,
	SgfNode,
	boardSize,
	compressPoints,
	coord,
	eachNode,
	escapeText,
	followIndexes,
	getMove,
	getText,
	isClosed,
	newNode,
	parseSgf,
	pathIndexes,
	pathTo,
	points,
	serializeSgf,
	setText,
	unescapeText,
	xy2pt,
} from './sgf';
import { FigureNote, Replay, buildFigure, nextMoveNo, ownNumber, replay, toPlay } from './goban';
import {
	Numbers,
	Rect,
	autoView,
	composeBlock,
	formatRect,
	fullRect,
	isFull,
	parseBlock,
	parseBool,
	parseNumbers,
	parseSize,
	parseView,
	pointName,
	setOption,
	parsePoint,
} from './options';
import { Place, squash } from './blocks';
import { relinkOptionLine, rewriteComments } from './links';
import { chainAt, deadFromMarks, guessDead, influence, relatedStones, territoryMap } from './territory';
import type { KifuSettings } from './config';
import { msg, t } from './i18n';

/**
 * What a click (or a drag) on an unlocked board does. The SGF markup tools go by their
 * property: the symbols TR, SQ, CR and MA; lines LN and arrows AR, drawn from point to
 * point; SL highlights points and DD dims them, a point or a rectangle at a time.
 */
export type Tool = 'play' | 'black' | 'white' | Shape | 'label' | Line | Area | 'erase' | 'crop';
export type Shape = 'TR' | 'SQ' | 'CR' | 'MA';
export type Line = 'LN' | 'AR';
/** Highlight, dim, black's or white's territory by hand, and territory worked out (see territory.ts). */
export type Area = 'SL' | 'DD' | 'TB' | 'TW' | 'territory';
export type Status = 'correct' | 'incorrect' | null;

export const SHAPES: Shape[] = ['TR', 'SQ', 'CR', 'MA'];
const MARKS: string[] = SHAPES;
export const isShape = (t: Tool): t is Shape => (SHAPES as string[]).includes(t);
export const isLine = (t: Tool): t is Line => t === 'LN' || t === 'AR';
export const isArea = (t: Tool): t is Area => t === 'SL' || t === 'DD' || t === 'TB' || t === 'TW' || t === 'territory';

/** A line or an arrow, between two points (as indexes into the grid). */
export interface MarkLine {
	from: number;
	to: number;
	arrow: boolean;
}
/** Undo keeps at most this many steps, and at most this much game text. */
const UNDO_STEPS = 100;
const UNDO_CHARS = 3_000_000;

/** What the plugin provides to a session. */
export interface Host {
	settings: KifuSettings;
	/** Something worth saving changed. `now` skips the usual short delay. */
	requestSave(s: Session, now?: boolean): void;
	/** Do something a little later. The function that comes back calls it off. */
	later(fn: () => void, ms: number): () => void;
}

/** A board on screen that shows a session. */
export interface SessionView {
	/** The block text this board was drawn from. */
	readonly source: string;
	/** Which of the boards of its block this is (0 unless the block holds several side by side). */
	readonly part: number;
	connected(): boolean;
	/**
	 * The note as the renderer that drew this board has it, and the lines of the
	 * section the board is in. Null when the renderer will not say.
	 */
	sectionInfo(): { text: string; lineStart: number; lineEnd: number } | null;
	/** Where the keyboard is, if this board has it: its pane, and whether it is in the label box. */
	focusState(): { pane: unknown; label: boolean; typed?: string } | null;
	/** Is this board in a pane that is only read (the reading view)? Boards there stay locked. */
	readOnlyPane(): boolean;
}

/** Everything the renderer needs to draw the current position. */
export interface Model {
	w: number;
	h: number;
	/** The part of the board that is drawn. */
	view: Rect;
	/** While editing the whole board is drawn; this is the part that stays visible afterwards. */
	crop: Rect | null;
	grid: Uint8Array;
	/** Text on a point: a move number or a label. */
	labels: Map<number, string>;
	/** TR, SQ, CR or MA on a point. */
	marks: Map<number, string>;
	/** Lines (LN) and arrows (AR) of the current position. */
	lines: MarkLine[];
	/** Highlighted points (SL). */
	selected: Set<number>;
	/** Dimmed points (DD: set on this position or an earlier one, and still in force). */
	dimmed: Set<number>;
	/** Black's and white's territory (TB, TW), dead stones' points included. */
	tb: Set<number>;
	tw: Set<number>;
	/** The point of the move just played, to be ringed (-1: none, or the ring is off). */
	last: number;
	notes: FigureNote[];
	toPlay: Color;
	status: Status;
	hint: string;
	text: string;
}

interface Snapshot {
	/** The game, or null for a step that only changed the option lines. */
	sgf: string | null;
	header: string[];
	at: number[];
	hasGame: boolean;
	/** The label tool's next label, for a step that put labels down (see countingLabels). */
	nextLabel?: string;
	/** The number waiting for a move (see setNextNo): where, and which. */
	waitingNo: { at: number[]; n: number } | null;
}

/**
 * An explicit "this is right / this is wrong" on a move: TE and BM, or a comment
 * that says so. Comments only count on moves, and only when they open with the
 * word (or are goproblems-style, with RIGHT at either end): an introduction
 * saying "find the correct move" is not a verdict.
 */
export function nodeMark(n: SgfNode): Status {
	const p = n.props;
	if (p.TE) return 'correct';
	if (p.BM) return 'incorrect';
	const c = (p.B || p.W) && p.C ? (p.C[0] ?? '') : '';
	if (!c) return null;
	if (/^\s*(correct|right|solved|success)\s*([.!:;,)\n]|$)/i.test(c) || /^\s*RIGHT\b|RIGHT[\s.!]*$/.test(c)) return 'correct';
	if (/^\s*(wrong|incorrect|fail(ure|ed|s)?)\s*([.!:;,)\n]|$)/i.test(c)) return 'incorrect';
	return null;
}

/** The game's details that can be edited, in the order they are asked for: SGF property and what it is. */
export const GAME_INFO: [string, string][] = [
	['GN', msg('Game name')],
	['EV', msg('Event')],
	['RO', msg('Round')],
	['DT', msg('Date')],
	['PC', msg('Place')],
	['PB', msg('Black')],
	['BR', msg('Black rank')],
	['PW', msg('White')],
	['WR', msg('White rank')],
	['KM', msg('Komi')],
	['HA', msg('Handicap')],
	['RU', msg('Rules')],
	['RE', msg('Result')],
	['SO', msg('Source')],
];

/** How long each move of a record played through stays on the board before the next, in ms. */
export const PLAY_STEP = 1000;

const firstSaved = (n: SgfNode): SgfNode | undefined => n.children.find((c) => !c.temp);

function removePoint(node: SgfNode, id: string, pt: string): boolean {
	const vals = node.props[id];
	if (!vals) return false;
	// LB values are "pt:text"; the others may be compressed rectangles
	const flat = id === 'LB' ? vals : points(vals);
	const kept = flat.filter((v) => v.slice(0, 2) !== pt);
	if (kept.length === flat.length) return false;
	if (kept.length) node.props[id] = kept;
	else delete node.props[id];
	return true;
}

function addPoint(node: SgfNode, id: string, value: string): void {
	const vals = node.props[id];
	node.props[id] = (vals ? (id === 'LB' ? vals : points(vals)) : []).concat(value);
}

/** Write a point list (highlights, dimming) as compactly as SGF allows; an empty one goes. */
function setPointList(node: SgfNode, id: string, set: Set<string>): void {
	if (set.size) node.props[id] = compressPoints(set);
	else delete node.props[id];
}

/** Does a line or arrow ("aa:cc") start or end at a point? */
const touches = (v: string, pt: string): boolean => v.slice(0, 2) === pt || v.slice(3, 5) === pt;

function bumpLabel(s: string): string {
	if (/^\d+$/.test(s)) return String(parseInt(s) + 1);
	if (/^[a-yA-Y]$/.test(s)) return String.fromCharCode(s.charCodeAt(0) + 1);
	if (s === 'z') return 'a';
	if (s === 'Z') return 'A';
	return s;
}

export class Session {
	readonly host: Host;
	/** The note that holds the block. */
	notePath: string;
	/** Block body as it currently stands in the note. Used to find the block again. */
	body: string;
	/** The option lines, and everything after them, both exactly as written. */
	header: string[] = [];
	opts: Record<string, string> = {};
	rest = '';
	/** Where our game sits in `rest` (null while the block has none). */
	range: [number, number] | null = null;
	/** Whether a game of ours belongs in the block (a new, empty board has none yet). */
	hasGame = false;
	/** Raw `sgf:` reference when the game lives in a file of its own. */
	fileRef: string | null = null;
	/** Vault path of that file once resolved, and the game's text as last read or written. */
	filePath: string | null = null;
	fileGame = '';
	/** Problem loading the board (shown instead of it). */
	error = '';

	root: SgfNode = newNode(null);
	w = 19;
	h = 19;
	/** False until the game has been read (boards that point at a file load it later). */
	ready = false;
	/** The first position of the game (past a root that only carries game info). */
	start: SgfNode = this.root;
	/** The position the block shows at rest. */
	home: SgfNode = this.root;
	cur: SgfNode = this.root;
	/** The number of the last move at `start` and at `home` (0 when none was played before). */
	private startNo = 0;
	private homeNo = 0;
	/** Are there scratch moves in the tree? */
	private scratch = false;

	edit = false;
	/**
	 * The move whose comment is being typed in the panel, from the first keystroke until
	 * the edit is written (after a pause), the box is left or the board locked (see
	 * typingCaption).
	 */
	typing: SgfNode | null = null;
	tool: Tool = 'play';
	/** What the shape, line and area buttons take up when they are chosen: the kind last used with each. */
	shape: Shape = 'TR';
	lineKind: Line = 'AR';
	areaKind: Area = 'SL';
	nextLabel = 'a';
	/** True once a click-drag paint stroke has taken its single undo snapshot (see paint()). */
	private strokeOpen = false;
	/** The solver asked to see the saved lines of this problem. */
	reveal = false;
	/** The end of the answer, when the solver asked to be shown it (rather than finding it). */
	solutionShown: SgfNode | null = null;
	/** How this board is turned and coloured while locked, once that has been decided ("randomize: on"). */
	private orientRoll: Orient | null = null;
	private solutionCache: { rev: number; home: SgfNode; leaf: SgfNode | null } | null = null;

	/** Unsaved changes to the game / to the option lines. */
	dirtyTree = false;
	dirtyHeader = false;
	/** Counts data changes, so a save can tell whether more happened meanwhile. */
	editRev = 0;
	/** Counts changes to the shape of the tree (for the tree panel). */
	treeRev = 0;
	/** Counts every change. */
	rev = 0;

	/** Boards on screen showing this session. */
	views = new Set<SessionView>();
	/** The one that was used most recently. */
	lastView: SessionView | null = null;
	/**
	 * The pane the last board to leave was in (see BoardView.lastPane): where the note is open
	 * in two panes, which of them a board drawn again in one goes on from (see #heir in main.ts).
	 */
	lastPane: unknown = null;
	/**
	 * Which board of its block the board that shows this is, where the block holds several side
	 * by side (null: a board alone, or not shown yet). Boards of a row may read the same; a row
	 * drawn again tells by this whose session it is that has just written (see #sessionFor in main.ts).
	 */
	rowPart: number | null = null;
	/**
	 * Where our block stands among the note's blocks (null: not known), and the note's
	 * whole text that this is true of. Both come from a board on screen or from our own
	 * writing, and are then carried along as the note is seen to change, one change at
	 * a time. Then the block's own text letter for letter as the note had it when it
	 * was last looked at with nothing waiting to be written. An edit is only written
	 * where all of this still fits: that is what keeps it out of a block that merely
	 * reads the same.
	 */
	place: Place | null = null;
	known: string | null = null;
	raw: string | null = null;
	/**
	 * The note's text when the place was last seen with our own eyes (by a board on
	 * screen, or because we wrote the block), rather than carried along. Carrying is
	 * exact as far as the text goes, but blocks that read the same can trade places
	 * without the text showing which went where.
	 */
	witnessed: string | null = null;
	/**
	 * The block's text alone must not be used to find it: another block may read the
	 * same and ours may be the one that changed. Only a board on screen can say where
	 * it stands (again).
	 */
	lost = false;
	/** When we last wrote the block, did no other block of the note read the same? */
	alone = false;
	/**
	 * What we have written into the note ourselves lately (white space removed), newest
	 * last. A block that is drawn from one of these texts may be ours coming back (if it
	 * also stands where ours does).
	 */
	written: { text: string; at: number }[] = [];
	/** Set just before we rewrite the block: where the keyboard should go back to. */
	refocus: { pane: unknown; label: boolean; typed?: string; until: number } | null = null;
	/** Why this board can not be edited, if it can not: something about its SGF file... */
	readOnly = '';
	/** ...or something about the block itself or where it is shown, which no file changes. */
	fixed = '';
	/** The page a board drawn from a link came from ('' for a board of a block). */
	link = '';
	/**
	 * An SGF file shown by itself, in a tab of its own: the game is its file's, and there is
	 * no block for option lines (what they would say stays on the board until it is closed).
	 */
	fileView = false;
	/** A save is running / another one is wanted after it. */
	saving = false;
	saveAgain = false;
	/**
	 * An edit of this session was refused: what it holds is in no note, and is not
	 * going to be. The session is finished and must never be shown on a board again.
	 */
	gone = false;
	/** How many times in a row writing has failed (the disk, not the note's contents). */
	failures = 0;
	/** Last used; for pruning cached sessions. */
	stamp = 0;

	private subs = new Set<() => void>();
	private undoStack: Snapshot[] = [];
	private redoStack: Snapshot[] = [];
	/** The move whose comment is being typed: one undo step for the whole burst. */
	private burst: SgfNode | null = null;
	/** A number typed for the next move of a position that has no move after it yet: it waits for that move. */
	private waitingNo: { node: SgfNode; n: number } | null = null;
	private figureWas = 'on';
	private plainWas: string | null = null;
	private lastChild = new WeakMap<SgfNode, SgfNode>();
	/** Calls off the reply that is waiting to be played, if one is. */
	private replyTimer: (() => void) | null = null;
	private posCache: Replay | null = null;
	private posRev = -1;
	private markCache: { rev: number; any: boolean } | null = null;
	private lockedView: { key: string; rect: Rect } | null = null;

	constructor(host: Host, notePath: string, body: string) {
		this.host = host;
		this.notePath = notePath;
		this.body = body;
		const block = parseBlock(body);
		this.header = block.header;
		this.opts = block.opts;
		this.rest = block.rest;
		this.fileRef = this.opts.sgf || null;
		if (this.fileRef) return; // the game is in a file: whoever can read files loads it
		try {
			const games = block.games;
			const n = this.gameNumber();
			if (!games.length && n === 1) {
				this.load('');
			} else if (!(n >= 1 && n <= games.length)) {
				throw new Error(
					games.length === 1
						? t('this block holds 1 game; there is no game {game}.', { game: this.opts.game ?? '' })
						: games.length
							? t('this block holds {count} games; there is no game {game}.', { count: games.length, game: this.opts.game ?? '' })
							: t('this block holds no game yet, so there is no game {game}.', { game: this.opts.game ?? '' }),
				);
			} else {
				this.range = games[n - 1];
				this.hasGame = true;
				const game = this.rest.slice(this.range[0], this.range[1]);
				// (cut short: what follows it in the block would count as part of it)
				if (!isClosed(game)) this.fixed = t('the SGF in this block has no closing parenthesis, so it can be looked at but not edited.');
				this.load(game);
			}
		} catch (e) {
			this.error = (e as Error).message;
		}
	}

	/**
	 * Is this board shown only in panes that are only read (the reading view)? Then it
	 * can not be unlocked, and is locked if it was left unlocked elsewhere.
	 */
	get onlyRead(): boolean {
		const shown = [...this.views].filter((v) => v.connected());
		return shown.length > 0 && shown.every((v) => v.readOnlyPane());
	}

	/** Why this board can not be unlocked ('' if it can). */
	get cantEdit(): string {
		return this.fixed || this.readOnly;
	}

	/** Which game of a collection this board shows, counting from 1. */
	gameNumber(): number {
		return this.opts.game === undefined ? 1 : parseInt(this.opts.game);
	}

	/* ---------------------------------------------------------------- loading */

	/** Read a game. Empty text makes a new, empty board. */
	load(sgf: string): void {
		let root: SgfNode | undefined;
		if (sgf) {
			root = parseSgf(sgf)[0];
			if (!root) throw new Error(t('this does not look like SGF.'));
		} else {
			const size = parseSize(this.opts.size) ?? [this.host.settings.boardSize, this.host.settings.boardSize];
			root = newNode(null, {
				GM: ['1'],
				FF: ['4'],
				CA: ['UTF-8'],
				SZ: [size[0] === size[1] ? String(size[0]) : `${size[0]}:${size[1]}`],
			});
		}
		this.root = root;
		const [w, h] = boardSize(root);
		// (a board that changed shape can not keep a turn that would not fit it)
		if (w !== this.w || h !== this.h) this.orientRoll = null;
		[this.w, this.h] = [w, h];
		this.error = '';
		this.ready = true;
		this.scratch = false;
		this.treeRev++;
		this.rev++;
		this.findHome();
		this.cur = this.home;
		this.undoStack.length = 0;
		this.redoStack.length = 0;
		this.burst = null;
		this.waitingNo = null;
	}

	/** The game changed on disk: load it again and stay on the same move if we can. */
	reload(sgf: string): void {
		const at = pathIndexes(this.cur);
		const edit = this.edit;
		this.cancelReply();
		this.load(sgf);
		this.cur = followIndexes(this.root, at);
		this.edit = edit;
		this.dirtyTree = false;
		this.emit();
	}

	get numbers(): Numbers | null {
		return parseNumbers(this.opts.numbers);
	}

	/** Work out which node the block shows at rest. */
	private findHome(): void {
		const { w, h } = this;
		// A root that only carries game info, followed by the position itself: start there.
		let start = this.root;
		for (;;) {
			const p = start.props;
			if (p.AB || p.AW || p.AE) break;
			const kids = start.children.filter((c) => !c.temp);
			if (kids.length !== 1 || getMove(kids[0], w, h)) break;
			start = kids[0];
		}
		this.start = start;
		let target: number | null = null;
		// "move: Q16": the first move of the main line played there
		let at: SgfNode | null = null;
		const mv = this.opts.move;
		const nums = this.numbers;
		const pt = mv && !/^\d+$/.test(mv.trim()) ? parsePoint(mv.trim(), w, h) : null;
		if (pt) {
			at = this.firstPlayedAt(pt[0], pt[1]);
		} else if (mv !== undefined && mv !== '') {
			target = /^(last|end)$/i.test(mv) ? Infinity : parseInt(mv);
			if (isNaN(target)) target = null;
		} else if (nums && !nums.off) {
			target = nums.to ?? Infinity;
		} else if (!this.problem) {
			// Nothing to solve: a record of a game, or a position with a sequence played on
			// it. Where the moves lead is the picture worth showing (and after drawing them
			// with the play tool, it is what one expects to see). A diagram made of setup
			// steps alone stays on its first step.
			for (let n = firstSaved(start); n; n = firstSaved(n)) {
				if (getMove(n, w, h)) {
					target = Infinity;
					break;
				}
			}
		}
		const home = at ?? (target !== null && target > 0 ? this.walkMain(target) : start);
		this.home = home;
		this.startNo = replay(pathTo(start), w, h).moveNo;
		this.homeNo = home === start ? this.startNo : replay(pathTo(home), w, h).moveNo;
	}

	/** The first move of the main line from `start` that is played at (x, y), if one is. */
	private firstPlayedAt(x: number, y: number): SgfNode | null {
		for (let n = firstSaved(this.start); n; n = firstSaved(n)) {
			const m = getMove(n, this.w, this.h);
			if (m && !m.pass && m.x === x && m.y === y) return n;
		}
		return null;
	}

	/** The node a "move: N" line leads to: along the main line from `start` until move N. */
	private walkMain(target: number): SgfNode {
		const { w, h } = this;
		let no = replay(pathTo(this.start), w, h).moveNo;
		let n: SgfNode = this.start;
		while (no < target) {
			const next = firstSaved(n);
			if (!next) break;
			n = next;
			if (getMove(n, w, h)) {
				const mn = parseInt(n.props.MN?.[0] ?? '');
				no = mn > 0 ? mn : no + 1;
			}
		}
		return n;
	}

	/**
	 * The "move:" value that makes the current node the resting position, or null when
	 * none can: a variation, or a setup step after a move, is not on the way a move
	 * number leads.
	 */
	private startValue(): string | null {
		const cur = this.cur;
		if (cur.temp) return null;
		// (a root that only carries game info shows the same board as the start)
		for (let n: SgfNode | null = this.start; n; n = n.parent) if (n === cur) return '0';
		const no = replay(pathTo(cur), this.w, this.h).moveNo;
		return no > 0 && this.walkMain(no) === cur ? String(no) : null;
	}

	/** Can the current position be made the one the board opens at? */
	get canSetStart(): boolean {
		return this.startValue() !== null;
	}

	/** Does a "move:" line choose where the board opens? */
	get hasStart(): boolean {
		return !!this.opts.move;
	}

	/**
	 * Make the current position the one the locked board opens at. Pressed again on
	 * that position, it takes the choice back, so the board opens where it would anyway.
	 */
	toggleStart(): void {
		if (this.hasStart && this.cur === this.home) {
			this.setHeader('move', null);
			return;
		}
		const value = this.startValue();
		if (value !== null) this.setHeader('move', value);
	}

	/* ----------------------------------------------------------------- events */

	on(fn: () => void): void {
		this.subs.add(fn);
	}

	off(fn: () => void): void {
		this.subs.delete(fn);
	}

	emit(): void {
		this.rev++;
		for (const fn of Array.from(this.subs)) fn();
	}

	/** Settings changed: forget anything derived from them and redraw. */
	refresh(): void {
		this.lockedView = null;
		this.findHome();
		this.emit();
	}

	/* --------------------------------------------------------------- position */

	position(): Replay {
		if (!this.posCache || this.posRev !== this.rev) {
			this.posCache = replay(pathTo(this.cur), this.w, this.h);
			this.posRev = this.rev;
		}
		return this.posCache;
	}

	/** Whose turn it is at a node. */
	toPlay(node: SgfNode = this.cur): Color {
		return toPlay(node, this.w, this.h);
	}

	/** Which moves get numbers, and what the first of them is called. */
	numbering(): { from: number; start: number } | null {
		const n = this.numbers;
		if (n ? n.off : !this.host.settings.numberPlayed) return null;
		// A variation counts from 1 where it leaves the main line, locked or not: only its own
		// moves are numbered (whatever a numbers: line says the figure numbers). A move tried
		// on a locked board after stepping back from where it rests is one too.
		const base = this.variationBase();
		if (base !== null) return { from: base + 1, start: 1 };
		if (n) return { from: n.from, start: n.start ?? n.from };
		// On the main line a locked board numbers the moves played from the resting position
		// from 1; while editing, every move shows its place in the game.
		return { from: (this.edit ? this.startNo : this.homeNo) + 1, start: 1 };
	}

	/**
	 * Where the moves of a variation are counted from, for a node off the main line: the
	 * number of the last move before the line leaves it, so that the variation's first move
	 * is 1, and a variation of a variation carries the count on. Null on the main line; in a
	 * problem, whose lines all count from its start; and where the file numbers the line
	 * itself (an MN on a move of it, up to the node). The move tree counts the same way.
	 */
	variationBase(node: SgfNode = this.cur): number | null {
		if (this.problem) return null;
		const path = pathTo(node);
		let no = 0;
		let base: number | null = null;
		for (let k = 1; k < path.length; k++) {
			const n = path[k];
			if (base === null && n !== path[k - 1].children[0]) base = no;
			if (!getMove(n, this.w, this.h)) continue;
			if (base !== null && ownNumber(n)) return null;
			no = nextMoveNo(n, no);
		}
		return base;
	}

	/** Is any saved move marked correct? */
	private get anyCorrect(): boolean {
		if (!this.markCache || this.markCache.rev !== this.treeRev) {
			let any = false;
			eachNode(this.root, (n) => {
				if (!n.temp && nodeMark(n) === 'correct') any = true;
			});
			this.markCache = { rev: this.treeRev, any };
		}
		return this.markCache.any;
	}

	/**
	 * Does this board judge the moves played on it? Only where its block says "problem: yes":
	 * a position with moves saved from it may as well be a diagram, and nothing here guesses.
	 */
	get problem(): boolean {
		return parseBool(this.opts.problem) === true;
	}

	private continues(n: SgfNode): boolean {
		return n.children.some((c) => !c.temp && getMove(c, this.w, this.h) !== null);
	}

	private belowHome(n: SgfNode): boolean {
		for (let a = n.parent; a; a = a.parent) if (a === this.home) return true;
		return false;
	}

	/**
	 * Should the saved lines be kept out of sight? They are while a problem is being
	 * solved: showing the tree would give the answer away.
	 */
	get concealed(): boolean {
		return this.host.settings.hideAnswers && !this.edit && !this.reveal && this.problem;
	}

	setReveal(on: boolean): void {
		if (on === this.reveal) return;
		this.reveal = on;
		this.emit();
	}

	/** Verdict on the line being played, once it has ended or left the saved lines. */
	status(): Status {
		if (!this.problem) return this.markedEnd();
		let n = this.cur;
		let off = false;
		while (n.temp && n.parent) {
			n = n.parent;
			off = true;
		}
		if (this.continues(n)) return off && (n === this.home || this.belowHome(n)) ? 'incorrect' : null;
		return this.verdict(n);
	}

	/**
	 * A board that is not a problem judges nothing by itself, but a line someone
	 * marked ✓ or ✗ says so when it has been played out to its end. ("problem: no"
	 * asks for no judging at all.)
	 */
	private markedEnd(): Status {
		if (parseBool(this.opts.problem) === false) return null;
		const n = this.cur;
		if (n.temp || this.continues(n) || !this.belowHome(n)) return null;
		for (let a: SgfNode | null = n; a && a !== this.home; a = a.parent) {
			const mk = nodeMark(a);
			if (mk) return mk;
		}
		return null;
	}

	/**
	 * The answer to this problem: the end of the first saved line from the resting
	 * position that is judged correct (main line first), or null when there is none.
	 */
	solution(): SgfNode | null {
		if (!this.problem) return null;
		const c = this.solutionCache;
		if (c && c.rev === this.treeRev && c.home === this.home) return c.leaf;
		let leaf: SgfNode | null = null;
		// (depth first, in saved order, without recursion: a game record can be long)
		const stack: SgfNode[] = [this.home];
		while (stack.length && !leaf) {
			const n = stack.pop() as SgfNode;
			const kids = n.children.filter((k) => !k.temp);
			if (!kids.length) {
				if (n !== this.home && this.verdict(n) === 'correct') leaf = n;
			} else {
				for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
			}
		}
		this.solutionCache = { rev: this.treeRev, home: this.home, leaf };
		return leaf;
	}

	/** Start again and play the answer out on the board (the saved lines show in the panel too). */
	showSolution(): void {
		const leaf = this.solution();
		if (!leaf || this.edit) return;
		this.reset();
		this.solutionShown = leaf;
		this.reveal = true;
		this.cur = leaf;
		this.emit();
	}

	/** The verdict a saved line carries at its last move (null anywhere else). */
	verdict(leaf: SgfNode): Status {
		if (!this.problem || leaf.temp || this.continues(leaf) || !this.belowHome(leaf)) return null;
		return this.lineStatus(leaf);
	}

	/**
	 * Is the line ending at `leaf` right or wrong? The deepest mark on the way decides.
	 * With no mark on the line: wrong if some other line is marked correct, otherwise
	 * the main line is the answer. "Main line" is about the solver's choices only:
	 * whichever saved reply the other side gives, the solver is still on it.
	 */
	private lineStatus(leaf: SgfNode): Status {
		const solver = this.toPlay(this.home);
		let main = true;
		for (let a: SgfNode | null = leaf; a && a !== this.home; a = a.parent) {
			const mk = nodeMark(a);
			if (mk) return mk;
			const m = getMove(a, this.w, this.h);
			if (m && m.color === solver && a.parent && firstSaved(a.parent) !== a) main = false;
		}
		if (this.anyCorrect) return 'incorrect';
		return main ? 'correct' : 'incorrect';
	}

	/** The part of the board shown while locked. */
	restingView(): Rect {
		const key = `${this.treeRev}|${this.opts.view ?? ''}|${this.host.settings.view}`;
		if (this.lockedView && this.lockedView.key === key) return this.lockedView.rect;
		const { w, h, root } = this;
		let v = parseView(this.opts.view, w, h);
		if (v === null) {
			// SGF's own "visible area" property (ignored when it names no point of this board)
			const vw = points(root.props.VW)
				.map((p) => [coord(p.charCodeAt(0)), coord(p.charCodeAt(1))])
				.filter(([x, y]) => x >= 0 && y >= 0 && x < w && y < h);
			if (vw.length) {
				const xs = vw.map((p) => p[0]);
				const ys = vw.map((p) => p[1]);
				v = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
			} else {
				v = this.host.settings.view;
			}
		}
		const rect = v === 'full' ? fullRect(w, h) : v === 'auto' ? autoView(root, w, h) : v;
		this.lockedView = { key, rect };
		return rect;
	}

	model(): Model {
		const { w, h, cur } = this;
		const pos = this.position();
		const index = (pt: string): number => {
			const x = coord(pt.charCodeAt(0));
			const y = coord(pt.charCodeAt(1));
			return x >= 0 && y >= 0 && x < w && y < h ? y * w + x : -1;
		};
		const indexes = (pts: string[]): Set<number> => new Set(pts.map(index).filter((i) => i >= 0));
		const tb = indexes(points(cur.props.TB));
		const tw = indexes(points(cur.props.TW));
		// While territory is shown, the board is a count, as Go programs show one: no move
		// numbers on the stones, and no figure with its captured stones kept in place.
		const numbering = tb.size || tw.size ? null : this.numbering();
		let grid = pos.board.g;
		let labels = new Map<number, string>();
		let notes: FigureNote[] = [];
		if (numbering && this.figure && cur === this.home && !this.edit) {
			// At rest, a numbered board is a book figure: captured stones stay in place.
			const fig = buildFigure(pathTo(cur), w, h, numbering.from, numbering.start, (i) =>
				pointName(i % w, Math.floor(i / w), h),
			);
			grid = fig.grid;
			labels = fig.labels;
			notes = fig.notes;
		} else if (numbering) {
			for (let i = 0; i < grid.length; i++) {
				if (pos.num[i] >= numbering.from) labels.set(i, String(pos.num[i] - numbering.from + numbering.start));
			}
		}
		const marks = new Map<number, string>();
		for (const id of MARKS) {
			for (const pt of points(cur.props[id])) {
				const i = index(pt);
				if (i >= 0) marks.set(i, id);
			}
		}
		for (const v of cur.props.LB ?? []) {
			const i = index(v);
			if (i >= 0 && v[2] === ':') labels.set(i, unescapeText(v.slice(3)));
		}
		// lines and arrows: pairs of points ("aa:cc" is a line from one to the other, not a rectangle)
		const lines: MarkLine[] = [];
		for (const [id, arrow] of [['LN', false], ['AR', true]] as const) {
			for (const v of cur.props[id] ?? []) {
				const from = index(v.slice(0, 2));
				const to = v[2] === ':' ? index(v.slice(3, 5)) : -1;
				if (from >= 0 && to >= 0 && from !== to) lines.push({ from, to, arrow });
			}
		}
		const resting = this.restingView();
		const wanted = parseBool(this.opts.comments) ?? this.host.settings.showComments;
		const text = (cur === this.home ? this.opts.caption : undefined) ?? (wanted ? getText(cur, 'C') : '');
		const toPlay = this.toPlay();
		// Say whose turn it is under a problem, unless its caption already does. (Not under a
		// numbered figure of the whole line: nothing is left to solve there.)
		const hint =
			cur === this.home && this.problem && !(this.figure && !this.continues(cur)) && !/\b(black|white)\b/i.test(text)
				? toPlay === BLACK
					? t('Black to play')
					: t('White to play')
				: '';
		return {
			w,
			h,
			view: this.edit ? fullRect(w, h) : resting,
			crop: this.edit && !isFull(resting, w, h) ? resting : null,
			grid,
			labels,
			marks,
			lines,
			selected: indexes(points(cur.props.SL)),
			dimmed: indexes(this.dimmedAt(cur)),
			tb,
			tw,
			// the move just played gets a ring, whatever is written on it, at rest too
			last: (parseBool(this.opts.last) ?? this.host.settings.lastMove) ? pos.last : -1,
			notes,
			toPlay,
			status: this.status(),
			hint,
			text,
		};
	}

	/* ------------------------------------------------------------- navigation */

	private cancelReply(): void {
		this.replyTimer?.();
		this.replyTimer = null;
		this.stopPlaying();
	}

	/* ------------------------------------------------------------ playing through */

	/** Calls off the next step of the record being played through, if it is. */
	private playTimer: (() => void) | null = null;

	/** Is the record being played through, one move at a time? */
	get playing(): boolean {
		return this.playTimer !== null;
	}

	/** The next move of the main line from `n`, if there is one. */
	private mainNext(n: SgfNode): SgfNode | null {
		const k = firstSaved(n);
		return k && getMove(k, this.w, this.h) ? k : null;
	}

	/**
	 * Can the record be played through here? On a locked board that is not a problem
	 * (playing a problem through would give its answer away), with moves to play.
	 */
	get playable(): boolean {
		return !this.edit && !this.problem && this.mainNext(this.start) !== null;
	}

	/**
	 * Play the main line through, a move every `PLAY_STEP` ms; or (`on` false) stop.
	 * From the board's resting position it starts at the first node and plays the whole
	 * line, so a resting point set partway along (a flag, a `move:` line) does not make it
	 * play only the rest. Started again after a pause, it carries on from where it stopped.
	 */
	playThrough(on: boolean): void {
		if (!on || !this.playable) {
			if (this.playing) {
				this.stopPlaying();
				this.emit();
			}
			return;
		}
		if (this.playing) return;
		// At rest: play the whole line from the start. Paused partway: carry on from there.
		const resume = this.cur !== this.home && this.mainNext(this.cur) !== null;
		this.goto(resume ? this.cur : this.start);
		const step = (): void => {
			const n = this.mainNext(this.cur);
			if (!n) {
				this.playTimer = null;
				this.emit();
				return;
			}
			this.cur = n;
			this.playTimer = this.mainNext(n) ? this.host.later(step, PLAY_STEP) : null;
			this.emit();
		};
		this.playTimer = this.host.later(step, PLAY_STEP);
		this.emit();
	}

	private stopPlaying(): void {
		this.playTimer?.();
		this.playTimer = null;
	}

	goto(n: SgfNode): void {
		this.cancelReply();
		if (n === this.cur) return;
		this.cur = n;
		this.burst = null;
		this.emit();
	}

	next(): void {
		const kids = this.cur.children;
		if (!kids.length) return;
		const remembered = this.lastChild.get(this.cur);
		this.goto(remembered && kids.includes(remembered) ? remembered : kids[0]);
	}

	prev(): void {
		const p = this.cur.parent;
		if (!p) return;
		this.lastChild.set(p, this.cur);
		this.goto(p);
	}

	first(): void {
		this.goto(this.start);
	}

	last(): void {
		let n = this.cur;
		while (n.children.length) n = n.children[0];
		this.goto(n);
	}

	/** Undo on a locked board: take back the last step, if anything was done on it at all. */
	stepBack(): void {
		if (this.canStepBack) this.prev();
	}

	/** Redo on a locked board: make again the step that was just taken back. */
	stepForth(): void {
		if (this.canStepForth) this.goto(this.lastChild.get(this.cur) as SgfNode);
	}

	/** Is there a step to take back? Only what was played from the resting position: never the record before it. */
	get canStepBack(): boolean {
		return this.belowHome(this.cur);
	}

	/** Is there a step that was just taken back, to make again? */
	get canStepForth(): boolean {
		const was = this.lastChild.get(this.cur);
		return !!was && this.cur.children.includes(was);
	}

	/**
	 * What the buttons beside a locked board may do. On a problem they take back what was
	 * played and make it again, and never step into the record (that would give its answer
	 * away). Any other board has nothing to keep to itself: they walk its record.
	 */
	get canGoBack(): boolean {
		return this.problem ? this.canStepBack : this.cur !== this.start && this.cur.parent !== null;
	}

	get canGoForth(): boolean {
		return this.problem ? this.canStepForth : this.cur.children.length > 0;
	}

	goBack(): void {
		if (this.canGoBack) this.prev();
	}

	goForth(): void {
		if (this.problem) this.stepForth();
		else this.next();
	}

	/** Step sideways to the previous or next variation of the current move. */
	sibling(d: number): void {
		const p = this.cur.parent;
		if (!p) return;
		const next = p.children[p.children.indexOf(this.cur) + d];
		if (next) this.goto(next);
	}

	/** How many moves of the line on the board were played while locked (and are not saved). */
	get playedMoves(): number {
		let k = 0;
		for (let n: SgfNode | null = this.cur; n; n = n.parent) if (n.temp) k++;
		return k;
	}

	/** Anything to undo with reset()? */
	get moved(): boolean {
		return this.cur !== this.home || this.scratch;
	}

	private dropScratch(): void {
		let n = this.cur;
		while (n.temp && n.parent) n = n.parent;
		this.cur = n;
		if (!this.scratch) return;
		eachNode(this.root, (node) => {
			if (node.children.some((c) => c.temp)) node.children = node.children.filter((c) => !c.temp);
		});
		this.scratch = false;
		this.treeRev++;
	}

	/** Back to the position the block shows at rest; scratch moves are thrown away. */
	reset(): void {
		this.cancelReply();
		this.dropScratch();
		this.cur = this.home;
		this.burst = null;
		this.reveal = false; // a fresh try
		this.solutionShown = null;
		this.lastChild = new WeakMap(); // (nothing to make again on a fresh try)
		this.emit();
	}

	/* ---------------------------------------------------------------- playing */

	/** A click on the board. `single`: (Shift held) with the territory tool, a stone's own chain alone goes dead or alive. */
	click(x: number, y: number, single = false): void {
		if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
		if (this.edit) this.editAt(x, y, single);
		else this.playAt(x, y);
	}

	/** Could a click here do something? (Used for the hover stone.) */
	canPlay(x: number, y: number): boolean {
		if (this.replyTimer !== null) return false;
		if (this.childAt(x, y)) return true;
		return this.position().board.legal(y * this.w + x, this.toPlay());
	}

	private childAt(x: number, y: number): SgfNode | undefined {
		return this.cur.children.find((c) => {
			const m = getMove(c, this.w, this.h);
			return m !== null && m.x === x && m.y === y;
		});
	}

	/** Locked board: play the position out. Nothing here is ever saved. */
	private playAt(x: number, y: number): void {
		if (this.replyTimer !== null) return;
		this.stopPlaying(); // (a move played: the record is not played on over it)
		let next = this.childAt(x, y);
		if (!next) {
			const color = this.toPlay();
			if (!this.position().board.legal(y * this.w + x, color)) return;
			next = newNode(this.cur, { [color === BLACK ? 'B' : 'W']: [xy2pt(x, y)] });
			next.temp = true;
			this.cur.children.push(next);
			this.scratch = true;
			this.treeRev++;
		}
		this.cur = next;
		this.emit();
		if (!next.temp) this.scheduleReply(next);
	}

	/** A saved line was followed: let it answer. */
	private scheduleReply(node: SgfNode): void {
		const mine = getMove(node, this.w, this.h);
		if (!mine) return;
		const replies = node.children.filter((c) => {
			const m = getMove(c, this.w, this.h);
			return !c.temp && m !== null && m.color !== mine.color;
		});
		if (!replies.length) return;
		const s = this.host.settings;
		const pick = s.reply === 'random' ? replies[Math.floor(Math.random() * replies.length)] : replies[0];
		const play = () => {
			this.replyTimer = null;
			if (this.cur !== node) return;
			this.cur = pick;
			this.emit();
		};
		if (s.replyDelay > 0) this.replyTimer = this.host.later(play, s.replyDelay);
		else play();
	}

	/* ------------------------------------------------------------------- undo */

	/** The state as it is. `label`: with the label tool's count (see countingLabels). */
	private capture(headerOnly: boolean, label = false): Snapshot {
		let saved = this.cur;
		while (saved.temp && saved.parent) saved = saved.parent;
		return {
			sgf: headerOnly ? null : serializeSgf(this.root),
			header: this.header.slice(),
			at: pathIndexes(saved),
			hasGame: this.hasGame,
			nextLabel: label ? this.nextLabel : undefined,
			waitingNo: this.waitingNo && this.attached(this.waitingNo.node) ? { at: pathIndexes(this.waitingNo.node), n: this.waitingNo.n } : null,
		};
	}

	/** Remember the state before a change. `headerOnly`: the change will not touch the game. */
	private snapshot(headerOnly = false): void {
		this.undoStack.push(this.capture(headerOnly));
		this.redoStack.length = 0;
		this.burst = null;
		// keep the pile bounded, in steps and in size, but never drop the newest step
		let chars = 0;
		for (let i = this.undoStack.length - 1; i > 0; i--) {
			chars += this.undoStack[i].sgf?.length ?? 0;
			if (this.undoStack.length - i >= UNDO_STEPS || chars > UNDO_CHARS) {
				this.undoStack.splice(0, i);
				break;
			}
		}
	}

	private restore(s: Snapshot): void {
		const headerChanged = s.header.join('\n') !== this.header.join('\n');
		this.header = s.header;
		this.opts = parseBlock(s.header.join('\n')).opts;
		if (s.sgf !== null) {
			const root = parseSgf(s.sgf)[0];
			if (root) {
				this.root = root;
				const [w, h] = boardSize(root);
				if (w !== this.w || h !== this.h) this.orientRoll = null;
				[this.w, this.h] = [w, h];
				this.cur = followIndexes(root, s.at);
				this.scratch = false;
			}
			this.dirtyTree = true;
		}
		if (headerChanged) this.dirtyHeader = true;
		this.hasGame = s.hasGame;
		if (s.nextLabel !== undefined) this.nextLabel = s.nextLabel;
		this.waitingNo = s.waitingNo ? { node: followIndexes(this.root, s.waitingNo.at), n: s.waitingNo.n } : null;
		this.burst = null;
		this.commit(true);
	}

	get canUndo(): boolean {
		return this.undoStack.length > 0;
	}

	get canRedo(): boolean {
		return this.redoStack.length > 0;
	}

	undo(): void {
		const s = this.undoStack.pop();
		if (!s) return;
		this.cancelReply();
		this.redoStack.push(this.capture(s.sgf === null, s.nextLabel !== undefined));
		this.restore(s);
	}

	redo(): void {
		const s = this.redoStack.pop();
		if (!s) return;
		this.cancelReply();
		this.undoStack.push(this.capture(s.sgf === null, s.nextLabel !== undefined));
		this.restore(s);
	}

	/**
	 * A label is about to be put down in the step just begun: the step remembers the label
	 * tool's count from before it (only the first label of a stroke), so that undoing the
	 * step counts the tool back too, and redoing it counts on again.
	 */
	private countingLabels(): void {
		const top = this.undoStack[this.undoStack.length - 1];
		if (top && top.nextLabel === undefined) top.nextLabel = this.nextLabel;
	}

	/* ---------------------------------------------------------------- editing */

	/** Note that something changed, ask for it to be saved, and redraw. */
	private commit(shape: boolean): void {
		if (shape) this.treeRev++;
		this.editRev++;
		this.findHome();
		this.host.requestSave(this);
		this.emit();
	}

	/**
	 * Record a change. `shape` says whether the tree looks different afterwards
	 * (as opposed to, say, a comment being typed).
	 */
	private changed(tree: boolean, header = false, shape = tree): void {
		if (tree) {
			this.dirtyTree = true;
			this.hasGame = true;
		}
		if (header) this.dirtyHeader = true;
		this.commit(shape);
	}

	/**
	 * Unlock or lock. Unlocking keeps the line on the board, moves played while locked
	 * included, unless `keepPlayed` is false: then those moves go, and editing starts
	 * where they began. Any other scratch work goes either way.
	 */
	setEdit(on: boolean, keepPlayed = true): void {
		if (on === this.edit || (on && this.cantEdit)) return;
		this.cancelReply();
		this.burst = null;
		this.typing = null;
		if (on) {
			let keep = false;
			if (keepPlayed) for (let n: SgfNode | null = this.cur; n; n = n.parent) if (n.temp) keep = true;
			if (keep) {
				this.snapshot(); // (taken while the line is still scratch, so undo removes it again)
				for (let n: SgfNode | null = this.cur; n; n = n.parent) delete n.temp;
			}
			const here = this.cur;
			this.dropScratch();
			// (discarded: where the moves played began, which dropping them leaves on the board)
			if (keepPlayed) this.cur = here;
			this.edit = true;
			if (keep) {
				this.changed(true);
				return;
			}
		} else {
			// Locking shows the board the way the note will show it from now on.
			this.edit = false;
			this.reveal = false;
			this.cur = this.home;
			// steps taken back while editing are not the solver's to make again
			this.lastChild = new WeakMap();
			this.host.requestSave(this, true);
		}
		this.emit();
	}

	setTool(tool: Tool): void {
		const before = this.tool;
		if (tool === 'label' && before !== 'label') this.nextLabel = this.freeLabel();
		if (isShape(tool)) this.shape = tool;
		else if (isLine(tool)) this.lineKind = tool;
		else if (isArea(tool)) this.areaKind = tool;
		this.tool = tool;
		// (the territory tool counts the position the moment it is taken up)
		if (tool !== 'territory') this.scored = null;
		else if (before !== 'territory') this.scoreOnPick();
		this.emit();
	}

	/** The count made when the territory tool was taken up, and where: see takeBackScore. */
	private scored: { step: Snapshot; node: SgfNode } | null = null;

	/** The territory tool taken up: the position counted at once (see countTerritory). */
	private scoreOnPick(): void {
		this.scored = null;
		if (!this.edit || !this.ready) return;
		const top = this.undoStack[this.undoStack.length - 1];
		this.countTerritory(-1, false);
		const step = this.undoStack[this.undoStack.length - 1];
		if (step && step !== top) this.scored = { step, node: this.cur };
	}

	/**
	 * Take back the count made when the territory tool was taken up, when nothing has been done
	 * since, there: the tool's palette gone round past it (H, or a click again on its button) only
	 * looked at it in passing.
	 */
	takeBackScore(): void {
		const s = this.scored;
		this.scored = null;
		if (!s || this.cur !== s.node || this.undoStack[this.undoStack.length - 1] !== s.step) return;
		this.undoStack.pop();
		this.restore(s.step);
	}

	/** The series the label tool counts in: a…, A… or 1…. */
	get labelStyle(): 'a' | 'A' | '1' {
		return /^\d+$/.test(this.nextLabel) ? '1' : /^[A-Z]$/.test(this.nextLabel) ? 'A' : 'a';
	}

	/** Count labels in another series, from its first label not on the board yet. */
	setLabelStyle(style: 'a' | 'A' | '1'): void {
		if (!this.edit) return;
		this.nextLabel = style;
		this.nextLabel = this.freeLabel();
		this.emit();
	}

	/** The next series: a… → A… → 1… → a…. */
	cycleLabelStyle(): void {
		const style = this.labelStyle;
		this.setLabelStyle(style === 'a' ? 'A' : style === 'A' ? '1' : 'a');
	}

	/** First label of the current series that is not on the board yet. */
	private freeLabel(): string {
		const used = new Set((this.cur.props.LB ?? []).map((v) => unescapeText(v.slice(3))));
		let s = /^\d+$/.test(this.nextLabel) ? '1' : /^[A-Z]$/.test(this.nextLabel) ? 'A' : 'a';
		for (let k = 0; k < 400 && used.has(s); k++) s = bumpLabel(s);
		return s;
	}

	private marked(pt: string): boolean {
		const p = this.cur.props;
		return MARKS.some((id) => points(p[id]).includes(pt)) || (p.LB ?? []).some((v) => v.slice(0, 2) === pt);
	}

	private editAt(x: number, y: number, single = false): void {
		const i = y * this.w + x;
		const pt = xy2pt(x, y);
		const cur = this.cur;
		const board = this.position().board;
		switch (this.tool) {
			case 'play': {
				let next = this.childAt(x, y);
				if (!next) {
					const color = this.toPlay();
					if (!board.legal(i, color)) return;
					this.snapshot();
					next = newNode(cur, { [color === BLACK ? 'B' : 'W']: [pt] });
					cur.children.push(next);
					this.takeNo(next);
					this.cur = next;
					this.changed(true);
				} else {
					this.goto(next);
				}
				return;
			}
			case 'black':
			case 'white': {
				const c = this.tool === 'black' ? BLACK : WHITE;
				this.snapshot();
				this.setStone(i, pt, board.g[i] === c ? 0 : c);
				this.changed(true);
				return;
			}
			case 'TR':
			case 'SQ':
			case 'CR':
			case 'MA': {
				this.snapshot();
				const had = points(cur.props[this.tool]).includes(pt);
				this.clearMarks(pt);
				if (!had) addPoint(cur, this.tool, pt);
				this.changed(true);
				return;
			}
			case 'label': {
				const had = (cur.props.LB ?? []).find((v) => v.slice(0, 2) === pt);
				if (!had && !this.nextLabel && !this.marked(pt)) return; // nothing to write, nothing to clear
				this.snapshot();
				this.clearMarks(pt);
				if (!had && this.nextLabel) {
					this.countingLabels();
					addPoint(cur, 'LB', pt + ':' + escapeText(this.nextLabel).replace(/:/g, '\\:'));
					this.nextLabel = bumpLabel(this.nextLabel);
				} else if (had) {
					// Taken off: the label put down last (the one the count is on from) is the next
					// again, so a slip is mended in one click; one from further back leaves the count.
					const text = unescapeText(had.slice(3));
					if (bumpLabel(text) === this.nextLabel && text !== this.nextLabel) {
						this.countingLabels();
						this.nextLabel = text;
					}
				}
				this.changed(true);
				return;
			}
			case 'LN':
			case 'AR':
				return; // (drawn from one point to another by dragging: see connect)
			case 'SL': {
				const sel = new Set(points(cur.props.SL));
				if (!sel.delete(pt)) sel.add(pt);
				this.snapshot();
				setPointList(cur, 'SL', sel);
				this.changed(true);
				return;
			}
			case 'DD': {
				const dim = new Set(this.dimmedAt(cur));
				if (!dim.delete(pt)) dim.add(pt);
				this.snapshot();
				this.setDimmed(dim);
				this.changed(true);
				return;
			}
			case 'TB':
			case 'TW': {
				// (a point is one side's territory or the other's, never both)
				const other = this.tool === 'TB' ? 'TW' : 'TB';
				const mine = new Set(points(cur.props[this.tool]));
				const theirs = new Set(points(cur.props[other]));
				if (!mine.delete(pt)) {
					mine.add(pt);
					theirs.delete(pt);
				}
				this.snapshot();
				setPointList(cur, this.tool, mine);
				setPointList(cur, other, theirs);
				this.changed(true);
				return;
			}
			case 'territory':
				// (clicked: the count made when the tool was taken up is kept now, see takeBackScore)
				this.scored = null;
				this.countTerritory(i, single);
				return;
			case 'erase': {
				if (!this.drawnOn(pt) && !board.g[i]) return;
				this.snapshot();
				if (!this.eraseDrawn(pt)) this.setStone(i, pt, 0);
				this.changed(true);
				return;
			}
		}
	}

	/**
	 * Draw a line or an arrow, whichever the tool is, from one point to another. Drawn again
	 * it goes away. It replaces whatever else joined the two points: SGF allows one.
	 */
	connect(x0: number, y0: number, x1: number, y1: number): void {
		const tool = this.tool;
		if (!this.edit || !isLine(tool) || (x0 === x1 && y0 === y1)) return;
		const inside = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < this.w && y < this.h;
		if (!inside(x0, y0) || !inside(x1, y1)) return;
		const a = xy2pt(x0, y0);
		const b = xy2pt(x1, y1);
		const cur = this.cur;
		// (a line is the same line either way round; an arrow is not the same arrow)
		const had = (cur.props[tool] ?? []).some((v) => v === `${a}:${b}` || (tool === 'LN' && v === `${b}:${a}`));
		this.snapshot();
		for (const id of ['LN', 'AR']) {
			const vals = cur.props[id];
			if (!vals) continue;
			const kept = vals.filter((v) => v !== `${a}:${b}` && v !== `${b}:${a}`);
			if (kept.length) cur.props[id] = kept;
			else delete cur.props[id];
		}
		if (!had) cur.props[tool] = [...(cur.props[tool] ?? []), `${a}:${b}`];
		this.changed(true);
	}

	/**
	 * Highlight, dim or mark as one side's territory, whichever the tool is, the rectangle
	 * between two points: the point the drag began on says which way, on when it was off, off
	 * when it was on (territory marked takes the other side's off). One undo step. (Territory
	 * worked out is not dragged: see countTerritory.)
	 */
	areaDrag(x0: number, y0: number, x1: number, y1: number): void {
		const tool = this.tool;
		if (!this.edit || !isArea(tool) || tool === 'territory') return;
		const cur = this.cur;
		const set = new Set(tool === 'DD' ? this.dimmedAt(cur) : points(cur.props[tool]));
		const other = tool === 'TB' ? 'TW' : tool === 'TW' ? 'TB' : null;
		const theirs = new Set(other ? points(cur.props[other]) : []);
		const on = !set.has(xy2pt(x0, y0));
		let change = false;
		for (let y = Math.max(0, Math.min(y0, y1)); y <= Math.min(this.h - 1, Math.max(y0, y1)); y++) {
			for (let x = Math.max(0, Math.min(x0, x1)); x <= Math.min(this.w - 1, Math.max(x0, x1)); x++) {
				const p = xy2pt(x, y);
				if (on !== set.has(p)) {
					if (on) set.add(p);
					else set.delete(p);
					change = true;
				}
				if (on && theirs.delete(p)) change = true;
			}
		}
		if (!change) return;
		this.snapshot();
		if (tool === 'DD') this.setDimmed(set);
		else setPointList(cur, tool, set);
		if (other) setPointList(cur, other, theirs);
		this.changed(true);
	}

	/**
	 * The territory tool, at point `i` (or, taken up, at none: -1): territory worked out, and
	 * written as TB and TW on the current position, whole, in one undo step (see territory.ts).
	 *
	 * The marks say which stones are dead: a stone on the other side's territory. A click on a
	 * stone makes it, and the stones of its colour it reaches through empty points, dead or alive
	 * again (`single`: its own chain alone). Otherwise (the tool taken up, or a click on an empty
	 * point) the position is counted: from the stones the marks have dead, or, with no marks
	 * yet, from a guess at the dead stones; marks made by hand go. Territory that runs out of
	 * the part of the board the locked board shows counts for nobody.
	 */
	private countTerritory(i: number, single: boolean): void {
		const { w, h, cur } = this;
		const grid = this.position().board.g;
		const owner = new Uint8Array(w * h);
		const index = (pt: string): number => {
			const x = coord(pt.charCodeAt(0));
			const y = coord(pt.charCodeAt(1));
			return x >= 0 && y >= 0 && x < w && y < h ? y * w + x : -1;
		};
		for (const [id, c] of [['TB', 1], ['TW', 2]] as const) {
			for (const pt of points(cur.props[id])) {
				const p = index(pt);
				if (p >= 0) owner[p] = c;
			}
		}
		let dead: Uint8Array;
		if (i >= 0 && grid[i]) {
			// (with no marks yet, every stone is alive until clicked)
			dead = deadFromMarks(grid, owner);
			const to = dead[i] ? 0 : 1;
			for (const p of single ? chainAt(grid, i, w, h) : relatedStones(grid, i, w, h)) dead[p] = to;
		} else if (cur.props.TB || cur.props.TW) {
			dead = deadFromMarks(grid, owner);
		} else {
			dead = guessDead(grid, w, h);
		}
		const resting = this.restingView();
		// What is not settled yet is estimated (see territoryMap), unless the game ended here, both
		// sides passing: then what neither closed off counts for nobody.
		const passed = (n: SgfNode | null): boolean => !!n && !!getMove(n, w, h)?.pass;
		const ended = passed(cur) && passed(cur.parent);
		const map = territoryMap(grid, dead, w, h, isFull(resting, w, h) ? null : resting, ended ? null : influence(grid, dead, w, h));
		const tb = new Set<string>();
		const tw = new Set<string>();
		for (let p = 0; p < map.length; p++) {
			if (map[p]) (map[p] === 1 ? tb : tw).add(xy2pt(p % w, Math.floor(p / w)));
		}
		const same = (id: 'TB' | 'TW', want: Set<string>): boolean => {
			const had = points(cur.props[id]);
			return had.length === want.size && had.every((pt) => want.has(pt));
		};
		if (same('TB', tb) && same('TW', tw)) return;
		this.snapshot();
		setPointList(cur, 'TB', tb);
		setPointList(cur, 'TW', tw);
		this.changed(true);
	}

	/** The points dimmed at a position: a DD holds from where it is set until another replaces it (DD[] ends it). */
	private dimmedAt(n: SgfNode): string[] {
		for (let a: SgfNode | null = n; a; a = a.parent) if (a.props.DD) return points(a.props.DD);
		return [];
	}

	/**
	 * Dim exactly these points from the current position on. What is written is the least
	 * that says so: nothing, when the position before already has just these in force.
	 */
	private setDimmed(want: Set<string>): void {
		const cur = this.cur;
		delete cur.props.DD;
		const before = new Set(this.dimmedAt(cur));
		const same = before.size === want.size && [...want].every((p) => before.has(p));
		if (!same) cur.props.DD = want.size ? compressPoints(want) : [''];
	}

	/** Is anything drawn on a point: a shape, a label, a highlight, territory, a line or an arrow that starts or ends there? */
	private drawnOn(pt: string): boolean {
		const p = this.cur.props;
		return (
			this.marked(pt) ||
			['SL', 'TB', 'TW'].some((id) => points(p[id]).includes(pt)) ||
			[...(p.LN ?? []), ...(p.AR ?? [])].some((v) => touches(v, pt))
		);
	}

	/** Take off what is drawn on a point (see drawnOn; dimming is not drawn on it). Whether there was any. */
	private eraseDrawn(pt: string): boolean {
		const cur = this.cur;
		let any = this.clearMarks(pt);
		for (const id of ['SL', 'TB', 'TW']) {
			const set = new Set(points(cur.props[id]));
			if (set.delete(pt)) {
				setPointList(cur, id, set);
				any = true;
			}
		}
		for (const id of ['LN', 'AR']) {
			const vals = cur.props[id];
			if (!vals) continue;
			const kept = vals.filter((v) => !touches(v, pt));
			if (kept.length === vals.length) continue;
			if (kept.length) cur.props[id] = kept;
			else delete cur.props[id];
			any = true;
		}
		return any;
	}

	/**
	 * Begin a click-drag paint stroke: the run of paint() calls that follows shares one undo
	 * step. The snapshot is taken on the first point that actually changes, so a stroke that
	 * paints nothing (every point already as the tool would leave it) adds no undo step.
	 */
	startStroke(): void {
		this.strokeOpen = false;
	}

	endStroke(): void {
		this.strokeOpen = false;
	}

	/**
	 * While editing: apply the current tool at a point as one dab of a click-drag stroke. Unlike
	 * a click it places rather than toggles, so a drag paints a run of points (the black tool
	 * dragged over a black stone leaves it black). Labels fill free points only; play never paints.
	 */
	paint(x: number, y: number): void {
		if (!this.edit) return;
		if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
		const i = y * this.w + x;
		const pt = xy2pt(x, y);
		const cur = this.cur;
		const board = this.position().board;
		const commit = (): void => {
			if (!this.strokeOpen) {
				this.snapshot();
				this.strokeOpen = true;
			}
		};
		switch (this.tool) {
			case 'black':
			case 'white': {
				const c = this.tool === 'black' ? BLACK : WHITE;
				if (board.g[i] === c) return; // already that colour
				commit();
				this.setStone(i, pt, c);
				this.changed(true);
				return;
			}
			case 'TR':
			case 'SQ':
			case 'CR':
			case 'MA': {
				if (points(cur.props[this.tool]).includes(pt)) return; // already has this mark
				commit();
				this.clearMarks(pt);
				addPoint(cur, this.tool, pt);
				this.changed(true);
				return;
			}
			case 'label': {
				if (this.marked(pt) || !this.nextLabel) return; // leave what is there; free points only
				commit();
				this.countingLabels();
				addPoint(cur, 'LB', pt + ':' + escapeText(this.nextLabel).replace(/:/g, '\\:'));
				this.nextLabel = bumpLabel(this.nextLabel);
				this.changed(true);
				return;
			}
			case 'erase': {
				if (!this.drawnOn(pt) && !board.g[i]) return;
				commit();
				if (!this.eraseDrawn(pt)) this.setStone(i, pt, 0);
				this.changed(true);
				return;
			}
		}
	}

	private clearMarks(pt: string): boolean {
		let any = false;
		for (const id of MARKS) if (removePoint(this.cur, id, pt)) any = true;
		if (removePoint(this.cur, 'LB', pt)) any = true;
		return any;
	}

	/** Make a point black, white or empty at the current node, using setup properties. */
	private setStone(i: number, pt: string, want: number): void {
		const cur = this.cur;
		// what the point would hold without this node's own setup stones
		const base = replay(pathTo(cur), this.w, this.h, true).board.g[i];
		removePoint(cur, 'AB', pt);
		removePoint(cur, 'AW', pt);
		removePoint(cur, 'AE', pt);
		if (want !== base) addPoint(cur, want === BLACK ? 'AB' : want === WHITE ? 'AW' : 'AE', pt);
	}

	/** Change who plays next from here. */
	/**
	 * The move whose stone can be dragged while editing: the current move, or, when that
	 * (and any before it) is a pass, the last stone played before the passes.
	 */
	get draggable(): SgfNode | null {
		let n: SgfNode | null = this.cur;
		while (n && getMove(n, this.w, this.h)?.pass) n = n.parent;
		const m = n ? getMove(n, this.w, this.h) : null;
		return n && m && !m.pass ? n : null;
	}

	/**
	 * The stone left showing at the draggable move's point when that stone is lifted during a
	 * drag: the position before the move, with this node's own setup stones applied, read at
	 * the move's point. So a stone sitting under the move in the SGF (a setup stone on the same
	 * point) becomes visible while the move's stone is dragged away. 0 when nothing is under it.
	 */
	underStone(): number {
		const n = this.draggable;
		const m = n ? getMove(n, this.w, this.h) : null;
		if (!n || !m || m.pass || !n.parent) return 0;
		const g = replay(pathTo(n.parent), this.w, this.h).board.g.slice();
		const put = (id: string, c: number): void => {
			for (const pt of points(n.props[id])) {
				const x = coord(pt.charCodeAt(0));
				const y = coord(pt.charCodeAt(1));
				if (x >= 0 && y >= 0 && x < this.w && y < this.h) g[y * this.w + x] = c;
			}
		};
		put('AE', 0);
		put('AB', BLACK);
		put('AW', WHITE);
		return g[m.y * this.w + m.x];
	}

	/**
	 * While editing: put the stone of the draggable move (see above) on another point. The
	 * moves after it stay as they are. Refused (false) where that move could not have been
	 * played, or where another variation already plays there.
	 */
	moveCurrent(x: number, y: number): boolean {
		const cur = this.edit ? this.draggable : null;
		const m = cur ? getMove(cur, this.w, this.h) : null;
		if (!cur || !m || m.pass || !cur.parent) return false;
		if (x < 0 || y < 0 || x >= this.w || y >= this.h || (m.x === x && m.y === y)) return false;
		const playsThere = (n: SgfNode): boolean => {
			const k = getMove(n, this.w, this.h);
			return !!k && !k.pass && k.x === x && k.y === y;
		};
		if (cur.parent.children.some((c) => c !== cur && playsThere(c))) return false;
		const before = replay(pathTo(cur.parent), this.w, this.h).board;
		if (!before.legal(y * this.w + x, m.color)) return false;
		this.cancelReply();
		this.snapshot();
		cur.props[m.color === BLACK ? 'B' : 'W'] = [xy2pt(x, y)];
		this.changed(true);
		return true;
	}

	/**
	 * While editing: a pass for the side to play, as a move of the record (`B[]` or `W[]`).
	 * A pass already saved there is followed rather than added again.
	 */
	pass(): void {
		if (!this.edit) return;
		const color = this.toPlay();
		const there = this.cur.children.find((c) => {
			const m = getMove(c, this.w, this.h);
			return !!m && m.pass && m.color === color;
		});
		if (there) {
			this.goto(there);
			return;
		}
		this.cancelReply();
		this.snapshot();
		const next = newNode(this.cur, { [color === BLACK ? 'B' : 'W']: [''] });
		this.cur.children.push(next);
		this.takeNo(next);
		this.cur = next;
		this.changed(true);
	}

	/** The game's details (players, ranks, komi…), as its root has them: id → text. */
	gameInfo(): Record<string, string> {
		const out: Record<string, string> = {};
		for (const [id] of GAME_INFO) out[id] = getText(this.root, id);
		return out;
	}

	/** While editing: change the game's details. Empty text takes a property away. One undo step. */
	setGameInfo(info: Record<string, string>): void {
		if (!this.edit) return;
		const was = this.gameInfo();
		const ids = GAME_INFO.map(([id]) => id).filter((id) => id in info && info[id].trim() !== was[id]);
		if (!ids.length) return;
		this.snapshot();
		for (const id of ids) setText(this.root, id, info[id].trim());
		this.changed(true);
	}

	togglePlayer(): void {
		this.snapshot();
		this.cur.props.PL = [this.toPlay() === BLACK ? 'W' : 'B'];
		this.changed(true);
	}

	/** Who plays next from here. */
	setPlayer(color: Color): void {
		if (this.toPlay() !== color) this.togglePlayer();
	}

	/** Is the node still part of the game (not deleted with a move before it)? */
	private attached(node: SgfNode): boolean {
		let n = node;
		for (; n.parent; n = n.parent) if (!n.parent.children.includes(n)) return false;
		return n === this.root;
	}

	/** The number a move shows: its place in the count, or in its variation's (see variationBase). */
	private shownNo(node: SgfNode): number {
		let no = 0;
		for (const n of pathTo(node)) if (getMove(n, this.w, this.h)) no = nextMoveNo(n, no);
		return no - (this.variationBase(node) ?? 0);
	}

	/** The move after this one, where the game goes on with one. */
	private get nextMove(): SgfNode | null {
		const next = this.cur.children[0];
		return next && getMove(next, this.w, this.h) ? next : null;
	}

	/** What a move added here is called when nothing says otherwise. */
	private usualNo(): number {
		const no = this.position().moveNo + 1;
		if (!this.cur.children.length) return no - (this.variationBase() ?? 0);
		// (beside what is there it starts a variation, or goes on in one: counted as that)
		return no - (this.variationBase(newNode(this.cur, { B: [''] })) ?? 0);
	}

	/**
	 * The number of the next move from here, as the board shows it: of the move after this
	 * one or, where there is none yet, of the one to be played.
	 */
	get nextNo(): number {
		const next = this.nextMove;
		if (next) return this.shownNo(next);
		return this.waitingNo?.node === this.cur ? this.waitingNo.n : this.usualNo();
	}

	/**
	 * While editing: the next move from here is number `n`, and the moves after it count on
	 * from there. For a board whose stones stand for the first fifty moves of a game, say,
	 * whose record starts at move 51. The number is the move's own in the game (MN[], as SGF
	 * has it), so the figure, the move tree and other programs count the same way; a number
	 * that is the one the count gives anyway takes it off again. Where no move comes after
	 * this one yet, the number waits for the one played here next.
	 */
	setNextNo(n: number): void {
		if (!this.edit || !(n > 0) || n === this.nextNo) return;
		const next = this.nextMove;
		if (!next) {
			this.waitingNo = { node: this.cur, n };
			this.emit();
			return;
		}
		this.snapshot();
		delete next.props.MN;
		if (n !== this.shownNo(next)) next.props.MN = [String(n)];
		this.changed(true);
	}

	/** A move just added while editing takes the number that waited for it (see setNextNo). */
	private takeNo(next: SgfNode): void {
		const w = this.waitingNo;
		if (!w || w.node !== next.parent) return;
		this.waitingNo = null;
		if (w.n !== this.shownNo(next)) next.props.MN = [String(w.n)];
	}

	/** The mark set directly on the current move (not inherited, not guessed from a comment). */
	ownMark(): Status {
		return this.cur.props.TE ? 'correct' : this.cur.props.BM ? 'incorrect' : null;
	}

	/** Mark the line through the current move as right or wrong. Asking twice clears the mark. */
	mark(status: Status): void {
		if (this.cur === this.root) return;
		this.snapshot();
		const same = this.ownMark() === status;
		delete this.cur.props.TE;
		delete this.cur.props.BM;
		if (!same && status === 'correct') this.cur.props.TE = ['1'];
		if (!same && status === 'incorrect') this.cur.props.BM = ['1'];
		this.changed(true);
	}

	/** Set the comment of the current move. A run of typing on one move is a single undo step. */
	setComment(text: string): void {
		const cur = this.cur;
		const next = text.replace(/\r\n?/g, '\n');
		const before = getText(cur, 'C');
		if (before === next) return;
		if (this.burst !== cur) {
			this.snapshot();
			this.burst = cur;
		}
		this.typing = cur;
		const mark = nodeMark(cur);
		setText(cur, 'C', next);
		// typing only redraws the tree when a comment appears, disappears or changes a verdict
		this.changed(true, false, !before !== !next || nodeMark(cur) !== mark);
	}

	/** The typing is over: the edit was written, the comment box left, or the panel turned to another board. */
	doneTyping(): void {
		if (!this.typing) return;
		this.typing = null;
		this.emit();
	}

	/**
	 * Is the comment under the board the one being typed? Then the board shows it as plain
	 * text: it changes on every keystroke, and rendering its markdown each time jittered the
	 * board's height. Until the comment is touched it keeps its markdown, unlocked or not.
	 * (On the opening position a "caption:" line is shown instead of the comment.)
	 */
	typingCaption(): boolean {
		return this.edit && this.typing === this.cur && !(this.cur === this.home && this.opts.caption !== undefined);
	}

	/** Remove the current move and everything after it. */
	deleteNode(): void {
		const p = this.cur.parent;
		if (!p) return;
		// A "move:" line that opens the board on a position being deleted (this one, or one
		// after it) goes with it. Left behind, its number would pick out whatever position
		// comes to stand there in a sequence built later, and the flag would seem to come
		// back. ("move: end" names no position, so it stays.)
		let dropsStart = false;
		if (this.hasStart && !/^(last|end)$/i.test((this.opts.move ?? '').trim())) {
			for (let a: SgfNode | null = this.home; a; a = a.parent) if (a === this.cur) dropsStart = true;
		}
		this.snapshot(); // (the tree and the option lines, so one undo brings both back)
		p.children.splice(p.children.indexOf(this.cur), 1);
		this.cur = p;
		if (dropsStart) {
			this.header = setOption(this.header, 'move', null);
			delete this.opts.move;
		}
		this.changed(true, dropsStart);
	}

	/**
	 * Point the links in this game's comments, and the "sgf:" line naming the file the game
	 * is kept in, at files that were renamed: `fix` gives a comment's new text, `ref` the
	 * "sgf:" value's new form (null: unchanged). The steps kept for undo and redo are mended
	 * the same way, so a step back never brings a broken link back; this is no undo step of
	 * its own. Returns whether anything changed, which is then saved like any edit.
	 */
	relink(fix: (comment: string) => string, ref: (value: string) => string | null): boolean {
		let tree = false;
		eachNode(this.root, (n) => {
			const v = n.props.C;
			if (!v?.length) return;
			const plain = unescapeText(v[0]);
			const next = fix(plain);
			if (next === plain) return;
			setText(n, 'C', next);
			tree = true;
		});
		const was = this.opts.sgf;
		const now = was ? ref(was) : null;
		const header = now !== null && now !== was;
		if (header) {
			this.header = this.header.map((line) => relinkOptionLine(line, ref));
			this.opts.sgf = now;
			this.fileRef = now; // (what a reload goes by to find the file)
		}
		if (!tree && !header) return false;
		for (const s of [...this.undoStack, ...this.redoStack]) {
			if (s.sgf !== null) s.sgf = rewriteComments(s.sgf, fix);
			s.header = s.header.map((line) => relinkOptionLine(line, ref));
		}
		this.changed(tree, header, false);
		return true;
	}

	/**
	 * The file this board shows in a tab of its own (`fileView`) was renamed or moved, to `to`:
	 * the board goes on with it there just as it was (the move it is at, undo and redo, an edit
	 * still to be written). Reading and writing go by the new path, and the "sgf:" line names
	 * it, in the steps kept for undo and redo too. (Boards in notes follow their "sgf:" lines,
	 * which are rewritten for them: see `relink`.)
	 */
	fileViewMoved(to: string): void {
		const from = this.fileRef;
		const ref = (value: string): string | null => (value === from ? to : null);
		const mend = (lines: string[]): string[] => lines.map((line) => relinkOptionLine(line, ref));
		this.header = mend(this.header);
		this.body = mend(this.body.split('\n')).join('\n');
		for (const s of [...this.undoStack, ...this.redoStack]) s.header = mend(s.header);
		if (this.opts.sgf === from) this.opts.sgf = to;
		this.fileRef = to;
		this.filePath = to;
		this.notePath = to;
		this.link = to;
	}

	/** Can the current variation move up a place? */
	get canPromote(): boolean {
		for (let n = this.cur; n.parent; n = n.parent) if (n.parent.children.indexOf(n) > 0) return true;
		return false;
	}

	/** Move the current variation one place towards being the main line. */
	promote(): void {
		let n = this.cur;
		while (n.parent && n.parent.children.indexOf(n) === 0) n = n.parent;
		const p = n.parent;
		if (!p) return;
		this.snapshot();
		const k = p.children.indexOf(n);
		p.children[k] = p.children[k - 1];
		p.children[k - 1] = n;
		this.changed(true);
	}

	private setHeader(key: string, value: string | null): void {
		this.snapshot(true);
		this.header = setOption(this.header, key, value);
		if (value === null) delete this.opts[key];
		else this.opts[key] = value;
		this.changed(false, true);
	}

	/** Judge the moves played on this board, or stop judging them. */
	setProblem(on: boolean): void {
		if (on === this.problem) return;
		this.setHeader('problem', on ? 'yes' : null);
	}

	/** Does the block ask for the board to be shown turned, mirrored or recoloured at random? */
	get randomized(): boolean {
		return parseBool(this.opts.randomize) === true;
	}

	/**
	 * How the locked board is shown, when it is randomized: decided the first time it is
	 * asked for (the board being shown), then kept for as long as this board lives.
	 * While editing the board is always shown as recorded.
	 */
	get orientation(): Orient | null {
		if (this.edit || !this.randomized || !this.ready) return null;
		return (this.orientRoll ??= rollOrient(this.w, this.h));
	}

	/**
	 * A look of this board's own: an option line such as "coords: off" (see LOOKS in
	 * ui/lookmenu.ts), or null to take the line out and look as the settings say. One undo step.
	 */
	setLook(key: string, value: string | null): void {
		if ((this.opts[key] ?? null) === value) return;
		this.setHeader(key, value);
	}

	/** Show the locked board turned, mirrored and recoloured at random, or as recorded. */
	setRandomize(on: boolean): void {
		if (on === this.randomized) return;
		this.setHeader('randomize', on ? 'on' : null);
	}

	/** Is the locked board a numbered figure rather than the starting position? */
	get figure(): boolean {
		const n = this.numbers;
		return n !== null && !n.off;
	}

	/** Show the main line as a numbered figure when locked, or (off) go back to how it was. */
	setFigure(on: boolean): void {
		if (on === this.figure) return;
		// what the line said before comes back: a range written by hand when the figure
		// is switched on again, a "numbers: off" when it is switched off
		const now = this.opts.numbers;
		if (on) {
			this.plainWas = now ?? null;
			this.setHeader('numbers', this.figureWas);
		} else {
			if (now) this.figureWas = now;
			this.setHeader('numbers', this.plainWas);
		}
	}

	/**
	 * Flip the board over or turn it a quarter, for good: every point of the game goes to
	 * where it lies on the board turned (see turn.ts), moves tried out on it included, and
	 * the part of it that is shown (a "view:" line) turns with it. A board that is not
	 * square and is turned a quarter changes its size (and its "size:" line, if it has one).
	 * One step to undo. Is there anything to turn? (An empty square board has nothing.)
	 */
	turn(how: Turn): boolean {
		if (!this.ready || this.error) return false;
		const [w, h] = [this.w, this.h];
		const [nw, nh] = turnedSize(how, w, h);
		const view = this.opts.view === undefined ? undefined : turnView(this.opts.view, how, w, h);
		const size = nw !== w && parseSize(this.opts.size) ? `${nw}x${nh}` : undefined;
		// (a board on a file has its game there, not in its block)
		const game = this.hasGame || this.fileRef !== null;
		if (!game && view === this.opts.view && size === undefined) return false;
		this.cancelReply();
		this.snapshot();
		eachNode(this.root, (n) => turnNode(n, how, w, h));
		if (nw !== w) {
			this.root.props.SZ = [`${nw}:${nh}`];
			[this.w, this.h] = [nw, nh];
			// (a board that changed shape can not keep a turn it was shown with that would not fit it)
			this.orientRoll = null;
		}
		let header = false;
		for (const [key, value] of [['view', view], ['size', size]] as const) {
			if (value === undefined || value === this.opts[key]) continue;
			this.header = setOption(this.header, key, value);
			this.opts[key] = value;
			header = true;
		}
		this.changed(game, header, true);
		return true;
	}

	/** Choose the part of the board that is shown while locked (null: back to the default). */
	setCrop(rect: Rect | null): void {
		this.setHeader('view', rect === null ? null : isFull(rect, this.w, this.h) ? 'full' : formatRect(rect, this.w, this.h));
	}

	/* ----------------------------------------------------------------- saving */

	/** The block body as it should be written to the note. */
	blockBody(): string {
		// a board on a file never puts its game in the note
		if (this.fileRef) return composeBlock(this.header, this.rest, null, null);
		let game: string | null = null;
		if (this.hasGame) {
			// a game that has not changed stays exactly as it was written
			game = !this.dirtyTree && this.range ? this.rest.slice(this.range[0], this.range[1]) : serializeSgf(this.root);
		}
		return composeBlock(this.header, this.rest, game, this.range);
	}

	/** The note now holds `body`: take note of where our game sits in it. */
	wrote(body: string): void {
		this.body = body;
		const block = parseBlock(body);
		this.rest = block.rest;
		this.range = !this.fileRef && this.hasGame ? (block.games[this.gameNumber() - 1] ?? null) : null;
	}

	/** We are about to write `body` into the note ourselves. Returns the record, for taking it back. */
	expecting(body: string, now: number): { text: string; at: number } {
		const entry = { text: squash(body), at: now };
		this.written.push(entry);
		if (this.written.length > 12) this.written.shift();
		return entry;
	}

	/** When we wrote this text (white space removed) ourselves, if that was after `since`; otherwise 0. */
	wroteAt(loose: string, since: number): number {
		for (let i = this.written.length - 1; i >= 0; i--) {
			const w = this.written[i];
			if (w.at < since) break;
			if (w.text === loose) return w.at;
		}
		return 0;
	}

	/** When we last wrote to the note ourselves (0: never). */
	get lastWrite(): number {
		return this.written.length ? this.written[this.written.length - 1].at : 0;
	}

	/** The game as it should be written to its SGF file. */
	gameText(): string {
		return serializeSgf(this.root);
	}
}
