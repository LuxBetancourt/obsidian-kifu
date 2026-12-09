import { test } from 'node:test';
import assert from 'node:assert/strict';
import { duplicateBody, mainLine, startingPosition } from '../src/duplicate';
import { addBlockUnder, findBlocks, linesOf, linesUnder } from '../src/blocks';
import { SgfNode, boardSize, newNode, parseSgf } from '../src/sgf';

/** The copy's game, from a game's SGF. */
function copyOf(sgf: string): string {
	const root = parseSgf(sgf)[0];
	const [w, h] = boardSize(root);
	return startingPosition(root, w, h);
}

const HEAD = '(;GM[1]FF[4]CA[UTF-8]';

test('a copy as a starting position: the stones at the end of the main line, captures taken off', () => {
	// White's corner stone is captured by the last move
	assert.equal(copyOf('(;GM[1]SZ[9];B[ba];W[aa];B[ab])'), HEAD + 'SZ[9]AB[ba][ab])');
	// stones in reading order, top to bottom, left to right
	assert.equal(copyOf('(;SZ[9];B[ee];W[gg];B[cc];W[ca])'), HEAD + 'SZ[9]AB[cc][ee]AW[ca][gg])');
	// an empty board stays empty
	assert.equal(copyOf('(;GM[1]SZ[19])'), HEAD + 'SZ[19])');
	// a board that is not square keeps its shape
	assert.equal(copyOf('(;SZ[13:9];B[ma];W[ai])'), HEAD + 'SZ[13:9]AB[ma]AW[ai])');
});

test('a copy as a starting position: the player to move is kept, written only when the stones alone would say otherwise', () => {
	// White to move after Black's last move, with stones of both colors: it has to be said
	assert.equal(copyOf('(;SZ[9];B[cc];W[gg];B[ee])'), HEAD + 'SZ[9]AB[cc][ee]AW[gg]PL[W])');
	// Black to move: the stones say so already
	assert.equal(copyOf('(;SZ[9];B[cc];W[gg])'), HEAD + 'SZ[9]AB[cc]AW[gg])');
	// handicap stones and no move yet: White moves first, as the stones say (HA, game information, is not copied)
	assert.equal(copyOf('(;SZ[9]HA[2]AB[cc][gg])'), HEAD + 'SZ[9]AB[cc][gg])');
	// a PL that says otherwise than the stones would is kept
	assert.equal(copyOf('(;SZ[9]AB[cc]AW[gg]PL[W])'), HEAD + 'SZ[9]AB[cc]AW[gg]PL[W])');
	// only Black's stones after White's move (a pass): Black to move, which the stones alone would not say
	assert.equal(copyOf('(;SZ[9];B[cc];W[])'), HEAD + 'SZ[9]AB[cc]PL[B])');
});

test('a copy as a starting position: only the main line, setup stones along it, not the moves only tried out', () => {
	// the first variation at each branch is the main line
	assert.equal(copyOf('(;SZ[9];B[cc](;W[gg];B[gc])(;W[cg]))'), HEAD + 'SZ[9]AB[cc][gc]AW[gg]PL[W])');
	// stones put down or taken away along the way count, after the move of their node
	assert.equal(copyOf('(;SZ[9]AB[aa][bb]AW[cc];B[dd];AE[aa]AW[ee])'), HEAD + 'SZ[9]AB[bb][dd]AW[cc][ee]PL[W])');
	// moves played on a locked board (scratch nodes) are not the game's
	const root = parseSgf('(;SZ[9];B[cc];W[gg])')[0];
	const end = mainLine(root).at(-1) as SgfNode;
	const tried = newNode(end, { B: ['ee'] });
	tried.temp = true;
	end.children.push(tried);
	assert.equal(mainLine(root).length, 3);
	assert.equal(startingPosition(root, 9, 9), HEAD + 'SZ[9]AB[cc]AW[gg])');
});

test("a copy's block keeps the original's look and leaves what is about the game", () => {
	const root = parseSgf('(;SZ[19];B[pd];W[qc])')[0];
	const body = [
		'sgf: [[Game.sgf]]',
		'game: 2',
		'size: 13',
		'view: Q16-T19',
		'Move: 30',
		'numbers: 51-100',
		'problem: yes',
		'scale: 150%',
		'coords: on',
		'caption: A study',
		'',
		'(;SZ[19];B[pd];W[qc])',
		'(;SZ[19];B[dd])',
	].join('\n');
	assert.equal(duplicateBody(body, root, 19, 19), ['view: Q16-T19', 'scale: 150%', 'coords: on', 'caption: A study', '', HEAD + 'SZ[19]AB[pd]AW[qc])'].join('\n'));
	// a block with nothing but the game
	assert.equal(duplicateBody('(;SZ[19];B[pd];W[qc])', root, 19, 19), HEAD + 'SZ[19]AB[pd]AW[qc])');
	// option lines that all go: no blank line is left before the game
	assert.equal(duplicateBody('move: 1\n\n(;SZ[19];B[pd];W[qc])', root, 19, 19), HEAD + 'SZ[19]AB[pd]AW[qc])');
});

test('a new block under another: after a blank line, in the same quote or list item, with the same fence', () => {
	const under = (text: string, body = 'BODY'): string => {
		const block = findBlocks(linesOf(text), 'kifu')[0];
		const viaLines = linesUnder(linesOf(text)[block.open], block, body);
		const out = addBlockUnder(text, block, body);
		// (what the editor is given, line by line, is what goes into the file)
		assert.ok(out.replace(/\r/g, '').includes('\n' + viaLines.join('\n')), out);
		return out;
	};
	assert.equal(under('intro\n\n```kifu\n(;SZ[9])\n```\n\nend\n'), 'intro\n\n```kifu\n(;SZ[9])\n```\n\n```kifu\nBODY\n```\n\nend\n');
	// a body of several lines
	assert.equal(under('```kifu\nX\n```\n', 'coords: on\n(;SZ[9])'), '```kifu\nX\n```\n\n```kifu\ncoords: on\n(;SZ[9])\n```\n');
	// in a callout: the blank line too stays in it
	assert.equal(under('> [!note]\n> ```kifu\n> (;SZ[9])\n> ```\nafter\n'), '> [!note]\n> ```kifu\n> (;SZ[9])\n> ```\n>\n> ```kifu\n> BODY\n> ```\nafter\n');
	// in a list item: under the board, in the same item
	assert.equal(under('- ```kifu\n  (;SZ[9])\n  ```\n- next\n'), '- ```kifu\n  (;SZ[9])\n  ```\n\n  ```kifu\n  BODY\n  ```\n- next\n');
	// the same fence, whatever it is
	assert.equal(under('~~~~kifu\nX\n~~~~\n'), '~~~~kifu\nX\n~~~~\n\n~~~~kifu\nBODY\n~~~~\n');
	// a note whose lines end in CR LF
	assert.equal(under('a\r\n```kifu\r\nX\r\n```\r\nb\r\n'), 'a\r\n```kifu\r\nX\r\n```\r\n\r\n```kifu\r\nBODY\r\n```\r\nb\r\n');
	// a note that ends with the closing fence still does, with the new one
	assert.equal(under('```kifu\nX\n```'), '```kifu\nX\n```\n\n```kifu\nBODY\n```');
});
