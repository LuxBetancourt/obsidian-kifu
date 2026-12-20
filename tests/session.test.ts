import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Session, Host, nodeMark, PLAY_STEP } from '../src/session';
import { DEFAULT_SETTINGS, KifuSettings } from '../src/config';
import { getMove, getText, parseSgf, serializeSgf, xy2pt, SgfNode } from '../src/sgf';

function host(over: Partial<KifuSettings> = {}): Host & { saves: number } {
	const h = {
		settings: { ...DEFAULT_SETTINGS, reply: 'first' as const, replyDelay: 0, ...over },
		saves: 0,
		requestSave() {
			h.saves++;
		},
		later(fn: () => void, ms: number) {
			const id = setTimeout(fn, ms);
			return () => clearTimeout(id);
		},
	};
	return h;
}
const make = (body: string, over: Partial<KifuSettings> = {}) => new Session(host(over), 'note.md', body);
const at = (pt: string): [number, number] => [pt.charCodeAt(0) - 97, pt.charCodeAt(1) - 97];
const click = (s: Session, pt: string) => s.click(...at(pt));
const moveOf = (n: SgfNode) => { const m = getMove(n)!; return (m.color === 1 ? 'B' : 'W') + xy2pt(m.x, m.y); };
const stone = (s: Session, pt: string) => { const [x, y] = at(pt); return s.model().grid[y * s.w + x]; };
const label = (s: Session, pt: string) => { const [x, y] = at(pt); return s.model().labels.get(y * s.w + x); };

// A corner problem: black to play. Main line is the answer; one marked wrong line; one unmarked side line.
const PROBLEM_SGF = '(;GM[1]SZ[19]AB[pb][qc][rc]AW[oc][pd][qd][rd]' +
	'(;B[sb];W[sc];B[ra]C[Black lives.])' +
	'(;B[ra]BM[1];W[sb]C[Dead.])' +
	'(;B[sc];W[sb]))';
const PROBLEM = 'problem: yes\n' + PROBLEM_SGF;

test('new empty board', () => {
	const s = make('');
	assert.equal(s.error, '');
	assert.equal(s.w, 19);
	assert.equal(s.blockBody(), ''); // nothing is written until something is drawn
	assert.equal(s.problem, false);
	const m = s.model();
	assert.deepEqual(m.view, { x0: 0, y0: 0, x1: 18, y1: 18 });
	assert.equal(m.hint, '');
	assert.equal(make('size: 13x9').h, 9);
	assert.equal(make('', { boardSize: 9 }).w, 9);
	assert.match(make('game: 4\n(;SZ[9])').error, /holds 1 game; there is no game 4/);
});

test('whatever else is written in a block survives an edit', () => {
	// a second game, a remark in parentheses, notes and a stray option line below the SGF
	const body = 'caption: mine\n(Black to play and live)\n(;SZ[9];B[aa])\n(;SZ[9];B[bb]C[second game])\ntrailing notes\nview: full';
	const s = make(body);
	assert.equal(s.error, '');
	assert.equal(s.blockBody(), body); // untouched, it is exactly what was written
	s.setEdit(true);
	s.first();
	s.setTool('black');
	click(s, 'ee');
	assert.equal(
		s.blockBody(),
		'caption: mine\n(Black to play and live)\n(;SZ[9]AB[ee];B[aa])\n(;SZ[9];B[bb]C[second game])\ntrailing notes\nview: full',
	);
	// after the write, the next edit lands in the same place
	s.wrote(s.blockBody());
	click(s, 'ff');
	assert.ok(s.blockBody().includes('\n(;SZ[9]AB[ee][ff];B[aa])\n(;SZ[9];B[bb]C[second game])\n'));
	// "game: 2" edits the second game and leaves the first alone
	const t = make('game: 2\n(;SZ[9];B[aa])\n(;SZ[13];B[bb])');
	assert.equal(t.w, 13);
	t.setEdit(true);
	t.first();
	t.setComment('x');
	assert.equal(t.blockBody(), 'game: 2\n(;SZ[9];B[aa])\n(;SZ[13]C[x];B[bb])');
	// text in parentheses that is not a game is not mistaken for one
	const u = make('(not sgf\nat all)');
	assert.equal(u.error, '');
	u.setEdit(true);
	u.setTool('black');
	click(u, 'dd');
	assert.equal(u.blockBody(), '(not sgf\nat all)\n(;GM[1]FF[4]CA[UTF-8]SZ[19]AB[dd])');
	u.wrote(u.blockBody());
	click(u, 'pp');
	assert.equal(u.blockBody(), '(not sgf\nat all)\n(;GM[1]FF[4]CA[UTF-8]SZ[19]AB[dd][pp])');
	// a line that merely looks like "file: ..." is not a reference to an SGF file
	const f = make('File: Kisei final\n(;SZ[9]AB[cc])');
	assert.equal(f.fileRef, null);
	assert.equal(f.ready, true);
	// a board on a file keeps any inline text it was given, untouched
	const g = make('sgf: [[x.sgf]]\n(;SZ[9]AB[cc];B[dd])\nnotes');
	g.load('(;SZ[9])');
	g.setEdit(true);
	g.setFigure(true);
	assert.equal(g.blockBody(), 'sgf: [[x.sgf]]\nnumbers: on\n(;SZ[9]AB[cc];B[dd])\nnotes');
});

test('problem: following the answer plays the saved replies and ends correct', () => {
	const s = make(PROBLEM);
	assert.equal(s.problem, true);
	let m = s.model();
	assert.equal(m.hint, 'Black to play');
	assert.deepEqual(m.view, { x0: 12, y0: 0, x1: 18, y1: 5 });
	assert.equal(m.status, null);
	click(s, 'sb');
	assert.equal(moveOf(s.cur), 'Wsc'); // the reply was played for us
	assert.equal(s.status(), null); // line not finished
	assert.equal(label(s, 'sb'), '1');
	assert.equal(label(s, 'sc'), '2');
	click(s, 'ra');
	m = s.model();
	assert.equal(m.status, 'correct');
	assert.equal(m.text, 'Black lives.');
	assert.equal(m.hint, '');
	assert.equal(s.moved, true);
	// carrying on after the end keeps the verdict, and none of it is saved
	click(s, 'aa');
	assert.equal(s.cur.temp, true);
	assert.equal(s.status(), 'correct');
	assert.equal(serializeSgf(s.root).replace(/\n/g, ''), PROBLEM_SGF);
	s.reset();
	assert.equal(s.cur, s.home);
	assert.equal(s.moved, false);
	assert.equal((s.host as any).saves, 0);
});

test('problem: wrong lines, unmarked side lines and moves outside the tree', () => {
	const s = make(PROBLEM);
	click(s, 'ra');
	assert.equal(moveOf(s.cur), 'Wsb');
	assert.equal(s.status(), 'incorrect'); // explicitly marked
	assert.equal(s.model().text, 'Dead.');
	s.reset();
	click(s, 'sc');
	assert.equal(s.status(), 'incorrect'); // unmarked line that is not the main line
	s.reset();
	click(s, 'ab'); // not a saved move at all
	assert.equal(s.cur.temp, true);
	assert.equal(s.status(), 'incorrect');
	// playing the same scratch move again follows it instead of duplicating it
	s.goto(s.home);
	const before = s.home.children.length;
	click(s, 'ab');
	assert.equal(s.home.children.length, before);
	s.reset();
	assert.equal(s.home.children.length, 3);
	// illegal clicks do nothing: occupied point
	click(s, 'pb');
	assert.equal(s.cur, s.home);
});

test('problem: explicit correct marks change the default', () => {
	// once some line is marked correct, unmarked lines (even the main line) are wrong
	const s = make('problem: yes\n(;SZ[9]AB[aa]AW[bb](;B[cc])(;B[dd]TE[1])(;B[ee]C[Correct!])(;B[ff]C[Right side is big]))');
	click(s, 'cc');
	assert.equal(s.status(), 'incorrect');
	s.reset();
	click(s, 'dd');
	assert.equal(s.status(), 'correct');
	s.reset();
	click(s, 'ee');
	assert.equal(s.status(), 'correct');
	s.reset();
	click(s, 'ff');
	assert.equal(s.status(), 'incorrect');
	assert.equal(nodeMark(parseSgf('(;B[aa]C[RIGHT])')[0]), 'correct');
	assert.equal(nodeMark(parseSgf('(;B[aa]C[Black lives. RIGHT])')[0]), 'correct');
	assert.equal(nodeMark(parseSgf('(;W[aa]C[Wrong. White lives])')[0]), 'incorrect');
	assert.equal(nodeMark(parseSgf('(;B[aa]C[This is wrong])')[0]), null);
	// words in passing are not verdicts, and neither is anything said before the first move
	assert.equal(nodeMark(parseSgf('(;B[aa]C[Play on the RIGHT side first])')[0]), null);
	assert.equal(nodeMark(parseSgf('(;B[aa]C[Find the CORRECT move.])')[0]), null);
	assert.equal(nodeMark(parseSgf('(;C[Correct.])')[0]), null);
	const intro = make('problem: yes\n(;SZ[9]AB[aa]AW[bb]C[Black to play. Find the CORRECT move. RIGHT];B[cc];W[dd];B[ee])');
	click(intro, 'cc');
	click(intro, 'ee');
	assert.equal(intro.status(), 'correct');
	// a deeper mark overrides a shallower one
	const d = make('problem: yes\n(;SZ[9]AB[aa]AW[bb];B[cc]TE[1];W[dd](;B[ee])(;B[ff]BM[1]))');
	click(d, 'cc');
	click(d, 'ee');
	assert.equal(d.status(), 'correct');
	d.reset();
	click(d, 'cc');
	click(d, 'ff');
	assert.equal(d.status(), 'incorrect');
	assert.equal(d.verdict(d.cur), 'incorrect');
	assert.equal(d.verdict(d.cur.parent!), null);
});

test('problem: whichever saved reply the other side gives, the solver is still on the main line', () => {
	const body = 'problem: yes\n(;SZ[9]AB[aa]AW[bb];B[cc](;W[dd];B[ee])(;W[ff](;B[gg])(;B[hh])))';
	const real = Math.random;
	Math.random = () => 0.99; // "random" picks the last reply
	try {
		const s = make(body, { reply: 'random' });
		click(s, 'cc');
		assert.equal(moveOf(s.cur), 'Wff');
		click(s, 'gg');
		assert.equal(s.status(), 'correct'); // answered the second reply as saved
		s.reset();
		click(s, 'cc');
		click(s, 'hh'); // the solver's own second choice is still off the main line
		assert.equal(s.status(), 'incorrect');
	} finally {
		Math.random = real;
	}
});

test('plain positions and game records are not judged', () => {
	const s = make('(;SZ[9];B[ee];W[cc];B[gg])');
	assert.equal(s.problem, false);
	s.first();
	assert.equal(s.cur, s.root);
	click(s, 'ee'); // matches the game: followed, reply played
	assert.equal(moveOf(s.cur), 'Wcc');
	click(s, 'aa'); // differs: just a scratch move
	assert.equal(s.cur.temp, true);
	assert.equal(s.status(), null);
	assert.equal(make('problem: yes\n(;SZ[9];B[ee];W[cc];B[gg])').problem, true);
	assert.equal(make('problem: no\n' + PROBLEM_SGF).problem, false);
	// handicap: white moves first
	assert.equal(make('(;SZ[9]AB[cc][gg])').toPlay(), 2);
	assert.equal(make('(;SZ[9]AB[cc]AW[gg])').toPlay(), 1);
	assert.equal(make('(;SZ[9]AB[cc]AW[gg]PL[W])').toPlay(), 2);
	assert.equal(make('problem: yes\n(;SZ[9]AB[cc]AW[gg];W[aa])').toPlay(), 2);
});

test('home: a record of moves rests on its last position, a position on its first', () => {
	// moves from an empty board, nothing to solve: the picture is where they lead
	let s = make('(;GM[1]SZ[9];B[ee];W[cc];B[gg])');
	assert.equal(moveOf(s.home), 'Bgg');
	assert.equal(s.cur, s.home);
	assert.equal(s.start, s.root);
	let m = s.model();
	assert.equal(Array.from(m.grid).filter(Boolean).length, 3);
	assert.equal(m.labels.size, 0); // a position, not a numbered figure
	assert.equal(m.last, 6 * 9 + 6); // the ring round the last move, at rest too (gg)
	assert.equal(make('last: off\n(;GM[1]SZ[9];B[ee];W[cc];B[gg])').model().last, -1);
	assert.equal(make('(;GM[1]SZ[9];B[ee];W[cc];B[gg])', { lastMove: false }).model().last, -1);
	assert.equal(make('last: on\n(;GM[1]SZ[9];B[ee];W[cc];B[gg])', { lastMove: false }).model().last, 60);
	assert.equal(m.hint, '');
	assert.equal(s.moved, false);
	// playing on from there is numbered from 1
	click(s, 'aa');
	assert.equal(label(s, 'aa'), '1');
	s.reset();
	assert.equal(s.cur, s.home);
	// only the main line counts
	s = make('(;SZ[9];B[ee](;W[cc];B[gg])(;W[dd];B[ff];W[aa]))');
	assert.equal(moveOf(s.home), 'Bgg');
	// "move: 0" asks for the empty board all the same
	s = make('move: 0\n(;SZ[9];B[ee];W[cc];B[gg])');
	assert.equal(s.home, s.root);
	// the same for moves played on stones that were set up first (a handicap game, say)
	s = make('(;SZ[9]AB[cc][gg];W[ee];B[ec])');
	assert.equal(s.problem, false);
	assert.equal(moveOf(s.home), 'Bec');
	// stones of both colours set up and moves saved from them: nothing is guessed from that
	s = make('(;SZ[9]AB[cc]AW[gg];B[dd];W[ee])');
	assert.equal(s.problem, false);
	assert.equal(moveOf(s.home), 'Wee');
	// something to solve rests on its first position, however it was built
	s = make('problem: yes\n(;SZ[9]AB[cc]AW[gg];B[dd];W[ee])');
	assert.equal(s.problem, true);
	assert.equal(s.home, s.root);
	s = make('problem: yes\n(;SZ[9];B[ee];W[cc])');
	assert.equal(s.home, s.root);
	// marks on moves do not make a problem by themselves: a reviewed game has them too
	s = make('(;SZ[9];B[ee](;W[cc]TE[1];B[gg]BM[1]C[Wrong. Too slow.])(;W[dd]))');
	assert.equal(s.problem, false);
	assert.equal(moveOf(s.home), 'Bgg');
	assert.equal(s.model().hint, '');
	assert.equal(s.concealed, false);
	s = make('problem: yes\n(;SZ[9];B[ee](;W[cc]TE[1])(;W[dd]))');
	assert.equal(s.problem, true);
	assert.equal(s.home, s.root);
	// a position node after a root that only holds game info is where things start
	s = make('problem: yes\n(;GM[1]SZ[9];AB[cc]AW[gg];B[ee])');
	assert.equal(s.start, s.root.children[0]);
	assert.equal(s.home, s.start);
	// a new board, and what one sees after drawing on it with the play tool and locking
	s = make('size: 9');
	assert.equal(s.home, s.root);
	s.setEdit(true);
	click(s, 'ee');
	click(s, 'cc');
	s.prev();
	s.setEdit(false);
	assert.equal(moveOf(s.cur), 'Wcc');
	assert.equal(s.cur, s.home);
	m = s.model();
	assert.equal(Array.from(m.grid).filter(Boolean).length, 2);
	// undoing the moves brings the resting position back with them
	s.setEdit(true);
	s.undo();
	s.undo();
	s.setEdit(false);
	assert.equal(s.cur, s.root);
});

test('home: move and numbers options pick the resting position', () => {
	const game = '(;GM[1]SZ[9];B[aa];W[bb];B[cc];W[dd];B[ee];W[ff])';
	let s = make('move: 3\n' + game);
	assert.equal(moveOf(s.home), 'Bcc');
	assert.equal(s.numbering()!.from, 4); // playing on is numbered from 1
	assert.equal(make('move: last\n' + game).home.children.length, 0);
	assert.equal(make('move: 99\n' + game).home.children.length, 0);
	s = make('numbers: 2-4\n' + game);
	assert.equal(moveOf(s.home), 'Wdd');
	assert.equal(label(s, 'aa'), undefined);
	assert.equal(label(s, 'bb'), '2');
	assert.equal(label(s, 'dd'), '4');
	s = make('numbers: 2-4 from 1\n' + game);
	assert.equal(label(s, 'bb'), '1');
	assert.equal(label(s, 'dd'), '3');
	s = make('numbers: on\n' + game);
	assert.equal(s.home.children.length, 0);
	assert.equal(label(s, 'ff'), '6');
	s = make('numbers: off\n' + game);
	assert.equal(s.home.children.length, 0);
	s.first();
	click(s, 'aa');
	assert.equal(label(s, 'aa'), undefined);
	assert.equal(s.model().last, 1 * 9 + 1); // the reply at bb is flagged instead
	// "number moves as you play" switched off in the settings
	s = make(game, { numberPlayed: false });
	s.first();
	click(s, 'aa');
	assert.equal(s.model().labels.size, 0);
	// a root that only holds game info: the position node is the start
	s = make('problem: yes\n(;GM[1]SZ[9];AB[aa]AW[bb];B[cc])');
	assert.equal(s.home, s.root.children[0]);
	assert.equal(s.problem, true);
	// a diagram built from setup steps only starts at its first step, not its last
	s = make('(;SZ[9]AB[aa];AB[bb];AW[cc])');
	assert.equal(s.home, s.root);
	s.last();
	s.first();
	assert.equal(s.cur, s.root);
	// a move played above the resting position leaves the main line there: a variation, from 1
	s = make('move: 3\n(;SZ[9];B[aa];W[bb];B[cc];W[dd])');
	s.prev();
	s.prev();
	click(s, 'hh');
	assert.deepEqual([...s.model().labels.values()], ['1']);
	assert.equal(label(s, 'hh'), '1');
	assert.equal(s.model().last, 7 * 9 + 7);
});

test('figure at rest, live position once you move', () => {
	const ko = 'numbers: on\n(;SZ[5]AB[ba][ab][bc]AW[ca][bb][db][cc];B[cb];W[ee];B[ed];W[bb])';
	const s = make(ko);
	let m = s.model();
	assert.equal(stone(s, 'cb'), 1); // captured stone still shown in the figure
	assert.deepEqual(m.notes, [{ label: '4', color: 2, at: 'B4', atColor: 0, how: 'takes-ko' }]);
	s.prev();
	m = s.model();
	assert.equal(m.notes.length, 0);
	assert.equal(stone(s, 'bb'), 0); // real position: the ko stone is off the board
	s.next();
	assert.equal(stone(s, 'cb'), 1); // back at rest: figure again
	s.setEdit(true);
	assert.equal(stone(s, 'cb'), 0); // editing always shows the real position
	// a numbered figure is an illustration: no "to play" line, no verdicts
	assert.equal(make(ko).problem, false);
	assert.equal(make(ko).model().hint, '');
	const asked = make('problem: yes\n' + ko);
	assert.equal(asked.problem, true);
	assert.equal(asked.model().hint, ''); // (the whole line is on the board: nobody is to play)
	assert.equal(make('problem: yes\n' + ko.replace('numbers: on', 'numbers: 1-2')).model().hint, 'Black to play');
});

test('territory shown: the board is a count, with no move numbers on the stones and no figure', () => {
	// the figure above, its last move counted: the position as it stands, without numbers or notes
	const ko = 'numbers: on\n(;SZ[5]AB[ba][ab][bc]AW[ca][bb][db][cc];B[cb];W[ee];B[ed];W[bb]TW[aa])';
	const s = make(ko);
	const m = s.model();
	assert.equal(m.tw.size, 1);
	assert.equal(m.labels.size, 0);
	assert.deepEqual(m.notes, []);
	assert.equal(stone(s, 'cb'), 0); // taken back in the ko: not kept in place, as a figure would
	// a label written in the record stays
	assert.equal(label(make(ko.replace('TW[aa]', 'TW[aa]LB[ee:A]')), 'ee'), 'A');
	// while editing: no numbers where the count is shown, numbers again a move before it
	s.setEdit(true);
	assert.equal(s.model().labels.size, 0);
	s.prev();
	assert.equal(label(s, 'ed'), '3');
});

test('navigation remembers the branch you came from', () => {
	const s = make(PROBLEM);
	s.goto(s.home.children[1]);
	s.next();
	assert.equal(moveOf(s.cur), 'Wsb');
	s.prev();
	s.prev();
	s.next();
	assert.equal(moveOf(s.cur), 'Bra');
	s.sibling(1);
	assert.equal(moveOf(s.cur), 'Bsc');
	s.sibling(-1);
	s.sibling(-1);
	assert.equal(moveOf(s.cur), 'Bsb');
	s.last();
	assert.equal(moveOf(s.cur), 'Bra');
	s.first();
	assert.equal(s.cur, s.root);
});

test('edit: stones, play, marks, labels, undo', () => {
	const h = host();
	const s = new Session(h, 'note.md', 'view: auto');
	s.setEdit(true);
	assert.deepEqual(s.model().view, { x0: 0, y0: 0, x1: 18, y1: 18 });
	s.setTool('black');
	click(s, 'pd');
	click(s, 'qd');
	click(s, 'qd'); // same colour again removes it
	s.setTool('white');
	click(s, 'pe');
	click(s, 'pd'); // other colour replaces
	assert.deepEqual(s.root.props.AW, ['pe', 'pd']);
	assert.equal(s.root.props.AB, undefined);
	s.undo();
	assert.deepEqual(s.root.props.AB, ['pd']);
	assert.equal(h.saves, 6);
	assert.equal(s.blockBody(), 'view: auto\n(;GM[1]FF[4]CA[UTF-8]SZ[19]AB[pd]AW[pe])');
	// play tool builds lines and re-uses existing moves
	s.setTool('play');
	click(s, 'qe');
	assert.equal(moveOf(s.cur), 'Bqe');
	click(s, 'qf');
	assert.equal(moveOf(s.cur), 'Wqf');
	s.prev();
	click(s, 'pf');
	s.prev();
	click(s, 'qf');
	assert.equal(s.cur.parent!.children.length, 2);
	assert.equal(s.cur, s.cur.parent!.children[0]);
	// marks toggle and replace each other; labels count up
	s.goto(s.root);
	s.setTool('TR');
	click(s, 'pd');
	s.setTool('SQ');
	click(s, 'pd');
	assert.equal(s.root.props.TR, undefined);
	assert.deepEqual(s.root.props.SQ, ['pd']);
	assert.equal(s.model().marks.get(3 * 19 + 15), 'SQ');
	s.setTool('label');
	assert.equal(s.nextLabel, 'a');
	click(s, 'aa');
	click(s, 'bb');
	assert.deepEqual(s.root.props.LB, ['aa:a', 'bb:b']);
	s.nextLabel = '51';
	click(s, 'cc');
	click(s, 'dd');
	assert.equal(label(s, 'dd'), '52');
	click(s, 'cc'); // clicking a label removes it
	assert.deepEqual(s.root.props.LB, ['aa:a', 'bb:b', 'dd:52']);
	s.setTool('erase');
	click(s, 'pd'); // first the mark...
	assert.equal(s.root.props.SQ, undefined);
	assert.equal(stone(s, 'pd'), 1);
	click(s, 'pd'); // ...then the stone
	assert.equal(stone(s, 'pd'), 0);
	const n = h.saves;
	click(s, 'ss'); // nothing there: nothing happens
	assert.equal(h.saves, n);
	// an empty label box writes nothing and records nothing
	s.setTool('label');
	s.nextLabel = '';
	const before = h.saves;
	click(s, 'kk');
	assert.equal(h.saves, before);
	// undo walks all the way back, to a block with no SGF in it at all
	let guard = 0;
	while (s.canUndo && guard++ < 100) s.undo();
	assert.equal(serializeSgf(s.root), '(;GM[1]FF[4]CA[UTF-8]SZ[19])');
	assert.equal(s.blockBody(), 'view: auto');
	// ...and redo walks forward again
	while (s.canRedo && guard++ < 300) s.redo();
	assert.equal(stone(s, 'pd'), 0);
	assert.deepEqual(s.root.props.LB, ['aa:a', 'bb:b', 'dd:52']);
	assert.ok(s.blockBody().startsWith('view: auto\n(;GM[1]FF[4]CA[UTF-8]SZ[19]'));
});

test('territory by hand: black\'s or white\'s, by a click or a rectangle, never both on a point; the eraser takes it off', () => {
	const s = make('(;GM[1]SZ[9])');
	s.setEdit(true);
	const idx = (pts: string[]) => pts.map((p) => at(p)[1] * 9 + at(p)[0]).sort((a, b) => a - b);
	const sorted = (set: Set<number>) => [...set].sort((a, b) => a - b);
	s.setTool('TB');
	click(s, 'aa');
	assert.deepEqual(s.root.props.TB, ['aa']);
	s.setTool('TW');
	click(s, 'aa'); // (white's now, not black's)
	assert.deepEqual(s.root.props.TW, ['aa']);
	assert.equal(s.root.props.TB, undefined);
	click(s, 'aa');
	assert.equal(s.root.props.TW, undefined);
	// a rectangle, on or off by where it began; marked for one side, it is the other's no longer
	s.setTool('TB');
	s.areaDrag(0, 0, 2, 1);
	assert.deepEqual(s.root.props.TB, ['aa:cb']);
	s.setTool('TW');
	s.areaDrag(2, 1, 3, 2);
	assert.deepEqual(s.root.props.TW, ['cb:dc']);
	assert.deepEqual(sorted(s.model().tb), idx(['aa', 'ba', 'ca', 'ab', 'bb']));
	assert.deepEqual(sorted(s.model().tw), idx(['cb', 'db', 'cc', 'dc']));
	s.areaDrag(2, 1, 2, 2); // (from a point that is white's: off)
	assert.deepEqual(sorted(s.model().tw), idx(['db', 'dc']));
	s.setTool('erase');
	click(s, 'aa');
	assert.equal(s.model().tb.has(0), false);
});

test('territory worked out: counted the moment the tool is taken up, then a click on stones makes them dead or alive', () => {
	// black's wall down the d column and white's down the f; two white stones stranded on the left, a black one on the right
	const s = make('view: full\n(;GM[1]SZ[9]AB[da:di][hg]AW[fa:fi][bb][bd])');
	s.setEdit(true);
	s.setTool('territory'); // taken up: the dead stones guessed, both sides' territory with them in it
	assert.deepEqual(s.root.props.TB, ['aa:ci']);
	assert.deepEqual(s.root.props.TW, ['ga:ii']);
	// gone round past in the palette with nothing done: the count taken back, as if never made
	s.takeBackScore();
	assert.equal(s.root.props.TB, undefined);
	assert.equal(s.canUndo, false);
	s.setTool('SL');
	s.setTool('territory');
	assert.deepEqual(s.root.props.TB, ['aa:ci']);
	const steps = () => (s as unknown as { undoStack: unknown[] }).undoStack.length;
	click(s, 'ee'); // an empty point: counted again, the same, so no step
	assert.equal(steps(), 1);
	const before = steps();
	// a click on a dead stone: it, and the white stones it reaches through empty points, live
	// (black's area is no longer black's alone: only an estimate's, beside the wall)
	const bb = 1 * 9 + 1;
	const bd = 3 * 9 + 1;
	click(s, 'bb');
	assert.equal(s.model().tb.has(bb), false);
	assert.equal(s.model().tb.has(bd), false);
	assert.notDeepEqual(s.root.props.TB, ['aa:ci']);
	const whites = s.model().tw;
	for (let y = 0; y < 9; y++) for (let x = 6; x < 9; x++) assert.ok(whites.has(y * 9 + x), `${x} ${y} still white's`);
	click(s, 'bb'); // and again, dead
	assert.deepEqual(s.root.props.TB, ['aa:ci']);
	// with Shift, its own chain alone
	s.click(...at('bb'), true);
	assert.equal(s.model().tb.has(bb), false);
	assert.equal(s.model().tb.has(bd), true);
	assert.equal(steps(), before + 3); // (one undo step a click)
	s.undo();
	assert.deepEqual(s.root.props.TB, ['aa:ci']);
	// a mark made by hand goes when the territory is worked out again, by a click on an empty point
	s.setTool('TW');
	click(s, 'ea');
	assert.deepEqual(s.root.props.TW, ['ea', 'ga:ii']);
	s.setTool('territory');
	click(s, 'ee');
	assert.deepEqual(s.root.props.TW, ['ga:ii']);
	// the picture: the dead stones are on the other side's territory
	const m = s.model();
	assert.equal(m.tb.has(1 * 9 + 1), true); // (bb, white and dead: black's)
	assert.equal(m.tw.has(6 * 9 + 7), true); // (hg, black and dead: white's)
	// once something has been done, going round past the tool takes nothing back; and it is not dragged
	s.takeBackScore();
	s.areaDrag(0, 0, 8, 8);
	assert.deepEqual(s.root.props.TB, ['aa:ci']);
	assert.deepEqual(s.root.props.TW, ['ga:ii']);
	// nothing to count (one colour only): nothing written, no undo step; a click on stones still makes them dead
	const t = make('view: full\n(;GM[1]SZ[9]AB[cc][dd])');
	t.setEdit(true);
	t.setTool('territory');
	click(t, 'ee');
	assert.equal(t.root.props.TB, undefined);
	assert.equal(t.canUndo, false);
	click(t, 'cc');
	assert.deepEqual(t.root.props.TW, ['cc', 'dd']);
});

test('territory worked out in a game not over: what is still open is estimated, unless both sides passed', () => {
	// a stone in each corner of an open board: each side's corners its own, by the estimate, and the middle no one's
	const open = '(;GM[1]SZ[9]AB[cc][gc]AW[cg][gg]';
	const s = make(`view: full\n${open})`);
	s.setEdit(true);
	s.setTool('territory');
	const tb = s.model().tb;
	const tw = s.model().tw;
	assert.equal(tb.has(0) && tb.has(8), true); // (black's top corners)
	assert.equal(tw.has(72) && tw.has(80), true); // (white's bottom ones)
	assert.equal(tb.has(40) || tw.has(40), false); // (the middle point)
	// the same with the game over, both having passed: nothing is closed off, so nothing counts
	const t = make(`view: full\n${open};B[];W[])`);
	t.setEdit(true);
	t.last();
	t.setTool('territory');
	assert.equal(t.root.props.TB, undefined);
	assert.equal(t.model().tb.size + t.model().tw.size, 0);
});

test('undoing a label counts the label tool back with it, and redoing counts it on again', () => {
	const s = make('(;GM[1]SZ[9])');
	s.setEdit(true);
	s.setTool('label');
	assert.equal(s.nextLabel, 'a');
	click(s, 'aa');
	assert.equal(s.nextLabel, 'b');
	s.undo();
	assert.equal(label(s, 'aa'), undefined);
	assert.equal(s.nextLabel, 'a');
	s.redo();
	assert.equal(label(s, 'aa'), 'a');
	assert.equal(s.nextLabel, 'b');
	// a stroke (one undo step) counts back to where it began
	s.startStroke();
	for (const pt of ['bb', 'cc', 'dd']) s.paint(...at(pt));
	s.endStroke();
	assert.equal(s.nextLabel, 'e');
	s.undo();
	assert.equal(s.nextLabel, 'b');
	assert.equal(label(s, 'cc'), undefined);
	s.redo();
	assert.equal(s.nextLabel, 'e');
	assert.equal(label(s, 'dd'), 'd');
	// a step that put no label down leaves the count as it is: a label taken off, a stone
	click(s, 'aa');
	s.nextLabel = '7';
	s.undo();
	assert.equal(label(s, 'aa'), 'a');
	assert.equal(s.nextLabel, '7');
	s.setTool('black');
	click(s, 'ee');
	s.undo();
	assert.equal(s.nextLabel, '7');
});

test('taking off the label put down last counts the label tool back to it; one from further back leaves the count', () => {
	const s = make('(;GM[1]SZ[9])');
	s.setEdit(true);
	s.setTool('label');
	for (const pt of ['aa', 'bb', 'cc']) click(s, pt);
	assert.equal(s.nextLabel, 'd');
	// the last one: the count goes back to it, and the next click puts it down again
	click(s, 'cc');
	assert.equal(label(s, 'cc'), undefined);
	assert.equal(s.nextLabel, 'c');
	click(s, 'dd');
	assert.equal(label(s, 'dd'), 'c');
	assert.equal(s.nextLabel, 'd');
	// one from further back: the count stays
	click(s, 'aa');
	assert.equal(label(s, 'aa'), undefined);
	assert.equal(s.nextLabel, 'd');
	// taken off from the last one back, one after another: back each time
	click(s, 'dd');
	click(s, 'bb');
	assert.equal(s.nextLabel, 'b');
	// undo puts the label back and the count with it; redo takes both again
	s.undo();
	assert.equal(label(s, 'bb'), 'b');
	assert.equal(s.nextLabel, 'c');
	s.redo();
	assert.equal(label(s, 'bb'), undefined);
	assert.equal(s.nextLabel, 'b');
	// numbers and capitals count back too
	s.setLabelStyle('1');
	click(s, 'ee');
	click(s, 'ff');
	click(s, 'ff');
	assert.equal(s.nextLabel, '2');
	s.setLabelStyle('A');
	click(s, 'gg');
	click(s, 'gg');
	assert.equal(s.nextLabel, 'A');
});

test('undo: comments are steps of their own, and nothing typed later is lost with an earlier step', () => {
	const s = make('move: 0\n(;SZ[9]AB[cc]AW[dd];B[ee])');
	s.setEdit(true);
	s.setTool('black');
	click(s, 'gg');
	s.setComment('A long');
	s.setComment('A long, carefully typed comment.'); // the same burst of typing
	s.undo();
	assert.equal(getText(s.root, 'C'), ''); // the comment goes first...
	assert.deepEqual(s.root.props.AB, ['cc', 'gg']); // ...the stone is still there
	s.redo();
	assert.equal(getText(s.root, 'C'), 'A long, carefully typed comment.');
	s.undo();
	s.undo();
	assert.deepEqual(s.root.props.AB, ['cc']);
	assert.equal(s.canUndo, false);
	// a new edit clears what could be redone
	click(s, 'hh');
	assert.equal(s.canRedo, false);
	// moving away and back starts a new step
	s.setComment('one');
	s.next();
	s.prev();
	s.setComment('one two');
	s.undo();
	assert.equal(getText(s.root, 'C'), 'one');
	// the pile is bounded
	for (let i = 0; i < 300; i++) s.mark(i % 2 ? 'correct' : 'incorrect');
	s.goto(s.root.children[0]);
	for (let i = 0; i < 300; i++) s.mark(i % 2 ? 'correct' : 'incorrect');
	let steps = 0;
	while (s.canUndo && steps < 1000) {
		s.undo();
		steps++;
	}
	assert.equal(steps, 100);
});

test('markup: lines and arrows go from point to point; drawn again, they go away', () => {
	const s = make('(;GM[1]SZ[9];B[ee])');
	s.setEdit(true);
	s.setTool('AR');
	s.connect(...at('cc'), ...at('ee'));
	assert.deepEqual(s.cur.props.AR, ['cc:ee']);
	assert.deepEqual(s.model().lines, [{ from: 2 * 9 + 2, to: 4 * 9 + 4, arrow: true }]);
	// drawn the other way round, the arrow turns
	s.connect(...at('ee'), ...at('cc'));
	assert.deepEqual(s.cur.props.AR, ['ee:cc']);
	// a line between the same points takes its place (SGF allows one between two points)
	s.setTool('LN');
	s.connect(...at('cc'), ...at('ee'));
	assert.deepEqual(s.cur.props.LN, ['cc:ee']);
	assert.equal(s.cur.props.AR, undefined);
	// the same line, either way round, goes
	s.connect(...at('ee'), ...at('cc'));
	assert.equal(s.cur.props.LN, undefined);
	// a point to itself is no line, and is no undo step either
	s.connect(...at('cc'), ...at('cc'));
	s.undo();
	assert.deepEqual(s.cur.props.LN, ['cc:ee']);
	// in a file, "aa:cc" in LN or AR is a line between two points, not a rectangle
	const f = make('(;GM[1]SZ[9]LN[aa:cc]AR[ii:ee])');
	assert.deepEqual(f.model().lines, [{ from: 0, to: 20, arrow: false }, { from: 80, to: 40, arrow: true }]);
});

test('markup: points highlighted one at a time or a rectangle at once (SL)', () => {
	const s = make('(;GM[1]SZ[9];B[ee];W[cc])');
	s.setEdit(true);
	s.first();
	s.next();
	s.setTool('SL');
	s.click(...at('gg'));
	assert.deepEqual(s.cur.props.SL, ['gg']);
	s.click(...at('gg'));
	assert.equal(s.cur.props.SL, undefined);
	// a rectangle is written as one
	s.areaDrag(...at('bb'), ...at('dd'));
	assert.deepEqual(s.cur.props.SL, ['bb:dd']);
	assert.equal(s.model().selected.size, 9);
	// dragged from a point that is highlighted, the rectangle is taken off instead
	s.areaDrag(...at('cc'), ...at('dd'));
	assert.deepEqual(s.cur.props.SL, ['bb:db', 'bc:bd']);
	// it belongs to this position only
	s.next();
	assert.equal(s.model().selected.size, 0);
	s.prev();
	// one undo step a rectangle
	s.undo();
	assert.deepEqual(s.cur.props.SL, ['bb:dd']);
});

test('markup: dimming holds from where it is set until it is changed (DD)', () => {
	const s = make('(;GM[1]SZ[9];B[ee];W[cc];B[gg])');
	s.setEdit(true);
	s.first();
	s.next();
	s.setTool('DD');
	s.areaDrag(...at('aa'), ...at('bb'));
	assert.deepEqual(s.cur.props.DD, ['aa:bb']);
	// in force on the moves after it, which say nothing themselves
	s.next();
	assert.equal(s.model().dimmed.size, 4);
	assert.equal(s.cur.props.DD, undefined);
	// changed there: all that is dimmed from there on is written there
	s.click(...at('aa'));
	assert.deepEqual(s.cur.props.DD, ['ba:bb', 'ab']);
	// none left: DD[] ends it, for the moves after it too
	s.click(...at('ba'));
	s.click(...at('ab'));
	s.click(...at('bb'));
	assert.deepEqual(s.cur.props.DD, ['']);
	assert.equal(s.model().dimmed.size, 0);
	s.next();
	assert.equal(s.model().dimmed.size, 0);
	s.prev();
	// back to what the position before has in force: nothing need be written here at all
	s.areaDrag(...at('aa'), ...at('bb'));
	assert.equal(s.cur.props.DD, undefined);
	assert.equal(s.model().dimmed.size, 4);
	// (dimming is not something drawn on a point: the eraser leaves it)
	s.setTool('erase');
	s.click(...at('aa'));
	assert.equal(s.model().dimmed.size, 4);
	assert.match(s.blockBody(), /;B\[ee\]DD\[aa:bb\];W\[cc\];B\[gg\]/);
});

test('markup: the eraser takes off what is drawn on a point before the stone under it', () => {
	const s = make('(;GM[1]SZ[9]AB[cc]SL[cc]AR[cc:ee]LN[gg:cc]TR[cc])');
	s.setEdit(true);
	s.setTool('erase');
	s.click(...at('cc'));
	for (const id of ['SL', 'AR', 'LN', 'TR']) assert.equal(s.cur.props[id], undefined, id);
	assert.deepEqual(s.cur.props.AB, ['cc']); // the stone, the next time
	s.click(...at('cc'));
	assert.equal(s.cur.props.AB, undefined);
});

test('tools: the shape, line and area buttons take up the kind last used with each', () => {
	const s = make('(;GM[1]SZ[9])');
	s.setEdit(true);
	assert.deepEqual([s.shape, s.lineKind, s.areaKind], ['TR', 'AR', 'SL']);
	s.setTool('CR');
	s.setTool('LN');
	s.setTool('DD');
	s.setTool('play');
	assert.deepEqual([s.shape, s.lineKind, s.areaKind], ['CR', 'LN', 'DD']);
});

test('a comment being typed: shown plain under the board until the typing is over', () => {
	const s = make('(;SZ[9]C[A **bold** note.];B[ee]C[on *ee*])');
	s.last();
	assert.equal(s.typingCaption(), false);
	s.setEdit(true);
	assert.equal(s.typingCaption(), false); // unlocking alone changes nothing
	s.setComment('on *ee*, typed');
	assert.equal(s.typingCaption(), true);
	s.prev(); // another move: its comment was not typed
	assert.equal(s.typingCaption(), false);
	s.next();
	s.doneTyping(); // the comment box was left
	assert.equal(s.typingCaption(), false);
	s.setComment('on *ee*, typed again');
	assert.equal(s.typingCaption(), true);
	// locking ends it, and unlocking later does not bring it back
	s.setEdit(false);
	s.setEdit(true);
	s.last();
	assert.equal(s.typingCaption(), false);
	// on the opening position a "caption:" line is shown, not the comment being typed
	const c = make('caption: The **caption**\n(;SZ[9];B[ee])');
	c.setEdit(true);
	c.goto(c.home);
	c.setComment('typed at home');
	assert.equal(c.typingCaption(), false);
});

test('edit: setup stones on a later node use AE and stay minimal', () => {
	const s = make('(;SZ[9]AB[cc];W[dd])');
	s.setEdit(true);
	s.goto(s.root.children[0]);
	s.setTool('black');
	click(s, 'cc'); // remove a stone that comes from the root
	assert.deepEqual(s.cur.props.AE, ['cc']);
	click(s, 'cc'); // put it back: no setup needed at all
	assert.equal(s.cur.props.AE, undefined);
	assert.equal(s.cur.props.AB, undefined);
	s.setTool('white');
	click(s, 'dd'); // remove the stone this node's own move placed
	assert.deepEqual(s.cur.props.AE, ['dd']);
	assert.equal(stone(s, 'dd'), 0);
	// compressed lists are expanded when edited
	const c = make('(;SZ[9]AB[aa:ba])');
	c.setEdit(true);
	c.setTool('black');
	click(c, 'aa');
	assert.deepEqual(c.root.props.AB, ['ba']);
});

test('edit: marking lines, deleting, promoting, comments, who plays', () => {
	const s = make(PROBLEM);
	s.setEdit(true);
	const side = s.home.children[2]; // B sc
	s.goto(side);
	assert.equal(s.ownMark(), null);
	s.mark('correct');
	assert.deepEqual(side.props.TE, ['1']);
	s.mark('incorrect');
	assert.equal(side.props.TE, undefined);
	assert.deepEqual(side.props.BM, ['1']);
	s.mark('incorrect'); // again: cleared
	assert.equal(side.props.BM, undefined);
	s.goto(side.children[0]);
	assert.equal(s.canPromote, true);
	s.promote();
	assert.equal(s.home.children[1], side);
	s.promote();
	assert.equal(s.home.children[0], side);
	assert.equal(s.canPromote, false);
	s.setComment('first line\nsecond ] line');
	assert.equal(getText(s.cur, 'C'), 'first line\nsecond ] line');
	s.deleteNode();
	assert.equal(s.cur, side);
	assert.equal(side.children.length, 0);
	s.goto(s.root);
	s.deleteNode(); // the root can not be deleted
	assert.equal(s.root.children.length, 3);
	// white to play first
	const w = make('(;SZ[9]AB[cc]AW[dd])');
	w.setEdit(true);
	w.togglePlayer();
	click(w, 'ee');
	assert.equal(moveOf(w.cur), 'Wee');
	assert.equal(serializeSgf(w.root), '(;SZ[9]AB[cc]AW[dd]PL[W];W[ee])');
});

test('edit: unlocking keeps the line on the board, locking saves at once', () => {
	const h = host();
	const s = new Session(h, 'note.md', PROBLEM);
	click(s, 'aa');
	s.goto(s.home);
	click(s, 'bb');
	click(s, 'cc');
	assert.equal(s.cur.temp, true);
	s.setEdit(true);
	assert.equal(s.cur.temp, undefined);
	assert.equal(moveOf(s.cur), 'Wcc');
	assert.equal(s.home.children.length, 4); // bb line kept, aa line dropped
	assert.equal(s.dirtyTree, true);
	assert.ok(serializeSgf(s.root).includes(';B[bb];W[cc]'));
	s.undo(); // and it can be taken back
	assert.equal(s.home.children.length, 3);
	const before = h.saves;
	s.setEdit(false);
	assert.equal(h.saves, before + 1);
});

test('edit: the current move can be put on another point; what follows it stays', () => {
	const s = make('(;GM[1]SZ[9];B[ee];W[cc];B[gg])');
	s.setEdit(true);
	s.goto(s.root.children[0].children[0]); // White's move at cc
	assert.equal(s.moveCurrent(3, 3), true);
	assert.equal(moveOf(s.cur), 'Wdd');
	assert.equal(moveOf(s.cur.children[0]), 'Bgg'); // kept
	assert.ok(s.blockBody().includes(';B[ee];W[dd];B[gg])'));
	assert.equal(s.dirtyTree, true);
	// not onto a stone, not where it already is, not while locked
	assert.equal(s.moveCurrent(4, 4), false);
	assert.equal(s.moveCurrent(3, 3), false);
	// not where a variation already plays
	s.goto(s.cur.parent!);
	click(s, 'aa'); // a second White move: a variation
	assert.equal(s.moveCurrent(3, 3), false);
	assert.equal(moveOf(s.cur), 'Waa');
	// and it is one undo step
	s.undo();
	s.undo();
	assert.ok(s.blockBody().includes(';B[ee];W[cc];B[gg])'));
	s.setEdit(false);
	assert.equal(s.moveCurrent(0, 0), false);
});

test('edit: after passes, the stone that can be moved is the last one played before them', () => {
	const s = make('(;GM[1]SZ[9];B[ee];W[cc];B[];W[])');
	s.setEdit(true); // (on the last pass)
	assert.equal(moveOf(s.draggable!), 'Wcc');
	assert.equal(s.moveCurrent(3, 3), true);
	assert.ok(s.blockBody().includes(';B[ee];W[dd];B[];W[])')); // the passes stay
	assert.equal(getMove(s.cur, 9, 9)?.pass, true); // and the board stays where it was
	// nothing but passes: nothing to move
	const p = make('(;GM[1]SZ[9];B[];W[])');
	p.setEdit(true);
	assert.equal(p.draggable, null);
	assert.equal(p.moveCurrent(0, 0), false);
});

test('edit: underStone reports a stone set up under the draggable move', () => {
	// the root sets white on dd; a later move claims the same point (as an imported file can).
	// The white stone is what shows when the move's stone is dragged away.
	const s = make('(;GM[1]SZ[9]AW[dd];B[dd])');
	s.goto(s.root.children[0]);
	assert.equal(moveOf(s.cur), 'Bdd');
	assert.equal(s.underStone(), 2); // white, under the move
	// an ordinary move on an empty point has nothing under it
	const n = make('(;GM[1]SZ[9];B[ee])');
	n.goto(n.root.children[0]);
	assert.equal(n.underStone(), 0);
});

test('edit: deleting the position the board opens at takes its "move:" line along', () => {
	const game = '(;GM[1]SZ[9];B[cc];W[dd];B[ee];W[ff])';
	const noMove = (s: Session) => !s.header.some((l) => /^move:/i.test(l));
	const s = make('move: 2\n' + game);
	s.setEdit(true);
	assert.equal(moveOf(s.home), 'Wdd'); // the flag: the board opens at move 2
	s.goto(s.home);
	s.deleteNode(); // the trash button, at the start
	assert.equal(s.hasStart, false);
	assert.ok(noMove(s));
	// one undo step brings the moves and the flag back together
	s.undo();
	assert.equal(s.hasStart, true);
	assert.equal(moveOf(s.home), 'Wdd');
	// deleting from before the start takes it along too, and a sequence built afterwards
	// is not picked out by a leftover move number
	s.goto(s.root.children[0]); // B[cc]
	s.deleteNode();
	assert.equal(s.hasStart, false);
	click(s, 'gg');
	click(s, 'hh');
	click(s, 'ee');
	assert.equal(s.hasStart, false);
	assert.ok(noMove(s));
	// deleting a move after the start keeps the flag where it was
	const t = make('move: 2\n' + game);
	t.setEdit(true);
	t.goto(t.home.children[0]); // B[ee], after the start
	t.deleteNode();
	assert.equal(t.hasStart, true);
	assert.equal(moveOf(t.home), 'Wdd');
	// and "move: end" names no position, so it stays
	const u = make('move: end\n' + game);
	u.setEdit(true);
	u.goto(u.home);
	u.deleteNode();
	assert.equal(u.hasStart, true);
});

test('relink: links in comments follow a renamed file, in the game and in what undo would bring back', () => {
	const s = make('(;GM[1]SZ[9]C[see [[Old\\]\\]];B[ee]C[and [[Old\\]\\] again])');
	s.setEdit(true);
	click(s, 'cc'); // an edit, kept for undo while the link still read [[Old]]
	const fix = (c: string) => c.replace(/\[\[Old\]\]/g, '[[New]]');
	assert.equal(s.relink(fix, () => null), true);
	assert.ok(s.blockBody().includes('C[see [[New\\]\\]]'));
	assert.ok(s.blockBody().includes('C[and [[New\\]\\] again]'));
	assert.equal(s.dirtyTree, true);
	s.undo(); // a step back keeps the new name
	assert.ok(!s.blockBody().includes('Old'));
	assert.equal(s.relink(fix, () => null), false); // nothing left to change
	// the "sgf:" line of a board whose game is kept in a file, and what a reload goes by
	const f = make('sgf: [[old.sgf]]\nscale: 0.8');
	assert.equal(f.relink((c) => c, (v) => (v === '[[old.sgf]]' ? '[[new.sgf]]' : null)), true);
	assert.deepEqual(f.header, ['sgf: [[new.sgf]]', 'scale: 0.8']);
	assert.equal(f.fileRef, '[[new.sgf]]');
});

test('"move:" can name a point: the first move of the main line played there', () => {
	const game = '(;GM[1]SZ[9];B[ee];W[cc];B[gg];W[cg](;B[cc]))';
	assert.equal(moveOf(make('move: G3\n' + game).home), 'Bgg');
	assert.equal(moveOf(make('move: gg\n' + game).home), 'Bgg'); // (SGF letters too)
	assert.equal(moveOf(make('move: C7\n' + game).home), 'Wcc'); // the first time, not a later one
	const never = make('move: J9\n' + game);
	assert.equal(never.home, never.start); // never played there: the start
	assert.equal(moveOf(make('move: 3\n' + game).home), 'Bgg'); // numbers as before
});

test('edit: the game info (players, ranks, komi…) is the root\'s, one undo step', () => {
	const s = make('(;GM[1]SZ[9]PB[Lee]KM[6.5];B[ee])');
	assert.equal(s.gameInfo().PB, 'Lee');
	assert.equal(s.gameInfo().PW, '');
	s.setGameInfo({ PW: 'Cho' }); // locked: nothing
	assert.equal(s.dirtyTree, false);
	s.setEdit(true);
	s.setGameInfo({ PB: 'Lee Sedol ', PW: 'Cho [Hun-hyun]', KM: '', RE: 'W+R' });
	const body = s.blockBody();
	assert.match(body, /PB\[Lee Sedol\]/); // (trimmed)
	assert.match(body, /PW\[Cho \[Hun-hyun\\\]\]/); // (escaped)
	assert.doesNotMatch(body, /KM\[/); // empty: taken away
	assert.match(body, /RE\[W\+R\]/);
	assert.equal(s.dirtyTree, true);
	assert.ok(body.includes(';B[ee])')); // the moves are left alone
	s.undo();
	assert.match(s.blockBody(), /PB\[Lee\]KM\[6\.5\]/);
	// nothing changed: no step at all
	const steps = s.canUndo;
	s.setGameInfo({ PB: 'Lee' });
	assert.equal(s.canUndo, steps);
});

test('edit: a pass is a move of the record, for the side to play', () => {
	const s = make('(;GM[1]SZ[9];B[ee])');
	s.pass(); // locked: nothing
	assert.equal(s.dirtyTree, false);
	s.setEdit(true);
	s.pass();
	assert.equal(moveOf(s.cur.parent!), 'Bee');
	assert.deepEqual(s.cur.props.W, ['']);
	assert.equal(getMove(s.cur, 9, 9)?.pass, true);
	assert.equal(s.toPlay(), 1); // Black's turn after White passed
	assert.equal(s.dirtyTree, true);
	assert.ok(s.blockBody().includes(';B[ee];W[])'));
	// a stone played after it, and the pass followed again rather than added twice
	click(s, 'cc');
	assert.equal(moveOf(s.cur), 'Bcc');
	s.prev();
	s.prev();
	s.pass();
	assert.equal(s.cur.parent!.children.length, 1);
	assert.equal(s.cur.children.length, 1);
	// and it can be undone
	s.goto(s.cur.children[0]);
	s.undo();
	s.undo();
	assert.ok(s.blockBody().includes(';B[ee])'));
});

test('a game record is played through a move at a time; never a problem', () => {
	// the steps run when the test says so
	const queue: (() => void)[] = [];
	const h = { ...host(), later: (fn: () => void, ms: number) => { assert.equal(ms, PLAY_STEP); queue.push(fn); return () => { queue.splice(queue.indexOf(fn), 1); }; } };
	const tick = () => queue.shift()?.();
	const s = new Session(h, 'note.md', '(;GM[1]SZ[9];B[ee];W[cc];B[gg])');
	assert.equal(s.playable, true);
	assert.equal(s.cur, s.home); // a record rests at its end: playing it starts over
	s.playThrough(true);
	assert.equal(s.playing, true);
	assert.equal(s.cur, s.start);
	tick();
	assert.equal(moveOf(s.cur), 'Bee');
	tick();
	assert.equal(moveOf(s.cur), 'Wcc');
	// paused, and on again from there
	s.playThrough(false);
	assert.equal(s.playing, false);
	assert.equal(queue.length, 0);
	s.playThrough(true);
	assert.equal(moveOf(s.cur), 'Wcc');
	tick();
	assert.equal(moveOf(s.cur), 'Bgg');
	assert.equal(s.playing, false); // the end: it stops by itself
	assert.equal(queue.length, 0);
	// stepping or resetting stops it
	s.playThrough(true);
	tick();
	s.prev();
	assert.equal(s.playing, false);
	s.playThrough(true);
	s.reset();
	assert.equal(s.playing, false);
	assert.equal(queue.length, 0);
	// not while editing; not a problem (it would give the answer away); not a record without moves
	s.setEdit(true);
	assert.equal(s.playable, false);
	assert.equal(new Session(h, 'note.md', PROBLEM).playable, false);
	assert.equal(new Session(h, 'note.md', '(;SZ[9]AB[cc])').playable, false);
});

test('edit: unlocking can discard the moves played while locked', () => {
	const s = new Session(host(), 'note.md', PROBLEM);
	const saved = s.home.children.length;
	click(s, 'bb');
	click(s, 'cc');
	assert.equal(s.playedMoves, 2);
	s.setEdit(true, false);
	assert.equal(s.edit, true);
	// gone, from the board and the tree: editing starts where they began
	assert.equal(s.cur, s.home);
	assert.equal(s.home.children.length, saved);
	assert.equal(s.dirtyTree, false);
	assert.equal(s.playedMoves, 0);
});

test('crop and the resting view', () => {
	const s = make('scale: 0.8\n' + PROBLEM_SGF);
	s.setEdit(true);
	let m = s.model();
	assert.deepEqual(m.view, { x0: 0, y0: 0, x1: 18, y1: 18 });
	assert.deepEqual(m.crop, { x0: 12, y0: 0, x1: 18, y1: 5 });
	s.setCrop({ x0: 9, y0: 0, x1: 18, y1: 9 });
	assert.deepEqual(s.header, ['scale: 0.8', 'view: K10-T19']);
	assert.equal(s.dirtyHeader, true);
	assert.deepEqual(s.model().crop, { x0: 9, y0: 0, x1: 18, y1: 9 });
	assert.ok(s.blockBody().startsWith('scale: 0.8\nview: K10-T19\n(;GM[1]'));
	s.setCrop({ x0: 0, y0: 0, x1: 18, y1: 18 });
	assert.deepEqual(s.header, ['scale: 0.8', 'view: full']);
	assert.equal(s.model().crop, null);
	s.setCrop(null);
	assert.deepEqual(s.header, ['scale: 0.8']);
	s.setEdit(false);
	m = s.model();
	assert.deepEqual(m.view, { x0: 12, y0: 0, x1: 18, y1: 5 });
	assert.equal(m.crop, null);
	// VW in the SGF is honoured, the option line wins over it, the setting is the fallback
	assert.deepEqual(make('(;SZ[19]VW[aa:jj]AB[cc])').model().view, { x0: 0, y0: 0, x1: 9, y1: 9 });
	assert.deepEqual(make('view: full\n(;SZ[19]VW[aa:jj]AB[cc])').model().view, { x0: 0, y0: 0, x1: 18, y1: 18 });
	assert.deepEqual(make('(;SZ[19]AB[cc])', { view: 'full' }).model().view, { x0: 0, y0: 0, x1: 18, y1: 18 });
	assert.deepEqual(make('(;SZ[19]AB[cc])').model().view, { x0: 0, y0: 0, x1: 4, y1: 4 });
	// a visible area that is not on this board is ignored: the board is cropped as if it were not there
	assert.deepEqual(make('(;SZ[9]VW[zz]AB[cc])').model().view, { x0: 0, y0: 0, x1: 4, y1: 4 });
	assert.deepEqual(make('(;SZ[9]VW[zz]AB[cc])', { view: 'full' }).model().view, { x0: 0, y0: 0, x1: 8, y1: 8 });
});

test('figure switch: the locked board shows the main line numbered', () => {
	const s = make('scale: 0.8\n(;SZ[9]AB[cc]AW[gg];B[dd];W[ee];B[ff])');
	assert.equal(label(s, 'dd'), undefined); // (where the moves lead, without their numbers)
	s.setEdit(true);
	assert.equal(s.figure, false);
	s.setFigure(true);
	assert.deepEqual(s.header, ['scale: 0.8', 'numbers: on']);
	assert.equal(s.figure, true);
	assert.equal(s.dirtyHeader, true);
	s.setEdit(false); // locking goes to the resting position, which is now the end of the line
	assert.equal(s.cur, s.home);
	assert.equal(moveOf(s.home), 'Bff');
	assert.equal(label(s, 'dd'), '1');
	assert.equal(label(s, 'ff'), '3');
	assert.equal(s.model().hint, '');
	assert.ok(s.blockBody().startsWith('scale: 0.8\nnumbers: on\n(;SZ[9]'));
	s.setEdit(true);
	s.undo();
	assert.deepEqual(s.header, ['scale: 0.8']);
	s.setFigure(true);
	s.setFigure(false);
	assert.deepEqual(s.header, ['scale: 0.8']);
	assert.equal(s.model().labels.size, 3); // (unlocked: every move shows its place)
	s.setEdit(false);
	assert.equal(s.model().labels.size, 0);
	// a range written by hand comes back when the figure is switched on again
	const r = make('numbers: 2-3 from 1\n(;SZ[9];B[dd];W[ee];B[ff])');
	r.setEdit(true);
	r.setFigure(false);
	assert.deepEqual(r.header, []);
	r.setFigure(true);
	assert.deepEqual(r.header, ['numbers: 2-3 from 1']);
});

test('the start switch chooses the position the board opens at', () => {
	const s = make('scale: 0.8\n(;SZ[9];B[dd];W[ee](;B[ff];W[gg])(;B[cc]))');
	assert.equal(moveOf(s.home), 'Wgg'); // a game record opens at its last move
	s.setEdit(true);
	assert.equal(s.hasStart, false);
	s.first();
	s.next();
	s.next();
	assert.equal(s.canSetStart, true);
	s.toggleStart();
	assert.deepEqual(s.header, ['scale: 0.8', 'move: 2']);
	assert.equal(s.dirtyHeader, true);
	assert.equal(s.home, s.cur);
	assert.equal(s.hasStart, true);
	assert.equal(s.blockBody(), 'scale: 0.8\nmove: 2\n(;SZ[9];B[dd];W[ee](;B[ff];W[gg])(;B[cc]))'); // the game itself is left alone
	s.last();
	s.setEdit(false); // locking goes to the chosen position
	assert.equal(moveOf(s.cur), 'Wee');
	assert.equal(s.model().grid[5 * 9 + 5], 0); // move 3 is not on the board
	// the opening position itself is "move: 0"
	s.setEdit(true);
	s.first();
	s.toggleStart();
	assert.deepEqual(s.header, ['scale: 0.8', 'move: 0']);
	assert.equal(s.home, s.root);
	// pressed again on the chosen position, the choice is taken back
	s.toggleStart();
	assert.deepEqual(s.header, ['scale: 0.8']);
	assert.equal(s.hasStart, false);
	assert.equal(moveOf(s.home), 'Wgg');
	// undo puts the line back
	s.undo();
	assert.deepEqual(s.header, ['scale: 0.8', 'move: 0']);
	// a variation cannot be reached by a move number
	s.first();
	s.next();
	s.next();
	s.next();
	s.sibling(1);
	assert.equal(moveOf(s.cur), 'Bcc');
	assert.equal(s.canSetStart, false);
	s.toggleStart();
	assert.deepEqual(s.header, ['scale: 0.8', 'move: 0']);
	// nor can a setup step after a move: "move: 1" leads to the move itself
	const t = make('(;SZ[9];B[dd];AW[ee];W[ff])');
	t.setEdit(true);
	t.first();
	t.next();
	assert.equal(t.canSetStart, true);
	t.next();
	assert.equal(t.canSetStart, false);
	// a root that only carries game info counts as the start
	const g = make('(;GM[1]SZ[9]PB[x];AB[cc]AW[dd];B[ee])');
	g.setEdit(true);
	g.first();
	g.toggleStart();
	assert.deepEqual(g.header, ['move: 0']);
});

test('a board that is not a problem shows the verdict of a marked line played out to its end', () => {
	// a numbered sequence from an empty board, its last move marked ✓, opening at move 1
	const body = 'numbers: on\nmove: 1\n(;GM[1]SZ[19];B[pd];W[qf];B[nc];W[rd];B[qc];W[qi]TE[1])';
	const s = make(body);
	assert.equal(s.problem, false);
	assert.equal(moveOf(s.home), 'Bpd');
	assert.equal(s.status(), null);
	click(s, 'qf');
	click(s, 'nc');
	click(s, 'rd');
	assert.equal(s.status(), null); // the line goes on
	click(s, 'qc');
	click(s, 'qi');
	assert.equal(moveOf(s.cur), 'Wqi');
	assert.equal(s.status(), 'correct');
	assert.equal(s.model().status, 'correct');
	// resting on the end of the line is not playing it out
	assert.equal(make('(;SZ[9];B[aa];W[bb]TE[1])').status(), null);
	// an unmarked line says nothing: no judging by itself
	const u = make('move: 0\n(;SZ[9];B[aa];W[bb])');
	click(u, 'aa');
	assert.equal(moveOf(u.cur), 'Wbb');
	assert.equal(u.status(), null);
	// a mark earlier on the line covers what follows; ✗ works the same
	const x = make('move: 0\n(;SZ[9];B[aa](;W[bb];B[cc])(;W[dd]BM[1];B[ee]))');
	click(x, 'aa');
	x.goto(x.cur.parent!.children[0]); // (the board answered with the main line: take the other reply)
	x.sibling(1);
	assert.equal(moveOf(x.cur), 'Wdd');
	x.next();
	assert.equal(moveOf(x.cur), 'Bee');
	assert.equal(x.status(), 'incorrect');
	// "problem: no" asks for no judging at all
	const n = make('problem: no\nmove: 0\n(;SZ[9];B[aa];W[bb]TE[1])');
	click(n, 'aa');
	assert.equal(moveOf(n.cur), 'Wbb');
	assert.equal(n.status(), null);
	// and playing off the saved lines judges nothing
	const o = make('move: 0\n(;SZ[9];B[aa];W[bb]TE[1])');
	click(o, 'cc');
	assert.equal(o.status(), null);
});

test('the problem switch writes "problem: yes", or takes the line out', () => {
	const p = make(PROBLEM_SGF);
	assert.equal(p.problem, false);
	p.setEdit(true);
	p.setProblem(true);
	assert.deepEqual(p.header, ['problem: yes']);
	assert.equal(p.problem, true);
	assert.equal(p.dirtyHeader, true);
	p.setProblem(false);
	assert.deepEqual(p.header, []);
	assert.equal(p.problem, false);
	p.undo();
	assert.deepEqual(p.header, ['problem: yes']);
	// (a line that says no says yes instead)
	const n = make('problem: no\n' + PROBLEM_SGF);
	n.setProblem(true);
	assert.deepEqual(n.header, ['problem: yes']);
	// the other lines stay
	const g = make('scale: 0.8\n(;SZ[9];B[aa];W[bb])');
	g.setProblem(true);
	assert.deepEqual(g.header, ['scale: 0.8', 'problem: yes']);
	assert.equal(g.problem, true);
	g.setProblem(false);
	assert.deepEqual(g.header, ['scale: 0.8']);
	// asking for what it already is changes nothing
	const before = g.header.slice();
	g.setProblem(false);
	assert.deepEqual(g.header, before);
});

test('stepping back and forth on a locked board stays within the moves played on it', () => {
	// opens at move 1 of a recorded sequence
	const s = make('move: 1\n(;SZ[9];B[aa];W[bb];B[cc];W[dd])');
	assert.equal(moveOf(s.home), 'Baa');
	assert.equal(s.canStepBack, false); // the record before the resting position is not ours to step into
	assert.equal(s.canStepForth, false); // nor is the record after it
	s.stepBack();
	s.stepForth();
	assert.equal(s.cur, s.home);
	click(s, 'bb'); // the saved move, answered by the saved reply
	assert.equal(moveOf(s.cur), 'Bcc');
	assert.equal(s.canStepBack, true);
	s.stepBack();
	assert.equal(moveOf(s.cur), 'Wbb');
	s.stepBack();
	assert.equal(s.cur, s.home);
	assert.equal(s.canStepBack, false);
	s.stepBack(); // (stays)
	assert.equal(s.cur, s.home);
	s.stepForth();
	s.stepForth();
	assert.equal(moveOf(s.cur), 'Bcc');
	assert.equal(s.canStepForth, false); // W[dd] was never played here
	// a move of one's own off the record steps the same way
	s.reset();
	assert.equal(s.canStepForth, false); // a fresh try has nothing to make again
	click(s, 'ee');
	assert.equal(s.cur.temp, true);
	s.stepBack();
	assert.equal(s.cur, s.home);
	s.stepBack(); // (the scratch move is still in the tree: that is no reason to step into the record)
	assert.equal(s.cur, s.home);
	s.stepForth();
	assert.equal(s.cur.temp, true);
	// steps taken back while editing are not the solver's to make again
	s.reset();
	s.setEdit(true);
	s.next();
	s.next();
	s.prev();
	s.prev();
	assert.equal(s.cur, s.home);
	s.setEdit(false);
	assert.equal(s.canStepForth, false);
	s.stepForth();
	assert.equal(s.cur, s.home);
});

test('showing the solution plays out the first line judged correct', () => {
	const s = make(PROBLEM);
	assert.equal(moveOf(s.solution()!), 'Bra'); // nothing is marked ✓: the main line is the answer
	click(s, 'qa'); // a wrong try first
	s.showSolution();
	assert.equal(s.cur, s.solution()); // started over, then played the answer out
	assert.equal(s.cur.temp, undefined);
	assert.equal(s.reveal, true); // the panel shows the saved lines too
	assert.equal(s.status(), 'correct');
	assert.equal(label(s, 'sb'), '1'); // numbered from the resting position, like moves one plays
	// it can be stepped back through, but not past where the board rests
	s.stepBack();
	s.stepBack();
	s.stepBack();
	assert.equal(s.cur, s.home);
	assert.equal(s.canStepBack, false);
	s.stepForth();
	assert.equal(moveOf(s.cur), 'Bsb');
	s.reset();
	assert.equal(s.solutionShown, null);
	assert.equal(s.reveal, false);
	// a line marked ✓ is the answer, wherever it is
	const t = make('problem: yes\n(;SZ[9]AB[cc]AW[dd](;B[ee];W[ff])(;B[gg];W[hh]TE[1]))');
	assert.equal(moveOf(t.solution()!), 'Whh');
	// from a chosen start
	const m = make('move: 2\n' + PROBLEM);
	assert.equal(moveOf(m.solution()!), 'Bra');
	// no answer saved, or no problem: nothing to show
	assert.equal(make('problem: yes\n(;SZ[9]AB[cc]AW[dd](;B[ee]BM[1])(;B[gg]BM[1]))').solution(), null);
	assert.equal(make('(;SZ[9];B[ee];W[ff]TE[1])').solution(), null);
	// and never while editing
	const e = make(PROBLEM);
	e.setEdit(true);
	e.showSolution();
	assert.equal(e.cur, e.home);
});

test('the shuffle switch: decided once, shown only while locked', () => {
	const s = make('scale: 0.8\n' + PROBLEM_SGF);
	assert.equal(s.randomized, false);
	assert.equal(s.orientation, null);
	s.setEdit(true);
	s.setRandomize(true);
	assert.deepEqual(s.header, ['scale: 0.8', 'randomize: on']);
	assert.equal(s.orientation, null); // while editing, the board is shown as recorded
	s.setEdit(false);
	// (the asserts above taught TypeScript that it is null: it is not, any more)
	const o = s.orientation as { t: number; swap: boolean } | null;
	assert.ok(o && o.t >= 0 && o.t < 8);
	assert.equal(s.orientation, o); // the same for as long as the board lives
	s.reset();
	assert.equal(s.orientation, o);
	s.setEdit(true);
	s.setRandomize(false);
	assert.deepEqual(s.header, ['scale: 0.8']);
	s.setEdit(false);
	assert.equal(s.orientation, null);
	// a board that is not square is never turned on its side
	for (let i = 0; i < 30; i++) assert.ok(make('randomize: on\n(;SZ[13:9]AB[aa]AW[bb];B[cc])').orientation!.t < 4);
	// a board that is still waiting for its file has nothing to turn yet
	assert.equal(make('randomize: on\nsgf: [[x.sgf]]').orientation, null);
});

test('replies chosen at random come from the saved ones, all of them in time', () => {
	// three saved answers to the same move
	const body = 'move: 0\n(;SZ[9]AB[cc]AW[dd];B[ee](;W[ff])(;W[gg])(;W[hh]))';
	const seen = new Set<string>();
	for (let i = 0; i < 200 && seen.size < 3; i++) {
		const s = make(body, { reply: 'random' });
		click(s, 'ee');
		seen.add(moveOf(s.cur));
	}
	assert.deepEqual([...seen].sort(), ['Wff', 'Wgg', 'Whh']);
	// "first" always plays the first saved one
	for (let i = 0; i < 20; i++) {
		const s = make(body, { reply: 'first' });
		click(s, 'ee');
		assert.equal(moveOf(s.cur), 'Wff');
	}
	assert.equal(DEFAULT_SETTINGS.reply, 'random');
});

test('a problem with a chosen start is solved from there', () => {
	const s = make(PROBLEM);
	s.setEdit(true);
	s.first();
	s.next(); // B[sb], main line
	s.next(); // W[sc]
	s.toggleStart();
	assert.deepEqual(s.header, ['problem: yes', 'move: 2']);
	s.setEdit(false);
	assert.equal(moveOf(s.cur), 'Wsc');
	assert.equal(s.model().hint, 'Black to play');
	click(s, 'ra');
	assert.equal(s.status(), 'correct');
});

test('boards that live in a file load later and never inline their SGF', () => {
	const s = make('sgf: [[games/x.sgf]]\nmove: 2');
	assert.equal(s.ready, false);
	assert.equal(s.fileRef, '[[games/x.sgf]]');
	s.load('(;SZ[9];B[aa];W[bb];B[cc])');
	assert.equal(s.ready, true);
	assert.equal(moveOf(s.home), 'Wbb');
	s.setEdit(true);
	s.setComment('hello');
	assert.equal(s.blockBody(), 'sgf: [[games/x.sgf]]\nmove: 2');
	assert.equal(s.gameText(), '(;SZ[9];B[aa];W[bb]C[hello];B[cc])');
	// reloading after an outside change keeps our place
	s.reload('(;SZ[9];B[aa];W[bb]C[changed];B[cc];W[dd])');
	assert.equal(moveOf(s.cur), 'Wbb');
	assert.equal(getText(s.cur, 'C'), 'changed');
	assert.equal(s.edit, true);
});

test('what a change dirties: comments do not redraw the tree, header undo does not touch the game', () => {
	const s = make('sgf: x.sgf');
	s.load('(;SZ[9]AB[cc]AW[dd];B[ee])');
	s.setEdit(true);
	s.next();
	let rev = s.treeRev;
	s.setComment('a');
	assert.equal(s.treeRev, rev + 1); // a comment appeared
	rev = s.treeRev;
	s.setComment('ab');
	s.setComment('abc');
	assert.equal(s.treeRev, rev);
	s.setComment('Wrong.'); // ...unless it changes a verdict
	assert.equal(s.treeRev, rev + 1);
	assert.equal(s.dirtyTree, true);
	s.dirtyTree = false;
	s.setCrop({ x0: 0, y0: 0, x1: 4, y1: 4 });
	assert.equal(s.dirtyTree, false);
	assert.equal(s.dirtyHeader, true);
	s.dirtyHeader = false;
	s.setComment('typed after the crop');
	s.dirtyTree = false; // (as if it had been saved to the file)
	s.undo(); // takes the comment back
	s.undo(); // takes the crop back: the game is not touched...
	assert.equal(s.dirtyHeader, true);
	assert.equal(s.opts.view, undefined);
	s.redo();
	s.redo(); // ...so nothing typed since is lost
	assert.equal(getText(s.cur, 'C'), 'typed after the crop');
	assert.equal(s.opts.view, 'A5-E9');
});

test('captions and comments', () => {
	const s = make('caption: Problem 1\nproblem: yes\n(;SZ[9]AB[aa]AW[bb]C[root comment];B[cc]C[after])');
	assert.equal(s.model().text, 'Problem 1');
	s.next();
	assert.equal(s.model().text, 'after');
	const q = make('(;SZ[9]AB[aa]AW[bb]C[root comment];B[cc]C[after])', { showComments: false });
	assert.equal(q.model().text, '');
	const r = make('comments: on\n(;SZ[9]AB[aa]AW[bb]C[root comment])', { showComments: false });
	assert.equal(r.model().text, 'root comment');
	const t = make('comments: off\n(;SZ[9]AB[aa]AW[bb]C[root comment])');
	assert.equal(t.model().text, '');
});

test('change notifications fire once per action', () => {
	const s = make(PROBLEM);
	let n = 0;
	const fn = () => n++;
	s.on(fn);
	click(s, 'sb'); // move + immediate reply
	assert.equal(n, 2);
	s.reset();
	assert.equal(n, 3);
	s.off(fn);
	s.next();
	assert.equal(n, 3);
});

test('a session remembers what it wrote lately, so a block drawn from it can be handed back', () => {
	const s = make('(;SZ[9]AB[cc])');
	assert.equal(s.lastWrite, 0);
	assert.equal(s.wroteAt('(;SZ[9]AB[cc])', 0), 0); // text it was made from is not text it wrote
	const first = s.expecting('(;SZ[9]\n AB[cc][dd])\n', 1000);
	s.expecting('(;SZ[9]AB[cc][dd][ee])', 2000);
	assert.equal(s.lastWrite, 2000);
	// white space does not matter, time does
	assert.equal(s.wroteAt('(;SZ[9]AB[cc][dd])', 500), 1000);
	assert.equal(s.wroteAt('(;SZ[9]AB[cc][dd])', 1500), 0);
	assert.equal(s.wroteAt('(;SZ[9]AB[cc][dd][ee])', 1500), 2000);
	// the same text written again later counts from the later time
	s.expecting('(;SZ[9]AB[cc][dd])', 3000);
	assert.equal(s.wroteAt('(;SZ[9]AB[cc][dd])', 1500), 3000);
	// a write that failed is taken back
	s.written.splice(s.written.indexOf(first), 1);
	assert.equal(s.wroteAt('(;SZ[9]AB[cc][dd])', 500), 3000);
	// the record stays short
	for (let i = 0; i < 40; i++) s.expecting('x' + i, 4000 + i);
	assert.ok(s.written.length <= 12);
	assert.equal(s.lastWrite, 4039);
});

test('changing only an option leaves the game text exactly as it was written', () => {
	// odd spacing, a long line, lower-case letters in a property name: all legal, none of it ours to tidy
	const game = '( ;SiZe[9]  AB[cc]\n\n   AW[gg] C[' + 'long '.repeat(30) + '] ;B[dd] )';
	const s = make('scale: 0.8\n' + game);
	assert.equal(s.error, '');
	assert.equal(s.w, 9);
	s.setEdit(true);
	s.setCrop({ x0: 0, y0: 0, x1: 8, y1: 4 });
	assert.equal(s.blockBody(), 'scale: 0.8\nview: A5-J9\n' + game);
	s.wrote(s.blockBody());
	s.dirtyHeader = false;
	s.setFigure(true);
	assert.equal(s.blockBody(), 'scale: 0.8\nview: A5-J9\nnumbers: on\n' + game);
	s.wrote(s.blockBody());
	s.dirtyHeader = false;
	// undoing an option change does not touch it either
	s.undo();
	assert.equal(s.dirtyTree, false);
	assert.equal(s.blockBody(), 'scale: 0.8\nview: A5-J9\n' + game);
	s.wrote(s.blockBody());
	s.dirtyHeader = false;
	// once the game itself changes it is written out afresh
	s.first();
	s.setTool('black');
	click(s, 'ee');
	assert.equal(s.dirtyTree, true);
	const out = s.blockBody();
	assert.ok(out.startsWith('scale: 0.8\nview: A5-J9\n(;SZ[9]AB[cc][ee]AW[gg]C[long long'), out);
	assert.equal(parseSgf(out.slice(out.indexOf('(')))[0].children.length, 1);
});

test('numbers while editing: every move shows its place; locked, only what is played from the resting position', () => {
	// a record: at rest no numbers, in edit mode 1, 2, 3
	const s = make('(;SZ[9];B[ee];W[cc];B[gg])');
	assert.equal(s.model().labels.size, 0);
	s.setEdit(true);
	assert.equal(label(s, 'ee'), '1');
	assert.equal(label(s, 'gg'), '3');
	click(s, 'aa');
	assert.equal(label(s, 'aa'), '4');
	s.setEdit(false);
	assert.equal(s.model().labels.size, 0);
	// a position with a line saved from it: the same either way
	const p = make('move: 0\n(;SZ[9]AB[cc]AW[gg];B[dd];W[ee])');
	p.setEdit(true);
	p.last();
	assert.equal(label(p, 'dd'), '1');
	assert.equal(label(p, 'ee'), '2');
	p.setEdit(false);
	click(p, 'dd');
	assert.equal(label(p, 'dd'), '1');
	// "move: 2" rests after move 2: playing on counts from 1, editing shows the real numbers
	const m = make('move: 2\n(;SZ[9];B[aa];W[bb];B[cc])');
	assert.equal(m.model().labels.size, 0);
	m.next();
	assert.equal(label(m, 'cc'), '1');
	m.setEdit(true);
	assert.equal(label(m, 'cc'), '3');
	assert.equal(label(m, 'aa'), '1');
	// switched off in the settings: no numbers in either state
	const off = make('(;SZ[9];B[ee];W[cc])', { numberPlayed: false });
	off.setEdit(true);
	assert.equal(off.model().labels.size, 0);
	// an explicit figure keeps its own numbering while editing
	const f = make('numbers: 2-3 from 7\n(;SZ[9];B[aa];W[bb];B[cc])');
	f.setEdit(true);
	assert.equal(label(f, 'aa'), undefined);
	assert.equal(label(f, 'bb'), '7');
});

test('numbers in a variation: 1, 2, 3 from where it leaves the main line; a variation of it counts on', () => {
	// main line ee cc gg cg gc; a variation after move 3: gc cg, then dd, or ff (a variation of it)
	const GAME = '(;SZ[9];B[ee];W[cc];B[gg](;W[cg];B[gc])(;W[gc];B[cg](;W[dd])(;W[ff])))';
	const nodeAt = (s: Session, ...kids: number[]) => kids.reduce((n, k) => n.children[k], s.root);
	const s = make(GAME);
	s.setEdit(true);
	const variation = nodeAt(s, 0, 0, 0, 1);
	s.goto(nodeAt(s, 0, 0, 0, 1, 0, 0));
	assert.deepEqual(['gc', 'cg', 'dd'].map((p) => label(s, p)), ['1', '2', '3']);
	// the main line's stones before it are not numbered: the variation's own are
	assert.deepEqual(['ee', 'cc', 'gg'].map((p) => label(s, p)), [undefined, undefined, undefined]);
	assert.equal(s.variationBase(), 3);
	assert.equal(s.variationBase(variation), 3);
	s.goto(nodeAt(s, 0, 0, 0, 1, 0, 1));
	assert.deepEqual(['gc', 'cg', 'ff'].map((p) => label(s, p)), ['1', '2', '3']);
	// the main line keeps the game's numbers
	s.goto(nodeAt(s, 0, 0, 0, 0, 0));
	assert.equal(s.variationBase(), null);
	assert.deepEqual(['ee', 'cc', 'gg', 'cg', 'gc'].map((p) => label(s, p)), ['1', '2', '3', '4', '5']);
	// locked, the same in the variation; on the main line, what is played from where it rests
	s.setEdit(false);
	s.goto(nodeAt(s, 0, 0, 0, 1, 0, 1));
	assert.deepEqual(['gc', 'cg', 'ff', 'ee'].map((p) => label(s, p)), ['1', '2', '3', undefined]);
	// a move tried on a locked board after stepping back from its resting position
	const r = make('(;SZ[9];B[ee];W[cc];B[gg])');
	r.prev();
	r.prev();
	click(r, 'dd');
	assert.equal(label(r, 'dd'), '1');
	assert.equal(label(r, 'ee'), undefined);
	// a problem: its lines all count from its start
	const p = make('problem: yes\n(;GM[1]SZ[19]AB[pb][qc][rc]AW[oc][pd][qd][rd];B[sb](;W[sc];B[ra])(;W[ra];B[sc]))');
	assert.equal(p.problem, true);
	p.setEdit(true);
	p.goto(nodeAt(p, 0, 1, 0));
	assert.equal(p.variationBase(), null);
	assert.deepEqual(['sb', 'ra', 'sc'].map((pt) => label(p, pt)), ['1', '2', '3']);
	// the file numbers a variation itself (MN): its numbers stand, from the move that says so
	const mn = make('(;SZ[9];B[ee];W[cc](;B[gg])(;B[cg]MN[10];W[gc]))');
	mn.setEdit(true);
	mn.goto(nodeAt(mn, 0, 0, 1, 0));
	assert.equal(mn.variationBase(), null);
	assert.deepEqual(['cg', 'gc'].map((pt) => label(mn, pt)), ['10', '11']);
	const later = make('(;SZ[9];B[ee];W[cc](;B[gg])(;B[cg];W[gc]MN[20];B[dd]))');
	assert.equal(later.variationBase(nodeAt(later, 0, 0, 1)), 2);
	assert.equal(later.variationBase(nodeAt(later, 0, 0, 1, 0, 0)), null);
	// numbers switched off stay off
	for (const off of [make(GAME, { numberPlayed: false }), make('numbers: off\n' + GAME)]) {
		off.setEdit(true);
		off.goto(nodeAt(off, 0, 0, 0, 1, 0));
		assert.equal(off.model().labels.size, 0);
	}
});

test('a problem keeps its saved lines out of sight until asked, or until it is being edited', () => {
	const s = make(PROBLEM);
	let n = 0;
	s.on(() => n++);
	assert.equal(s.concealed, true);
	click(s, 'sb');
	assert.equal(s.concealed, true); // playing does not change that, nor does finishing the line
	click(s, 'ra');
	assert.equal(s.status(), 'correct');
	assert.equal(s.concealed, true);
	n = 0;
	s.setReveal(true);
	assert.equal(n, 1);
	assert.equal(s.concealed, false);
	s.setReveal(true);
	assert.equal(n, 1);
	// a fresh try hides them again
	s.reset();
	assert.equal(s.concealed, true);
	// editing shows everything; locking starts over
	s.setEdit(true);
	assert.equal(s.concealed, false);
	s.setReveal(true);
	s.setEdit(false);
	assert.equal(s.concealed, true);
	// nothing to hide on a board that is not a problem, or when the setting says so
	assert.equal(make('(;SZ[9];B[ee];W[cc])').concealed, false);
	assert.equal(make('problem: no\n' + PROBLEM_SGF).concealed, false);
	assert.equal(make(PROBLEM, { hideAnswers: false }).concealed, false);
});

test('a board is a problem only when its block says so, whatever is on it', () => {
	const s = make(PROBLEM_SGF);
	assert.equal(s.problem, false);
	assert.equal(s.concealed, false);
	assert.equal(s.solution(), null);
	assert.equal(s.playable, true);
	assert.equal(moveOf(s.cur), 'Bra'); // rests where its moves lead, as any record does
	assert.equal(make(PROBLEM).problem, true);
	assert.equal(make('problem: no\n' + PROBLEM_SGF).problem, false);
	assert.equal(make('problem:\n' + PROBLEM_SGF).problem, false);
});

test('the buttons beside a locked board walk a record both ways; on a problem, only what was played', () => {
	// a record: from its resting position back to the start, and forward again to the end
	const s = make('(;SZ[9];B[ee];W[cc];B[gg])');
	assert.deepEqual([s.canGoBack, s.canGoForth], [true, false]);
	s.goBack();
	assert.equal(moveOf(s.cur), 'Wcc');
	assert.deepEqual([s.canGoBack, s.canGoForth], [true, true]);
	s.goBack();
	s.goBack();
	assert.equal(s.cur, s.start);
	assert.deepEqual([s.canGoBack, s.canGoForth], [false, true]);
	s.goBack();
	assert.equal(s.cur, s.start);
	s.goForth();
	assert.equal(moveOf(s.cur), 'Bee');
	// the first position after a root that only holds game info is the start: not before it
	const g = make('move: 0\n(;GM[1]SZ[9];AB[cc];W[ee])');
	assert.equal(g.canGoBack, false);
	assert.equal(g.canGoForth, true);
	// forward into the variation one came from
	const v = make('(;SZ[9];B[ee](;W[cc])(;W[dd]))');
	v.goto(v.root.children[0].children[1]);
	v.goBack();
	v.goForth();
	assert.equal(moveOf(v.cur), 'Wdd');
	// nothing to walk
	const n = make('(;SZ[9]AB[cc])');
	assert.deepEqual([n.canGoBack, n.canGoForth], [false, false]);
	// a problem gives nothing away
	const p = make(PROBLEM);
	assert.deepEqual([p.canGoBack, p.canGoForth], [false, false]);
	p.goForth();
	assert.equal(p.cur, p.home);
	click(p, 'sb');
	assert.deepEqual([p.canGoBack, p.canGoForth], [true, false]);
	p.goForth(); // (the answer goes on from here)
	assert.equal(moveOf(p.cur), 'Wsc');
	p.goBack();
	assert.deepEqual([p.canGoBack, p.canGoForth], [true, true]);
	p.goForth();
	assert.equal(moveOf(p.cur), 'Wsc');
	// nor what comes before a start chosen partway
	const m = make('move: 2\n' + PROBLEM);
	assert.equal(m.canGoBack, false);
});

test('blocks the plugin will not edit, or not show: no game where one is asked for, a game cut short', () => {
	// "game: 2" in a block that holds no game at all: nothing to show, and nothing gets appended
	let s = make('game: 2');
	assert.match(s.error, /holds no game yet/);
	s = make('game: 3\n(;SZ[9]AB[cc])');
	assert.match(s.error, /holds 1 game; there is no game 3/);
	// a remark with a parenthesis that is never closed does not hide the game after it
	s = make('(note: see below\n(;SZ[9]AB[cc])');
	assert.equal(s.error, '');
	assert.equal(s.w, 9);
	s.setEdit(true);
	s.setTool('black');
	click(s, 'ee');
	assert.equal(s.blockBody(), '(note: see below\n(;SZ[9]AB[cc][ee])');
	s.wrote(s.blockBody());
	s.dirtyTree = false;
	click(s, 'gg');
	assert.equal(s.blockBody(), '(note: see below\n(;SZ[9]AB[cc][ee][gg])'); // (not appended a second time)
	// a game that is never closed can be looked at, but what follows it is not ours to swallow
	s = make('(;SZ[9]AB[cc]\nsome notes kept below');
	assert.equal(s.error, '');
	assert.equal(stone(s, 'cc'), 1);
	assert.match(s.cantEdit, /no closing parenthesis/);
	s.setEdit(true);
	assert.equal(s.edit, false);
	// a reason that comes from where the board is shown is not wiped out by what its file says
	s = make('(;SZ[9]AB[cc])');
	s.fixed = 'not here';
	s.readOnly = '';
	assert.equal(s.cantEdit, 'not here');
	s.setEdit(true);
	assert.equal(s.edit, false);
});

test('figure switch: what the numbers line said before comes back', () => {
	const s = make('numbers: off\n(;SZ[9];B[aa];W[bb])');
	s.setEdit(true);
	s.setFigure(true);
	assert.deepEqual(s.header, ['numbers: on']);
	s.setFigure(false);
	assert.deepEqual(s.header, ['numbers: off']);
	// a range written by hand comes back when the figure is switched on again
	const r = make('numbers: 2-2 from 5\n(;SZ[9];B[aa];W[bb])');
	r.setEdit(true);
	r.setFigure(false);
	assert.deepEqual(r.header, []);
	r.setFigure(true);
	assert.deepEqual(r.header, ['numbers: 2-2 from 5']);
});

test('undo and redo keys on a locked board only take back, and make again, what was done on it', () => {
	const s = make(PROBLEM);
	s.stepBack(); // nothing done yet: nothing happens
	assert.equal(s.cur, s.home);
	s.stepForth(); // (and it does not walk into the saved answer)
	assert.equal(s.cur, s.home);
	click(s, 'aa'); // a move of one's own
	assert.equal(s.cur.temp, true);
	s.stepBack();
	assert.equal(s.cur, s.home);
	s.stepForth();
	assert.equal(s.cur.temp, true);
	s.stepBack();
	s.stepBack(); // back at the start, with the scratch move still in the tree: one more step is possible, and harmless
	s.reset();
	assert.equal(s.cur, s.home);
	assert.equal(s.moved, false);
});

// ---- the next move's number (the Play palette's box)

const numbersOf = (s: Session) => [...s.model().labels].map(([i, v]) => xy2pt(i % s.w, Math.floor(i / s.w)) + '=' + v).sort().join(' ');
const unlocked = (body: string) => { const s = make(body); s.setEdit(true); return s; };

test('a number given to the next move of a position waits for the move, which takes it; the moves after it count on', () => {
	const s = unlocked('(;SZ[9]AB[cc][dd]AW[ee])');
	assert.equal(s.nextNo, 1);
	s.setNextNo(51);
	assert.equal(s.nextNo, 51);
	assert.equal(s.blockBody(), '(;SZ[9]AB[cc][dd]AW[ee])'); // nothing to write yet
	click(s, 'gg');
	click(s, 'gc');
	assert.equal(s.blockBody(), '(;SZ[9]AB[cc][dd]AW[ee];B[gg]MN[51];W[gc])');
	assert.equal(numbersOf(s), 'gc=52 gg=51');
	assert.equal(s.position().moveNo, 52);
	assert.equal(s.nextNo, 53);
	// taking the first move back brings the number back with it, to be played again
	s.undo();
	s.undo();
	assert.equal(s.blockBody(), '(;SZ[9]AB[cc][dd]AW[ee])');
	assert.equal(s.nextNo, 51);
	click(s, 'cg');
	assert.equal(s.blockBody(), '(;SZ[9]AB[cc][dd]AW[ee];B[cg]MN[51])');
	assert.equal(s.nextNo, 52);
	// the move has it, and nothing waits any more: another first move is a variation like any other
	s.prev();
	click(s, 'gc');
	assert.equal(s.blockBody(), '(;SZ[9]AB[cc][dd]AW[ee]\n(;B[cg]MN[51])\n(;B[gc]))');
});

test('the number that waits is the one of where it was typed: a move played somewhere else counts as ever', () => {
	const s = unlocked('(;SZ[9];B[cc];W[dd])');
	assert.equal(s.nextNo, 3);
	s.setNextNo(10);
	s.prev();
	assert.equal(s.nextNo, 2); // (the move that is there)
	click(s, 'gg'); // (another second move: a variation, its first move 1)
	assert.equal(s.blockBody(), '(;SZ[9];B[cc]\n(;W[dd])\n(;W[gg]))');
	assert.equal(s.nextNo, 2);
	s.undo();
	s.next();
	assert.equal(s.nextNo, 10);
	s.pass();
	assert.equal(s.blockBody(), '(;SZ[9];B[cc];W[dd];B[]MN[10])');
	// the count's own number is no number to write, typed after another one or not
	s.setNextNo(12);
	assert.equal(s.nextNo, 12);
	s.setNextNo(11);
	click(s, 'ee');
	assert.equal(s.blockBody(), '(;SZ[9];B[cc];W[dd];B[]MN[10];W[ee])');
});

test('the number of a move that is there is written to it, one step to undo; the count\'s own takes it off', () => {
	const s = unlocked('(;SZ[9]AB[aa];B[cc];W[dd];B[ee])');
	s.goto(s.root);
	assert.equal(s.nextNo, 1);
	s.setNextNo(5);
	s.setNextNo(51);
	assert.equal(s.blockBody(), '(;SZ[9]AB[aa];B[cc]MN[51];W[dd];B[ee])');
	s.last();
	assert.equal(numbersOf(s), 'cc=51 dd=52 ee=53');
	s.undo();
	assert.equal(s.blockBody(), '(;SZ[9]AB[aa];B[cc]MN[5];W[dd];B[ee])');
	s.undo();
	assert.equal(s.blockBody(), '(;SZ[9]AB[aa];B[cc];W[dd];B[ee])');
	s.redo();
	s.redo();
	assert.equal(s.blockBody(), '(;SZ[9]AB[aa];B[cc]MN[51];W[dd];B[ee])');
	s.goto(s.root);
	s.setNextNo(1);
	assert.equal(s.blockBody(), '(;SZ[9]AB[aa];B[cc];W[dd];B[ee])');
	// further on: this move and those after it, the ones before as they were
	s.next();
	s.setNextNo(20);
	assert.equal(s.blockBody(), '(;SZ[9]AB[aa];B[cc];W[dd]MN[20];B[ee])');
	s.last();
	assert.equal(numbersOf(s), 'cc=1 dd=20 ee=21');
	// a locked board that shows the figure numbers the same way
	const f = make('numbers: on\n(;SZ[9]AB[aa];B[cc]MN[51];W[dd];B[ee])');
	assert.equal(numbersOf(f), 'cc=51 dd=52 ee=53');
});

test('the next number in a variation is the variation\'s, and nothing is asked of a locked board', () => {
	const s = unlocked('(;SZ[9];B[cc];W[dd];B[ee])');
	s.goto(s.root.children[0]);
	// (beside the move that is there, a move starts a variation: 1)
	click(s, 'gg');
	assert.equal(numbersOf(s), 'gg=1');
	assert.equal(s.nextNo, 2);
	s.setNextNo(7);
	click(s, 'gc');
	assert.equal(s.blockBody(), '(;SZ[9];B[cc]\n(;W[dd];B[ee])\n(;W[gg];B[gc]MN[7]))');
	const l = make('(;SZ[9];B[cc])');
	l.setNextNo(9);
	assert.equal(l.nextNo, 2);
	click(l, 'ee');
	assert.equal(l.nextNo, 3);
	assert.equal(l.blockBody(), '(;SZ[9];B[cc])');
	// where the game goes on with stones set up, not with a move, a move played is a variation: 1
	const v = unlocked('(;SZ[9];B[cc];AB[ee])');
	v.prev();
	assert.equal(v.nextNo, 1);
	v.setNextNo(2);
	click(v, 'gg');
	assert.equal(v.blockBody(), '(;SZ[9];B[cc]\n(;AB[ee])\n(;W[gg]MN[2]))');
});
