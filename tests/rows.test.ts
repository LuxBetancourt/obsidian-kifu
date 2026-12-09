// Boards side by side: a block that holds several, each after a line of ---.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardSpans, splitBoards } from '../src/options';
import { addBlockUnder, addBoardBeside, blockOn, bodyOn, combined, combining, fences, findBlocks, follow, linesBeside, linesOf, readNote, replaceBody } from '../src/blocks';
import { emptyBody, trimBlank } from '../src/duplicate';
import { fitCell, roomFor } from '../src/ui/fit';

const lines = (text: string): string[] => text.split('\n');

test('a block is one board, unless a line of --- stands between two', () => {
	assert.deepEqual(boardSpans(lines('scale: 80%\n(;B[aa])')), [[0, 2]]);
	assert.deepEqual(splitBoards('(;B[aa])\n---\n(;W[bb])'), ['(;B[aa])', '(;W[bb])']);
	assert.deepEqual(splitBoards('(;B[aa])\n---\n(;W[bb])\n---\n(;B[cc])'), ['(;B[aa])', '(;W[bb])', '(;B[cc])']);
	// three dashes or more, and white space around them
	assert.deepEqual(splitBoards('(;B[aa])\n  -----\t\n(;W[bb])'), ['(;B[aa])', '(;W[bb])']);
	// each board has option lines of its own
	assert.deepEqual(splitBoards('scale: 80%\n(;B[aa])\n---\nmove: 2\n(;W[bb];B[cc])'), ['scale: 80%\n(;B[aa])', 'move: 2\n(;W[bb];B[cc])']);
	// among the option lines too (a board with no game: an empty one)
	assert.deepEqual(splitBoards('size: 9\n---\n(;W[bb])'), ['size: 9', '(;W[bb])']);
	// not a break: anything else on the line
	assert.equal(splitBoards('(;B[aa])\n--- x\n- - -\n—\n(;W[bb])').length, 1);
});

test('a line of --- inside a game is part of the game', () => {
	// in a comment
	assert.deepEqual(splitBoards('(;B[aa]C[first\n---\nsecond])\n---\n(;W[bb])'), ['(;B[aa]C[first\n---\nsecond])', '(;W[bb])']);
	// (an escaped ] does not end the comment)
	assert.equal(splitBoards('(;C[a \\]\n---\nb])').length, 1);
	// between the nodes of a game that goes on
	assert.equal(splitBoards('(;B[aa]\n---\n;W[bb])').length, 1);
	// a game never closed runs to the end of the block, as it would alone
	assert.equal(splitBoards('(;B[aa]\n---\n(;W[bb])').length, 1);
	// after a game and a remark under it
	assert.deepEqual(splitBoards('(;B[aa])\nsee move 3\n---\n(;W[bb])'), ['(;B[aa])\nsee move 3', '(;W[bb])']);
	// a game of the next board does not hide a break before it
	assert.deepEqual(splitBoards('(;B[aa])\n---\n(;W[bb]C[\n---\n])'), ['(;B[aa])', '(;W[bb]C[\n---\n])']);
});

test('the blank lines next to a line of --- go with it, not with a board', () => {
	assert.deepEqual(boardSpans(lines('(;B[aa])\n\n---\n\n(;W[bb])')), [
		[0, 1],
		[4, 5],
	]);
	// a block that ends with ---: an empty board after it
	assert.deepEqual(splitBoards('(;B[aa])\n---'), ['(;B[aa])', '']);
	assert.deepEqual(splitBoards('(;B[aa])\n---\n\n---\n(;W[bb])'), ['(;B[aa])', '', '(;W[bb])']);
	// blank lines at the block's own start and end stay with its first and last board
	assert.deepEqual(boardSpans(lines('\n(;B[aa])\n---\n(;W[bb])\n')), [
		[0, 2],
		[3, 5],
	]);
});

/** A note with a row of two boards (blank lines around the ---), and a block of one under it. */
const NOTE = ['# Two', '', '```kifu', 'scale: 80%', '(;B[aa])', '', '---', '', '(;W[bb])', '```', 'after', '```kifu', '(;B[cc])', '```'].join('\n');

test('each board of a row is found as a block of its own, between the lines around its text', () => {
	const blocks = findBlocks(linesOf(NOTE), 'kifu');
	assert.equal(blocks.length, 3);
	const [a, b, c] = blocks;
	assert.deepEqual([a.open, a.close, a.body], [2, 5, 'scale: 80%\n(;B[aa])']);
	assert.deepEqual([b.open, b.close, b.body], [7, 9, '(;W[bb])']);
	assert.deepEqual(a.row, { start: 2, end: 9, index: 0, count: 2 });
	assert.deepEqual(b.row, { start: 2, end: 9, index: 1, count: 2 });
	assert.equal(c.row, undefined);
	assert.deepEqual(fences(b), [2, 9]);
	assert.deepEqual(fences(c), [11, 13]);
	// a board's text is written anew without touching the --- line, or the blank lines by it
	assert.equal(replaceBody(NOTE, b, '(;W[bb];B[cc])'), NOTE.replace('(;W[bb])', '(;W[bb];B[cc])'));
	assert.equal(replaceBody(NOTE, a, 'scale: 80%\n(;B[ab])'), NOTE.replace('(;B[aa])', '(;B[ab])'));
	// in a callout
	const quoted = ['> [!note]', '> ```kifu', '> (;B[aa])', '> ---', '> (;W[bb])', '> ```'].join('\n');
	const q = findBlocks(linesOf(quoted), 'kifu');
	assert.deepEqual(
		q.map((x) => [x.open, x.close, x.body]),
		[
			[1, 3, '(;B[aa])'],
			[3, 5, '(;W[bb])'],
		],
	);
	assert.equal(replaceBody(quoted, q[1], '(;W[cc])'), quoted.replace('(;W[bb])', '(;W[cc])'));
});

test('a board on screen is known by the lines of its block and its number in it', () => {
	const blocks = findBlocks(linesOf(NOTE), 'kifu');
	const range = { lineStart: 2, lineEnd: 9 };
	assert.equal(blockOn(blocks, '(;W[bb])', range, 1), 1);
	assert.equal(blockOn(blocks, '(;W[bb])', range, 0), -1);
	// (a board alone in its block is number 0)
	assert.equal(blockOn(blocks, '(;B[cc])', { lineStart: 11, lineEnd: 13 }), 2);
	// two boards that read the same, side by side: told apart by their numbers
	const same = findBlocks(linesOf(['```kifu', '(;B[aa])', '---', '(;B[aa])', '```'].join('\n')), 'kifu');
	assert.equal(blockOn(same, '(;B[aa])', { lineStart: 0, lineEnd: 4 }, 0), 0);
	assert.equal(blockOn(same, '(;B[aa])', { lineStart: 0, lineEnd: 4 }, 1), 1);
	// (an editor may name one line of the block only)
	assert.equal(blockOn(same, '(;B[aa])', { lineStart: 0, lineEnd: 0 }, 1), 1);
});

test('the text under a board on screen is that of its own board, by the lines of its block and its number in it', () => {
	const blocks = findBlocks(linesOf(NOTE), 'kifu');
	const row = { lineStart: 2, lineEnd: 9 };
	assert.equal(bodyOn(blocks, row, 0), blocks[0].body);
	assert.equal(bodyOn(blocks, row, 1), '(;W[bb])');
	// (no such board in the block)
	assert.equal(bodyOn(blocks, row, 2), null);
	// an editor may name one line of the block only, the first: each board of the row is still its own
	const [open] = fences(blocks[1]);
	assert.equal(bodyOn(blocks, { lineStart: open, lineEnd: open }, 0), blocks[0].body);
	assert.equal(bodyOn(blocks, { lineStart: open, lineEnd: open }, 1), '(;W[bb])');
	// a board alone in its block is number 0
	assert.equal(bodyOn(blocks, { lineStart: 11, lineEnd: 13 }), '(;B[cc])');
	assert.equal(bodyOn(blocks, { lineStart: 11, lineEnd: 13 }, 1), null);
	// lines that hold two blocks (a callout's): no telling which
	assert.equal(bodyOn(blocks, { lineStart: 2, lineEnd: 13 }, 0), null);
	assert.equal(bodyOn(blocks, { lineStart: 2, lineEnd: 13 }, 1), '(;W[bb])');
	// nothing there
	assert.equal(bodyOn(blocks, { lineStart: 0, lineEnd: 1 }), null);
});

test('a board of a row is followed through changes to the others', () => {
	const was = readNote(NOTE, 'kifu');
	const typed = readNote(NOTE.replace('(;W[bb])', '(;W[bb]\n;B[cc])'), 'kifu');
	assert.deepEqual(follow(was, { ord: 0, total: 3 }, typed), { ord: 0, total: 3 });
	assert.deepEqual(follow(was, { ord: 2, total: 3 }, typed), { ord: 2, total: 3 });
	// a board put beside the first: the second, and the block after the row, move on by one
	const beside = readNote(addBoardBeside(NOTE, was.blocks[0], ''), 'kifu');
	assert.equal(beside.blocks.length, 4);
	assert.deepEqual(follow(was, { ord: 1, total: 3 }, beside), { ord: 2, total: 4 });
	assert.deepEqual(follow(was, { ord: 2, total: 3 }, beside), { ord: 3, total: 4 });
	// (the first had the new lines put in by its own: followed by its text's lines, untouched)
	assert.deepEqual(follow(was, { ord: 0, total: 3 }, beside), { ord: 0, total: 4 });
});

test('boards side by side with no blank line by the ---: a board put in or taken out next to one does not lose it', () => {
	// (a --- is then the line after one board and the line before the next)
	const TIGHT = ['# T', '```kifu', '(;B[aa])', '---', '(;W[bb])', '---', '(;B[cc])', '```', 'end'].join('\n');
	const was = readNote(TIGHT, 'kifu');
	const put = readNote(addBoardBeside(TIGHT, was.blocks[0], '(;W[dd])'), 'kifu');
	assert.deepEqual(
		[0, 1, 2].map((ord) => follow(was, { ord, total: 3 }, put)),
		[
			{ ord: 0, total: 4 },
			{ ord: 2, total: 4 },
			{ ord: 3, total: 4 },
		],
	);
	// the one in the middle taken out
	const out = readNote(TIGHT.replace('---\n(;W[bb])\n', ''), 'kifu');
	assert.deepEqual(follow(was, { ord: 0, total: 3 }, out), { ord: 0, total: 2 });
	assert.equal(follow(was, { ord: 1, total: 3 }, out), null);
	assert.deepEqual(follow(was, { ord: 2, total: 3 }, out), { ord: 1, total: 2 });
	// a block alone given a board beside it by hand; the board beside it taken out again
	const alone = readNote(['# A', '```kifu', '(;B[aa])', '```'].join('\n'), 'kifu');
	const two = readNote(['# A', '```kifu', '(;B[aa])', '---', '(;W[bb])', '```'].join('\n'), 'kifu');
	assert.deepEqual(follow(alone, { ord: 0, total: 1 }, two), { ord: 0, total: 2 });
	assert.deepEqual(follow(two, { ord: 0, total: 2 }, alone), { ord: 0, total: 1 });
	// one of two boards that read the same taken out: which one? Neither is followed
	const twins = readNote(['# A', '```kifu', '(;B[aa])', '---', '(;B[aa])', '```'].join('\n'), 'kifu');
	assert.equal(follow(twins, { ord: 0, total: 2 }, alone), null);
	assert.equal(follow(twins, { ord: 1, total: 2 }, alone), null);
	// (a block alone, before and after, keeps to its fences: one of them changed, it is not followed)
	const longer = readNote(['# A', '```kifu', '(;B[aa])', '````'].join('\n'), 'kifu');
	assert.equal(longer.blocks.length, 1);
	assert.equal(follow(alone, { ord: 0, total: 1 }, longer), null);
});

test('a board put beside another goes in after it, in its block, behind a line of ---', () => {
	const single = ['text', '```kifu', 'scale: 80%', '(;B[aa])', '```', 'end'].join('\n');
	const [b] = findBlocks(linesOf(single), 'kifu');
	assert.deepEqual(linesBeside(b, 'scale: 80%\n(;W[bb])'), ['---', 'scale: 80%', '(;W[bb])']);
	const two = addBoardBeside(single, b, 'scale: 80%\n(;W[bb])');
	assert.equal(two, ['text', '```kifu', 'scale: 80%', '(;B[aa])', '---', 'scale: 80%', '(;W[bb])', '```', 'end'].join('\n'));
	assert.deepEqual(splitBoards('scale: 80%\n(;B[aa])\n---\nscale: 80%\n(;W[bb])'), ['scale: 80%\n(;B[aa])', 'scale: 80%\n(;W[bb])']);
	// beside the first of a row: between it and the second
	const row = findBlocks(linesOf(NOTE), 'kifu');
	assert.equal(addBoardBeside(NOTE, row[0], '(;W[dd])'), NOTE.replace('(;B[aa])\n', '(;B[aa])\n---\n(;W[dd])\n'));
	// an empty board: the line of --- alone
	assert.equal(addBoardBeside(NOTE, row[1], ''), NOTE.replace('(;W[bb])\n', '(;W[bb])\n---\n'));
	// in a callout, with its line ends
	const quoted = ['> ```kifu', '> (;B[aa])', '> ```'].join('\r\n');
	const [qb] = findBlocks(linesOf(quoted), 'kifu');
	assert.equal(addBoardBeside(quoted, qb, '(;W[bb])'), ['> ```kifu', '> (;B[aa])', '> ---', '> (;W[bb])', '> ```'].join('\r\n'));
	// a copy under a board of a row goes under the whole block
	const under = addBlockUnder(NOTE, row[0], '(;B[ee])');
	assert.equal(under, NOTE.replace('(;W[bb])\n```\n', '(;W[bb])\n```\n\n```kifu\n(;B[ee])\n```\n'));
});

test('an empty board to go beside another: its look and its size, none of its game', () => {
	const body = 'sgf: [[game.sgf]]\nscale: 80%\nmove: 30\ncoords: on\nproblem: yes\n(;SZ[9])';
	// a board of the usual size needs no size line; another one has one
	assert.equal(emptyBody(body, [19, 19], 19), 'scale: 80%\ncoords: on');
	assert.equal(emptyBody(body, [9, 9], 19), 'scale: 80%\ncoords: on\nsize: 9');
	assert.equal(emptyBody('size: 19\n(;B[aa])', [13, 9], 19), 'size: 13x9');
	assert.equal(emptyBody('size: 13\n(;B[aa])', [19, 19], 19), '');
	// the board's size not known (no game drawn): its own size line stays
	assert.equal(emptyBody('size: 13\nscale: 80%', null, 19), 'size: 13\nscale: 80%');
	// beside another board a board's text has no blank lines at its ends
	assert.equal(trimBlank('\n\nscale: 80%\n\n(;B[aa])\n \n'), 'scale: 80%\n\n(;B[aa])');
	assert.equal(trimBlank('\n \n'), '');
});

test('the room a board is said to need at a size is the room it is drawn at that size in', () => {
	// (a board beside others tells its row how wide it is at its usual size and at the least it can be read at: roomFor;
	// and is drawn as large as the room it is given allows: fitCell)
	for (const coords of [false, true]) {
		for (const lineCell of [12, 19, 24, 36]) {
			for (const cols of [1, 5, 9, 13, 19]) {
				for (let cell = 6; cell <= 60; cell++) {
					const room = Math.ceil(roomFor(cell, cols, lineCell, coords));
					const at = `${cell} px, ${cols} lines, usual ${lineCell} px, coordinates ${coords}`;
					assert.equal(fitCell(room, cols, lineCell, coords).cell, cell, at);
					// (and no room is asked for that is not needed: with a pixel less it is drawn smaller. Not so with
					// coordinates: a board too small for them is drawn without, and has their room.)
					if (!coords && cell > 6) assert.equal(fitCell(room - 1, cols, lineCell, coords).cell, cell - 1, at);
				}
			}
		}
	}
	// with coordinates a board needs their band too, as wide as their type is large
	assert.equal(roomFor(24, 9, 24, false), 216);
	assert.ok(roomFor(24, 9, 24, true) > 216);
});

test('two blocks, one after the other, are made one: the fences between them give way to a line of ---', () => {
	const text = 'a\n\n```kifu\n(;B[aa])\n```\n\n\n```kifu\n(;W[bb])\n---\n(;B[cc])\n```\n\nz\n```kifu\n(;B[dd])\n```\n';
	const note = readNote(text, 'kifu');
	// the first with the block below it; any board of the row with the block above it
	const want = { from: 4, to: 7, line: '---' };
	assert.deepEqual(combining(note, 0, false), want);
	assert.deepEqual(combining(note, 1, true), want);
	assert.deepEqual(combining(note, 2, true), want);
	assert.equal(combined(text, want), 'a\n\n```kifu\n(;B[aa])\n---\n(;W[bb])\n---\n(;B[cc])\n```\n\nz\n```kifu\n(;B[dd])\n```\n');
	assert.deepEqual(readNote(combined(text, want), 'kifu').blocks.map((b) => b.body), note.blocks.map((b) => b.body));
	// nothing on that side
	assert.equal(combining(note, 0, true), 'none');
	assert.equal(combining(note, 3, false), 'none');
	// something written between the two: it is not moved
	assert.equal(combining(note, 1, false), 'between');
	assert.equal(combining(note, 2, false), 'between');
	assert.equal(combining(note, 3, true), 'between');
});

test('blocks are made one only in the same quote or list item, and where the fence left closes the block', () => {
	// a callout: its blank lines are blank after the quote marker, and the --- gets the marker
	const quoted = '> [!note]\n> ```kifu\n> (;B[aa])\n> ```\n>\n> ```kifu\n> (;W[bb])\n> ```\n';
	const q = combining(readNote(quoted, 'kifu'), 0, false);
	assert.deepEqual(q, { from: 3, to: 5, line: '> ---' });
	assert.equal(typeof q !== 'string' && combined(quoted, q), '> [!note]\n> ```kifu\n> (;B[aa])\n> ---\n> (;W[bb])\n> ```\n');
	// one in a callout, one not
	assert.equal(combining(readNote('> ```kifu\n> (;B[aa])\n> ```\n\n```kifu\n(;W[bb])\n```\n', 'kifu'), 0, false), 'apart');
	// fences: a longer one below closes the block; a shorter one, or of the other kind, would not
	assert.deepEqual(combining(readNote('```kifu\n(;B[aa])\n```\n````kifu\n(;W[bb])\n````\n', 'kifu'), 0, false), { from: 2, to: 3, line: '---' });
	assert.equal(combining(readNote('````kifu\n(;B[aa])\n````\n```kifu\n(;W[bb])\n```\n', 'kifu'), 0, false), 'apart');
	assert.equal(combining(readNote('```kifu\n(;B[aa])\n```\n~~~kifu\n(;W[bb])\n~~~\n', 'kifu'), 1, true), 'apart');
	// a note with Windows line endings keeps them
	const crlf = '```kifu\r\n(;B[aa])\r\n```\r\n\r\n```kifu\r\n(;W[bb])\r\n```\r\n';
	const c = combining(readNote(crlf, 'kifu'), 1, true);
	assert.equal(typeof c !== 'string' && combined(crlf, c), '```kifu\r\n(;B[aa])\r\n---\r\n(;W[bb])\r\n```\r\n');
});
