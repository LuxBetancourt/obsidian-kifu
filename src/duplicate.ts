/**
 * A copy of a board that starts where the original's game ends: the position at the end of its
 * main line, put down as setup stones, with the original's look. The moves stay behind, so the
 * copy is a starting position to go on from (the command "Duplicate board as starting position").
 */

import { replay, toPlay } from './goban';
import { composeBlock, parseBlock, setOption } from './options';
import { BLACK, SgfNode, WHITE, newNode, serializeSgf, xy2pt } from './sgf';

/**
 * Option lines that are about the game rather than its look: where it comes from (sgf, game),
 * its size before it has any SGF (the copy's SGF says it), and its moves (the position shown,
 * their numbers, whether they are judged). The copy goes without them.
 */
const GAME_LINES = ['sgf', 'game', 'size', 'move', 'numbers', 'problem'];

/** The main line, from the root to its end. Moves only tried out on a locked board are not part of it. */
export function mainLine(root: SgfNode): SgfNode[] {
	const path = [root];
	for (let n = root.children.find((c) => !c.temp); n; n = n.children.find((c) => !c.temp)) path.push(n);
	return path;
}

/**
 * A game holding only the position at the end of the main line of `root` (a board w × h): its
 * stones as AB and AW, captures taken off; and PL when the player to move there is not the one
 * the stones alone would give (White after stones that are all Black, as after handicap stones,
 * otherwise Black).
 */
export function startingPosition(root: SgfNode, w: number, h: number): string {
	const path = mainLine(root);
	const { board } = replay(path, w, h);
	const black: string[] = [];
	const white: string[] = [];
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const c = board.g[y * w + x];
			if (c === BLACK) black.push(xy2pt(x, y));
			else if (c === WHITE) white.push(xy2pt(x, y));
		}
	}
	const props: Record<string, string[]> = { GM: ['1'], FF: ['4'], CA: ['UTF-8'], SZ: [w === h ? String(w) : `${w}:${h}`] };
	if (black.length) props.AB = black;
	if (white.length) props.AW = white;
	const copy = newNode(null, props);
	const next = toPlay(path[path.length - 1], w, h);
	if (toPlay(copy, w, h) !== next) copy.props.PL = [next === WHITE ? 'W' : 'B'];
	return serializeSgf(copy);
}

/**
 * The body of the copy of a block whose game is `root` (a board w × h): the block's option lines,
 * but for those about the game, and then the starting position.
 */
export function duplicateBody(body: string, root: SgfNode, w: number, h: number): string {
	let header = parseBlock(body).header;
	for (const key of GAME_LINES) header = setOption(header, key, null);
	return composeBlock(header, '', startingPosition(root, w, h), null);
}

/**
 * The body of an empty board to go beside a block's (the command "Add a board beside"): the
 * block's option lines, but for those about the game, so that it looks the same; and a board of
 * the same size, `size` (w × h; null: the block's own `size:` line, if it has one, says it), with
 * a `size:` line where that is not `usual`, the size a board has without one.
 */
export function emptyBody(body: string, size: [number, number] | null, usual: number): string {
	let header = parseBlock(body).header;
	for (const key of GAME_LINES) if (key !== 'size' || size) header = setOption(header, key, null);
	if (size && (size[0] !== usual || size[1] !== usual)) header = setOption(header, 'size', size[0] === size[1] ? String(size[0]) : `${size[0]}x${size[1]}`);
	return composeBlock(header, '', null, null);
}

/** A board's text without the blank lines at its start and end (which, beside another board, go with the `---` line: see boardSpans). */
export const trimBlank = (body: string): string => body.replace(/^(?:[ \t]*\n)+/, '').replace(/(?:\n[ \t]*)+$/, '').replace(/^[ \t]+$/, '');
