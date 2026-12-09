/** Plugin-wide defaults. A board uses these unless its own block says otherwise. */

import type { ArrowStyle, Highlight } from './ui/boardsvg';

export interface KifuSettings {
	/** The language of the plugin's texts: 'auto' (Obsidian's) or one of LANGUAGES (src/i18n.ts). */
	language: string;
	/** 1 = 100 %. Per board: `scale:`. */
	scale: number;
	/** White paper with black ink, or the colours of the current theme. Per board: `style:`. */
	style: 'paper' | 'theme';
	/** Coordinates beside the board's edges (the real ones, where the part shown has any). Per board: `coords:`. */
	coords: boolean;
	/** What a board shows when it has no `view:` line. */
	view: 'auto' | 'full';
	/** Number the moves as a position is played out. Per board: `numbers:`. */
	numberPlayed: boolean;
	/** A thin ring round the stone of the move just played, numbered or not, at rest too. Per board: `last:`. */
	lastMove: boolean;
	/** Per board: `align:`. */
	align: 'left' | 'center' | 'right';
	/** Size of a board that has no SGF yet. Per board: `size:`. */
	boardSize: number;
	/** Show the comment of the current move under the board. Per board: `comments:`. */
	showComments: boolean;
	/** How a highlighted point (SGF "SL") looks: a light grey cell, a striped one (with or without a border round the region, still or sliding), or a small square. Per board: `highlight:`. */
	highlight: Highlight;
	/** How arrows (SGF "AR") look: a filled head, an open one, or a double line. Per board: `arrows:`. */
	arrows: ArrowStyle;
	/** How the saved lines answer when one has several replies. */
	reply: 'first' | 'random';
	/** Pause before the reply is played, in milliseconds. */
	replyDelay: number;
	/** Where the move tree panel opens: a sidebar, or a pane beside the note. */
	treePlace: 'right' | 'left' | 'main';
	/** Bring the move tree panel forward when a board is unlocked (and put back what was there when it is locked). */
	revealPanel: boolean;
	/** Moves played on a locked board, when it is unlocked: ask whether to keep them, or discard them without asking. */
	playedMoves: 'ask' | 'discard';
	/** The keys of an unlocked board given other keys than the usual ones, by action (see keys.ts). */
	keys: Record<string, string>;
	/** While a problem is locked, the panel shows only the moves played, not the saved answers. */
	hideAnswers: boolean;
	/** A board whose block does not say takes itself for a problem when it reads as one (see Session.problem). */
	autoProblem: boolean;
	/** The name of the secret (in Obsidian's secret storage) holding a goproblems.com API token; '' for none. */
	goproblemsKey: string;
	/** After an update, show what is new in it. */
	whatsNew: boolean;
	/** The version whose news were last shown (or that was installed): '' before there was any. */
	seenVersion: string;
	/**
	 * A fresh install whose user has not used a lock yet: the first click on a locked board says
	 * what the lock is for, once (see the plugin's unlockHint).
	 */
	unlockHint: boolean;
}

export const DEFAULT_SETTINGS: KifuSettings = {
	language: 'auto',
	scale: 1,
	style: 'paper',
	coords: false,
	view: 'auto',
	numberPlayed: true,
	lastMove: true,
	align: 'center',
	boardSize: 19,
	showComments: true,
	highlight: 'grey',
	arrows: 'filled',
	reply: 'random',
	replyDelay: 350,
	treePlace: 'right',
	revealPanel: true,
	playedMoves: 'ask',
	keys: {},
	hideAnswers: true,
	autoProblem: true,
	goproblemsKey: '',
	whatsNew: true,
	seenVersion: '',
	unlockHint: false,
};

/** Pixels between two lines at 100 % scale. */
export const BASE_CELL = 24;

export const BLOCK_LANG = 'kifu';
export const VIEW_TYPE = 'kifu-tree';

/**
 * How long a block we have just rewritten has to be drawn again and reclaim its
 * board's state. (A reading pane beside an editor follows it with some delay.)
 */
export const HANDBACK = 5000;
