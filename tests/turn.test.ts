// Flipping a board over and turning it a quarter: the game rewritten that way round.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Session, Host } from '../src/session';
import { DEFAULT_SETTINGS } from '../src/config';
import { parseSgf, serializeSgf } from '../src/sgf';
import { Turn, turnNode, turnView, turnXY, turnedSize } from '../src/turn';

const host = (): Host => ({
	settings: { ...DEFAULT_SETTINGS, reply: 'first' as const, replyDelay: 0 },
	requestSave() {},
	later(fn: () => void, ms: number) {
		const id = setTimeout(fn, ms);
		return () => clearTimeout(id);
	},
});
const make = (body: string): Session => new Session(host(), 'note.md', body);
const ALL: Turn[] = ['flip-h', 'flip-v', 'cw', 'ccw'];
/** One node's worth of SGF, turned. */
const turned = (sgf: string, how: Turn, w = 19, h = 19): string => {
	const root = parseSgf(sgf)[0];
	turnNode(root, how, w, h);
	return serializeSgf(root);
};

test('where a point lies on the board flipped over or turned a quarter', () => {
	// the top left corner of a 19x19, and a point off the middle (Q16 is [15, 3])
	assert.deepEqual(ALL.map((how) => turnXY(how, 0, 0, 19, 19)), [[18, 0], [0, 18], [18, 0], [0, 18]]);
	assert.deepEqual(ALL.map((how) => turnXY(how, 15, 3, 19, 19)), [[3, 3], [15, 15], [15, 15], [3, 3]]);
	// a board that is not square: 5 columns, 3 rows; its bottom left corner [0, 2]
	assert.deepEqual(ALL.map((how) => turnedSize(how, 5, 3)), [[5, 3], [5, 3], [3, 5], [3, 5]]);
	assert.deepEqual(ALL.map((how) => turnXY(how, 0, 2, 5, 3)), [[4, 2], [0, 0], [0, 0], [2, 4]]);
	// a quarter one way and then the other is where it was; four quarters too; two flips of a kind too
	for (const [x, y] of [[0, 0], [4, 0], [1, 2], [3, 1]]) {
		const [cx, cy] = turnXY('cw', x, y, 5, 3);
		assert.deepEqual(turnXY('ccw', cx, cy, 3, 5), [x, y]);
		let p: [number, number] = [x, y];
		let size: [number, number] = [5, 3];
		for (let k = 0; k < 4; k++) {
			p = turnXY('cw', p[0], p[1], size[0], size[1]);
			size = turnedSize('cw', size[0], size[1]);
		}
		assert.deepEqual(p, [x, y]);
		for (const how of ['flip-h', 'flip-v'] as const) assert.deepEqual(turnXY(how, ...turnXY(how, x, y, 5, 3), 5, 3), [x, y]);
		// a quarter clockwise is a flip left to right after a flip over the diagonal; two quarters are both flips
		const [qx, qy] = turnXY('cw', cx, cy, 3, 5);
		assert.deepEqual([qx, qy], turnXY('flip-v', ...turnXY('flip-h', x, y, 5, 3), 5, 3));
	}
});

test('every point written in a node turns: moves, stones set up, marks, labels, lines, areas', () => {
	assert.equal(turned('(;B[pd])', 'flip-h'), '(;B[dd])');
	assert.equal(turned('(;W[pd])', 'flip-v'), '(;W[pp])');
	assert.equal(turned('(;B[pd])', 'cw'), '(;B[pp])');
	assert.equal(turned('(;B[pd])', 'ccw'), '(;B[dd])');
	// a pass, written either way, stays a pass
	assert.equal(turned('(;B[])', 'cw'), '(;B[])');
	assert.equal(turned('(;W[tt])', 'flip-h'), '(;W[tt])');
	// on a board larger than 19, tt is a point
	assert.equal(turned('(;W[tt])', 'flip-h', 21, 21), '(;W[bt])');
	// lists, with rectangles: turned, a rectangle's corners are corners still, written top left first
	assert.equal(turned('(;AB[aa][cb:ec]AW[sa]AE[ss])', 'flip-h'), '(;AB[sa][ob:qc]AW[aa]AE[as])');
	assert.equal(turned('(;TR[aa]SQ[ab]CR[ac]MA[ad]SL[aa:bc]DD[ba:ca]TB[aa]TW[sa]VW[aa:jj])', 'cw'), '(;TR[sa]SQ[ra]CR[qa]MA[pa]SL[qa:sb]DD[sb:sc]TB[sa]TW[ss]VW[ja:sj])');
	// a label keeps its text, whatever is in it
	assert.equal(turned('(;LB[pd:A][dp:1:2])', 'flip-v'), '(;LB[pp:A][dd:1:2])');
	// a line or an arrow goes from its first point to its second still: not a rectangle
	assert.equal(turned('(;AR[cc:aa]LN[aa:cc])', 'flip-h'), '(;AR[qc:sa]LN[sa:qc])');
	// what is not a point is left alone
	assert.equal(turned('(;B[pd]C[aa bb]GN[cc]BM[1]MN[5]PL[W])', 'flip-h'), '(;B[dd]C[aa bb]GN[cc]BM[1]MN[5]PL[W])');
});

test('the part of the board that is shown turns with it, and keeps its name where a name says it', () => {
	assert.deepEqual(ALL.map((how) => turnView('top-right', how, 19, 19)), ['top-left', 'bottom-right', 'bottom-right', 'top-left']);
	assert.deepEqual(ALL.map((how) => turnView('left', how, 19, 19)), ['right', 'left', 'top', 'bottom']);
	assert.deepEqual(ALL.map((how) => turnView('top 6', how, 19, 19)), ['top 6', 'bottom 6', 'right 6', 'left 6']);
	// columns by rows: turned a quarter, rows by columns
	assert.deepEqual(ALL.map((how) => turnView('top-right 9x7', how, 19, 19)), ['top-left 9x7', 'bottom-right 9x7', 'bottom-right 7x9', 'top-left 7x9']);
	assert.equal(turnView('center', 'cw', 19, 19), 'center');
	// any other name for a part is understood, and written the usual way
	assert.equal(turnView('NE', 'flip-h', 19, 19), 'top-left');
	// corners written out
	assert.equal(turnView('K10-T19', 'flip-h', 19, 19), 'A10-K19');
	assert.equal(turnView('ka:sj', 'cw', 19, 19), 'K1-T9');
	// a part in the middle that is off by half a line can not be named once flipped: its corners are written
	assert.equal(turnView('top 8x6', 'flip-v', 19, 19), 'bottom 8x6');
	assert.equal(turnView('top 8x6', 'flip-h', 19, 19), 'G14-O19');
	// the whole board, the automatic view, and what is not understood: as they were
	for (const v of ['full', 'auto', 'nonsense 12']) for (const how of ALL) assert.equal(turnView(v, how, 19, 19), v);
	// a board that is not square
	assert.equal(turnView('left 3', 'cw', 13, 9), 'top 3');
	assert.equal(turnView('A1-C9', 'cw', 13, 9), 'A11-J13');
});

test('a board flipped: its game, its tried-out move and its view, in one step to undo', () => {
	const body = 'view: top-right\n(;GM[1]SZ[19]AB[pd]LB[qc:A];W[qf]C[here];B[nc])';
	const s = make(body);
	s.setEdit(true);
	assert.equal(s.turn('flip-h'), true);
	assert.equal(s.blockBody(), 'view: top-left\n(;GM[1]SZ[19]AB[dd]LB[cc:A];W[cf]C[here];B[fc])');
	// (the board stays at the move it was at)
	assert.equal(serializeSgf(s.cur), '(;B[fc])');
	assert.equal(s.model().grid[2 * 19 + 5], 1);
	s.undo();
	assert.equal(s.blockBody(), body);
	s.redo();
	assert.equal(s.turn('ccw'), true);
	assert.equal(s.blockBody(), 'view: bottom-left\n(;GM[1]SZ[19]AB[dp]LB[cq:A];W[fq]C[here];B[cn])');
});

test('a board that is not square, turned a quarter, changes its size', () => {
	const s = make('(;GM[1]SZ[13:9];B[ab];W[mi])');
	assert.equal(s.turn('cw'), true);
	assert.deepEqual([s.w, s.h], [9, 13]);
	assert.equal(s.blockBody(), '(;GM[1]SZ[9:13];B[ha];W[am])');
	s.undo();
	assert.deepEqual([s.w, s.h], [13, 9]);
	// an empty board has only its size line to turn; an empty square one has nothing
	const e = make('size: 13x9');
	assert.equal(e.turn('ccw'), true);
	assert.deepEqual([e.w, e.h], [9, 13]);
	assert.equal(e.blockBody(), 'size: 9x13');
	assert.equal(e.turn('flip-h'), false);
	assert.equal(make('').turn('cw'), false);
	assert.equal(make('view: top-right\nsize: 9').turn('cw'), true);
});
