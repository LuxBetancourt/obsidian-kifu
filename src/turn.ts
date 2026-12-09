/**
 * Flipping a board over or turning it a quarter, for good: the game itself is rewritten, every
 * point of it moved to where it lies on the board flipped or turned. (Unlike "randomize: on",
 * which only shows a board another way round each time: see orient.ts.)
 */

import { SgfNode, coord, xy2pt } from './sgf';
import { Rect, formatRect, isFull, namedView, parseView, viewName } from './options';

/** Left to right, top to bottom, a quarter clockwise, a quarter counterclockwise. */
export type Turn = 'flip-h' | 'flip-v' | 'cw' | 'ccw';

const quarter = (how: Turn): boolean => how === 'cw' || how === 'ccw';

/** The size of a board of `w` by `h` once turned. */
export function turnedSize(how: Turn, w: number, h: number): [number, number] {
	return quarter(how) ? [h, w] : [w, h];
}

/** Where the point (x, y) of a board of `w` by `h` lies once the board is turned. */
export function turnXY(how: Turn, x: number, y: number, w: number, h: number): [number, number] {
	if (how === 'flip-h') return [w - 1 - x, y];
	if (how === 'flip-v') return [x, h - 1 - y];
	// (clockwise, the left side comes to the top: the bottom left corner to the top left)
	if (how === 'cw') return [h - 1 - y, x];
	return [y, w - 1 - x];
}

/** A point as SGF writes it ("pd"), turned. One that is not on the board (a pass written "tt", say) stays. */
function turnPt(how: Turn, pt: string, w: number, h: number): string {
	if (pt.length !== 2) return pt;
	const x = coord(pt.charCodeAt(0));
	const y = coord(pt.charCodeAt(1));
	if (x < 0 || y < 0 || x >= w || y >= h) return pt;
	const [nx, ny] = turnXY(how, x, y, w, h);
	return xy2pt(nx, ny);
}

/** The moves. */
const MOVES = ['B', 'W'];
/** Lists of points, where "aa:cc" is a rectangle of them. */
const LISTS = ['AB', 'AW', 'AE', 'TR', 'SQ', 'CR', 'MA', 'SL', 'DD', 'TB', 'TW', 'VW', 'L', 'M'];
/** A point and a text ("pd:A"). */
const LABELS = ['LB'];
/** Two points, from one to the other ("aa:cc" is a line here, not a rectangle). */
const PAIRS = ['LN', 'AR'];

/** Turn every point written in one node of a game on a board of `w` by `h`. */
export function turnNode(node: SgfNode, how: Turn, w: number, h: number): void {
	const p = node.props;
	const pt = (s: string): string => turnPt(how, s, w, h);
	for (const id of MOVES) if (p[id]) p[id] = p[id].map(pt);
	for (const id of LISTS) {
		if (!p[id]) continue;
		p[id] = p[id].map((v) => {
			if (v.length !== 5 || v[2] !== ':') return pt(v);
			// a rectangle: its corners turned are corners still, though not the same two
			const [a, b] = [pt(v.slice(0, 2)), pt(v.slice(3))];
			if (a === v.slice(0, 2) && b === v.slice(3)) return v;
			const [x0, x1] = [coord(a.charCodeAt(0)), coord(b.charCodeAt(0))];
			const [y0, y1] = [coord(a.charCodeAt(1)), coord(b.charCodeAt(1))];
			return xy2pt(Math.min(x0, x1), Math.min(y0, y1)) + ':' + xy2pt(Math.max(x0, x1), Math.max(y0, y1));
		});
	}
	for (const id of LABELS) if (p[id]) p[id] = p[id].map((v) => (v[2] === ':' ? pt(v.slice(0, 2)) + v.slice(2) : v));
	for (const id of PAIRS) if (p[id]) p[id] = p[id].map((v) => (v.length === 5 && v[2] === ':' ? pt(v.slice(0, 2)) + ':' + pt(v.slice(3)) : v));
}

/** A part of the board, turned with it. */
export function turnRect(how: Turn, r: Rect, w: number, h: number): Rect {
	const [ax, ay] = turnXY(how, r.x0, r.y0, w, h);
	const [bx, by] = turnXY(how, r.x1, r.y1, w, h);
	return { x0: Math.min(ax, bx), y0: Math.min(ay, by), x1: Math.max(ax, bx), y1: Math.max(ay, by) };
}

/**
 * What a "view:" line says once the board of `w` by `h` is turned: the same part of the
 * board, where it lies now. A part that is named ("top-right", "left 7") keeps a name where
 * a name says exactly that part of the turned board ("bottom-right", "top 7"); otherwise its
 * corners are written out. "full", "auto" and what is not understood stay as they are.
 */
export function turnView(spec: string, how: Turn, w: number, h: number): string {
	const now = parseView(spec, w, h);
	if (now === null || now === 'full' || now === 'auto') return spec;
	const [nw, nh] = turnedSize(how, w, h);
	const rect = turnRect(how, now, w, h);
	const named = namedView(spec);
	if (named) {
		const flip = (v: number): number => (v === 1 ? -1 : v === -1 ? 1 : v);
		const [ax, ay] = named.anchor;
		const anchor: [number, number] = how === 'flip-h' ? [flip(ax), ay] : how === 'flip-v' ? [ax, flip(ay)] : how === 'cw' ? [flip(ay), ax] : [ay, flip(ax)];
		const name = viewName(anchor);
		// (columns by rows: turned a quarter, the columns are the rows)
		const [n1, n2] = quarter(how) && named.n2 ? [named.n2, named.n1] : [named.n1, named.n2];
		const said = name && name + (n1 ? ' ' + n1 + (n2 ? 'x' + n2 : '') : '');
		const there = said ? parseView(said, nw, nh) : null;
		if (said && there && typeof there !== 'string' && there.x0 === rect.x0 && there.y0 === rect.y0 && there.x1 === rect.x1 && there.y1 === rect.y1) return said;
	}
	return isFull(rect, nw, nh) ? 'full' : formatRect(rect, nw, nh);
}
