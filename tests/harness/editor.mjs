// Live Preview checks: the built plugin inside a real CodeMirror 6 editor (see cm-lp.ts).
// Where Obsidian's own behaviour around CodeMirror is not documented, a scenario is run
// with the stand-in's switch both ways.
import assert from 'node:assert/strict';
import {
	chromium, runner, pointXY, clickPoint, dragPoints, sleep, text, doc, notices, cap, stones, labels, lockBtn, tool, boardCount, isEditing, active, toggleLock, hover,
} from './lib.mjs';

const browser = await chromium.launch();
const { scenario, report } = runner(browser);

const cursor = (page, i = 0) => page.evaluate((i) => window.harness.views[i].editor.getCursor(), i);
const setCursor = (page, line, ch, i = 0) =>
	page.evaluate(([i, line, ch]) => { const v = window.harness.views[i]; v.editor.setCursor({ line, ch }); v.cm.focus(); }, [i, line, ch]);
/** What the stand-in's editor did on its own account since the last call (keys it handled, cursor moves into a block). */
const editorLog = (page) => page.evaluate(() => window.LP.log.splice(0));
const scrollNote = (page, top) => page.evaluate((top) => { const sc = document.querySelector('.cm-scroller'); sc.scrollTop = top < 0 ? sc.scrollHeight : top; }, top);
const blocks = (t) => [...t.matchAll(/```kifu\n([\s\S]*?)```/g)].map((m) => m[1].trim());
const filler = (n) => Array.from({ length: n }, (_, i) => `filler paragraph ${i + 1}`).join('\n\n');
/** A block's text without its white space (the game is wrapped at about 78 columns when it is written). */
const flat = (t) => t.replace(/\s+/g, '');
const each = (options) => options.map((o) => [Object.entries(o).map(([k, v]) => `${k}: ${v}`).join(', ') || 'defaults', o]);

/* ------------------------------------------------------------------------- */

const NEW = '# New\n\n```kifu\n```\n\nafter\n';
for (const [name, lp] of each([{}, { syncRender: false }, { syncUnload: false }, { syncRender: false, syncUnload: false }])) {
	await scenario(`edit a new board [${name}]`, { files: { 'N.md': NEW }, live: ['N.md'], autosave: 150, lp }, async (page) => {
		assert.equal(await boardCount(page), 1);
		const start = await cursor(page);
		await toggleLock(page);
		assert.deepEqual(await isEditing(page), [true]);
		await tool(page, 'Black stone').click();
		for (const pt of ['pd', 'qf', 'qc']) await clickPoint(page, 0, pt);
		assert.equal(await doc(page), NEW); // nothing is written while the clicks keep coming
		await sleep(700);
		const want = '# New\n\n```kifu\n(;GM[1]FF[4]CA[UTF-8]SZ[19]AB[pd][qf][qc])\n```\n\nafter\n';
		assert.equal(await doc(page), want);
		assert.equal(await text(page, 'N.md'), want);
		// the block was drawn again from the new text, and the board carried on where it was
		assert.equal(await boardCount(page), 1);
		assert.deepEqual(await isEditing(page), [true]);
		assert.deepEqual(await stones(page), { black: 3, white: 0 });
		assert.equal(await active(page), 'DIV.kifu');
		assert.deepEqual(await cursor(page), start);
		await clickPoint(page, 0, 'dd');
		await toggleLock(page);
		await sleep(300);
		assert.equal(blocks(await doc(page))[0], '(;GM[1]FF[4]CA[UTF-8]SZ[19]AB[pd][qf][qc][dd])');
		assert.deepEqual(await isEditing(page), [false]);
		assert.deepEqual(await editorLog(page), []);
		assert.deepEqual(await notices(page), []);
	});
}

/* An edit that has not been written yet when CodeMirror takes the board off the page. */
const LONG = '# N\n\n```kifu\n(;SZ[9]AB[cc])\n```\n\n' + filler(400) + '\n';
for (const [how, act] of [
	['select all', (page) => page.evaluate(() => { const cm = window.harness.views[0].cm; cm.dispatch({ selection: { anchor: 0, head: cm.state.doc.length } }); })],
	['the block\'s "edit" button', (page) => page.locator('.edit-block-button').click({ force: true })],
	['scrolling far away', (page) => scrollNote(page, 12000)],
]) {
	for (const syncUnload of [true, false]) {
		const when = syncUnload ? 'inside' : 'after';
		await scenario(`unsaved edit, then ${how} [board unloaded ${when} the editor update]`, { files: { 'N.md': LONG }, live: ['N.md'], autosave: 150, lp: { syncUnload } }, async (page) => {
			await toggleLock(page);
			await tool(page, 'Black stone').click();
			await clickPoint(page, 0, 'ee');
			await sleep(700);
			await clickPoint(page, 0, 'gg'); // not written for another 400 ms...
			await act(page); // ...and the board goes away
			await sleep(900);
			assert.equal(await boardCount(page), 0);
			assert.equal(blocks(await doc(page))[0], '(;SZ[9]AB[cc][ee][gg])');
			assert.equal(blocks(await text(page, 'N.md'))[0], '(;SZ[9]AB[cc][ee][gg])');
			// back to the board: it is as it was left
			await scrollNote(page, 0);
			await page.evaluate(() => window.harness.views[0].cm.dispatch({ selection: { anchor: 0 } }));
			await sleep(300);
			assert.deepEqual(await stones(page), { black: 3, white: 0 });
			assert.deepEqual(await isEditing(page), [true]);
			assert.deepEqual(await notices(page), []);
		});
	}
}

/* Keys pressed while a board has the keyboard are the board's: they must never edit the note. */
const TEXTY = '# Title\n\nSome text here.\n\n```kifu\nproblem: yes\n(;SZ[9]AB[cc]AW[gg]C[A caption.];B[dd];W[ee])\n```\n\nafter\n';
for (const ignoreEvents of [true, false]) {
	await scenario(`keys on a focused board [widget.ignoreEvent() = ${ignoreEvents}]`, { files: { 'N.md': TEXTY }, live: ['N.md'], autosave: 150, lp: { ignoreEvents } }, async (page) => {
		// the user was typing in the paragraph, then clicks the board (which plays the saved move)
		await setCursor(page, 2, 15);
		assert.deepEqual(await stones(page), { black: 1, white: 1 });
		await clickPoint(page, 0, 'dd');
		await sleep(500);
		assert.deepEqual(await stones(page), { black: 2, white: 2 });
		assert.equal(await active(page), 'DIV.kifu');
		assert.deepEqual(await cursor(page), { line: 2, ch: 15 });
		for (const key of ['Backspace', 'Delete', 'Enter', 'Control+a', 'Control+z', 'ArrowLeft', 'x', 'Tab']) {
			await page.keyboard.press(key);
			await sleep(40);
			assert.equal(await doc(page), TEXTY, `${key} changed the note`);
			assert.equal(await boardCount(page), 1, `${key} took the board away`);
		}
		assert.deepEqual(await editorLog(page), []);
		assert.deepEqual(await cursor(page), { line: 2, ch: 15 });
	});
}

/* Clicks on a board never put the editor's cursor into the block (which would show its source instead). */
for (const clickSelects of ['none', 'mousedown', 'click']) {
	for (const ignoreEvents of [true, false]) {
		await scenario(`clicks stay on the board [widget enters the block on an unclaimed ${clickSelects}; ignoreEvent() = ${ignoreEvents}]`, {
			files: { 'N.md': TEXTY }, live: ['N.md'], autosave: 150, lp: { clickSelects, ignoreEvents },
		}, async (page) => {
			const start = await cursor(page);
			const still = async (what) => {
				assert.equal(await boardCount(page), 1, `${what}: the board is gone`);
				assert.deepEqual(await cursor(page), start, `${what}: the cursor moved`);
				assert.deepEqual(await editorLog(page), [], what);
			};
			await page.locator('.kifu-cap').click();
			await still('click on the caption');
			await clickPoint(page, 0, 'dd');
			await sleep(450);
			await still('click on a point');
			const frame = await page.locator('.kifu-frame').boundingBox();
			await page.mouse.click(frame.x + 3, frame.y + frame.height / 2); // the paper margin
			await still('click on the margin');
			await toggleLock(page);
			await sleep(100);
			assert.deepEqual(await isEditing(page), [true]);
			await still('click on the lock');
			const bar = await page.locator('.kifu-tools').boundingBox();
			await page.mouse.click(bar.x + bar.width - 2, bar.y + bar.height / 2); // the toolbar, beside the buttons
			await tool(page, 'Letter or number').click();
			await page.locator('.kifu-label').click();
			await still('clicks in the toolbar');
			await page.mouse.dblclick(frame.x + frame.width / 2, frame.y + frame.height / 2);
			await sleep(500);
			await still('double click');
			assert.deepEqual(await notices(page), []);
		});
	}
}

/* Two blocks with the very same text: the edit goes to the board that was used, whatever the renderer can say about lines. */
const TWO = '# Twins\n\n```kifu\n(;SZ[9]AB[cc])\n```\n\nbetween\n\n```kifu\n(;SZ[9]AB[cc])\n```\n\nend\n';
for (const [sectionInfo, shifted, buttonFirst] of [
	['live', false, false], ['live', true, false], ['stale', false, false], ['stale', true, false], ['null', false, false], ['null', true, false],
	// (where the board's element sits inside the editor's widget changes what the editor answers when asked for its place)
	['live', true, true], ['stale', true, true], ['null', false, true], ['null', true, true],
]) {
	{
		const where = `getSectionInfo: ${sectionInfo}${buttonFirst ? ', widget starts with its edit button' : ''}`;
		await scenario(`identical boards, edit the second${shifted ? ' after text was added between them' : ''} [${where}]`, {
			files: { 'T.md': TWO }, live: ['T.md'], autosave: 150, height: 1300, lp: { sectionInfo, buttonFirst },
		}, async (page) => {
			// (CodeMirror keeps both boards as they are when text is typed around them)
			if (shifted) await page.evaluate(() => window.harness.views[0].editor.replaceRange('one\ntwo\nthree\nfour\nfive\nsix\n', { line: 6, ch: 0 }));
			await sleep(80);
			await toggleLock(page, 1);
			assert.deepEqual(await isEditing(page), [false, true]);
			await tool(page, 'Black stone').click();
			await clickPoint(page, 1, 'ee');
			await sleep(700);
			assert.deepEqual(blocks(await doc(page)), ['(;SZ[9]AB[cc])', '(;SZ[9]AB[cc][ee])']);
			assert.deepEqual([await stones(page, 0), await stones(page, 1)], [{ black: 1, white: 0 }, { black: 2, white: 0 }]);
			assert.deepEqual(await isEditing(page), [false, true]);
			// and the first is a board of its own
			await toggleLock(page, 0);
			await tool(page, 'White stone', 0).click();
			await clickPoint(page, 0, 'gg');
			await sleep(700);
			assert.deepEqual(blocks(await doc(page)), ['(;SZ[9]AB[cc]AW[gg])', '(;SZ[9]AB[cc][ee])']);
			assert.deepEqual(await notices(page), []);
		});
	}
}

for (const syncUnload of [true, false]) {
	const when = syncUnload ? 'inside' : 'after';
	await scenario(`identical boards far apart: edit one, scroll to the other at once [board unloaded ${when} the editor update]`, {
		files: { 'T.md': 'intro\n\n```kifu\n(;SZ[9]AB[cc])\n```\n\n' + filler(300) + '\n\n```kifu\n(;SZ[9]AB[cc])\n```\n\nend\n' }, live: ['T.md'], autosave: 150, lp: { syncUnload },
	}, async (page) => {
		assert.equal(await boardCount(page), 1); // the other one is far below
		await toggleLock(page);
		await tool(page, 'Black stone').click();
		await clickPoint(page, 0, 'ee');
		await scrollNote(page, -1); // within the 400 ms before the edit is written
		await sleep(900);
		assert.equal(await boardCount(page), 1);
		assert.deepEqual(await stones(page), { black: 1, white: 0 }); // the twin, untouched and locked
		assert.deepEqual(await isEditing(page), [false]);
		assert.deepEqual(blocks(await doc(page)), ['(;SZ[9]AB[cc][ee])', '(;SZ[9]AB[cc])']);
		assert.deepEqual(await notices(page), []);
	});
}

/* The same note in the editor and in a reading pane beside it. */
const EMPTIES = '# Twins\n\n```kifu\n```\n\nbetween\n\n```kifu\n```\n\nend\n';
for (const lagReading of [false, true]) {
	await scenario(`editor and reading pane side by side, edit made in the editor${lagReading ? ' [the reading pane follows only when the note is saved]' : ''}`, {
		files: { 'T.md': EMPTIES }, live: ['T.md'], autosave: lagReading ? 1800 : 150, lagReading, width: 1500, height: 1400,
	}, async (page) => {
		await page.evaluate(() => { const h = window.harness; h.views.push(h.app.workspace._open('T.md', 'preview')); });
		await sleep(100);
		assert.equal(await boardCount(page), 4); // boards 0 and 1 in the editor, 2 and 3 in the reading pane
		await toggleLock(page, 1);
		await tool(page, 'Black stone').click();
		await clickPoint(page, 1, 'dd');
		await sleep(700);
		assert.deepEqual(blocks(await doc(page)), ['', '(;GM[1]FF[4]CA[UTF-8]SZ[19]AB[dd])']);
		await clickPoint(page, 1, 'pp');
		await sleep(700);
		assert.deepEqual(blocks(await doc(page)), ['', '(;GM[1]FF[4]CA[UTF-8]SZ[19]AB[dd][pp])']);
		await sleep(lagReading ? 2400 : 300);
		assert.deepEqual(blocks(await text(page, 'T.md')), ['', '(;GM[1]FF[4]CA[UTF-8]SZ[19]AB[dd][pp])']);
		// the reading pane shows the block as it is now, and is not unlocked there
		assert.deepEqual(await isEditing(page), [false, true, false, false]);
		assert.deepEqual([await stones(page, 0), await stones(page, 1), await stones(page, 2), await stones(page, 3)].map((s) => s.black), [0, 2, 0, 2]);
		await clickPoint(page, 1, 'dp');
		await sleep(700);
		assert.deepEqual(blocks(await doc(page)), ['', '(;GM[1]FF[4]CA[UTF-8]SZ[19]AB[dd][pp][dp])']);
		assert.deepEqual(await notices(page), []);
	});
}

/* The note's own undo takes back what a board wrote; the board follows the note. */
const PLAIN = '# N\n\ntext\n\n```kifu\n(;SZ[9]AB[cc])\n```\n\nend\n';
await scenario('undo in the editor after a board wrote to the note', { files: { 'N.md': PLAIN }, live: ['N.md'], autosave: 150 }, async (page) => {
	await toggleLock(page);
	await sleep(100);
	assert.equal(await page.locator('.kifu-p-comment').isVisible(), true); // unlocking brought the panel forward
	await tool(page, 'Black stone').click();
	await clickPoint(page, 0, 'ee');
	await sleep(600);
	await clickPoint(page, 0, 'gg');
	await sleep(600);
	assert.equal(blocks(await doc(page))[0], '(;SZ[9]AB[cc][ee][gg])');
	// click into the text and undo: the note goes back one step, to a text the board wrote a second ago
	await setCursor(page, 2, 4);
	await page.keyboard.press('Control+z');
	await sleep(300);
	assert.equal(blocks(await doc(page))[0], '(;SZ[9]AB[cc][ee])');
	assert.deepEqual(await stones(page), { black: 2, white: 0 }); // the board shows what the note says
	assert.deepEqual(await isEditing(page), [false]);
	await sleep(600);
	assert.equal(await page.locator('.kifu-p-comment').isVisible(), false); // the panel let go of the board that is no more
	assert.equal(await page.locator('.kifu-p-empty').isVisible(), true);
	// carry on from there
	await toggleLock(page);
	await tool(page, 'Black stone').click();
	await clickPoint(page, 0, 'aa');
	await sleep(600);
	assert.equal(blocks(await doc(page))[0], '(;SZ[9]AB[cc][ee][aa])');
	assert.deepEqual(await stones(page), { black: 3, white: 0 });
	assert.equal(await page.locator('.kifu-p-comment').isVisible(), true);
	assert.deepEqual(await notices(page), []);
});

await scenario('the block is edited by hand while its board is unlocked', { files: { 'N.md': '# N\n\n```kifu\n(;SZ[9]AB[cc];B[dd])\n```\n\nend\n' }, live: ['N.md'], autosave: 150 }, async (page) => {
	await toggleLock(page);
	await sleep(100);
	assert.equal(await page.locator('.kifu-p-comment').isVisible(), true);
	await page.evaluate(() => window.harness.views[0].editor.replaceRange('scale: 80%\n', { line: 3, ch: 0 }));
	await sleep(100);
	// a different text is a different board: drawn afresh, locked
	assert.equal(await boardCount(page), 1);
	assert.deepEqual(await isEditing(page), [false]);
	assert.equal(await page.locator('.kifu-svg').getAttribute('width'), String(Math.round(24 * 0.8) * 6)); // 80 %, six lines wide
	await sleep(600);
	assert.equal(await page.locator('.kifu-p-empty').isVisible(), true);
	assert.equal(blocks(await doc(page))[0], 'scale: 80%\n(;SZ[9]AB[cc];B[dd])');
	assert.deepEqual(await notices(page), []);
});

/* The label box: its text field lives inside the editor's element, and a save rebuilds it under the user's fingers. */
for (const ignoreEvents of [true, false]) {
	await scenario(`typing in the label box across a save [widget.ignoreEvent() = ${ignoreEvents}]`, {
		files: { 'N.md': '# N\n\nSome text.\n\n```kifu\n(;SZ[9]AB[cc])\n```\n\nend\n' }, live: ['N.md'], autosave: 150, lp: { ignoreEvents },
	}, async (page) => {
		await setCursor(page, 2, 10);
		await toggleLock(page);
		await tool(page, 'Letter or number').click();
		await clickPoint(page, 0, 'ee'); // places "a"; it is written 400 ms from now (and the palette goes)
		// meanwhile the user goes to change the next label: the mouse over the button brings the palette up
		await tool(page, 'Letter or number').hover();
		await page.locator('.kifu-palette .kifu-label').click();
		assert.equal(await active(page), 'INPUT.kifu-label');
		await page.keyboard.type('1');
		assert.equal(await page.locator('.kifu-label').inputValue(), '1'); // (a click selects what was there)
		await page.mouse.move(5, 5); // (typed in, the palette stays when the mouse goes)
		await sleep(600); // the save lands and the block is drawn again
		assert.equal(blocks(await doc(page))[0], '(;SZ[9]AB[cc]LB[ee:a])');
		// the palette is up again on the board drawn again, with the keyboard in its box
		assert.equal(await page.locator('.kifu-palette').isVisible(), true);
		assert.equal(await active(page), 'INPUT.kifu-label');
		await page.keyboard.type('2');
		assert.equal(await page.locator('.kifu-label').inputValue(), '12');
		const before = await doc(page);
		await page.keyboard.press('Backspace');
		await page.keyboard.press('ArrowLeft');
		await page.keyboard.press('Delete');
		await page.keyboard.type('7');
		assert.equal(await page.locator('.kifu-label').inputValue(), '7');
		assert.equal(await doc(page), before);
		assert.deepEqual(await editorLog(page), []);
		await clickPoint(page, 0, 'gg');
		await sleep(600);
		assert.equal(blocks(await doc(page))[0], '(;SZ[9]AB[cc]LB[ee:a][gg:7])');
		assert.equal(await boardCount(page), 1);
		assert.deepEqual(await isEditing(page), [true]);
		assert.deepEqual(await cursor(page), { line: 2, ch: 10 });
		assert.deepEqual(await notices(page), []);
	});
}

const KILL = '(;GM[1]FF[4]SZ[19]AB[oa][ob][oc][pc][qc][rc][sc]AW[pa][pb][qb][rb][sb];B[ra];W[qa];B[sa])';
await scenario('crop by dragging, undo and Escape with the keyboard on the board', { files: { 'E.md': '# E\n\nSome text.\n\n```kifu\nproblem: yes\n' + KILL + '\n```\n\nend\n' }, live: ['E.md'], autosave: 150, height: 1100 }, async (page) => {
	await setCursor(page, 2, 5);
	await toggleLock(page);
	await tool(page, 'Choose the part').click();
	const a = await pointXY(page, 0, 'ka');
	const b = await pointXY(page, 0, 'sh');
	await page.mouse.move(a.x, a.y);
	await page.mouse.down();
	await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2);
	await page.mouse.move(b.x, b.y);
	await page.mouse.up();
	await sleep(600);
	assert.equal(blocks(await doc(page))[0], 'problem: yes\nview: L12-T19\n' + KILL);
	assert.deepEqual(await cursor(page), { line: 2, ch: 5 });
	assert.deepEqual(await isEditing(page), [true]);
	assert.equal(await active(page), 'DIV.kifu');
	await tool(page, 'Black stone').click();
	await clickPoint(page, 0, 'dd');
	await sleep(600);
	assert.match(blocks(await doc(page))[0], /^problem: yes\nview: L12-T19\n.*\[sc\]\[dd\]AW/);
	await page.keyboard.press('Control+z'); // the board's own undo, not the editor's
	await sleep(600);
	assert.equal(flat(blocks(await doc(page))[0]), 'problem:yesview:L12-T19' + KILL);
	await page.keyboard.press('Control+Shift+z');
	await sleep(600);
	assert.match(blocks(await doc(page))[0], /\[sc\]\[dd\]AW/);
	await page.keyboard.press('Control+z');
	await page.keyboard.press('Escape');
	await sleep(300);
	assert.deepEqual(await isEditing(page), [false]);
	assert.equal(flat(blocks(await doc(page))[0]), 'problem:yesview:L12-T19' + KILL);
	assert.equal(await page.locator('.kifu-svg').getAttribute('width'), String(24 * 9)); // L to T
	assert.deepEqual(await editorLog(page), []);
	assert.deepEqual(await notices(page), []);
});

await scenario('the page does not jump when a save redraws the board', {
	files: { 'N.md': filler(40) + '\n\n```kifu\n(;SZ[19]AB[dd])\n```\n\n' + filler(80) + '\n' }, live: ['N.md'], autosave: 150, height: 900,
}, async (page) => {
	await scrollNote(page, 1500);
	await sleep(200);
	const where = () => page.evaluate(() => ({ top: Math.round(document.querySelector('.kifu-svg')?.getBoundingClientRect().top ?? NaN), scroll: Math.round(document.querySelector('.cm-scroller').scrollTop) }));
	await toggleLock(page);
	await sleep(100);
	const before = await where();
	await tool(page, 'Black stone').click();
	await clickPoint(page, 0, 'pp');
	for (let i = 0; i < 14; i++) {
		await sleep(60);
		const now = await where();
		assert.ok(Math.abs(now.top - before.top) <= 1 && Math.abs(now.scroll - before.scroll) <= 1, `moved from ${JSON.stringify(before)} to ${JSON.stringify(now)}`);
	}
	assert.equal(blocks(await doc(page))[0], '(;SZ[19]AB[dd][pp])');
});

await scenario('a position that was played out is still there after scrolling away and back', {
	files: { 'N.md': 'intro\n\n```kifu\nproblem: yes\n(;SZ[9]AB[aa]AW[bb];B[cc];W[dd];B[ee])\n```\n\n' + filler(300) }, live: ['N.md'], autosave: 150,
}, async (page) => {
	await clickPoint(page, 0, 'cc');
	await sleep(500);
	assert.deepEqual(await stones(page), { black: 2, white: 2 });
	await scrollNote(page, 9000);
	await sleep(200);
	assert.equal(await boardCount(page), 0);
	await scrollNote(page, 0);
	await sleep(200);
	assert.deepEqual(await stones(page), { black: 2, white: 2 });
	assert.equal(await doc(page), 'intro\n\n```kifu\nproblem: yes\n(;SZ[9]AB[aa]AW[bb];B[cc];W[dd];B[ee])\n```\n\n' + filler(300));
});

for (const syncUnload of [true, false]) {
	const when = syncUnload ? 'inside' : 'after';
	await scenario(`a comment typed in the panel while the note is scrolled away from its board [board unloaded ${when} the editor update]`, {
		files: { 'N.md': 'intro\n\n```kifu\n(;SZ[9]AB[cc];B[dd])\n```\n\n' + filler(300) + '\n' }, live: ['N.md'], autosave: 150, lp: { syncUnload },
	}, async (page) => {
		await toggleLock(page);
		await sleep(150);
		const box = page.locator('.kifu-p-comment');
		await box.click();
		await page.keyboard.type('First sentence. ', { delay: 20 });
		await scrollNote(page, 9000); // the wheel is turned over the note mid-sentence
		await page.keyboard.type('Second sentence, typed while the board is out of sight. ', { delay: 20 });
		await sleep(800);
		assert.equal(await boardCount(page), 0);
		await page.keyboard.type('Third sentence.', { delay: 20 });
		await sleep(800);
		const all = 'First sentence. Second sentence, typed while the board is out of sight. Third sentence.';
		assert.equal(await box.inputValue(), all);
		// (the comment belongs to the move the board rests on; long lines are wrapped)
		assert.equal(blocks(await doc(page))[0].replace(/\n/g, ''), `(;SZ[9]AB[cc];B[dd]C[${all}])`);
		await scrollNote(page, 0);
		await sleep(300);
		assert.deepEqual(await isEditing(page), [true]);
		assert.equal(await cap(page), all);
		assert.equal(await box.isVisible(), true);
		assert.deepEqual(await notices(page), []);
	});
}

await scenario('the insert command, in the middle of a line and at the very end of a note', { files: { 'N.md': 'first line\nsecond line\n\nlast' }, live: ['N.md'], autosave: 150 }, async (page) => {
	const res = await page.evaluate(() => {
		const h = window.harness;
		const v = h.views[0];
		const ed = v.editor;
		const cmd = h.app._commands.find((c) => c.id === 'insert-board');
		const out = [];
		ed.setCursor({ line: 0, ch: 3 });
		cmd.editorCallback(ed, v);
		out.push([ed.getValue(), ed.getCursor()]);
		ed.setCursor({ line: ed.lineCount() - 1, ch: 2 });
		cmd.editorCallback(ed, v);
		out.push([ed.getValue(), ed.getCursor()]);
		return out;
	});
	assert.deepEqual(res[0], ['first line\n```kifu\n```\nsecond line\n\nlast', { line: 3, ch: 0 }]);
	assert.deepEqual(res[1], ['first line\n```kifu\n```\nsecond line\n\nlast\n```kifu\n```\n', { line: 8, ch: 0 }]);
	await sleep(100);
	assert.equal(await boardCount(page), 2); // the cursor is outside both blocks, so both are drawn
});

/* In Live Preview too, a goproblems.com time-trial link is a line saying what it is, and the
   cursor inside it shows the link's text as with any embedded link. */
await scenario('a goproblems.com time-trial link in Live Preview: a line in the board\'s place, the text under the cursor', { files: { 'T.md': 'top\n\n![](https://goproblems.com/time-trials/5599992)\n\nend\n' } }, async (page) => {
	await page.evaluate(() => window.openLivePreview('T.md'));
	await sleep(300);
	const line = page.locator('.kifu-linked-embed .kifu-linked-msg.is-error');
	assert.equal(await line.count(), 1);
	assert.match(await line.textContent(), /time trial: a time trial, a session that serves one problem after another/);
	assert.equal(await page.locator('.lp-image-embed[src*="time-trials"]').count(), 0);
	// the cursor inside the link: its text, to edit
	await page.evaluate(() => { const v = window.harness.views[window.harness.views.length - 1]; v.cm.dispatch({ selection: { anchor: 8 } }); });
	await sleep(100);
	assert.equal(await line.count(), 0);
	assert.ok((await page.evaluate(() => document.querySelectorAll('.cm-line')[2].textContent)).includes('time-trials/5599992'));
	assert.deepEqual(await page.evaluate(() => window.__obsidian.requestUrl.log), []);
});

/* A selection swept over an embedded link must not make its board vanish: only the
   cursor inside the link shows the link's text. (Under a selection Obsidian draws its
   own, broken, image of the link and no text: the board would go without a trace.) */
await scenario('a selection over an embedded link keeps its board; only the cursor inside it shows the text', { files: { 'L.md': 'top\n\n![](https://online-go.com/puzzle/2)\n\nend\n' } }, async (page) => {
	await page.evaluate(() => {
		const { requestUrl } = window.__obsidian;
		requestUrl.answers['https://online-go.com/api/v1/puzzles/2'] = { status: 200, json: { name: 'P', owner: { username: 'x' }, puzzle: { width: 9, height: 9, initial_player: 'black', initial_state: { black: 'aaba', white: 'cacb' }, puzzle_description: 'Black to live', move_tree: { x: -1, y: -1, branches: [{ x: 0, y: 1, correct_answer: true }] } } } };
		window.openLivePreview('L.md');
	});
	await sleep(300);
	const boards = () => page.locator('.kifu-linked-embed .kifu-svg').count();
	const select = (anchor, head) => page.evaluate(([anchor, head]) => { const v = window.harness.views[window.harness.views.length - 1]; v.cm.dispatch({ selection: { anchor, head } }); }, [anchor, head]);
	const link = '![](https://online-go.com/puzzle/2)';
	assert.equal(await boards(), 1);
	// select all, a selection from above into the link, one from inside it to below, the link exactly: the board
	// stays, tinted as a whole (as a selected block is), and it is the same board, not drawn afresh
	const tinted = () => page.evaluate(() => document.querySelector('.kifu-linked-embed')?.classList.contains('is-selected') ?? null);
	const mark = () => page.evaluate(() => { document.querySelector('.kifu-linked-embed').dataset.same = 'yes'; });
	const same = () => page.evaluate(() => document.querySelector('.kifu-linked-embed')?.dataset.same === 'yes');
	assert.equal(await tinted(), false);
	await mark();
	for (const [a, h] of [[0, 46], [0, 12], [12, 46], [5, 5 + link.length]]) {
		await select(a, h);
		await sleep(100);
		assert.equal(await boards(), 1, `selection ${a}-${h}`);
		assert.equal(await tinted(), true, `tint for selection ${a}-${h}`);
		assert.equal(await same(), true, `same board for selection ${a}-${h}`);
	}
	// a selection elsewhere in the note: the board, untinted
	await select(0, 3);
	await sleep(100);
	assert.equal(await boards(), 1);
	assert.equal(await tinted(), false);
	assert.equal(await same(), true);
	// the cursor inside: the text, to edit; at its very end: the board
	await select(8, 8);
	await sleep(100);
	assert.equal(await boards(), 0);
	assert.ok((await page.evaluate(() => document.querySelectorAll('.cm-line')[2].textContent)).includes(link));
	await select(5 + link.length, 5 + link.length);
	await sleep(100);
	assert.equal(await boards(), 1);
	assert.deepEqual(await notices(page), []);
});

/* A board writing its block must not scroll the page: the editor's own replaceRange
   scrolls the cursor into view afterwards, and with the cursor below the board that
   pulls the page down to it every time the board saves. */
await scenario('a board that saves does not scroll the page to the cursor below it', { files: { 'N.md': 'top\n\n```kifu\n(;SZ[9]AB[cc])\n```\n' + 'a line of text\n'.repeat(120) + 'last line\n' }, live: ['N.md'], autosave: 150, height: 500 }, async (page) => {
	// the cursor on the last line, far below the board; then the page scrolled back up to the board
	await page.evaluate(() => { const v = window.harness.views[0]; v.cm.dispatch({ selection: { anchor: v.cm.state.doc.length - 1 }, scrollIntoView: true }); });
	await sleep(100);
	await page.evaluate(() => { document.querySelector('.cm-scroller').scrollTop = 0; });
	await sleep(100);
	const scrollTop = () => page.evaluate(() => document.querySelector('.cm-scroller').scrollTop);
	assert.equal(await scrollTop(), 0);
	// (the cursor is still at the end, well below the block)
	assert.equal(await page.evaluate(() => { const st = window.harness.views[0].cm.state; return st.selection.main.head > st.doc.length - 12; }), true);
	await toggleLock(page);
	await tool(page, 'Black stone').click();
	await clickPoint(page, 0, 'ee');
	await sleep(700); // (written)
	assert.match(await doc(page), /AB\[cc\]\[ee\]/);
	// the board is still on the page: no scroll happened
	assert.equal(await scrollTop(), 0);
	assert.deepEqual(await isEditing(page), [true]);
	assert.deepEqual(await notices(page), []);
});

/* A board the insert command puts in a note arrives unlocked, ready to set up; a board
   typed in by hand, or one already there, does not. */
await scenario('a board inserted by the command is unlocked when it appears; typed ones are not', { files: { 'N.md': 'intro\n\n\nend\n' }, live: ['N.md'], autosave: 150 }, async (page) => {
	await page.evaluate(() => {
		const h = window.harness;
		const v = h.views[0];
		v.editor.setCursor({ line: 2, ch: 0 });
		h.app._commands.find((c) => c.id === 'insert-board').editorCallback(v.editor, v);
	});
	await sleep(300);
	assert.deepEqual(await isEditing(page), [true]);
	assert.equal(await page.locator('.kifu-tools').count(), 1);
	// (what the command wrote: an empty block, and the cursor below it)
	assert.equal(await doc(page), 'intro\n\n```kifu\n```\n\nend\n');
	// one typed in by hand below it: locked, as any board is
	await page.evaluate(() => { const v = window.harness.views[0]; v.editor.replaceRange('\n```kifu\n(;SZ[9]AB[cc])\n```\n', { line: 5, ch: 0 }); v.editor.setCursor({ line: 9, ch: 0 }); });
	await sleep(300);
	assert.deepEqual(await isEditing(page), [true, false]);
	// the first is still being edited: a stone goes into its block, not the other
	await tool(page, 'Black stone').click();
	await clickPoint(page, 0, 'ee');
	await sleep(700);
	assert.equal(await doc(page), 'intro\n\n```kifu\n(;GM[1]FF[4]CA[UTF-8]SZ[19]AB[ee])\n```\n\n\n```kifu\n(;SZ[9]AB[cc])\n```\nend\n');
	assert.deepEqual(await notices(page), []);
});

/* The "Move the focused board to an SGF file" command: the game of the board the panel
   follows is written to a new .sgf file beside the note, and its block is pointed at that
   file, losing its inline game. */
await scenario('migrate the focused board to an SGF file', { files: { 'N.md': '# Study\n\n```kifu\n(;GM[1]FF[4]CA[UTF-8]SZ[9];B[cc];W[gg])\n```\n\nend\n' }, live: ['N.md'], autosave: 150 }, async (page) => {
	await sleep(200);
	assert.ok((await doc(page)).includes('(;'), 'the block starts with an inline game');
	// focus the board (so the plugin follows it), then run the command
	await page.evaluate(() => {
		document.querySelector('.kifu').dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
		window.harness.app._commands.find((c) => c.id === 'migrate-to-sgf').callback();
	});
	await sleep(300);
	// a new SGF file holds the game
	const sgf = await page.evaluate(() => window.harness.app.vault.files.get('N.sgf')?.data ?? null);
	assert.ok(sgf, 'an N.sgf file was created');
	assert.match(sgf, /SZ\[9\]/);
	assert.match(sgf, /B\[cc\]/);
	assert.match(sgf, /W\[gg\]/);
	// the block now reads from the file, with no inline game left
	const after = await doc(page);
	assert.ok(after.includes('sgf: [[N.sgf]]'), `the block points at the file (was: ${after})`);
	assert.ok(!after.includes('(;'), 'the inline game is gone');
	assert.ok((await notices(page)).some((n) => n.includes('N.sgf')), 'a notice names the file');
});

/* The "Duplicate board as starting position" command: under the focused board, a copy whose
   setup stones are the position at the end of its main line, with the board's look and none
   of its moves. */
/** Run the command on the nth board, made the focused one first (as a click on it does). */
const duplicate = (page, i = 0) =>
	page.evaluate((i) => {
		if (i !== null) document.querySelectorAll('.kifu')[i].dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
		window.harness.app._commands.find((c) => c.id === 'duplicate-board').callback();
	}, i);
const STUDY = '# Study\n\n```kifu\ncoords: on\nmove: 2\n(;GM[1]FF[4]CA[UTF-8]SZ[9];B[ba];W[aa];B[ab];W[gg])\n```\n\n```kifu\n(;SZ[9]AB[ee])\n```\n\nend\n';
await scenario('duplicate the focused board as a starting position: the copy goes under it, one step to undo', { files: { 'N.md': STUDY }, live: ['N.md'], autosave: 150 }, async (page) => {
	await duplicate(page, 0);
	await sleep(300);
	// White's corner stone was taken; Black to move, as the stones alone say; "move: 2" was about the moves
	const copy = '```kifu\ncoords: on\n(;GM[1]FF[4]CA[UTF-8]SZ[9]AB[ba][ab]AW[gg])\n```';
	assert.equal(await doc(page), STUDY.replace('W[gg])\n```\n', 'W[gg])\n```\n\n' + copy + '\n'));
	assert.equal(await boardCount(page), 3);
	assert.deepEqual(await stones(page, 1), { black: 2, white: 1 });
	// the copy comes in locked, as any board in a note does
	assert.deepEqual(await isEditing(page), [false, false, false]);
	// one undo in the editor takes it away
	await setCursor(page, 0, 0);
	await page.keyboard.press('Control+z');
	await sleep(200);
	assert.equal(await doc(page), STUDY);
	assert.equal(await boardCount(page), 2);
	assert.deepEqual(await editorLog(page), ['editor handled undo']);
	assert.deepEqual(await notices(page), []);
});

// (each note starts with a heading: the stand-in's cursor starts on the first line, and a block the cursor is in shows its text, not its board)
await scenario('duplicate: edits not written yet go into the copy, moves tried out on a locked board do not', { files: { 'N.md': '# N\n\n```kifu\n(;SZ[9];B[cc];W[gg])\n```\n\n```kifu\n(;SZ[9];B[ee])\n```\n' }, live: ['N.md'], autosave: 5000 }, async (page) => {
	// the first board unlocked, a move played (written five seconds later), the command run at once
	await toggleLock(page, 0);
	await clickPoint(page, 0, 'ce');
	await duplicate(page, 0);
	await sleep(300);
	const first = '# N\n\n```kifu\n(;SZ[9];B[cc];W[gg];B[ce])\n```\n\n```kifu\n(;GM[1]FF[4]CA[UTF-8]SZ[9]AB[cc][ce]AW[gg]PL[W])\n```\n';
	assert.equal(await doc(page), first + '\n```kifu\n(;SZ[9];B[ee])\n```\n');
	// (the board being edited is still: the copy went in after its block)
	assert.deepEqual(await isEditing(page), [true, false, false]);
	await toggleLock(page, 0);
	// the last board, locked: its coordinates turned on from the right-click menu (written five seconds
	// later: the copy takes its look from the block, so the block is written first) ...
	const p = await pointXY(page, 2, 'ee');
	await page.mouse.click(p.x, p.y, { button: 'right' });
	await page.evaluate(() => {
		const h = window.harness;
		const m = new window.__obsidian.Menu();
		h.app.workspace.trigger('editor-menu', m, h.views[0].editor, h.views[0]);
		const item = m.items[0].submenu.items.find((i) => i.title.startsWith('Coordinates:'));
		item.submenu.items.find((s) => s.title === 'On').click(new MouseEvent('click'));
	});
	// ... and a move tried out on it, which is not the game's, nor the copy's
	await clickPoint(page, 2, 'gc');
	assert.deepEqual(await stones(page, 2), { black: 1, white: 1 });
	assert.equal(await doc(page), first + '\n```kifu\n(;SZ[9];B[ee])\n```\n');
	await duplicate(page, 2);
	await sleep(300);
	assert.equal(await doc(page), first + '\n```kifu\ncoords: on\n(;SZ[9];B[ee])\n```\n\n```kifu\ncoords: on\n(;GM[1]FF[4]CA[UTF-8]SZ[9]AB[ee])\n```\n');
	assert.deepEqual(await notices(page), []);
});

await scenario('duplicate a board in a callout, and one that reads an SGF file', { files: { 'N.md': '> [!note] A study\n> ```kifu\n> (;SZ[9];B[cc];W[gg])\n> ```\n\n```kifu\nsgf: [[G.sgf]]\nscale: 80%\n```\n\nend\n', 'G.sgf': '(;GM[1]SZ[9]PB[Black];B[cc];W[gg];B[ee])' }, live: ['N.md'], autosave: 150 }, async (page) => {
	await sleep(200);
	await duplicate(page, 0);
	await sleep(300);
	// the copy stays in the callout, with a quoted blank line before it
	const callout = '> [!note] A study\n> ```kifu\n> (;SZ[9];B[cc];W[gg])\n> ```\n>\n> ```kifu\n> (;GM[1]FF[4]CA[UTF-8]SZ[9]AB[cc]AW[gg])\n> ```\n';
	assert.equal(await doc(page), callout + '\n```kifu\nsgf: [[G.sgf]]\nscale: 80%\n```\n\nend\n');
	// a copy of a board that reads a file holds its position itself, and the file is left as it was
	await duplicate(page, 2);
	await sleep(300);
	assert.equal(await doc(page), callout + '\n```kifu\nsgf: [[G.sgf]]\nscale: 80%\n```\n\n```kifu\nscale: 80%\n(;GM[1]FF[4]CA[UTF-8]SZ[9]AB[cc][ee]AW[gg]PL[W])\n```\n\nend\n');
	assert.equal(await text(page, 'G.sgf'), '(;GM[1]SZ[9]PB[Black];B[cc];W[gg];B[ee])');
	assert.equal(await boardCount(page), 4);
	assert.deepEqual(await notices(page), []);
});

/* The copy may go in below the bottom of the pane: it is brought into sight, the whole of
   it if it fits, else its top; and the page does not move when it is in sight already. */
for (const [name, height, look] of [['below the pane', 900, ''], ['below the pane, taller than it', 420, 'scale: 200%\n'], ['in sight already', 1400, '']]) {
	const note = '# N\n\n' + (name === 'in sight already' ? '' : filler(30) + '\n\n') + '```kifu\n' + look + '(;SZ[9];B[cc];W[gg])\n```\n\n' + filler(30) + '\n';
	await scenario(`duplicate: the copy is brought into sight [${name}]`, { files: { 'N.md': note }, live: ['N.md'], height }, async (page) => {
		// the board at the bottom of the pane (the copy will go in under it, out of sight), or at the top of the note;
		// brought near the pane first (CodeMirror draws only what is near it)
		await page.evaluate(() => {
			const cm = window.harness.views[0].cm;
			cm.scrollDOM.scrollTop = cm.lineBlockAt(cm.state.doc.toString().indexOf('```kifu')).top;
		});
		await sleep(200);
		await page.evaluate(() => document.querySelector('.kifu').scrollIntoView({ block: 'end' }));
		// and the cursor at the end of the note, far out of sight (where the editor's own scroll after a change would go)
		await page.evaluate(() => { const cm = window.harness.views[0].cm; cm.dispatch({ selection: { anchor: cm.state.doc.length } }); });
		await sleep(200);
		const at = () =>
			page.evaluate(() => {
				const pane = document.querySelector('.cm-scroller');
				const r = pane.getBoundingClientRect();
				const copy = document.querySelectorAll('.kifu')[1]?.getBoundingClientRect() ?? null;
				return { top: pane.scrollTop, pane: [r.top, r.bottom], copy: copy && [copy.top, copy.bottom] };
			});
		const before = await at();
		await duplicate(page, 0);
		await sleep(500);
		const after = await at();
		assert.ok(after.copy, 'the copy is on the page');
		const [top, bottom] = after.pane;
		const [ctop, cbottom] = after.copy;
		if (name === 'in sight already') {
			assert.equal(after.top, before.top);
			assert.ok(cbottom <= bottom, `the copy (${ctop}–${cbottom}) is in the pane (${top}–${bottom})`);
		} else if (cbottom - ctop < bottom - top) {
			assert.ok(name === 'below the pane', `a copy ${cbottom - ctop} px high fits the pane, ${bottom - top} px high`);
			assert.ok(after.top > before.top, 'the page moved');
			assert.ok(ctop >= top && cbottom <= bottom, `the whole copy (${ctop}–${cbottom}) is in the pane (${top}–${bottom})`);
		} else {
			assert.ok(name !== 'below the pane', `a copy ${cbottom - ctop} px high does not fit the pane, ${bottom - top} px high`);
			assert.ok(ctop >= top && ctop <= top + 12, `the copy's top (${ctop}) is at the pane's (${top})`);
		}
		assert.deepEqual(await notices(page), []);
	});
}

await scenario('duplicate: with no board in focus, or one with no game, a notice says why', { files: { 'N.md': '# N\n\n```kifu\nsgf: [[Missing.sgf]]\n```\n' }, live: ['N.md'] }, async (page) => {
	await sleep(200);
	await duplicate(page, null);
	await sleep(100);
	assert.deepEqual(await notices(page), ['Kifu: no board is in focus. Click a board first, then run this command.']);
	await duplicate(page, 0);
	await sleep(100);
	assert.equal((await notices(page))[1], 'Kifu: this board has no game to copy yet.');
	assert.equal(await doc(page), '# N\n\n```kifu\nsgf: [[Missing.sgf]]\n```\n');
});

await scenario('the editor menu: a Kifu submenu, or plain items where submenus are missing', { files: { 'N.md': 'first line\n\nlast' }, live: ['N.md'], autosave: 150 }, async (page) => {
	const res = await page.evaluate(async () => {
		const h = window.harness;
		const { Menu } = window.__obsidian;
		const tick = () => new Promise((r) => setTimeout(r, 50));
		const v = h.views[0];
		const ed = v.editor;
		const show = (m) => m.items.map((i) => [i.title, i.section, i.submenu ? i.submenu.items.map((s) => s.title) : null]);
		const out = [];
		const menu = new Menu();
		h.app.workspace.trigger('editor-menu', menu, ed, v);
		out.push(show(menu));
		ed.setCursor({ line: 1, ch: 0 });
		menu.items[0].submenu.items[0].click(); // 19 x 19: the default size, so no size line
		await tick();
		out.push(ed.getValue());
		ed.setCursor({ line: 0, ch: 0 });
		menu.items[0].submenu.items[1].click(); // 13 x 13
		await tick();
		out.push(ed.getValue());
		menu.items[0].submenu.items[3].click(); // opens the file picker
		out.push(window.__obsidian.Modal.last?.isOpen ?? false);
		window.__obsidian.Modal.last.close();
		menu.items[0].submenu.items[5].click(); // opens the goproblems.com prompt
		const prompt = window.__obsidian.Modal.last;
		out.push([prompt.isOpen, prompt.title]);
		prompt.close();
		ed.setCursor({ line: 0, ch: 0 }); // (out of the new blocks, or the menu offers the problem switch for one)
		Menu.noSubmenu = true;
		const flat = new Menu();
		h.app.workspace.trigger('editor-menu', flat, ed, v);
		Menu.noSubmenu = false;
		out.push(show(flat));
		return out;
	});
	assert.deepEqual(res[0], [['Kifu', 'insert', ['Insert 19 × 19 board', 'Insert 13 × 13 board', 'Insert 9 × 9 board', 'Display SGF file…', 'Import from online-go.com…', 'Import from goproblems.com…', 'Import from Josekipedia…', "Import from Sensei's Library…"]]]);
	assert.equal(res[1], 'first line\n```kifu\n```\n\nlast');
	assert.equal(res[2], 'first line\n```kifu\nsize: 13\n```\n```kifu\n```\n\nlast');
	assert.equal(res[3], true);
	assert.deepEqual(res[4], [true, 'Import a problem from goproblems.com']);
	assert.deepEqual(res[5], [
		['Insert 19 × 19 Kifu board', 'insert', null],
		['Insert 13 × 13 Kifu board', 'insert', null],
		['Insert 9 × 9 Kifu board', 'insert', null],
		['Display SGF file with Kifu…', 'insert', null],
		['Import a game or puzzle from online-go.com…', 'insert', null],
		['Import a problem from goproblems.com…', 'insert', null],
		['Import a joseki from Josekipedia…', 'insert', null],
		["Import a diagram from Sensei's Library…", 'insert', null],
	]);
});

await scenario('the sizes in the menu follow the default size, even before the settings were read', { files: { 'N.md': 'no boards here\n' }, live: ['N.md'], data: { boardSize: 13 } }, async (page) => {
	const res = await page.evaluate(async () => {
		const h = window.harness;
		const v = h.views[0];
		const ed = v.editor;
		const ready = h.plugin.settingsReady;
		const pick = async (title) => {
			const m = new window.__obsidian.Menu();
			h.app.workspace.trigger('editor-menu', m, ed, v);
			ed.setCursor({ line: 0, ch: 0 });
			m.items[0].submenu.items.find((i) => i.title === title).click();
			await new Promise((r) => setTimeout(r, 50));
		};
		await pick('Insert 13 × 13 board'); // the default here: no size line
		await pick('Insert 19 × 19 board');
		return { ready, text: ed.getValue() };
	});
	assert.equal(res.ready, false); // (nothing had read the settings yet)
	assert.equal(res.text, 'no boards here\n```kifu\nsize: 19\n```\n```kifu\n```\n');
});

await scenario('the problem switch: in the menu for the block under the cursor or the board right-clicked, and under the lock while editing', { files: { 'N.md': 'intro\n\n```kifu\n(;SZ[9];B[cc];W[dd])\n```\n\nend' }, live: ['N.md'], autosave: 150 }, async (page) => {
	// opens the editor menu (after a right-click, if one was given) and finds the switch in the Kifu submenu
	const menu = (right) => page.evaluate(() => {
		const h = window.harness;
		const m = new window.__obsidian.Menu();
		h.app.workspace.trigger('editor-menu', m, h.views[0].editor, h.views[0]);
		const item = m.items[0].submenu.items.find((i) => i.title === 'Problem board');
		window.__problemItem = item;
		return item ? { checked: item.checked, disabled: !!item.disabled } : null;
	});
	const pick = () => page.evaluate(() => window.__problemItem.click());
	const setCursor = (line) => page.evaluate((line) => window.harness.views[0].editor.setCursor({ line, ch: 0 }), line);
	const problemBtn = page.locator('.kifu-ctl .kifu-btn[aria-label^="Problem"]');

	// the cursor in no block, no board right-clicked: the menu is about no board
	await setCursor(0);
	await sleep(100);
	assert.equal(await menu(), null);

	// the cursor in the block: its text is changed right there
	await setCursor(3);
	await sleep(100);
	assert.deepEqual(await menu(), { checked: false, disabled: false });
	await pick();
	assert.equal(await doc(page), 'intro\n\n```kifu\nproblem: yes\n(;SZ[9];B[cc];W[dd])\n```\n\nend');
	assert.deepEqual(await menu(), { checked: true, disabled: false });
	await pick();
	assert.equal(await doc(page), 'intro\n\n```kifu\n(;SZ[9];B[cc];W[dd])\n```\n\nend');

	// a right-click on the board: the switch is about that board, locked as it is
	await setCursor(0);
	await sleep(150);
	assert.equal(await boardCount(page), 1);
	assert.equal(await problemBtn.isVisible(), false); // (locked: no switch under the lock)
	const p = await pointXY(page, 0, 'ee');
	await page.mouse.click(p.x, p.y, { button: 'right' });
	assert.deepEqual(await menu(), { checked: false, disabled: false });
	await pick();
	await sleep(700);
	assert.match(await doc(page), /```kifu\nproblem: yes\n\(;SZ\[9\]/);
	assert.deepEqual(await isEditing(page), [false]);
	// the right-click is forgotten once its menu has been shown
	assert.equal(await menu(), null);

	// unlocked: the switch is under the lock, lit while the board is a problem
	await toggleLock(page);
	assert.equal(await problemBtn.isVisible(), true);
	assert.equal(await problemBtn.evaluate((b) => b.classList.contains('is-active')), true);
	await problemBtn.click();
	assert.equal(await problemBtn.evaluate((b) => b.classList.contains('is-active')), false);
	await toggleLock(page);
	await sleep(500);
	assert.equal(await problemBtn.isVisible(), false);
	assert.equal(await doc(page), 'intro\n\n```kifu\n(;SZ[9];B[cc];W[dd])\n```\n\nend');
	assert.deepEqual(await notices(page), []);
});

/* A board's own look, apart from the settings: from the button under the lock while it is unlocked,
   or the right-click menu. A choice writes the option line; "As in the settings" takes it out. */
await scenario('a position set up with moves saved from it is no problem until its block says so', { files: { 'N.md': 'intro\n\n```kifu\n(;SZ[9]AB[cc]AW[dd];B[dc];W[cd])\n```\n\nend' }, live: ['N.md'], autosave: 150 }, async (page) => {
	const GAME = '(;SZ[9]AB[cc]AW[dd];B[dc];W[cd])';
	const problemBtn = page.locator('.kifu-ctl .kifu-btn[aria-label^="Problem"]');
	const lit = () => problemBtn.evaluate((b) => b.classList.contains('is-active'));
	const play = page.locator('.kifu-ctl .kifu-btn[aria-label^="Play through"]');
	// locked: it rests where its moves lead, and offers to play them through
	assert.deepEqual(await stones(page), { black: 2, white: 2 });
	await hover(page, 0);
	await sleep(150);
	assert.equal(await play.isVisible(), true);
	// under the lock: the switch is off; pressed, it writes the line, and pressed again takes it away
	await toggleLock(page);
	await sleep(200);
	assert.equal(await lit(), false);
	await problemBtn.click();
	await sleep(600);
	assert.equal(await doc(page), 'intro\n\n```kifu\nproblem: yes\n' + GAME + '\n```\n\nend');
	assert.equal(await lit(), true);
	// (locked as a problem, it rests at its start and has nothing to play through)
	await toggleLock(page);
	await sleep(300);
	assert.deepEqual(await stones(page), { black: 1, white: 1 });
	assert.equal(await play.isVisible(), false);
	await toggleLock(page);
	await sleep(200);
	await problemBtn.click();
	await sleep(600);
	assert.equal(await doc(page), 'intro\n\n```kifu\n' + GAME + '\n```\n\nend');
	assert.equal(await lit(), false);
});

await scenario('the back and forward buttons beside a locked board: a record is walked with them; a problem shows them only for what was played', {
	files: { 'N.md': 'intro\n\n```kifu\n(;SZ[9];B[cc];W[gg];B[cg])\n```\n\nmiddle\n\n```kifu\nproblem: yes\n(;SZ[9]AB[cc]AW[dd];B[dc];W[cd];B[ee])\n```\n\nlast\n\n```kifu\n(;SZ[9]AB[cc])\n```\n\nend' },
	live: ['N.md'], autosave: 150,
}, async (page) => {
	const btn = (i, title) => page.locator('.kifu').nth(i).locator('.kifu-ctl .kifu-btn[aria-label^="' + title + '"]');
	const count = async (i) => { const s = await stones(page, i); return s.black + s.white; };
	const before = await doc(page);
	// a record at rest, nothing played on it: at its end, so only back
	await hover(page, 0);
	await sleep(150);
	const back = btn(0, 'Previous move');
	const forward = btn(0, 'Next move');
	assert.equal(await back.isVisible(), true);
	assert.equal(await forward.isVisible(), true);
	assert.deepEqual([await back.isDisabled(), await forward.isDisabled()], [false, true]);
	await back.click();
	assert.equal(await count(0), 2);
	assert.deepEqual([await back.isDisabled(), await forward.isDisabled()], [false, false]);
	await back.click();
	await back.click();
	assert.equal(await count(0), 0);
	assert.deepEqual([await back.isDisabled(), await forward.isDisabled()], [true, false]);
	await forward.click();
	assert.equal(await count(0), 1);
	// a problem: no such buttons until something was played, and then not into the answer
	await hover(page, 1);
	await sleep(150);
	assert.equal(await btn(1, 'Previous move').count(), 0);
	assert.equal(await btn(1, 'Take back').isVisible(), false);
	assert.equal(await btn(1, 'Play it again').isVisible(), false);
	await clickPoint(page, 1, 'dc');
	await sleep(700);
	assert.equal(await count(1), 4);
	assert.deepEqual([await btn(1, 'Take back').isDisabled(), await btn(1, 'Play it again').isDisabled()], [false, true]);
	await btn(1, 'Take back').click();
	await btn(1, 'Take back').click();
	assert.equal(await count(1), 2);
	assert.deepEqual([await btn(1, 'Take back').isDisabled(), await btn(1, 'Play it again').isDisabled()], [true, false]);
	// a position with no moves has nothing to walk
	await hover(page, 2);
	await sleep(150);
	assert.equal(await btn(2, 'Previous move').isVisible(), false);
	// unlocked, the tools have their own
	await toggleLock(page, 0);
	await sleep(200);
	assert.equal(await back.isVisible(), false);
	assert.equal(await doc(page), before);
});

await scenario("the next move's number, in the palette of the moves: typed over, the move played next takes it and the moves after it count on", {
	files: { 'N.md': '# N\n\nSome text.\n\n```kifu\n(;SZ[9]AB[cc][dd]AW[ee])\n```\n\nend\n' }, live: ['N.md'], autosave: 150,
}, async (page) => {
	await setCursor(page, 2, 10);
	await toggleLock(page);
	const play = tool(page, 'Play moves');
	const box = page.locator('.kifu-palette .kifu-next-no');
	const before = await doc(page);
	// the box is in the palette, after the two stones; the first move of this position is 1
	await play.hover();
	assert.equal(await box.isVisible(), true);
	assert.equal(await box.getAttribute('aria-label'), 'Number of the next move');
	assert.equal(await box.inputValue(), '1');
	await box.click();
	assert.equal(await active(page), 'INPUT.kifu-label');
	await page.keyboard.type('51'); // (a click selects what was there)
	assert.equal(await box.inputValue(), '51');
	await page.mouse.move(5, 5); // (typed in, the palette stays when the mouse goes)
	await sleep(500);
	assert.equal(await box.isVisible(), true);
	assert.equal(await doc(page), before); // no move yet: nothing to write
	// the stones set up stand for the first fifty moves: the move played now is 51, the next 52
	await clickPoint(page, 0, 'gg');
	assert.equal(await box.isVisible(), false);
	await clickPoint(page, 0, 'gc');
	await sleep(600);
	assert.equal(blocks(await doc(page))[0], '(;SZ[9]AB[cc][dd]AW[ee];B[gg]MN[51];W[gc])');
	assert.equal(await labels(page), '51,52');
	await play.hover();
	assert.equal(await box.inputValue(), '53');
	// (it follows the moves stepped through while the palette is up)
	await page.keyboard.press('ArrowLeft');
	assert.equal(await box.inputValue(), '52');
	await page.keyboard.press('ArrowRight');
	assert.equal(await box.inputValue(), '53');
	// stepped back, it is the number of the move that comes next from there
	await page.mouse.move(5, 5);
	await sleep(450);
	await clickPoint(page, 0, 'aa'); // (a move played and taken back: the board has the keyboard)
	await page.keyboard.press('Control+z');
	await sleep(100);
	await page.keyboard.press('ArrowLeft');
	await page.keyboard.press('ArrowLeft');
	await play.hover();
	assert.equal(await box.inputValue(), '51');
	// typed over there, it is written to that move once the box is left, not on the way
	await box.click();
	await page.keyboard.type('71');
	await sleep(500);
	assert.equal(blocks(await doc(page))[0], '(;SZ[9]AB[cc][dd]AW[ee];B[gg]MN[51];W[gc])');
	await page.keyboard.press('Enter');
	assert.equal(await box.isVisible(), false);
	assert.deepEqual(await isEditing(page), [true]);
	await sleep(600);
	assert.equal(blocks(await doc(page))[0], '(;SZ[9]AB[cc][dd]AW[ee];B[gg]MN[71];W[gc])');
	await page.keyboard.press('ArrowRight');
	await page.keyboard.press('ArrowRight');
	assert.equal(await labels(page), '71,72');
	// one step to undo
	await page.keyboard.press('Control+z');
	await sleep(600);
	assert.equal(blocks(await doc(page))[0], '(;SZ[9]AB[cc][dd]AW[ee];B[gg]MN[51];W[gc])');
	// Esc leaves the number as it was, and so does a box left empty
	await page.keyboard.press('ArrowLeft');
	await page.keyboard.press('ArrowLeft');
	await play.hover();
	await box.click();
	await page.keyboard.type('9');
	await page.keyboard.press('Escape');
	assert.equal(await box.isVisible(), false);
	await play.hover();
	assert.equal(await box.inputValue(), '51');
	await box.click();
	await page.keyboard.press('Backspace');
	assert.equal(await box.inputValue(), '');
	await page.keyboard.press('Enter');
	await sleep(600);
	assert.equal(blocks(await doc(page))[0], '(;SZ[9]AB[cc][dd]AW[ee];B[gg]MN[51];W[gc])');
	// the count's own number takes the move's number off
	await play.hover();
	await box.click();
	await page.keyboard.type('1');
	await page.keyboard.press('Enter');
	await sleep(600);
	assert.equal(blocks(await doc(page))[0], '(;SZ[9]AB[cc][dd]AW[ee];B[gg];W[gc])');
	// The board is drawn again while the box is typed in (a move just played is written): the
	// box is up again with the keyboard and what was typed. Nothing counted meanwhile: Esc
	// drops it all.
	await page.keyboard.press('ArrowRight');
	await page.keyboard.press('ArrowRight');
	await clickPoint(page, 0, 'cg');
	await play.hover();
	await box.click();
	await page.keyboard.type('8');
	await page.mouse.move(5, 5);
	await sleep(600);
	assert.equal(blocks(await doc(page))[0], '(;SZ[9]AB[cc][dd]AW[ee];B[gg];W[gc];B[cg])');
	assert.equal(await box.isVisible(), true);
	assert.equal(await active(page), 'INPUT.kifu-label');
	assert.equal(await box.inputValue(), '8');
	await page.keyboard.type('0');
	assert.equal(await box.inputValue(), '80');
	await page.keyboard.press('Escape');
	await clickPoint(page, 0, 'gd');
	await sleep(600);
	assert.equal(blocks(await doc(page))[0], '(;SZ[9]AB[cc][dd]AW[ee];B[gg];W[gc];B[cg];W[gd])');
	// the same again, and a move played: it takes the number
	await clickPoint(page, 0, 'cd');
	await play.hover();
	await box.click();
	await page.keyboard.type('8');
	await page.mouse.move(5, 5);
	await sleep(600);
	assert.equal(await active(page), 'INPUT.kifu-label');
	await page.keyboard.type('0');
	await clickPoint(page, 0, 'ga');
	await sleep(600);
	assert.equal(blocks(await doc(page))[0], '(;SZ[9]AB[cc][dd]AW[ee];B[gg];W[gc];B[cg];W[gd];B[cd];W[ga]MN[80])');
	assert.equal(await labels(page), '1,2,3,4,5,80');
	assert.deepEqual(await editorLog(page), []);
});

await scenario("the system's own undo, offered to the note's text, is the board's while the board or the move tree has the keyboard", {
	files: { 'N.md': 'intro\n\n```kifu\nview: full\n(;SZ[9];B[cc];W[gg])\n```\n\nend' }, live: ['N.md'], autosave: 150,
}, async (page) => {
	// (a Mac's Edit menu, or an iPad when the system takes Cmd+Z first: the browser sends the text it last edited a beforeinput)
	const ask = (type) => page.evaluate((inputType) => {
		const ev = new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true });
		document.querySelector('.cm-content').dispatchEvent(ev);
		return ev.defaultPrevented;
	}, type);
	const added = async () => ((await doc(page)).match(/AB((?:\[\w\w\])+)/)?.[1] ?? '');
	await toggleLock(page);
	await tool(page, 'Black stone').click();
	await clickPoint(page, 0, 'ee');
	await sleep(500);
	await clickPoint(page, 0, 'ff');
	await sleep(500);
	assert.equal(await added(), '[ee][ff]');
	assert.equal(await ask('historyUndo'), true);
	await sleep(500);
	assert.equal(await added(), '[ee]');
	assert.deepEqual(await isEditing(page), [true]); // (undone on the board, not in the text: that would lock it)
	assert.equal(await ask('historyRedo'), true);
	await sleep(500);
	assert.equal(await added(), '[ee][ff]');
	// one press that comes both ways counts once
	await page.evaluate(() => {
		document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true, cancelable: true }));
		document.querySelector('.cm-content').dispatchEvent(new InputEvent('beforeinput', { inputType: 'historyUndo', bubbles: true, cancelable: true }));
	});
	await sleep(500);
	assert.equal(await added(), '[ee]');
	// the keyboard on the move tree: the same board
	await page.evaluate(() => document.querySelector('.kifu-p-main').focus());
	assert.equal(await ask('historyUndo'), true);
	await sleep(500);
	assert.equal(await added(), '');
	assert.equal(await ask('historyRedo'), true);
	await sleep(500);
	assert.equal(await added(), '[ee]');
	// in the box of a comment it is the box's own
	await page.evaluate(() => document.querySelector('.kifu-panel textarea').focus());
	await page.evaluate(() => document.querySelector('.kifu-panel textarea').dispatchEvent(new InputEvent('beforeinput', { inputType: 'historyUndo', bubbles: true, cancelable: true })));
	await sleep(500);
	assert.equal(await added(), '[ee]');
	// and with the keyboard in the text, the text's
	await page.evaluate(() => {
		window.__seen = 0;
		document.querySelector('.cm-content').addEventListener('beforeinput', () => window.__seen++, true);
		document.querySelector('.cm-content').focus();
	});
	await ask('historyUndo');
	assert.equal(await page.evaluate(() => window.__seen), 1);
});

await scenario("a board's own look: from the button under the lock or the right-click menu, written as option lines", {
	files: { 'N.md': 'intro\n\n```kifu\n(;SZ[9];B[cc];W[dd])\n```\n\nend', 'g.sgf': '(;GM[1]SZ[9];B[ee])' }, live: ['N.md'], autosave: 150,
}, async (page) => {
	// the look items of a menu: each option's title, and the values in its submenu (✓: the one in force)
	const looks = (m) => m.items.filter((i) => i.section === 'kifu-look' || i.section === 'look').map((i) => [i.title, i.submenu.items.map((s) => s.title + (s.checked ? ' ✓' : ''))]);
	const rightClick = async () => {
		const p = await pointXY(page, 0, 'ee');
		await page.mouse.click(p.x, p.y, { button: 'right' });
		return page.evaluate(() => {
			const h = window.harness;
			const m = new window.__obsidian.Menu();
			h.app.workspace.trigger('editor-menu', m, h.views[0].editor, h.views[0]);
			window.__menu = m.items[0].submenu;
			return window.__menu.items.map((i) => ({ title: i.title, section: i.section, submenu: i.submenu && { items: i.submenu.items.map((s) => ({ title: s.title, checked: s.checked })) } }));
		});
	};
	// a value picked from an option's submenu, in the menu shown last
	const pick = (name, value) => page.evaluate(([name, value]) => {
		const item = window.__menu.items.find((i) => i.title.startsWith(name + ':'));
		item.submenu.items.find((s) => s.title === value).click(new MouseEvent('click'));
	}, [name, value]);
	const coords = () => page.evaluate(() => document.querySelectorAll('.cm-content .kifu-svg .kifu-coord').length);

	// a right-click on the locked board: every option, as in the settings
	const items = await rightClick();
	assert.deepEqual(looks({ items }), [
		['Coordinates: as in the settings', ['As in the settings (Off) ✓', 'On', 'Off']],
		['Size: as in the settings', ['As in the settings (100%) ✓', '50%', '75%', '100%', '125%', '150%', '200%', 'As wide as the note']],
		['Colors: as in the settings', ['As in the settings (White paper) ✓', 'White paper', 'Follow the theme']],
		['Alignment: as in the settings', ['As in the settings (Center) ✓', 'Left', 'Center', 'Right']],
		['Ring on the last move: as in the settings', ['As in the settings (On) ✓', 'On', 'Off']],
		['Comments under the board: as in the settings', ['As in the settings (On) ✓', 'On', 'Off']],
		['Highlighted points: as in the settings', ['As in the settings (Light grey) ✓', 'Light grey', 'Diagonal stripes', 'Diagonal stripes with a border', 'Animated stripes', 'Animated stripes with a border', 'Small square']],
		['Arrows: as in the settings', ['As in the settings (Filled head) ✓', 'Filled head', 'Open head', 'Double line']],
	]);
	assert.equal(await coords(), 0);
	await pick('Coordinates', 'On');
	await sleep(700);
	assert.equal(await doc(page), 'intro\n\n```kifu\ncoords: on\n(;SZ[9];B[cc];W[dd])\n```\n\nend');
	assert.ok((await coords()) > 0);
	assert.deepEqual(await isEditing(page), [false]); // (still locked)
	assert.deepEqual(looks({ items: await rightClick() })[0], ['Coordinates: On', ['As in the settings (Off)', 'On ✓', 'Off']]);

	// unlocked: the button under the lock opens the same menu there
	const options = page.locator('.cm-content .kifu-ctl .kifu-btn[aria-label^="This board\'s own look"]');
	await toggleLock(page);
	assert.equal(await options.isVisible(), true);
	const width = () => page.evaluate(() => document.querySelector('.cm-content .kifu-svg').getBoundingClientRect().width);
	const before = await width();
	await options.click();
	const shown = await page.evaluate(() => {
		const m = window.__obsidian.Menu.last;
		window.__menu = m;
		return { at: !!m.shownAt, items: m.items.map((i) => ({ title: i.title, section: i.section, submenu: i.submenu && { items: i.submenu.items.map((s) => ({ title: s.title, checked: s.checked })) } })) };
	});
	assert.equal(shown.at, true);
	assert.deepEqual(looks(shown).map(([t]) => t), ['Coordinates: On', 'Size: as in the settings', 'Colors: as in the settings', 'Alignment: as in the settings', 'Ring on the last move: as in the settings', 'Comments under the board: as in the settings', 'Highlighted points: as in the settings', 'Arrows: as in the settings']);
	await pick('Size', '150%');
	await sleep(700);
	assert.equal(await doc(page), 'intro\n\n```kifu\ncoords: on\nscale: 150%\n(;SZ[9];B[cc];W[dd])\n```\n\nend');
	assert.ok((await width()) > before * 1.3, `${before} → ${await width()}`);
	// one undo step each
	await tool(page, 'Undo').click();
	await sleep(700);
	assert.equal(await doc(page), 'intro\n\n```kifu\ncoords: on\n(;SZ[9];B[cc];W[dd])\n```\n\nend');
	// "As in the settings": the line goes
	await options.click();
	await page.evaluate(() => { window.__menu = window.__obsidian.Menu.last; });
	await pick('Coordinates', 'As in the settings (Off)');
	await sleep(700);
	assert.equal(await doc(page), 'intro\n\n```kifu\n(;SZ[9];B[cc];W[dd])\n```\n\nend');
	assert.equal(await coords(), 0);
	await toggleLock(page);
	await sleep(300);
	assert.equal(await options.isVisible(), false);

	// an SGF file's own tab has no block to write a line in: no button there
	await page.evaluate(() => window.harness.app.workspace._openFile('g.sgf'));
	await sleep(300);
	const tab = page.locator('.kifu-sgf-view .kifu');
	await tab.hover();
	await tab.locator('.kifu-ctl .kifu-btn[aria-label^="Unlock"]').click();
	await sleep(100);
	assert.equal(await tab.locator('.kifu.is-editing, .kifu-ctl .kifu-btn[aria-label^="Lock"]').count() > 0, true);
	assert.equal(await tab.locator('.kifu-ctl .kifu-btn[aria-label^="This board\'s own look"]').isVisible(), false);
	assert.deepEqual(await notices(page), []);
});

await scenario("Obsidian's edit button stays clear of the lock, even beside a board as wide as the note", { files: { 'W.md': 'top\n\n```kifu\nscale: 125%\nview: full\n(;SZ[19]AB[pd])\n```\n\nend' }, live: ['W.md'] }, async (page) => {
	const box = await page.locator('.kifu-svg').boundingBox();
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await sleep(200);
	const edit = await page.locator('.edit-block-button').boundingBox();
	const lock = await lockBtn(page).boundingBox();
	assert.ok(edit && lock);
	const apart = edit.x >= lock.x + lock.width || edit.x + edit.width <= lock.x || edit.y >= lock.y + lock.height || edit.y + edit.height <= lock.y;
	assert.ok(apart, `edit button ${JSON.stringify(edit)} covers the lock ${JSON.stringify(lock)}`);
	// (it moved to the bottom of the block)
	assert.ok(edit.y > box.y + box.height / 2);
});

/* Writing redraws the block: an unlocked board writes only after a pause, so quick input is never swapped out from under the pointer. */
{
	const note = 'top\n\n```kifu\nsize: 9\n```\n\nend\n';
	const moves = ['aa', 'cc', 'ee', 'gg', 'ii', 'ac', 'ce', 'eg', 'gi', 'ca', 'ec', 'ge'];
	const human = async (page, pt) => {
		const p = await pointXY(page, 0, pt);
		await page.mouse.move(p.x, p.y);
		await page.mouse.down();
		await sleep(110); // (a person's click is held for a moment)
		await page.mouse.up();
	};
	const written = async (page) => ((await doc(page)).match(/;[BW]\[/g) ?? []).length;

	await scenario('quick moves on an unlocked board all land, and are written after a pause', { files: { 'N.md': note }, live: ['N.md'], autosave: 150, saveDelay: 3000 }, async (page) => {
		await toggleLock(page);
		const board = await page.evaluateHandle(() => document.querySelector('.kifu-svg'));
		for (const pt of moves) {
			await human(page, pt);
			await sleep(330);
		}
		assert.equal(await written(page), 0); // nothing written while at work...
		assert.equal(await page.evaluate((b) => b.isConnected, board), true); // ...so the board was never swapped
		await sleep(3300);
		assert.equal(await written(page), moves.length); // ...and all of it after the pause
		assert.deepEqual(await notices(page), []);
	});

	await scenario('locking, or the board going away, writes at once', { files: { 'N.md': note }, live: ['N.md'], autosave: 150, saveDelay: 3000 }, async (page) => {
		await toggleLock(page);
		await human(page, 'cc');
		await human(page, 'ee');
		await toggleLock(page); // lock
		await sleep(300);
		assert.equal(await written(page), 2);
		await toggleLock(page);
		await human(page, 'gg');
		await page.evaluate(() => window.harness.views[0].renderer?.set?.('') ?? window.harness.views[0].cm?.dom.remove());
		await page.evaluate(() => { const v = window.harness.views[0]; v.leaf?.detach?.(); });
		await sleep(400);
		assert.equal(((await page.evaluate(() => window.harness.text('N.md'))).match(/;[BW]\[/g) ?? []).length, 3);
	});

	await scenario('a write that falls due while a press is held waits for it', { files: { 'N.md': note }, live: ['N.md'], autosave: 150, saveDelay: 3000 }, async (page) => {
		await toggleLock(page);
		await human(page, 'cc');
		await sleep(500);
		// pressed beside the board (so letting go plays nothing), and held past the pause
		const box = await page.locator('.kifu').boundingBox();
		await page.mouse.move(box.x + 6, box.y + box.height / 2);
		await page.mouse.down();
		await sleep(3600);
		assert.equal(await written(page), 0); // the write fell due during the press, and waited
		await page.mouse.up();
		await sleep(600);
		assert.equal(await written(page), 1); // let go: written straight after
	});
}

await scenario('importing a problem from goproblems.com: prompt, note, solving, token and failures', { files: { 'N.md': 'intro\n\n\nend' }, live: ['N.md'], autosave: 150 }, async (page) => {
	// what the site answers (the requests never leave the page)
	await page.evaluate(() => {
		const sgf = '(;AB[aa]AB[ba]AW[ca]AW[cb]C[Black to live]SZ[9]PB[Black]PW[White](;B[ab];W[bb];B[ac]C[RIGHT])(;B[bb];W[ab]C[too slow]))';
		const { requestUrl } = window.__obsidian;
		requestUrl.answers['https://goproblems.com/api/v2/problems/5'] = { status: 200, json: { sgf, genre: 'life and death', rank: { value: 20, unit: 'kyu' }, author: { name: 'someone' } } };
		requestUrl.answers['https://goproblems.com/api/v2/problems/7'] = { status: 200, json: { sgf } };
		requestUrl.answers['https://goproblems.com/api/v2/problems/11'] = 'offline';
	});
	// runs the command and types into its prompt
	const importAs = (typed) => page.evaluate(async (typed) => {
		const h = window.harness;
		const v = h.views[0];
		v.editor.setCursor({ line: 2, ch: 0 });
		h.app._commands.find((c) => c.id === 'import-goproblems').editorCallback(v.editor, v);
		const modal = window.__obsidian.Modal.last;
		const input = modal.contentEl.querySelector('input');
		input.value = typed;
		input.dispatchEvent(new Event('input'));
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		await new Promise((r) => setTimeout(r, 100));
		return { open: modal.isOpen, hint: modal.contentEl.querySelector('.kifu-import-hint')?.textContent ?? '' };
	}, typed);
	const requests = () => page.evaluate(() => window.__obsidian.requestUrl.log.splice(0));

	// not a number: the prompt stays, and says why
	let r = await importAs('a problem please');
	assert.equal(r.open, true);
	assert.match(r.hint, /not a problem number/);
	assert.deepEqual(await requests(), []);
	await page.evaluate(() => window.__obsidian.Modal.last.close());

	// a link to problem 5
	r = await importAs('https://www.goproblems.com/problems/5');
	assert.equal(r.open, false);
	const log = await requests();
	assert.deepEqual(log.map((q) => q.url), ['https://goproblems.com/api/v2/problems/5']);
	assert.equal(log[0].headers['X-Api-Key'], undefined); // no token chosen: none sent
	const text = await doc(page);
	assert.match(text, /\[goproblems\.com #5\]\(https:\/\/www\.goproblems\.com\/problems\/5\) · Life and death, 20 kyu, by someone\n\n```kifu\nproblem: yes\n\(;/);
	assert.match(text, /GN\[goproblems\.com #5\]/);
	assert.match(text, /SO\[https:\/\/www\.goproblems\.com\/problems\/5\]/);
	assert.match(text, /B\[ac\]TE\[1\]/); // "RIGHT" became a check mark
	assert.doesNotMatch(text, /RIGHT|PB\[|PW\[/);
	assert.match(text, /^intro\n/);
	assert.match(text, /\nend$/);

	// the board is there, and the problem plays: the right line ends correct
	await sleep(200);
	assert.equal(await boardCount(page), 1);
	assert.equal(await cap(page), 'Black to live');
	await clickPoint(page, 0, 'ab');
	await sleep(700);
	await clickPoint(page, 0, 'ac');
	await sleep(100);
	assert.match(await cap(page), /^Correct/);

	// with a token chosen, it is sent along (it lives in the secret storage, not in the settings)
	await page.evaluate(async () => {
		const h = window.harness;
		await h.plugin.settingsLoaded();
		h.app.secretStorage.setSecret('gp-token', 's3cret');
		h.plugin.settings.goproblemsKey = 'gp-token';
	});
	await importAs('#7');
	const withKey = await requests();
	assert.equal(withKey[0].headers['X-Api-Key'], 's3cret');

	// failures: said in a notice, and the note is left alone
	const before = await doc(page);
	await importAs('9');
	await importAs('11');
	await sleep(100);
	const said = await notices(page);
	assert.ok(said.some((n) => /goproblems\.com has no problem 9\./.test(n)), said.join(' | '));
	assert.ok(said.some((n) => /could not reach goproblems\.com/.test(n)), said.join(' | '));
	assert.equal(await doc(page), before);
});

await scenario('importing from Josekipedia: a position by link, with its comments and what may follow', { files: { 'N.md': 'intro\n\n\nend' }, live: ['N.md'], autosave: 150 }, async (page) => {
	const done = await page.evaluate(async () => {
		const { requestUrl } = window.__obsidian;
		const api = (id) => `https://www.josekipedia.com/db/node.php?id=${id}`;
		requestUrl.answers[api(1)] = { status: 200, text: JSON.stringify({ _id: 1, _children: [{ _id: 40, B: 'pd', C: 'Star point' }] }) };
		requestUrl.answers[api(40)] = { status: 200, text: JSON.stringify({ _id: 40, B: 'pd', _children: [{ _id: 42, W: 'qf', C: 'The approach' }, { _id: 453, W: 'qc', C: '3–3' }] }) };
		const h = window.harness;
		const v = h.views[0];
		v.editor.setCursor({ line: 2, ch: 0 });
		h.app._commands.find((c) => c.id === 'import-josekipedia').editorCallback(v.editor, v);
		const modal = window.__obsidian.Modal.last;
		const input = modal.contentEl.querySelector('input');
		// not a link to a position: said so, and nothing is asked
		input.value = 'https://www.josekipedia.com/info/tech.php';
		input.dispatchEvent(new Event('input'));
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		const wrong = modal.contentEl.querySelector('.kifu-import-hint').textContent;
		input.value = 'https://www.josekipedia.com/#path:pd';
		input.dispatchEvent(new Event('input'));
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		await new Promise((r) => setTimeout(r, 150));
		return { wrong, open: modal.isOpen, asked: requestUrl.log.map((q) => q.url.replace(/.*id=/, '')) };
	});
	assert.deepEqual(done, { wrong: 'That is not a link to a position on Josekipedia.', open: false, asked: ['1', '40'] });
	const text = await doc(page);
	assert.match(text, /\[Josekipedia\]\(https:\/\/www\.josekipedia\.com\/#path:pd\) · 1 move\n\n```kifu\nmove: 1\n\(;GM\[1\]FF\[4\]SZ\[19\]GN\[Josekipedia\]SO\[https:\/\/www\.josekipedia\.com\/#path:pd\]\n;B\[pd\]C\[Star point\]\n\(;W\[qf\]C\[The approach\]\)\n\(;W\[qc\]C\[3–3\]\)\)\n```/);
	// it rests at the position: the star point, and nothing after it
	await sleep(200);
	assert.deepEqual(await stones(page), { black: 1, white: 0 });
	assert.deepEqual(await notices(page), []);
});

await scenario('importing from OGS: a puzzle by number, a game by link, and one that is not there', { files: { 'N.md': 'intro\n\n\nend' }, live: ['N.md'], autosave: 150 }, async (page) => {
	await page.evaluate(() => {
		const { requestUrl } = window.__obsidian;
		requestUrl.answers['https://online-go.com/api/v1/puzzles/2'] = { status: 200, json: {
			name: 'Corner life', owner: { username: 'someone' },
			puzzle: {
				width: 9, height: 9, initial_player: 'black', puzzle_type: 'life_and_death', puzzle_description: 'Black to live',
				initial_state: { black: 'aaba', white: 'cacb' },
				move_tree: { x: -1, y: -1, branches: [
					{ x: 0, y: 1, branches: [{ x: 1, y: 1, branches: [{ x: 0, y: 2, correct_answer: true, text: 'alive' }] }] },
					{ x: 1, y: 1, branches: [{ x: 0, y: 1, wrong_answer: true }] },
				] },
			},
		} };
		requestUrl.answers['https://online-go.com/api/v1/games/9/sgf'] = { status: 200, text: '(;FF[4]GM[1]PB[alice]PW[bob]BR[7k]RE[W+R]SZ[9]C[alice: [object Object\\]] ;B[ee] (;W[cc] (;B[gg])))' };
	});
	const importAs = (typed, kind) => page.evaluate(async ([typed, kind]) => {
		const h = window.harness;
		const v = h.views[0];
		v.editor.setCursor({ line: 2, ch: 0 });
		h.app._commands.find((c) => c.id === 'import-ogs').editorCallback(v.editor, v);
		const modal = window.__obsidian.Modal.last;
		const input = modal.contentEl.querySelector('input');
		const select = modal.contentEl.querySelector('select');
		input.value = typed;
		input.dispatchEvent(new Event('input'));
		if (kind) {
			select.value = kind;
			select.dispatchEvent(new Event('change'));
		}
		const shown = select.value;
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		await new Promise((r) => setTimeout(r, 100));
		return { open: modal.isOpen, kind: shown };
	}, [typed, kind]);
	const requests = () => page.evaluate(() => window.__obsidian.requestUrl.log.splice(0).map((q) => q.url));

	// a bare number, with "Puzzle" chosen
	await importAs('2', 'puzzle');
	assert.deepEqual(await requests(), ['https://online-go.com/api/v1/puzzles/2']);
	let text = await doc(page);
	assert.match(text, /\[OGS puzzle 2\]\(https:\/\/online-go\.com\/puzzle\/2\) · Corner life, Life and death, by someone\n\n```kifu\nproblem: yes\n\(;/);
	assert.match(text, /AB\[aa\]\[ba\]/);
	// and it plays: the right line ends correct
	await sleep(200);
	assert.equal(await cap(page), 'Black to live');
	await clickPoint(page, 0, 'ab');
	await sleep(700);
	await clickPoint(page, 0, 'ac');
	await sleep(100);
	assert.match(await cap(page), /^Correct/);

	// a link says it is a game, whatever the dropdown said
	const r = await importAs('https://online-go.com/game/9');
	assert.equal(r.kind, 'game');
	assert.deepEqual(await requests(), ['https://online-go.com/api/v1/games/9/sgf']);
	text = await doc(page);
	assert.match(text, /\[OGS game 9\]\(https:\/\/online-go\.com\/game\/9\) · alice \(7k\) vs bob, W\+R\n\n```kifu\n\(;/);
	assert.doesNotMatch(text, /object Object/);

	// one that is not there: a notice, and the note stays as it was
	const before = await doc(page);
	await importAs('https://online-go.com/review/404');
	await sleep(100);
	assert.ok((await notices(page)).some((n) => /OGS has no review 404, or it is not public\./.test(n)));
	assert.equal(await doc(page), before);
});

await scenario('embedded links in Live Preview: a board, the link again under the cursor, never in code', { files: { 'L.md': 'top\n\n![](https://online-go.com/puzzle/2)\n\n`![](https://online-go.com/game/9)`\n\n```\n![](https://online-go.com/game/9)\n```\n\nend\n' } }, async (page) => {
	await page.evaluate(() => {
		const { requestUrl } = window.__obsidian;
		const puzzle = {
			name: 'Corner life', owner: { username: 'someone' },
			puzzle: {
				width: 9, height: 9, initial_player: 'black', puzzle_type: 'life_and_death', puzzle_description: 'Black to live',
				initial_state: { black: 'aaba', white: 'cacb' },
				move_tree: { x: -1, y: -1, branches: [
					{ x: 0, y: 1, branches: [{ x: 1, y: 1, branches: [{ x: 0, y: 2, correct_answer: true }] }] },
					{ x: 1, y: 1, branches: [{ x: 0, y: 1, wrong_answer: true }] },
				] },
			},
		};
		requestUrl.answers['https://online-go.com/api/v1/puzzles/2'] = { status: 200, json: puzzle };
		requestUrl.answers['https://online-go.com/api/v1/games/9/sgf'] = { status: 200, text: '(;FF[4]GM[1]PB[alice]PW[bob]SZ[9];B[ee];W[cc];B[gg])' };
		requestUrl.answers['https://goproblems.com/api/v2/problems/5'] = { status: 200, json: { sgf: '(;AB[aa][ba]AW[ca][cb]C[Black to live]SZ[9](;B[ab];W[bb];B[ac]C[RIGHT]))' } };

		window.openLivePreview('L.md');
	});
	await sleep(300);
	const boards = () => page.locator('.kifu-linked-embed .kifu-svg').count();
	assert.equal(await boards(), 1); // the one embed; the two in code are left alone
	// (the board, not Obsidian's image of the link: the stand-in draws one, as Obsidian does)
	assert.equal(await page.locator('.lp-image-embed[src="https://online-go.com/puzzle/2"]').count(), 0);
	const cursorAt = (pos) => page.evaluate((pos) => { const v = window.harness.views[window.harness.views.length - 1]; v.cm.dispatch({ selection: { anchor: pos } }); }, pos);
	const link = '![](https://online-go.com/puzzle/2)';
	// the cursor at the end of the link (a click at the end of the line): the board stays,
	// where Obsidian would draw a broken image
	await cursorAt(5 + link.length);
	await sleep(100);
	assert.equal(await boards(), 1);
	// the cursor in the link: it is text again, and Obsidian's image of it is not shown
	await cursorAt(8);
	await sleep(100);
	assert.equal(await boards(), 0);
	assert.ok((await page.evaluate(() => document.querySelectorAll('.cm-line')[2].textContent)).includes(link));
	const img = page.locator('.lp-image-embed[src="https://online-go.com/puzzle/2"]');
	assert.equal(await img.count(), 1); // (the stand-in draws it after the text, as Obsidian does)
	assert.equal(await img.evaluate((e) => getComputedStyle(e).display), 'none');
	// away from it: the board again
	await page.evaluate(() => { const v = window.harness.views[window.harness.views.length - 1]; v.cm.dispatch({ selection: { anchor: 0 } }); });
	await sleep(200);
	assert.equal(await boards(), 1);
	// typing elsewhere keeps the board as it is, without asking the site again
	const before = await page.evaluate(() => window.__obsidian.requestUrl.log.length);
	const kept = await page.evaluateHandle(() => document.querySelector('.kifu-linked-embed'));
	await page.evaluate(() => { const v = window.harness.views[window.harness.views.length - 1]; v.cm.dispatch({ changes: { from: 0, insert: 'more ' } }); });
	await sleep(200);
	assert.equal(await page.evaluate((el) => el.isConnected, kept), true);
	assert.equal(await page.evaluate(() => window.__obsidian.requestUrl.log.length), before);
});

/* A note with no links gains one (the editor extension looks only at the lines a change
   touched until a link is known to be there), a Josekipedia link at that; then loses it. */
await scenario('a Josekipedia link typed into a Live Preview note that had none, and taken out again', { files: { 'J.md': 'top\n\nend\n' } }, async (page) => {
	await page.evaluate(() => {
		const { requestUrl } = window.__obsidian;
		const api = (id) => `https://www.josekipedia.com/db/node.php?id=${id}`;
		requestUrl.answers[api(1)] = { status: 200, text: JSON.stringify({ _id: 1, _children: [{ _id: 40, B: 'pd', C: 'Star point' }] }) };
		requestUrl.answers[api(40)] = { status: 200, text: JSON.stringify({ _id: 40, B: 'pd', _children: [{ _id: 42, W: 'qf', C: 'The approach' }] }) };
		requestUrl.answers[api(42)] = { status: 200, text: JSON.stringify({ _id: 42, W: 'qf', _children: [{ _id: 50, B: 'nc', C: 'Most common' }] }) };
		window.openLivePreview('J.md');
	});
	await sleep(100);
	const boards = () => page.locator('.kifu-linked-embed .kifu-svg').count();
	const edit = (text, from, to) => page.evaluate(([text, from, to]) => { const v = window.harness.views[window.harness.views.length - 1]; v.cm.dispatch({ changes: { from, to, insert: text } }); }, [text, from, to]);
	const cursorAt = (pos) => page.evaluate((pos) => { const v = window.harness.views[window.harness.views.length - 1]; v.cm.dispatch({ selection: { anchor: pos } }); }, pos);
	assert.equal(await boards(), 0);
	// the link goes in after "top", as a line of its own: a board, resting at the position
	const link = '![](https://www.josekipedia.com/#path:pdqf)';
	await edit(link + '\n\n', 5, 5);
	await sleep(400);
	assert.equal(await boards(), 1);
	assert.equal(await page.locator('.kifu-linked-embed .kifu-cap').textContent(), 'The approach');
	// the cursor in the link: text again; away from it: the board
	await cursorAt(8);
	await sleep(100);
	assert.equal(await boards(), 0);
	await cursorAt(0);
	await sleep(100);
	assert.equal(await boards(), 1);
	// the link taken out: no board, and the note as it was
	await edit('', 5, 5 + link.length + 2);
	await sleep(100);
	assert.equal(await boards(), 0);
	assert.equal(await doc(page), 'top\n\nend\n');
	assert.deepEqual(await notices(page), []);
});

await scenario('an embedded link to an SGF file in Live Preview', { files: { 'S.md': 'top\n\n![](http://192.168.1.20:8080/kifu/game.sgf)\n\nend\n' } }, async (page) => {
	await page.evaluate(() => {
		window.__obsidian.requestUrl.answers['http://192.168.1.20:8080/kifu/game.sgf'] = { status: 200, text: '(;GM[1]SZ[9];B[ee];W[cc];B[gg])' };
		window.openLivePreview('S.md');
	});
	await sleep(300);
	assert.equal(await page.locator('.kifu-linked-embed .kifu-svg').count(), 1);
	assert.deepEqual(await stones(page, 0), { black: 2, white: 1 }); // (a game record: its last move)
});

/* A block that is copied right after its board wrote it reads exactly like what the board is waiting for. */
for (const which of ['original', 'copy']) {
	await scenario(`a block is pasted again a moment after its board wrote it; then the ${which} is edited`, { files: { 'N.md': PLAIN }, live: ['N.md'], autosave: 150, height: 1300 }, async (page) => {
		await toggleLock(page);
		await tool(page, 'Black stone').click();
		await clickPoint(page, 0, 'ee');
		await sleep(600);
		assert.equal(blocks(await doc(page))[0], '(;SZ[9]AB[cc][ee])');
		await page.evaluate(() => {
			const ed = window.harness.views[0].editor;
			ed.replaceRange('\n```kifu\n(;SZ[9]AB[cc][ee])\n```\n', { line: ed.lineCount(), ch: 0 });
		});
		await sleep(100);
		// the copy is a board of its own from the start
		assert.equal(await boardCount(page), 2);
		assert.deepEqual(await isEditing(page), [true, false]);
		const want = ['(;SZ[9]AB[cc][ee])', '(;SZ[9]AB[cc][ee])'];
		if (which === 'original') {
			await clickPoint(page, 0, 'gg');
			want[0] = '(;SZ[9]AB[cc][ee][gg])';
		} else {
			await toggleLock(page, 1);
			await tool(page, 'Black stone', 1).click();
			await clickPoint(page, 1, 'gg');
			want[1] = '(;SZ[9]AB[cc][ee][gg])';
		}
		await sleep(700);
		assert.deepEqual(blocks(await doc(page)), want);
		assert.deepEqual([await stones(page, 0), await stones(page, 1)].map((s) => s.black), which === 'original' ? [3, 2] : [2, 3]);
		assert.deepEqual(await isEditing(page), which === 'original' ? [true, false] : [true, true]);
		assert.deepEqual(await notices(page), []);
	});
}

/* ------------------------------------------------------- what a second review turned up */

/* A board's state belongs to its block. Another block that reads the same must never inherit it. */
const FAR = 'intro\n\n```kifu\n(;SZ[9]AB[cc])\n```\n\n' + filler(300) + '\n\n```kifu\n(;SZ[9]AB[cc])\n```\n\nend\n';
for (const how of ['unlocked', 'played on']) {
	await scenario(`identical boards far apart: one is ${how}, then the other is scrolled to`, { files: { 'T.md': FAR }, live: ['T.md'], autosave: 150 }, async (page) => {
		assert.equal(await boardCount(page), 1);
		if (how === 'unlocked') {
			await toggleLock(page);
		} else {
			// (the locked board shows the corner only, as far as E5)
			await clickPoint(page, 0, 'ee');
			await clickPoint(page, 0, 'dc');
			assert.deepEqual(await stones(page), { black: 2, white: 1 });
		}
		await sleep(300);
		await scrollNote(page, -1);
		await sleep(900);
		// the second board is its own: locked, at rest
		assert.equal(await boardCount(page), 1);
		assert.deepEqual(await isEditing(page), [false]);
		assert.deepEqual(await stones(page), { black: 1, white: 0 });
		// and the panel has let go of the board that is out of sight, rather than show it under this one
		if (how === 'unlocked') assert.equal(await page.locator('.kifu-p-comment').isVisible(), false);
		// what is done here is written here
		await toggleLock(page);
		await tool(page, 'Black stone').click();
		await clickPoint(page, 0, 'ee');
		await sleep(700);
		assert.deepEqual(blocks(await doc(page)), ['(;SZ[9]AB[cc])', '(;SZ[9]AB[cc][ee])']);
		// back at the first (which no other block reads like any more): it is as it was left
		await scrollNote(page, 0);
		await sleep(600);
		assert.deepEqual(await isEditing(page), [how === 'unlocked']);
		assert.deepEqual(await stones(page), how === 'unlocked' ? { black: 1, white: 0 } : { black: 2, white: 1 });
		assert.deepEqual(await notices(page), []);
	});
}

for (const syncUnload of [true, false]) {
	const when = syncUnload ? 'inside' : 'after';
	await scenario(`three empty boards, the first unlocked, scrolled through [board unloaded ${when} the editor update]`, {
		files: { 'T.md': 'intro\n\n```kifu\n```\n\n' + filler(120) + '\n\n```kifu\n```\n\n' + filler(120) + '\n\n```kifu\n```\n\nend\n' }, live: ['T.md'], autosave: 150, lp: { syncUnload },
	}, async (page) => {
		await toggleLock(page);
		await sleep(200);
		assert.deepEqual(await isEditing(page), [true]);
		// scroll down in small steps: whatever board comes into view from now on is locked
		let seen = 0;
		for (let f = 0.1; f <= 1.0001; f += 0.02) {
			await page.evaluate((f) => { const sc = document.querySelector('.cm-scroller'); sc.scrollTop = f * sc.scrollHeight; }, f);
			await sleep(50);
			const now = await isEditing(page);
			seen += now.length;
			assert.equal(now.includes(true), false, `a board arrived unlocked at ${f.toFixed(2)}`);
		}
		assert.ok(seen > 0);
		assert.equal(await doc(page), 'intro\n\n```kifu\n```\n\n' + filler(120) + '\n\n```kifu\n```\n\n' + filler(120) + '\n\n```kifu\n```\n\nend\n');
		assert.deepEqual(await notices(page), []);
	});
}

await scenario('identical boards on one screen: the cursor passes through one while the other is unlocked', { files: { 'T.md': TWO }, live: ['T.md'], autosave: 150, height: 1300 }, async (page) => {
	const cursorTo = (line) => page.evaluate((line) => window.harness.views[0].editor.setCursor({ line, ch: 0 }), line);
	await toggleLock(page, 1);
	assert.deepEqual(await isEditing(page), [false, true]);
	await cursorTo(3); // into the first block: its source is shown, the second board is still there
	await sleep(100);
	assert.deepEqual(await isEditing(page), [true]);
	await cursorTo(9); // on into the second block: now only the first board is drawn
	await sleep(100);
	assert.deepEqual(await isEditing(page), [false]);
	await cursorTo(0);
	await sleep(100);
	// They read the same, but each is known by its place: the second is the one that was
	// unlocked, and it is again. The first never was.
	assert.deepEqual(await isEditing(page), [false, true]);
});

await scenario('a board that no other reads like keeps its state when the cursor passes through its block', { files: { 'N.md': PLAIN }, live: ['N.md'], autosave: 150 }, async (page) => {
	await toggleLock(page);
	await tool(page, 'Black stone').click();
	await clickPoint(page, 0, 'ee');
	await sleep(600);
	await page.evaluate(() => window.harness.views[0].editor.setCursor({ line: 5, ch: 0 }));
	await sleep(100);
	assert.equal(await boardCount(page), 0);
	// (text typed elsewhere meanwhile moves the block down; it is still the same block)
	await page.evaluate(() => { const ed = window.harness.views[0].editor; ed.setCursor({ line: 2, ch: 0 }); ed.replaceRange('more\n\n', { line: 2, ch: 0 }); });
	await sleep(100);
	assert.deepEqual(await isEditing(page), [true]);
	assert.deepEqual(await stones(page), { black: 2, white: 0 });
	await clickPoint(page, 0, 'gg');
	await sleep(600);
	assert.equal(blocks(await doc(page))[0], '(;SZ[9]AB[cc][ee][gg])');
	assert.deepEqual(await notices(page), []);
});

/* A reading pane that lags behind the editor knows its boards by lines that no longer hold: it can not edit them. */
await scenario('identical boards, a reading pane that lags, and a block pasted above in the editor: the reading pane edits nothing', {
	files: { 'T.md': '## Problem\n```kifu\n```\n## Problem\n```kifu\n```\nend\n' }, live: ['T.md'], autosave: 60000, lagReading: true, width: 1500, height: 1500,
}, async (page) => {
	await page.evaluate(() => { const h = window.harness; h.views.push(h.app.workspace._open('T.md', 'preview')); });
	await sleep(100);
	await page.evaluate(() => window.harness.views[0].editor.replaceRange('## Problem\n```kifu\n```\n', { line: 0, ch: 0 }));
	await sleep(100);
	assert.equal(await boardCount(page), 5); // three in the editor; the reading pane still shows two
	assert.equal(await lockBtn(page, 4).isHidden(), true);
	await clickPoint(page, 4, 'dd'); // (played, not added)
	await sleep(700);
	assert.deepEqual(blocks(await doc(page)), ['', '', '']);
	assert.deepEqual(await notices(page), []);
});

/* Undo and redo with the keyboard on a board or on the panel must not reach the note's own undo. */
for (const state of ['locked', 'unlocked, with nothing to undo', 'locked, in a reading pane beside the editor']) {
	await scenario(`undo and redo keys on a board that is ${state} leave the note alone`, { files: { 'N.md': TEXTY }, live: ['N.md'], autosave: 150, width: 1500 }, async (page) => {
		const beside = state.includes('reading pane');
		if (beside) {
			await page.evaluate(() => { const h = window.harness; h.views.push(h.app.workspace._open('N.md', 'preview')); });
			await sleep(100);
		}
		await setCursor(page, 2, 15);
		await page.keyboard.type(' Typed by hand.', { delay: 10 });
		await sleep(100);
		const before = await doc(page);
		assert.match(before, /Some text here\. Typed by hand\./);
		if (state.startsWith('unlocked')) await toggleLock(page, 0);
		await page.locator('.kifu-cap').nth(beside ? 1 : 0).click();
		assert.equal(await active(page), 'DIV.kifu');
		for (const key of ['Control+z', 'Control+z', 'Control+y', 'Control+Shift+z']) {
			await page.keyboard.press(key);
			await sleep(80);
			assert.equal(await doc(page), before, `${key} changed the note`);
			assert.equal(await active(page), 'DIV.kifu', `${key} moved the keyboard`);
		}
		// on a locked board they take back, and make again, a move of one's own
		if (state === 'locked') {
			await clickPoint(page, 0, 'aa');
			assert.deepEqual(await stones(page), { black: 2, white: 1 });
			await page.keyboard.press('Control+z');
			assert.deepEqual(await stones(page), { black: 1, white: 1 });
			await page.keyboard.press('Control+y');
			assert.deepEqual(await stones(page), { black: 2, white: 1 });
			assert.equal(await doc(page), before);
		}
	});
}

await scenario('undo, redo and Escape with the keyboard on the panel are the board\'s', { files: { 'N.md': TEXTY }, live: ['N.md'], autosave: 150 }, async (page) => {
	await setCursor(page, 2, 15);
	await page.keyboard.type(' Typed by hand.', { delay: 10 });
	await toggleLock(page);
	await sleep(150);
	await tool(page, 'Black stone').click();
	await clickPoint(page, 0, 'aa');
	await sleep(700);
	assert.match(blocks(await doc(page))[0], /AB\[cc\]\[aa\]/);
	const box = await page.locator('.kifu-t').boundingBox();
	await page.mouse.click(box.x + 6 + 13, box.y + 6 + 13); // a click on the tree puts the keyboard on the panel
	assert.equal(await active(page), 'DIV.kifu-p-main');
	await page.keyboard.press('Control+z');
	await sleep(700);
	// the board's last edit is undone; the sentence typed into the note is still there
	assert.match(await doc(page), /Some text here\. Typed by hand\./);
	assert.doesNotMatch(blocks(await doc(page))[0], /\[aa\]/);
	assert.deepEqual(await stones(page), { black: 1, white: 1 });
	await page.keyboard.press('Control+y');
	await sleep(700);
	assert.match(blocks(await doc(page))[0], /AB\[cc\]\[aa\]/);
	await page.keyboard.press('Escape');
	await sleep(300);
	assert.deepEqual(await isEditing(page), [false]);
	assert.match(await doc(page), /Some text here\. Typed by hand\./);
});

/* Escape while a crop is being dragged out calls the drag off; it must not leave a crop behind on a locked board. */
await scenario('Escape in the middle of dragging a crop', { files: { 'N.md': PLAIN }, live: ['N.md'], autosave: 150 }, async (page) => {
	await toggleLock(page);
	await tool(page, 'Choose the part').click();
	const a = await pointXY(page, 0, 'aa');
	const b = await pointXY(page, 0, 'ee');
	await page.mouse.move(a.x, a.y);
	await page.mouse.down();
	await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2);
	await page.mouse.move(b.x, b.y);
	await page.keyboard.press('Escape');
	await sleep(50);
	assert.deepEqual(await isEditing(page), [true]); // the drag was called off, nothing else
	await page.mouse.up();
	await sleep(700);
	assert.equal(await doc(page), PLAIN);
	await page.keyboard.press('Escape'); // and now the board locks
	await sleep(300);
	assert.deepEqual(await isEditing(page), [false]);
	assert.equal(await doc(page), PLAIN);
	assert.deepEqual(await notices(page), []);
});

/* The same note in two editors. */
for (const mirror of ['sync', 'micro']) {
	await scenario(`two editors on one note with identical boards [the second follows the first: ${mirror}]`, {
		files: { 'T.md': TWO }, live: ['T.md', 'T.md'], autosave: 150, width: 1500, height: 1400, lp: { mirror },
	}, async (page) => {
		assert.equal(await boardCount(page), 4); // boards 0, 1 in the first editor; 2, 3 in the second
		const both = async () => [blocks(await doc(page, 0)), blocks(await doc(page, 1))];
		await toggleLock(page, 3);
		await tool(page, 'Black stone').click();
		await clickPoint(page, 3, 'ee');
		await sleep(700);
		let want = ['(;SZ[9]AB[cc])', '(;SZ[9]AB[cc][ee])'];
		assert.deepEqual(await both(), [want, want]);
		assert.deepEqual(await isEditing(page), [false, true, false, true]);
		// the same block from the other editor
		await clickPoint(page, 1, 'aa');
		await sleep(700);
		want = ['(;SZ[9]AB[cc])', '(;SZ[9]AB[cc][ee][aa])'];
		assert.deepEqual(await both(), [want, want]);
		// the first block there, and at once the second block here
		await toggleLock(page, 0);
		await tool(page, 'White stone', 0).click();
		await clickPoint(page, 0, 'bb');
		await clickPoint(page, 3, 'dd');
		await sleep(900);
		want = ['(;SZ[9]AB[cc]AW[bb])', '(;SZ[9]AB[cc][ee][aa][dd])'];
		assert.deepEqual(await both(), [want, want]);
		assert.deepEqual(await notices(page), []);
	});
}

/* When nothing at all can tell identical boards apart, nothing is written and the user is told. */
await scenario('identical boards in a pane that gives no line numbers', { files: { 'T.md': EMPTIES }, panes: [], autosave: 100, height: 1500 }, async (page) => {
	await page.evaluate(() => {
		const h = window.harness;
		const real = h.app._processors.get('kifu');
		h.app._processors.set('kifu', (src, el, ctx) => real(src, el, { ...ctx, addChild: ctx.addChild, getSectionInfo: () => null }));
		h.views = [h.app.workspace._open('T.md', 'source')];
	});
	await sleep(60);
	await toggleLock(page, 1);
	await tool(page, 'Black stone').click();
	await clickPoint(page, 1, 'dd');
	await sleep(700);
	assert.equal(await text(page, 'T.md'), EMPTIES);
	assert.match((await notices(page))[0], /several boards with the same text/);
	// The twin was never touched. And the board does not go on showing a stone that is in
	// no note: an edit that was refused is gone, not waiting for a chance.
	assert.deepEqual([await stones(page, 0), await stones(page, 1)], [{ black: 0, white: 0 }, { black: 0, white: 0 }]);
	assert.deepEqual(await isEditing(page), [false, false]);
	// With a caption on the OTHER block the two differ, and the same edit goes through
	// (the board itself was not drawn again: nothing about its block changed).
	await page.evaluate(() => {
		const v = window.harness.app.vault;
		return v.modify(v.getAbstractFileByPath('T.md'), v.files.get('T.md').data.replace('# Twins\n\n```kifu\n', '# Twins\n\n```kifu\ncaption: first\n'));
	});
	await sleep(200);
	await toggleLock(page, 1);
	await tool(page, 'Black stone').click();
	await clickPoint(page, 1, 'dd');
	await sleep(700);
	assert.equal(await text(page, 'T.md'), EMPTIES.replace('# Twins\n\n```kifu\n', '# Twins\n\n```kifu\ncaption: first\n').replace('between\n\n```kifu\n', 'between\n\n```kifu\n(;GM[1]FF[4]CA[UTF-8]SZ[19]AB[dd])\n'));
	assert.equal((await notices(page)).length, 1);
});

/* A board that comes back to the page picks up where it left off: but only its own board. */
const SIZES = '# Twins\n\n```kifu\nsize: 9\n```\n\nbetween\n\n```kifu\nsize: 9\n```\n\nend\n';
await scenario('look-alike boards: what was played out on one does not turn up on the other when that is drawn again', { files: { 'T.md': SIZES }, live: ['T.md'], autosave: 150, height: 1300 }, async (page) => {
	// two moves on the second board, locked: nothing is saved, the board remembers them
	await clickPoint(page, 1, 'cc');
	await clickPoint(page, 1, 'dd');
	assert.deepEqual([await stones(page, 0), await stones(page, 1)], [{ black: 0, white: 0 }, { black: 1, white: 1 }]);
	// the second block gets a caption, typed by hand in its source
	await page.locator('.edit-block-button').nth(1).click({ force: true });
	await sleep(100);
	assert.equal(await boardCount(page), 1);
	await page.evaluate(() => {
		const v = window.harness.views[0];
		v.editor.replaceRange('caption: second\n', { line: v.editor.getValue().split('\n').lastIndexOf('size: 9'), ch: 0 });
	});
	await setCursor(page, 0, 0);
	await sleep(100);
	assert.equal(await boardCount(page), 2);
	// Now the first is the only block that reads "size: 9". It is drawn again (the cursor passes through it)...
	await page.locator('.edit-block-button').nth(0).click({ force: true });
	await sleep(100);
	await setCursor(page, 0, 0);
	await sleep(100);
	// ...and is the empty board it always was, not the second one's game
	assert.deepEqual([await stones(page, 0), await stones(page, 1)], [{ black: 0, white: 0 }, { black: 0, white: 0 }]);
	assert.equal(await doc(page), SIZES.replace('between\n\n```kifu\n', 'between\n\n```kifu\ncaption: second\n'));
	assert.deepEqual(await notices(page), []);
});

await scenario('an edit that was refused after its board had gone does not come back with a later drawing', { files: { 'N.md': PLAIN }, live: ['N.md'], autosave: 150 }, async (page) => {
	await toggleLock(page);
	await tool(page, 'Black stone').click();
	await clickPoint(page, 0, 'dd');
	await sleep(700);
	const written = await doc(page);
	assert.match(written, /AB\[cc\]\[dd\]/);
	// the note's own undo takes the write back, and the board is drawn again from the old text
	await page.evaluate(() => window.harness.views[0].undo());
	assert.equal(await doc(page), PLAIN);
	// For a moment the panel still shows the board as it was. A comment typed there now has no block to go to.
	await page.locator('.kifu-p-comment').click();
	await page.keyboard.type('too late', { delay: 5 });
	await sleep(700);
	assert.equal(await doc(page), PLAIN);
	assert.match((await notices(page))[0], /changed or removed/);
	// The note comes to read what that board once wrote (the same change, made from outside this time)...
	await page.evaluate((t) => {
		const h = window.harness;
		return h.app.vault.modify(h.app.vault.getAbstractFileByPath('N.md'), t);
	}, written);
	await sleep(100);
	assert.equal(await doc(page), written);
	// ...and the board drawn for it is a board of that text: locked, and without the comment nobody saved
	assert.deepEqual(await isEditing(page), [false]);
	assert.doesNotMatch(await page.evaluate(() => document.querySelector('.kifu').textContent), /too late/);
	await toggleLock(page);
	await tool(page, 'Black stone').click();
	await clickPoint(page, 0, 'ee');
	await sleep(700);
	assert.equal(blocks(await doc(page))[0], '(;SZ[9]AB[cc][dd][ee])');
});

await scenario('a reading pane that follows late, and a write the editor undoes before the pane has seen it', { files: { 'N.md': PLAIN }, live: ['N.md'], autosave: 1000, lagReading: true, width: 1500 }, async (page) => {
	await page.evaluate(() => { const h = window.harness; h.views.push(h.app.workspace._open('N.md', 'preview')); });
	await sleep(100);
	// in the editor: unlock, one stone. It reaches the file, and the reading pane.
	await toggleLock(page, 0);
	await tool(page, 'Black stone').click();
	await clickPoint(page, 0, 'dd');
	await sleep(1800);
	assert.match(await text(page, 'N.md'), /AB\[cc\]\[dd\]/);
	assert.deepEqual(await stones(page, 1), { black: 2, white: 0 });
	// A second stone: the editor has it, the file not yet. The editor's undo takes it back.
	await clickPoint(page, 0, 'ee');
	await sleep(600);
	assert.match(await doc(page), /\[dd\]\[ee\]/);
	await page.evaluate(() => window.harness.views[0].undo());
	assert.doesNotMatch(await doc(page), /\[ee\]/);
	await sleep(1500);
	// The pane never saw that stone in the note, so nothing told it to draw the board again.
	// The board must not go on showing a stone that is in no note.
	assert.deepEqual(await stones(page, 1), { black: 2, white: 0 });
	assert.doesNotMatch(await text(page, 'N.md'), /\[ee\]/);
});

/* -------------------------------------------- a click-drag paints a run of points with an edit tool */

await scenario('a click-drag with the black tool paints a run of stones, as one undo step', {
	files: { 'B.md': '# B\n\n```kifu\n(;SZ[9])\n```\n\nafter\n' }, live: ['B.md'], autosave: 150,
}, async (page) => {
	await toggleLock(page);
	await tool(page, 'Black stone').click();
	await dragPoints(page, 0, ['cc', 'dc', 'ec']);
	await sleep(700);
	assert.deepEqual(await stones(page), { black: 3, white: 0 });
	assert.match(blocks(await doc(page))[0], /AB\[cc\]\[dc\]\[ec\]/);
	await tool(page, 'Undo').click(); // the whole stroke comes back in one step
	await sleep(400);
	assert.deepEqual(await stones(page), { black: 0, white: 0 });
	assert.deepEqual(await notices(page), []);
});

await scenario('a click-drag with a symbol tool marks a run of points', {
	files: { 'S.md': '# S\n\n```kifu\n(;SZ[9])\n```\n\nafter\n' }, live: ['S.md'], autosave: 150,
}, async (page) => {
	await toggleLock(page);
	await tool(page, 'Triangle').click();
	await dragPoints(page, 0, ['cc', 'dc', 'ec']);
	await sleep(700);
	assert.match(blocks(await doc(page))[0], /TR\[cc\]\[dc\]\[ec\]/);
	assert.deepEqual(await notices(page), []);
});

await scenario('a click-drag with the letter tool places labels in order', {
	files: { 'L.md': '# L\n\n```kifu\n(;SZ[9])\n```\n\nafter\n' }, live: ['L.md'], autosave: 150,
}, async (page) => {
	await toggleLock(page);
	await tool(page, 'Letter or number').click();
	await dragPoints(page, 0, ['cc', 'dc', 'ec']);
	await sleep(700);
	assert.equal(await labels(page), 'a,b,c');
	assert.match(blocks(await doc(page))[0], /LB\[cc:a\]\[dc:b\]\[ec:c\]/);
	assert.deepEqual(await notices(page), []);
});

await scenario('a click-drag with the eraser clears a run of stones, as one undo step', {
	files: { 'E.md': '# E\n\n```kifu\n(;SZ[9]AB[cc][dc][ec][fc])\n```\n\nafter\n' }, live: ['E.md'], autosave: 150,
}, async (page) => {
	await toggleLock(page);
	assert.deepEqual(await stones(page), { black: 4, white: 0 });
	await tool(page, 'Eraser').click();
	await dragPoints(page, 0, ['cc', 'dc', 'ec']);
	await sleep(700);
	assert.deepEqual(await stones(page), { black: 1, white: 0 }); // fc is left alone
	const sgf = blocks(await doc(page))[0];
	assert.match(sgf, /AB\[fc\]/);
	assert.doesNotMatch(sgf, /\[cc\]/);
	await tool(page, 'Undo').click();
	await sleep(400);
	assert.deepEqual(await stones(page), { black: 4, white: 0 });
	assert.deepEqual(await notices(page), []);
});

await scenario('clicking the letter tool again cycles its series between a, A and 1', {
	files: { 'C.md': '# C\n\n```kifu\n(;SZ[9])\n```\n\nafter\n' }, live: ['C.md'], autosave: 150,
}, async (page) => {
	await toggleLock(page);
	const next = page.locator('.kifu-label');
	await tool(page, 'Letter or number').click();
	await sleep(60);
	assert.equal(await next.inputValue(), 'a');
	for (const want of ['A', '1', 'a']) {
		await tool(page, 'Letter or number').click();
		await sleep(60);
		assert.equal(await next.inputValue(), want);
	}
	assert.deepEqual(await notices(page), []);
});

/* The comment under a board keeps its markdown when the board is unlocked. Only while it is
   typed in the panel is it plain text (rendering markdown on every keystroke jittered the
   board's height), and it is markdown again once the typing is over: the edit written after a
   pause, the box left, another board taken up, or the board locked. */
await scenario('the caption comment keeps its markdown when unlocked and is plain text only while it is typed', {
	files: { 'CM.md': '# CM\n\n```kifu\n(;GM[1]SZ[9]C[A **bold** note.])\n```\n\nbetween\n\n```kifu\n(;GM[1]SZ[9]C[An *other* one.])\n```\n\nafter\n' }, live: ['CM.md'], autosave: 150,
}, async (page) => {
	await sleep(300);
	const comment = page.locator('.kifu-comment').nth(0);
	const other = page.locator('.kifu-comment').nth(1);
	const bold = () => comment.locator('strong').count();
	assert.equal(await bold(), 1); // locked: markdown rendered
	assert.equal((await comment.textContent()).trim(), 'A bold note.');
	await toggleLock(page); await sleep(250); // unlocked: still markdown, the comment is not touched yet
	assert.equal(await bold(), 1);
	const box = page.locator('.kifu-p-comment');
	await box.click(); await sleep(150); // (the box has the keyboard, nothing typed yet)
	assert.equal(await bold(), 1);
	// typing: plain text, there at once with every keystroke (nothing rendered later to jitter)
	await page.keyboard.press('End');
	await page.keyboard.type(' More', { delay: 20 });
	assert.equal(await bold(), 0);
	assert.equal(await comment.textContent(), 'A **bold** note. More');
	// a pause, and the edit is written (400 ms after the last key here): markdown again, though
	// the box still has the keyboard
	await sleep(900);
	assert.ok((await doc(page)).includes('C[A **bold** note. More]'));
	assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('.kifu-p-comment')), true);
	assert.equal(await bold(), 1);
	// typing on: plain again
	await page.keyboard.type('.', { delay: 20 });
	assert.equal(await bold(), 0);
	// the box left: markdown again at once, before anything is written
	await box.blur(); await sleep(150);
	assert.equal(await bold(), 1);
	assert.equal((await comment.textContent()).trim(), 'A bold note. More.');
	// typing again, then a click on the other board: the panel turns to it (the keyboard stays
	// in the box, as a click on a board leaves it), so the typing is over, at once too
	await box.click(); await page.keyboard.press('End'); await page.keyboard.type('!', { delay: 20 });
	assert.equal(await bold(), 0);
	await other.click(); await sleep(150);
	assert.equal(await bold(), 1);
	assert.equal(await other.locator('em').count(), 1);
	// back to the first board: typing, then locking it, ends the typing too
	await comment.click(); await sleep(150);
	await box.click(); await page.keyboard.press('End'); await page.keyboard.type('?', { delay: 20 });
	assert.equal(await bold(), 0);
	await toggleLock(page); await sleep(250);
	assert.equal(await bold(), 1);
	assert.equal((await comment.textContent()).trim(), 'A bold note. More.!?');
	await sleep(400);
	assert.ok((await doc(page)).includes('C[A **bold** note. More.!?]'));
	assert.deepEqual(await notices(page), []);
});

/* A renamed note, linked from a note open in the editor: the board in sight puts its own comment
   right; one far below, which nothing has drawn, is put right through the editor (not the file). */
await scenario('links in comments follow a renamed note in a note open in the editor, a board out of sight too', {
	files: {
		'Target.md': '# T\n',
		'L.md': 'intro\n\n```kifu\n(;GM[1]SZ[9]C[see [[Target\\]\\]])\n```\n\n' + filler(300) + '\n\n```kifu\n(;GM[1]SZ[9]C[far [[Target\\]\\]])\n```\n\nend\n',
	},
	live: ['L.md'], autosave: 150,
}, async (page) => {
	assert.equal(await boardCount(page), 1); // the other board is far below
	await page.evaluate(() => { const v = window.harness.app.vault; v._rename(v.getAbstractFileByPath('Target.md'), 'Renamed.md'); });
	await sleep(1000);
	const d = await doc(page);
	assert.ok(d.includes('C[see [[Renamed\\]\\]]')); // the board in sight
	assert.ok(d.includes('C[far [[Renamed\\]\\]]')); // the one out of sight
	assert.ok(!d.includes('Target'));
	assert.deepEqual(await notices(page), []);
});

/* Delete and Backspace take the current move away, and what follows it, while the board is
   unlocked, as the trash button does; locked, they do nothing. One press, one move. They work on
   the panel too, never reach the note's text, and in a text box they are the text's. */
await scenario('Delete and Backspace delete the current move while the board is unlocked, on the board or the panel', {
	files: { 'K.md': '# K\n\n```kifu\n(;GM[1]SZ[9];B[ee];W[cc];B[gg];W[gc];B[cg])\n```\n\nafter\n' }, live: ['K.md'], autosave: 150,
}, async (page) => {
	await sleep(300);
	const game = async () => flat(blocks(await doc(page))[0]);
	const focusBoard = () => page.locator('.kifu').first().evaluate((e) => e.focus());
	// locked: nothing
	await focusBoard();
	await page.keyboard.press('Delete');
	await page.keyboard.press('Backspace');
	await sleep(500);
	assert.equal(await game(), '(;GM[1]SZ[9];B[ee];W[cc];B[gg];W[gc];B[cg])');
	// unlocked, on its last move: a press deletes the current move
	await toggleLock(page); await sleep(250);
	await focusBoard();
	await page.keyboard.press('Delete');
	await sleep(600);
	assert.equal(await game(), '(;GM[1]SZ[9];B[ee];W[cc];B[gg];W[gc])');
	await page.keyboard.press('Backspace');
	await sleep(600);
	assert.equal(await game(), '(;GM[1]SZ[9];B[ee];W[cc];B[gg])');
	// a key held down deletes one move, not the whole line
	await page.keyboard.down('Delete');
	await page.keyboard.down('Delete');
	await page.keyboard.down('Delete');
	await page.keyboard.up('Delete');
	await sleep(600);
	assert.equal(await game(), '(;GM[1]SZ[9];B[ee];W[cc])');
	// and undo brings it back
	await page.keyboard.press('Control+z');
	await sleep(600);
	assert.equal(await game(), '(;GM[1]SZ[9];B[ee];W[cc];B[gg])');
	// with the keyboard on the panel, the same
	await page.evaluate(() => window.harness.plugin.showPanel(true));
	await sleep(150);
	await page.locator('.kifu-p-main').focus();
	await page.keyboard.press('Delete');
	await sleep(600);
	assert.equal(await game(), '(;GM[1]SZ[9];B[ee];W[cc])');
	// but in the panel's comment box they edit the text
	await page.locator('.kifu-p-comment').click();
	await page.keyboard.type('abc');
	await page.keyboard.press('Backspace');
	await page.keyboard.press('Home');
	await page.keyboard.press('Delete');
	await sleep(600);
	assert.equal(await game(), '(;GM[1]SZ[9];B[ee];W[cc]C[b])');
	// the note's own text never saw a key
	assert.deepEqual(await editorLog(page), []);
	assert.deepEqual(await notices(page), []);
});

/* The buttons that offer choices (who plays next, the shape, the label series, arrow or line,
   highlight or dim) work alike: a click takes up the tool, as last used, and shows a palette over
   the button with the choice in force marked; a click on the button again goes on to the next
   choice. A choice in the palette, Esc, or a press anywhere else puts the palette away. */
await scenario('buttons with choices: a click shows the palette, a click again goes on to the next', {
	files: { 'S.md': '# S\n\n```kifu\n(;GM[1]SZ[9];B[ee])\n```\n\nafter\n' }, live: ['S.md'], autosave: 150,
}, async (page) => {
	await sleep(300);
	await toggleLock(page); await sleep(250);
	const shape = tool(page, 'Triangle, square');
	const pal = page.locator('.kifu-palette');
	const open = async () => (await pal.count()) > 0 && (await pal.isVisible());
	const choices = () => pal.locator('.kifu-btn').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label') + (b.classList.contains('is-active') ? ' (in force)' : '')));
	const icon = (b) => b.locator('svg').getAttribute('data-icon');
	const active = (b) => b.evaluate((e) => e.classList.contains('is-active'));
	// a click: the triangle in hand (the first time), and the palette over the button, inside the strip
	await shape.click();
	assert.equal(await active(shape), true);
	assert.equal(await open(), true);
	assert.deepEqual(await choices(), ['Triangle (in force)', 'Square', 'Circle', 'Cross']);
	const pb = await pal.boundingBox();
	const sb = await shape.boundingBox();
	const tb = await page.locator('.kifu-tools').boundingBox();
	assert.ok(pb.y + pb.height <= sb.y, 'over the button');
	assert.ok(pb.x <= sb.x + sb.width / 2 && sb.x + sb.width / 2 <= pb.x + pb.width, 'above it');
	assert.ok(pb.x >= tb.x - 1 && pb.x + pb.width <= tb.x + tb.width + 1, 'inside the strip');
	// a click again: the next shape, the palette still open
	await shape.click();
	assert.equal(await open(), true);
	assert.equal(await icon(shape), 'SQ');
	assert.deepEqual(await choices(), ['Triangle', 'Square (in force)', 'Circle', 'Cross']);
	// a press on the board puts the palette away, and the square goes down
	await clickPoint(page, 0, 'cc');
	assert.equal(await open(), false);
	await sleep(600);
	assert.match(blocks(await doc(page))[0], /SQ\[cc\]/);
	// with the square in hand, the mouse coming over the button shows the palette already, so the
	// click goes on to the next shape, the circle; a shape chosen in the palette puts it away
	await shape.click();
	assert.equal(await open(), true);
	assert.equal(await icon(shape), 'CR');
	await pal.locator('.kifu-btn[aria-label="Cross"]').click();
	assert.equal(await open(), false);
	assert.equal(await icon(shape), 'MA');
	// round past the end: after the cross, the triangle
	await shape.click();
	assert.equal(await icon(shape), 'TR');
	// Esc puts the palette away, and leaves the board unlocked
	await page.keyboard.press('Escape');
	assert.equal(await open(), false);
	assert.deepEqual(await isEditing(page), [true]);
	// the label series the same way; the box for the next label is in the palette too (the strip has
	// none of its own), and follows the series; a press elsewhere puts it away
	const label = tool(page, 'Letter or number');
	const next = pal.locator('.kifu-label');
	await label.click();
	assert.deepEqual(await choices(), ['Small letters (a, b, c…) (in force)', 'Capital letters (A, B, C…)', 'Numbers (1, 2, 3…)']);
	assert.equal(await next.isVisible(), true);
	assert.equal(await next.inputValue(), 'a');
	assert.equal(await page.locator('.kifu-tools .kifu-label').count(), 1);
	await sleep(250); // (the palette comes up with a short rise: both are measured once it is there)
	const nb = await next.boundingBox();
	const lastChoice = await pal.locator('.kifu-btn').last().boundingBox();
	assert.ok(nb.x >= lastChoice.x + lastChoice.width, 'after the choices');
	assert.ok(Math.abs(nb.y + nb.height / 2 - (lastChoice.y + lastChoice.height / 2)) <= 1, 'in line with them');
	await label.click();
	assert.equal(await next.inputValue(), 'A');
	await pal.locator('.kifu-btn[aria-label^="Numbers"]').click();
	assert.equal(await open(), false);
	assert.equal(await page.locator('.kifu-label:visible').count(), 0);
	// up again (the mouse over the button of the tool in hand): the next label, in the series chosen
	await label.hover();
	assert.equal(await open(), true);
	assert.equal(await next.inputValue(), '1');
	// typed over, it is the next label; Enter puts the palette away and gives the keyboard back to the board
	await next.click();
	await page.keyboard.type('5');
	await page.keyboard.press('Enter');
	assert.equal(await open(), false);
	assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('kifu')), true);
	await clickPoint(page, 0, 'cc');
	assert.equal(await labels(page), '1,5'); // (1: the number on the move played)
	// and counts on from there, as the palette shows when it is up again
	await label.hover();
	assert.equal(await next.inputValue(), '6');
	// undone, the label goes and the next one is 5 again
	await page.keyboard.press('Control+z');
	assert.equal(await labels(page), '1');
	assert.equal(await next.inputValue(), '5');
	// Esc in the box: the palette goes, the board stays unlocked
	await next.click();
	await page.keyboard.press('Escape');
	assert.equal(await open(), false);
	assert.deepEqual(await isEditing(page), [true]);
	await label.click();
	assert.equal(await open(), true);
	await page.mouse.click(5, 5);
	assert.equal(await open(), false);
	// who plays next: White, after Black's move; a click again, Black
	const play = tool(page, 'Play moves');
	await play.click();
	assert.deepEqual(await choices(), ['Black plays next', 'White plays next (in force)']);
	await play.click();
	assert.deepEqual(await choices(), ['Black plays next (in force)', 'White plays next']);
	assert.equal(await icon(play), 'playB');
	await sleep(600);
	assert.match(blocks(await doc(page))[0], /;B\[ee\][^;]*PL\[B\]/);
	// another button's palette takes the place of this one
	await page.evaluate(() => {
		// (a palette comes up with a moment's rise: count them)
		window.__rises = 0;
		const animate = Element.prototype.animate;
		Element.prototype.animate = function (...args) {
			if (this.classList?.contains('kifu-palette')) window.__rises++;
			return animate.apply(this, args);
		};
	});
	const line = tool(page, 'Line segment or arrow');
	await line.click();
	assert.deepEqual(await choices(), ['Arrow (in force)', 'Line segment']);
	assert.equal(await pal.count(), 1);
	assert.equal(await page.evaluate(() => window.__rises), 1);
	await page.mouse.click(5, 5);
	assert.equal(await open(), false);
	// with its tool in hand, the mouse coming over a button shows the palette, and leaving puts it away
	const lb = await line.boundingBox();
	const over = () => page.mouse.move(lb.x + lb.width / 2, lb.y + lb.height / 2);
	const away = () => page.mouse.move(lb.x + lb.width / 2, lb.y + 260);
	await over();
	assert.equal(await open(), true);
	assert.equal(await page.evaluate(() => window.__rises), 2);
	await away();
	await sleep(600);
	assert.equal(await open(), false);
	// on the way up from the button into the palette it stays, and a choice there puts it away
	await over();
	const choice = await pal.locator('.kifu-btn[aria-label="Line segment"]').boundingBox();
	await page.mouse.move(choice.x + choice.width / 2, choice.y + choice.height / 2, { steps: 4 });
	await sleep(600);
	assert.equal(await open(), true);
	await page.mouse.down();
	await page.mouse.up();
	assert.equal(await open(), false);
	assert.equal(await icon(line), 'line');
	// shown by the mouse and then clicked (on to the next choice), it stays when the mouse leaves
	await over();
	await line.click();
	assert.deepEqual(await choices(), ['Arrow (in force)', 'Line segment']);
	await away();
	await sleep(600);
	assert.equal(await open(), true);
	await page.mouse.click(5, 5);
	assert.equal(await open(), false);
	// over the button of a tool that is not in hand: nothing
	const area = tool(page, 'Highlight, dim');
	const ab = await area.boundingBox();
	await page.mouse.move(ab.x + ab.width / 2, ab.y + ab.height / 2);
	await sleep(100);
	assert.equal(await open(), false);
	assert.deepEqual(await editorLog(page), []);
	assert.deepEqual(await notices(page), []);
});

/* For a reader who asks for less motion: animated stripes stay still, and palettes come up without the rise. */
await scenario('less motion: animated stripes stay still and palettes come up at once', {
	files: { 'R.md': '# R\n\n```kifu\nhighlight: stripes-animated\n(;GM[1]SZ[9]SL[dd:ee])\n```\n\nafter\n' }, live: ['R.md'], autosave: 150,
}, async (page) => {
	// (the setting itself, as CSS and matchMedia() both see it)
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await sleep(300);
	const hatch = page.locator('.kifu-svg pattern .kifu-hatch-g');
	assert.equal(await hatch.getAttribute('class'), 'kifu-hatch-g is-sliding'); // (asked to slide)
	assert.equal(await hatch.evaluate((g) => g.getAnimations().length), 0); // (but still)
	assert.equal(await page.locator('.kifu-hl.is-striped').count(), 1); // (striped all the same)
	await toggleLock(page); await sleep(250);
	await page.evaluate(() => {
		window.__rises = 0;
		const animate = Element.prototype.animate;
		Element.prototype.animate = function (...args) {
			if (this.classList?.contains('kifu-palette')) window.__rises++;
			return animate.apply(this, args);
		};
	});
	await tool(page, 'Triangle, square').click();
	assert.equal(await page.locator('.kifu-palette').isVisible(), true);
	assert.equal(await page.evaluate(() => window.__rises), 0);
	assert.deepEqual(await notices(page), []);
});

/* Keys for the tools, on an unlocked board that has the keyboard: a letter takes up a tool, and again
   goes on to its next choice, as a click again on its button does; Shift+P passes, + and - mark the
   line, # makes the figure, F the start. Enter unlocks a locked board. A key held down acts once;
   locked, the letters do nothing; in the label box they are text; none of them reaches the note. */
await scenario('keys for the tools: a letter takes one up, again goes on to its next choice; Enter unlocks', {
	files: { 'K.md': '# K\n\n```kifu\n(;GM[1]SZ[9];B[ee])\n```\n\nafter\n' }, live: ['K.md'], autosave: 150,
}, async (page) => {
	await sleep(300);
	const game = async () => flat(blocks(await doc(page))[0]);
	const on = (title) => tool(page, title).evaluate((b) => b.classList.contains('is-active'));
	const icon = (title) => tool(page, title).locator('svg').getAttribute('data-icon');
	// locked: a letter does nothing, Enter unlocks (and the keyboard stays on the board)
	await page.locator('.kifu').first().evaluate((e) => e.focus());
	await page.keyboard.press('b');
	await page.keyboard.press('Shift+P');
	assert.deepEqual(await isEditing(page), [false]);
	await page.keyboard.press('Enter');
	await sleep(250);
	assert.deepEqual(await isEditing(page), [true]);
	assert.equal(await active(page), 'DIV.kifu');
	// a letter for each tool
	await page.keyboard.press('b');
	assert.equal(await on('Black stone'), true);
	await page.keyboard.press('w');
	assert.equal(await on('White stone'), true);
	assert.equal(await on('Black stone'), false);
	for (const [k, shape] of [['t', 'TR'], ['c', 'CR'], ['x', 'MA'], ['s', 'SQ']]) {
		await page.keyboard.press(k);
		assert.equal(await on('Triangle, square'), true, k);
		assert.equal(await icon('Triangle, square'), shape, k);
	}
	await page.keyboard.press('e');
	assert.equal(await on('Eraser'), true);
	await page.keyboard.press('r');
	assert.equal(await on('Choose the part'), true);
	// again, the next choice (with no palette coming up); a key held down, once
	await page.keyboard.press('l');
	assert.equal(await on('Line segment or arrow'), true);
	assert.equal(await icon('Line segment or arrow'), 'arrow');
	await page.keyboard.press('l');
	assert.equal(await icon('Line segment or arrow'), 'line');
	await page.keyboard.press('h');
	assert.equal(await icon('Highlight, dim'), 'highlight');
	await page.keyboard.down('h');
	await page.keyboard.down('h'); // (a repeat)
	await page.keyboard.up('h');
	assert.equal(await icon('Highlight, dim'), 'dim');
	assert.equal(await page.locator('.kifu-palette:visible').count(), 0);
	await page.keyboard.press('a');
	assert.equal(await on('Letter or number'), true);
	await page.keyboard.press('a'); // (a, A)
	await clickPoint(page, 0, 'cc');
	assert.equal(await labels(page), '1,A'); // (1: the number on the move played)
	// P: play, and again who plays next (White after Black's move; then Black); Shift+P passes
	await page.keyboard.press('p');
	assert.equal(await on('Play moves'), true);
	assert.equal(await icon('Play moves'), 'playW');
	await page.keyboard.press('p');
	assert.equal(await icon('Play moves'), 'playB');
	await page.keyboard.press('Shift+P');
	await sleep(600);
	assert.match(await game(), /;B\[ee\][^;]*PL\[B\][^;]*;B\[\]\)$/);
	// + and - mark the line through this move; # the numbered figure; F the start, each a switch
	await page.keyboard.press('+');
	assert.equal(await on('Mark this line as correct'), true);
	await page.keyboard.press('-');
	assert.equal(await on('Mark this line as incorrect'), true);
	assert.equal(await on('Mark this line as correct'), false);
	await page.keyboard.press('#');
	assert.equal(await on('When locked, show the moves'), true);
	await page.keyboard.press('#');
	assert.equal(await on('When locked, show the moves'), false);
	await page.keyboard.press('f');
	assert.equal(await on('Open the board at this position'), true);
	await sleep(600);
	assert.match(blocks(await doc(page))[0], /^move: /m);
	await page.keyboard.press('f');
	assert.equal(await on('Open the board at this position'), false);
	// other shifted letters are not the board's
	await page.keyboard.press('Shift+B');
	assert.equal(await on('Black stone'), false);
	// in the label box the letters are text
	await page.keyboard.press('a');
	await tool(page, 'Letter or number').hover();
	await page.locator('.kifu-palette .kifu-label').click();
	await page.keyboard.type('bw');
	assert.equal(await page.locator('.kifu-palette .kifu-label').inputValue(), 'bw');
	assert.equal(await on('Letter or number'), true);
	// Esc there puts the palette away; again, locks
	await page.keyboard.press('Escape');
	await page.keyboard.press('Escape');
	await sleep(250);
	assert.deepEqual(await isEditing(page), [false]);
	assert.deepEqual(await editorLog(page), []);
	assert.deepEqual(await notices(page), []);
});

/* Shift+A takes up the labels in capital letters (from the first not on the board). A label taken off
   again with the label tool, when it is the one put down last, is the next one again. */
await scenario('Shift+A: labels in capital letters; the label put down last, taken off, comes next again', {
	files: { 'K.md': '# K\n\n```kifu\n(;GM[1]SZ[9];B[ee])\n```\n\nafter\n' }, live: ['K.md'], autosave: 150,
}, async (page) => {
	await sleep(300);
	await toggleLock(page);
	await sleep(250);
	await page.keyboard.press('a');
	await clickPoint(page, 0, 'cc');
	await clickPoint(page, 0, 'dd');
	assert.equal(await labels(page), '1,a,b'); // (1: the number on the move played)
	// b taken off: b again
	await clickPoint(page, 0, 'dd');
	await clickPoint(page, 0, 'gc');
	assert.equal(await labels(page), '1,a,b');
	// a, from further back, taken off: c goes on
	await clickPoint(page, 0, 'cc');
	await clickPoint(page, 0, 'cg');
	assert.equal(await labels(page), '1,b,c');
	await page.keyboard.press('Shift+A');
	await clickPoint(page, 0, 'gg');
	assert.equal(await labels(page), '1,A,b,c');
	await page.keyboard.press('Shift+A'); // (again: the same)
	await clickPoint(page, 0, 'hh');
	assert.equal(await labels(page), '1,A,B,b,c');
	assert.equal(await tool(page, 'Letter or number').evaluate((b) => b.classList.contains('is-active')), true);
	await sleep(700);
	assert.match(blocks(await doc(page))[0], /LB\[/);
	assert.deepEqual(await editorLog(page), []);
	assert.deepEqual(await notices(page), []);
});

/* With the keyboard on the move tree (after a click there), the keys of the tools and of the board's
   buttons are the board's, as on the board itself; Enter unlocks a locked board. Locking from the panel
   (Esc there, or its lock) puts the sidebar the board opened away again; Obsidian then gives the
   keyboard to the note's text, and Enter would go into the note: the keyboard goes back to the board. */
await scenario('the keys of the tools on the move tree; locking from the panel leaves the keyboard with the board, not the note', {
	files: { 'K.md': '# K\n\n```kifu\n(;GM[1]SZ[9];B[ee])\n```\n\nafter\n' }, live: ['K.md'], autosave: 150,
}, async (page) => {
	await sleep(300);
	const on = (title) => tool(page, title).evaluate((b) => b.classList.contains('is-active'));
	// a click on the tree's first move: the board goes there, the keyboard is the panel's
	const clickTree = async () => {
		const box = await page.locator('.kifu-t').boundingBox();
		await page.mouse.click(box.x + 6 + 13, box.y + 6 + 13);
		assert.equal(await active(page), 'DIV.kifu-p-main');
	};
	const panelLock = (label) => page.locator(`.kifu-p-nav .kifu-btn[aria-label="${label}"]`);
	const sidebar = () => page.evaluate(() => window.harness.app.workspace.rightSplit.collapsed ? 'closed' : 'open');
	assert.equal(await sidebar(), 'closed');
	await toggleLock(page);
	await sleep(250);
	assert.equal(await sidebar(), 'open');
	await clickTree();
	await page.keyboard.press('w');
	assert.equal(await on('White stone'), true);
	await page.keyboard.press('t');
	assert.equal(await on('Triangle, square'), true);
	await page.keyboard.press('Shift+A');
	assert.equal(await on('Letter or number'), true);
	await clickPoint(page, 0, 'dd');
	assert.equal(await labels(page), 'A');
	await sleep(700);
	const text = await doc(page);
	// Esc on the panel: locked, the sidebar closed again, the keyboard on the board; Enter unlocks
	await clickTree();
	await page.keyboard.press('Escape');
	await sleep(300);
	assert.deepEqual(await isEditing(page), [false]);
	assert.equal(await sidebar(), 'closed');
	assert.equal(await active(page), 'DIV.kifu');
	await page.keyboard.press('Enter');
	await sleep(300);
	assert.deepEqual(await isEditing(page), [true]);
	assert.equal(await doc(page), text);
	// the panel's lock pressed while the board has the keyboard: it keeps it
	assert.equal(await active(page), 'DIV.kifu');
	await panelLock('Lock (stop editing)').click();
	await sleep(300);
	assert.deepEqual(await isEditing(page), [false]);
	assert.equal(await sidebar(), 'closed');
	assert.equal(await active(page), 'DIV.kifu');
	await page.keyboard.press('Enter');
	await sleep(300);
	assert.deepEqual(await isEditing(page), [true]);
	// the panel's lock pressed while the panel has the keyboard: the board has it after
	await clickTree();
	await panelLock('Lock (stop editing)').click();
	await sleep(300);
	assert.deepEqual(await isEditing(page), [false]);
	assert.equal(await active(page), 'DIV.kifu');
	// with the sidebar open before, it stays open, and the keyboard in the panel: Enter there unlocks
	await page.evaluate(() => window.harness.app.workspace.rightSplit.expand());
	await clickTree();
	await page.keyboard.press('Enter');
	await sleep(300);
	assert.deepEqual(await isEditing(page), [true]);
	await page.keyboard.press('Escape');
	await sleep(300);
	assert.deepEqual(await isEditing(page), [false]);
	assert.equal(await sidebar(), 'open');
	assert.equal(await active(page), 'DIV.kifu-p-main');
	await page.keyboard.press('Enter');
	await sleep(300);
	assert.deepEqual(await isEditing(page), [true]);
	// the keyboard on the tree, and the board's own lock, twice: the board's keys still work
	await clickTree();
	await toggleLock(page);
	await sleep(300);
	await toggleLock(page);
	await sleep(300);
	await page.keyboard.press('b');
	assert.equal(await on('Black stone'), true);
	assert.equal(await doc(page), text);
	assert.deepEqual(await editorLog(page), []);
	assert.deepEqual(await notices(page), []);
});

/* The move tree brought forward over another tab of an open sidebar: locking from the panel shows that
   tab again, which hides the panel with the keyboard in it (Obsidian leaves the keyboard where it is,
   and a hidden element loses it to nothing); the board has it instead. */
await scenario('locking from the move tree brought forward over another tab: the tab comes back, the keyboard goes to the board', {
	files: { 'K.md': '# K\n\n```kifu\n(;GM[1]SZ[9];B[ee])\n```\n\nafter\n' }, live: ['K.md'], autosave: 150,
}, async (page) => {
	await sleep(300);
	await page.evaluate(async () => {
		const { O, app } = window.harness;
		class Outline extends O.ItemView { getViewType() { return 'outline'; } getDisplayText() { return 'Outline'; } }
		app._views.set('outline', (leaf) => new Outline(leaf));
		const leaf = app.workspace.getRightLeaf();
		await leaf.setViewState({ type: 'outline' });
		app.workspace.rightSplit.children[0].selectTab(leaf);
		app.workspace.rightSplit.expand();
	});
	const shown = () => page.evaluate(() => {
		const t = window.harness.app.workspace.rightSplit.children[0];
		return t.children[t.currentTab]?.view?.getViewType();
	});
	assert.equal(await shown(), 'outline');
	await toggleLock(page);
	await sleep(250);
	assert.equal(await shown(), 'kifu-tree');
	const box = await page.locator('.kifu-t').boundingBox();
	await page.mouse.click(box.x + 6 + 13, box.y + 6 + 13);
	assert.equal(await active(page), 'DIV.kifu-p-main');
	await page.keyboard.press('Escape');
	await sleep(300);
	assert.deepEqual(await isEditing(page), [false]);
	assert.equal(await shown(), 'outline');
	assert.equal(await active(page), 'DIV.kifu');
	await page.keyboard.press('Enter');
	await sleep(300);
	assert.deepEqual(await isEditing(page), [true]);
	assert.deepEqual(await editorLog(page), []);
	assert.deepEqual(await notices(page), []);
});

/* New to Kifu (a fresh install, no settings file yet): a click on a locked board, before any lock has
   been used, says what the lock is for instead of playing; once. Not after an update, nor once a lock
   has been used. */
{
	const hint = (page) => page.evaluate(() => {
		const m = window.__obsidian.Modal.last;
		return m?.isOpen ? m.title : null;
	});
	const saved = (page) => page.evaluate(() => JSON.parse(window.harness.plugin._data ?? '{}'));
	const NOTE = { 'K.md': '# K\n\n```kifu\n(;GM[1]SZ[9];B[ee])\n```\n\nafter\n' };
	await scenario('new to Kifu: the first click on a locked board says what the lock is for, once; "Unlock it" unlocks', {
		files: NOTE, live: ['K.md'], autosave: 150, data: 'none', version: '1.9.0', newsDelay: 10,
	}, async (page) => {
		await sleep(300);
		assert.equal((await saved(page)).unlockHint, true);
		await hover(page);
		await clickPoint(page, 0, 'cc');
		assert.equal(await hint(page), 'This board is locked');
		// (each line beside an icon, a "!" and the lock, so that their words line up)
		const lines = await page.locator('.modal-content .kifu-hint-line').evaluateAll((ps) =>
			ps.map((p) => [p.querySelector('.kifu-ic')?.dataset.icon, Math.round(p.querySelector('span').getBoundingClientRect().left)]));
		assert.deepEqual(lines.map(([icon]) => icon), ['alert', 'lock']);
		assert.equal(lines[0][1], lines[1][1]);
		assert.deepEqual(await stones(page), { black: 1, white: 0 }); // (nothing played)
		assert.equal((await saved(page)).unlockHint ?? false, false); // (a default is not written)
		await page.locator('.modal-content button', { hasText: 'Unlock it' }).click();
		await sleep(250);
		assert.equal(await hint(page), null);
		assert.deepEqual(await isEditing(page), [true]);
		// the keyboard back on the board: its keys work
		assert.equal(await active(page), 'DIV.kifu');
		await page.keyboard.press('w');
		assert.equal(await tool(page, 'White stone').evaluate((b) => b.classList.contains('is-active')), true);
		// locked again, a click plays, with no word about the lock
		await toggleLock(page);
		await sleep(250);
		await clickPoint(page, 0, 'cc');
		assert.equal(await hint(page), null);
		assert.deepEqual(await stones(page), { black: 1, white: 1 });
		assert.deepEqual(await editorLog(page), []);
		assert.deepEqual(await notices(page), []);
	});
	await scenario('new to Kifu, the hint about the lock: a board unlocked another way meanwhile stays unlocked with "Unlock it"', {
		files: NOTE, live: ['K.md'], autosave: 150, data: 'none', version: '1.9.0', newsDelay: 10,
	}, async (page) => {
		await sleep(300);
		await hover(page);
		await clickPoint(page, 0, 'cc');
		assert.equal(await hint(page), 'This board is locked');
		await page.evaluate(() => { const p = window.harness.plugin; p.toggleLock(p.activeSession); });
		await sleep(250);
		assert.deepEqual(await isEditing(page), [true]);
		await page.locator('.modal-content button', { hasText: 'Unlock it' }).click();
		await sleep(250);
		assert.equal(await hint(page), null);
		assert.deepEqual(await isEditing(page), [true]);
		assert.deepEqual(await notices(page), []);
	});
	// (the picture of where the lock is: src/ui/lockshot.ts, made by lockshot.mjs; its corner is the
	// note's background in that theme, white or Obsidian's dark grey)
	for (const dark of [false, true]) {
		await scenario(`new to Kifu, the hint about the lock: its picture shows where the lock is, in the ${dark ? 'dark' : 'light'} theme's colors`, {
			files: NOTE, live: ['K.md'], data: 'none', version: '1.9.0', newsDelay: 10, dark,
		}, async (page) => {
			await sleep(300);
			await hover(page);
			await clickPoint(page, 0, 'cc');
			assert.equal(await hint(page), 'This board is locked');
			const pic = await page.evaluate(async () => {
				const img = window.__obsidian.Modal.last.contentEl.querySelector('.kifu-hint-shot img');
				await img.decode();
				const c = document.createElement('canvas');
				c.width = img.naturalWidth;
				c.height = img.naturalHeight;
				const g = c.getContext('2d');
				g.drawImage(img, 0, 0);
				return { shown: [img.getAttribute('width'), img.getAttribute('height')].map(Number), taken: [img.naturalWidth, img.naturalHeight], corner: [...g.getImageData(2, 2, 1, 1).data] };
			});
			assert.deepEqual(pic.taken, pic.shown.map((n) => n * 2)); // (taken at twice its size, for sharp screens)
			assert.deepEqual(pic.corner, dark ? [30, 30, 30, 255] : [255, 255, 255, 255]);
		});
	}
	for (const [label, data, first] of [
		['"Keep it locked": the board stays locked, and the next click plays', 'none', 'keep'],
		['a lock used first: no word about it', 'none', 'lock'],
		['an update: no word about the lock', { whatsNew: false }, null],
	]) {
		await scenario(`new to Kifu, the hint about the lock: ${label}`, {
			files: NOTE, live: ['K.md'], autosave: 150, data, version: '1.9.0', newsDelay: 10,
		}, async (page) => {
			await sleep(300);
			if (first === 'lock') {
				await toggleLock(page);
				await sleep(250);
				await toggleLock(page);
				await sleep(250);
			}
			await hover(page);
			await clickPoint(page, 0, 'cc');
			if (first === 'keep') {
				assert.equal(await hint(page), 'This board is locked');
				await page.locator('.modal-content button', { hasText: 'Keep it locked' }).click();
				assert.equal(await hint(page), null);
				assert.deepEqual(await isEditing(page), [false]);
				await clickPoint(page, 0, 'cc');
			}
			assert.equal(await hint(page), null);
			assert.deepEqual(await isEditing(page), [false]);
			assert.deepEqual(await stones(page), { black: 1, white: 1 });
			assert.equal((await saved(page)).unlockHint ?? false, false);
			assert.deepEqual(await notices(page), []);
		});
	}
}

/* The keys of the tools, changed on the settings page (Editing, then Keys): each action's button shows
   its key, and once clicked waits for the next key, which nothing else hears (Esc leaves the key as it
   was; one with Ctrl is no key for a tool). A key another action had goes to that action in exchange.
   The board takes the new keys at once, and its tooltips name them; a button puts the usual ones back. */
await scenario('keys changed on the settings page: the board follows, a key taken is swapped, the usual ones come back', {
	files: { 'K.md': '# K\n\n```kifu\n(;GM[1]SZ[9];B[ee])\n```\n\nafter\n' }, live: ['K.md'], autosave: 150,
}, async (page) => {
	await sleep(300);
	const on = (title) => tool(page, title).evaluate((b) => b.classList.contains('is-active'));
	const saved = () => page.evaluate(() => JSON.parse(window.harness.plugin._data ?? '{}').keys);
	const board = page.locator('.cm-content .kifu').first();
	await page.evaluate(() => {
		const t = window.harness.app._settingTabs[0];
		document.getElementById('main').appendChild(t.containerEl);
		t.display();
	});
	// an entry under Editing, opening a page of its own
	const entry = page.locator('.setting-item.mod-navigable', { hasText: 'Keys' });
	assert.equal(await entry.locator('.setting-item-display-value').count(), 0);
	await entry.click();
	const rows = page.locator('.setting-item:not(.setting-item-heading)');
	const keys = () => rows.locator('button').allTextContents();
	const usual = ['P', 'Shift+P', 'B', 'W', 'T', 'S', 'C', 'X', 'A', 'Shift+A', 'L', 'H', 'E', 'R', '+', '-', '#', 'F'];
	assert.deepEqual(await keys(), usual);
	const button = (name) => rows.filter({ hasText: name }).locator('button');
	const label = button('Letters and numbers');
	// Esc: the key stays, and nothing else heard it (the settings would have closed)
	await page.evaluate(() => {
		window.__heard = [];
		document.addEventListener('keydown', (e) => { if (!['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) window.__heard.push(e.key); });
	});
	await label.click();
	assert.equal(await label.textContent(), 'Press a key…');
	await page.keyboard.press('Escape');
	assert.equal(await label.textContent(), 'A');
	// with Ctrl: still waiting; then Q, for the eraser
	const eraser = button('Eraser');
	await eraser.click();
	await page.keyboard.press('Control+k');
	assert.equal(await eraser.textContent(), 'Press a key…');
	await page.keyboard.press('q');
	assert.equal(await eraser.textContent(), 'Q');
	assert.deepEqual(await page.evaluate(() => window.__heard), []);
	// L, the line tool's: the two change places (the keys as they used to be)
	await label.click();
	await page.keyboard.press('l');
	assert.equal(await label.textContent(), 'L');
	assert.equal(await button('Line segments and arrows').textContent(), 'A');
	await sleep(700);
	assert.deepEqual(await saved(), { label: 'l', line: 'a', erase: 'q' });
	// back on the settings tab, the entry says the keys are not the usual ones
	await page.locator('.setting-page-back').click();
	assert.equal(await entry.locator('.setting-item-display-value').textContent(), 'Changed');
	// the board: L takes up the labels, A the lines, and the tooltips say so
	await board.evaluate((e) => e.focus());
	await page.keyboard.press('Enter');
	await sleep(250);
	assert.equal(await board.evaluate((e) => e.classList.contains('is-editing')), true);
	await page.keyboard.press('l');
	assert.equal(await on('Letter or number'), true);
	await page.keyboard.press('a');
	assert.equal(await on('Line segment or arrow'), true);
	await page.keyboard.press('q');
	assert.equal(await on('Eraser'), true);
	assert.equal(await tool(page, 'Letter or number').getAttribute('aria-label'), 'Letter or number: a, A or 1 (L, Shift+A)');
	assert.equal(await tool(page, 'Line segment or arrow').getAttribute('aria-label'), 'Line segment or arrow: drag from one point to another (A)');
	// the usual keys back
	await entry.click();
	await page.locator('.setting-item-heading button[aria-label="Restore the usual keys"]').click();
	assert.deepEqual(await keys(), usual);
	await sleep(700);
	assert.deepEqual(await saved(), {});
	await board.evaluate((e) => e.focus());
	await page.keyboard.press('a');
	assert.equal(await on('Letter or number'), true);
	assert.equal(await tool(page, 'Letter or number').getAttribute('aria-label'), 'Letter or number: a, A or 1 (A, Shift+A)');
	assert.deepEqual(await notices(page), []);
});

/* Shift+A given to the lines in 1.9.0, before capital letters came with it as their usual key: the lines
   keep it. Capital letters have no key (a dash on the Keys page, none in the tooltip) until given one. */
await scenario('a key chosen before an update brought an action with it as its usual key stays with the action it was given to', {
	files: { 'K.md': '# K\n\n```kifu\n(;GM[1]SZ[9];B[ee])\n```\n\nafter\n' }, live: ['K.md'], autosave: 150, data: { keys: { line: 'shift+a' } },
}, async (page) => {
	await sleep(300);
	const on = (title) => tool(page, title).evaluate((b) => b.classList.contains('is-active'));
	const board = page.locator('.cm-content .kifu').first();
	await board.evaluate((e) => e.focus());
	await page.keyboard.press('Enter');
	await sleep(250);
	await page.keyboard.press('Shift+A');
	assert.equal(await on('Line segment or arrow'), true);
	assert.equal(await on('Letter or number'), false);
	assert.equal(await tool(page, 'Letter or number').getAttribute('aria-label'), 'Letter or number: a, A or 1 (A)');
	assert.equal(await tool(page, 'Line segment or arrow').getAttribute('aria-label'), 'Line segment or arrow: drag from one point to another (Shift+A)');
	// the Keys page: a dash for capital letters; given K, they have it, and the lines keep Shift+A
	await page.evaluate(() => {
		const t = window.harness.app._settingTabs[0];
		document.getElementById('main').appendChild(t.containerEl);
		t.display();
	});
	await page.locator('.setting-item.mod-navigable', { hasText: 'Keys' }).click();
	const rows = page.locator('.setting-item:not(.setting-item-heading)');
	const capitals = rows.filter({ hasText: 'Capital letters' }).locator('button');
	assert.equal(await capitals.textContent(), '—');
	await capitals.click();
	await page.keyboard.press('k');
	assert.equal(await capitals.textContent(), 'K');
	assert.equal(await rows.filter({ hasText: 'Line segments and arrows' }).locator('button').textContent(), 'Shift+A');
	await sleep(700);
	assert.deepEqual(await page.evaluate(() => JSON.parse(window.harness.plugin._data).keys), { capitals: 'k', line: 'shift+a' });
	assert.deepEqual(await notices(page), []);
});

/* A write redraws the board under the keyboard. The new board takes the keyboard in the same moment
   as the old one leaves the page, not a frame later: a key pressed then is the board's, not lost on
   the body. (Here the frames come half a second late, as they may when the computer is busy.) */
for (const syncRender of [true, false]) {
	await scenario(`a key pressed the moment a write redraws the board is not lost [processor run ${syncRender ? 'in toDOM' : 'a microtask later'}]`, {
		files: { 'K.md': '# K\n\n```kifu\n(;GM[1]SZ[9];B[ee])\n```\n\nafter\n' }, live: ['K.md'], autosave: 150, lp: { syncRender },
	}, async (page) => {
		await sleep(300);
		const on = (title) => tool(page, title).evaluate((b) => b.classList.contains('is-active'));
		await page.locator('.kifu').first().evaluate((e) => e.focus());
		await page.keyboard.press('Enter');
		await sleep(250);
		await page.keyboard.press('w');
		assert.equal(await on('White stone'), true);
		await page.evaluate(() => {
			window.__old = document.querySelector('.kifu');
			const raf = (window.__raf = window.requestAnimationFrame.bind(window));
			window.requestAnimationFrame = (cb) => setTimeout(() => raf(cb), 500);
		});
		await clickPoint(page, 0, 'cc');
		// (written 400 ms after the click: the key goes in as soon as the board has been drawn again)
		await page.waitForFunction(() => !window.__old.isConnected && document.querySelector('.kifu'), null, { polling: 5 });
		await page.keyboard.press('t');
		assert.equal(await on('Triangle, square'), true, 'the key did not reach the board');
		assert.equal(await active(page), 'DIV.kifu');
		await page.evaluate(() => { window.requestAnimationFrame = window.__raf; });
		await clickPoint(page, 0, 'gg');
		await sleep(900);
		assert.match(flat(blocks(await doc(page))[0]), /;B\[ee\]AW\[cc\]TR\[gg\]\)$/);
		assert.equal(await active(page), 'DIV.kifu');
		assert.deepEqual(await editorLog(page), []);
		assert.deepEqual(await notices(page), []);
	});
}

/* Arrows and lines are dragged from one point to another; highlighting and dimming take a click
   on a point or a dragged rectangle. A second click on either button switches between its two. */
await scenario('arrows and lines by a drag; highlighting and dimming by a click or a dragged rectangle', {
	files: { 'D.md': '# D\n\n```kifu\n(;GM[1]SZ[9];B[ee])\n```\n\nafter\n' }, live: ['D.md'], autosave: 150,
}, async (page) => {
	await sleep(300);
	await toggleLock(page); await sleep(250);
	const game = async () => flat(blocks(await doc(page))[0]);
	const line = tool(page, 'Line segment or arrow');
	const area = tool(page, 'Highlight, dim');
	const icon = (b) => b.locator('svg').getAttribute('data-icon');
	// an arrow (the first time): dragged from one point to another, here onto the last move
	await line.click();
	assert.equal(await icon(line), 'arrow');
	await dragPoints(page, 0, ['cc', 'dd', 'ee']);
	await sleep(600);
	assert.equal(await game(), '(;GM[1]SZ[9];B[ee]AR[cc:ee])');
	assert.notEqual(await page.locator('.kifu-line-head').getAttribute('d'), '');
	// from the last move: an arrow too (the stone is not dragged away)
	await dragPoints(page, 0, ['ee', 'fe', 'ge']);
	await sleep(600);
	assert.equal(await game(), '(;GM[1]SZ[9];B[ee]AR[cc:ee][ee:ge])');
	// lines, chosen in the button's palette
	await line.click();
	await page.locator('.kifu-palette .kifu-btn[aria-label="Line segment"]').click();
	assert.equal(await icon(line), 'line');
	await dragPoints(page, 0, ['aa', 'ba', 'ca']);
	await sleep(600);
	assert.match(await game(), /LN\[aa:ca\]/);
	// highlighting: a click for a point, a drag for a rectangle (written as one)
	await area.click();
	assert.equal(await icon(area), 'highlight');
	await clickPoint(page, 0, 'gg');
	await dragPoints(page, 0, ['ag', 'bh', 'bi']);
	await sleep(600);
	assert.match(await game(), /SL\[ag:bi\]\[gg\]/);
	assert.notEqual(await page.locator('.kifu-hl').getAttribute('d'), '');
	// dimming: with highlighting in hand, the mouse over the button shows the palette, and a click goes on to dim
	await area.click();
	assert.equal(await icon(area), 'dim');
	await dragPoints(page, 0, ['hh', 'ii']);
	await sleep(600);
	assert.match(await game(), /DD\[hh:ii\]/);
	assert.notEqual(await page.locator('.kifu-faded').getAttribute('d'), '');
	// the eraser takes an arrow away by either end
	await tool(page, 'Eraser').click();
	await clickPoint(page, 0, 'cc');
	await sleep(600);
	assert.doesNotMatch(await game(), /cc:ee/);
	assert.match(await game(), /AR\[ee:ge\]/);
	assert.deepEqual(await editorLog(page), []);
	assert.deepEqual(await notices(page), []);
});

/* Territory, in the highlight button's palette: black's or white's marked by hand (a click, or a
   dragged rectangle), or worked out by a click: the dead stones guessed the first time, then a
   click on stones makes them dead or alive (with Shift, one chain). A small square on each point;
   dead stones veiled, their square over them. */
await scenario('territory: marked by hand, or worked out by a click that a click on stones corrects', {
	files: { 'T.md': '# T\n\n```kifu\nview: full\n(;GM[1]SZ[9]AB[da:di][hg]AW[fa:fi][bb][bd])\n```\n\nafter\n' }, live: ['T.md'], autosave: 150,
}, async (page) => {
	await sleep(300);
	await toggleLock(page); await sleep(250);
	const game = async () => flat(blocks(await doc(page))[0]);
	const area = tool(page, 'Highlight, dim');
	const pal = page.locator('.kifu-palette');
	const icon = () => area.locator('svg').getAttribute('data-icon');
	const squares = (side) => page.locator(`.kifu-svg .kifu-terr.is-${side}`).count();
	// five choices now, in the order a click on the button goes through them
	await area.click();
	assert.deepEqual(await pal.locator('.kifu-btn').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label').split(':')[0])), ['Highlight', 'Dim', "Black's territory", "White's territory", 'Territory, worked out']);
	// black's territory by hand: a click, a rectangle
	await pal.locator('.kifu-btn[aria-label="Black\'s territory"]').click();
	assert.equal(await icon(), 'territoryB');
	await clickPoint(page, 0, 'aa');
	await dragPoints(page, 0, ['ac', 'bd', 'ce']);
	await sleep(600);
	assert.match(await game(), /TB\[aa\]\[ac:ce\]/);
	assert.equal(await squares('b'), 10);
	// white's over a black one: the point is white's now
	await area.click();
	assert.equal(await icon(), 'territoryW');
	await clickPoint(page, 0, 'aa');
	await sleep(600);
	assert.match(await game(), /TW\[aa\]/);
	assert.doesNotMatch(await game(), /TB\[aa\]/);
	assert.equal(await squares('w'), 1);
	// (each an undo step: back to no territory at all)
	for (let k = 0; k < 3; k++) await page.keyboard.press('Control+z');
	await sleep(600);
	assert.doesNotMatch(await game(), /T[BW]\[/);
	assert.equal(await squares('b') + await squares('w'), 0);
	// worked out: the moment it is taken up (here going round the palette), with none there yet, the
	// dead stones guessed and the territory counted
	const veiled = async () => ((await page.locator('.kifu-faded').getAttribute('d')) ?? '').split('M').length - 1;
	await area.click();
	assert.equal(await icon(), 'territory');
	await sleep(600);
	assert.match(await game(), /TB\[aa:ci\]TW\[ga:ii\]/);
	assert.equal(await squares('b'), 27);
	assert.equal(await squares('w'), 27);
	// the dead stones (bb and bd, white; hg, black) are veiled: three circles in the veil
	assert.equal(await veiled(), 3);
	// going on round the palette before anything is done only looked: the count is taken back
	await area.click();
	await sleep(600);
	assert.equal(await icon(), 'highlight');
	assert.doesNotMatch(await game(), /T[BW]\[/);
	// chosen in the palette: counted again; a click on an empty point counts the same
	await pal.locator('.kifu-btn[aria-label^="Territory"]').click();
	await sleep(600);
	assert.match(await game(), /TB\[aa:ci\]TW\[ga:ii\]/);
	await clickPoint(page, 0, 'ee');
	await sleep(600);
	assert.match(await game(), /TB\[aa:ci\]TW\[ga:ii\]/);
	// a click on a dead stone: it and the white stones it reaches through empty points live again
	// (and the left is black's no longer, but by the estimate, near the wall)
	await clickPoint(page, 0, 'bb');
	await sleep(600);
	assert.doesNotMatch(await game(), /TB\[aa:ci\]/);
	assert.equal(await veiled(), 1);
	// with Shift, a chain alone: bb dead again, and bd with it only by another click
	await page.keyboard.down('Shift');
	await clickPoint(page, 0, 'bb');
	await page.keyboard.up('Shift');
	await sleep(600);
	assert.equal(await veiled(), 2);
	// one undo step a click
	await page.keyboard.press('Control+z');
	await sleep(600);
	assert.equal(await veiled(), 1);
	// H goes round all five
	await page.keyboard.press('h');
	assert.equal(await icon(), 'highlight');
	for (const want of ['dim', 'territoryB', 'territoryW', 'territory']) {
		await page.keyboard.press('h');
		assert.equal(await icon(), want);
	}
	// the eraser takes a point's territory off
	const whites = await squares('w');
	await tool(page, 'Eraser').click();
	await clickPoint(page, 0, 'ia');
	await sleep(600);
	assert.doesNotMatch(await game(), /TW\[ga:ii\]/);
	assert.equal(await squares('w'), whites - 1);
	assert.deepEqual(await editorLog(page), []);
	assert.deepEqual(await notices(page), []);
});

/* While territory is shown, the board is a count, as Go programs show one: no move numbers on
   the stones (a label written in the record stays), and a numbered figure gives way to the
   position as it stands, its captured stones gone. The count taken back, the numbers are back. */
{
	// a game to count (the territory GIF's position, played as moves: 7 and 30 die), a label on 21
	const B = 'ca bb cb gb bc ad bd cd ce de ee fe ff gf cg fg eh gh fi gi'.split(' ');
	const W = 'da db fb cc dc hc dd ed fd gd ge he ie hf bg gg hg hh hi'.split(' ');
	const game = `(;GM[1]FF[4]SZ[9]${B.map((b, i) => `;B[${b}]` + (W[i] ? `;W[${W[i]}]` : '')).join('')}LB[ee:A])`;
	// a figure whose white 2 is taken by 3, as it is and counted
	const figure = '(;GM[1]SZ[9];B[ab];W[aa];B[ba];W[ee])';
	const block = (body) => '```kifu\n' + body + '\n```\n';
	await scenario('territory shown: no move numbers on the stones, and no numbered figure', {
		files: { 'N.md': `# N\n\n${block('view: full\n' + game)}\n${block('numbers: on\n' + figure)}\n${block('numbers: on\n' + figure.replace(')', 'TB[aa][bb])'))}` },
		live: ['N.md'], autosave: 150,
	}, async (page) => {
		await sleep(300);
		const numbers = async (i) => (await labels(page, i)).split(',').filter((s) => /^\d+$/.test(s)).length;
		// the figure keeps its captured stone in place; counted, the stone is gone and so are the numbers
		assert.equal(await labels(page, 1), '1,2,3,4');
		assert.deepEqual(await stones(page, 1), { black: 2, white: 2 });
		assert.equal(await labels(page, 2), '');
		assert.deepEqual(await stones(page, 2), { black: 2, white: 1 });
		// while editing, every move shows its number (the label in place of 21)
		await toggleLock(page); await sleep(250);
		assert.equal(await numbers(0), 38);
		assert.ok((await labels(page, 0)).split(',').includes('A'));
		// the count worked out: squares, dead stones veiled, and of what is written only the label
		const area = tool(page, 'Highlight, dim');
		await area.click();
		await page.locator('.kifu-palette .kifu-btn[aria-label^="Territory"]').click();
		await sleep(600);
		assert.ok((await page.locator('.kifu-svg').first().locator('.kifu-terr').count()) > 20);
		assert.equal(await labels(page, 0), 'A');
		// on round the palette with nothing done, the count is taken back: the numbers again
		await area.click();
		await sleep(600);
		assert.equal(await page.locator('.kifu-svg').first().locator('.kifu-terr').count(), 0);
		assert.equal(await numbers(0), 38);
		assert.deepEqual(await editorLog(page), []);
		assert.deepEqual(await notices(page), []);
	});
}

/* ------------------------------------------------------------------------- */
/* Boards side by side: a block that holds several boards, each after a line of ---. */

/** Run one of the plugin's commands, the nth board in focus first (null: none). */
const command = (page, id, i = 0) =>
	page.evaluate(([id, i]) => {
		if (i !== null) document.querySelectorAll('.kifu')[i].dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
		window.harness.app._commands.find((c) => c.id === id).callback();
	}, [id, i]);
/** Give the nth board (locked) the keyboard and step it back `n` moves. */
const stepBack = async (page, i, n = 1) => {
	await page.evaluate((i) => document.querySelectorAll('.kifu')[i].focus(), i);
	for (let k = 0; k < n; k++) await page.keyboard.press('ArrowLeft');
	await sleep(100);
};
/** Each board on the page: its top, its left and right sides, and how far apart its lines are drawn. */
const layout = (page) =>
	page.evaluate(() =>
		[...document.querySelectorAll('.kifu-svg')].map((s) => {
			const r = s.getBoundingClientRect();
			const cols = Math.round(Number(s.getAttribute('viewBox').split(' ')[2]) / 100);
			return { top: Math.round(r.top), left: Math.round(r.left), right: Math.round(r.right), spacing: Math.round((r.width / cols) * 10) / 10 };
		}),
	);
/** Press beside the nth board (in its lock's room, under its buttons): it is the board in use, and nothing is put on it. */
const use = async (page, i) => {
	const f = await page.locator('.kifu').nth(i).locator('.kifu-frame').boundingBox();
	await page.mouse.click(f.x + f.width + 15, f.y + f.height - 6);
};
/** A button of the tools shown under a row (each unlocked board of it has its own; one board's are shown). */
const rowTool = (page, title) => page.locator(`.kifu-row-tools:not([hidden]) .kifu-tools .kifu-btn[aria-label^="${title}"]`);
/** Which board on the page has the keyboard (-1: none; the label box is not the board). */
const boardInFocus = (page) => page.evaluate(() => [...document.querySelectorAll('.kifu')].indexOf(document.activeElement));
/** Boards on one line, in order, none over the next. */
const beside = (...bs) => bs.every((b, k) => b.top === bs[0].top && (k === 0 || bs[k - 1].right < b.left));

const ROWS =
	'# N\n\n```kifu\n(;SZ[9];B[cc];W[gg])\n---\n(;SZ[9];B[gc];W[cg])\n```\n\n' +
	'```kifu\n(;SZ[9];B[cc];W[gg])\n---\n(;SZ[9];B[ee];W[cg])\n---\n(;SZ[9];W[gc];B[gg])\n```\n\nafter\n';
for (const [width, name] of [[1280, 'a wide pane'], [500, 'a narrower one'], [330, 'a narrow one']]) {
	await scenario(`boards side by side: at their usual size where there is room, smaller alike where there is not, then on the next line [${name}]`, { files: { 'N.md': ROWS }, live: ['N.md'], width }, async (page) => {
		await sleep(300);
		const [a, b, c, d, e] = await layout(page);
		const note = JSON.stringify([a, b, c, d, e]);
		assert.ok(c.top > a.top, note);
		if (width === 1280) {
			// two boards at their usual size (lines 24 px apart), and three a little smaller, alike
			assert.ok(beside(a, b) && a.spacing === 24 && b.spacing === 24, note);
			// (next to each other: between them only the first one's lock and their sheets' margins, not the room the note has to spare)
			assert.ok(Math.abs(b.left - a.right - 42) <= 1, note);
			assert.ok(beside(c, d, e) && c.spacing < 24 && c.spacing === d.spacing && d.spacing === e.spacing, note);
			// the boards stand in the middle of the note, as a board alone does: the room the last one's lock has on its right is matched on the left
			const middle = await page.evaluate(() => {
				const r = document.querySelector('.kifu-row').getBoundingClientRect();
				return (r.left + r.right) / 2;
			});
			assert.ok(Math.abs((a.left + b.right) / 2 - middle) <= 1, `the boards' middle (${(a.left + b.right) / 2}) is the note's (${middle})`);
		} else if (width === 500) {
			assert.ok(beside(a, b) && a.spacing < 24 && a.spacing === b.spacing, note);
			// (no smaller than lines 14 px apart, where numbers can still be read)
			assert.ok(beside(c, d, e) && c.spacing >= 14 && c.spacing === d.spacing && d.spacing === e.spacing, note);
		} else {
			// too narrow for two at the least size: each on a line of its own, at its usual size
			assert.ok(a.top < b.top && a.spacing === 24 && b.spacing === 24, note);
			// the first of the three alone on its line; the two after it beside each other
			assert.ok(c.top < d.top && c.spacing === 24, note);
			assert.ok(beside(d, e) && d.spacing >= 14 && d.spacing < 24 && d.spacing === e.spacing, note);
		}
		// a board drawn smaller is drawn at that size, its lines a whole number of pixels apart: not a larger drawing scaled down by the page
		for (const x of [a, b, c, d, e]) assert.ok(Number.isInteger(x.spacing), note);
		// each board's lock stands on its right, clear of the board after it, and in the row
		if (beside(a, b)) {
			await hover(page, 0);
			const lock = await lockBtn(page, 0).boundingBox();
			assert.ok(lock.x >= a.right && lock.x + lock.width <= b.left, `the lock (${lock.x}–${lock.x + lock.width}) is between the boards (${a.right}, ${b.left})`);
		}
		await page.locator('.kifu-svg').nth(4).scrollIntoViewIfNeeded();
		await hover(page, 4);
		const last = await lockBtn(page, 4).boundingBox();
		const row = await page.evaluate(() => document.querySelectorAll('.kifu-row')[1].getBoundingClientRect().right);
		assert.ok(last.x >= e.right && last.x + last.width <= row, `the last lock (${last.x}–${last.x + last.width}) is right of its board (${e.right}) and in the row (${row})`);
		assert.deepEqual(await notices(page), []);
	});
}

await scenario('boards side by side stand where the first of them says (align)', {
	files: { 'N.md': '# N\n\n' + ['align: left\n', '', 'align: right\n'].map((a) => '```kifu\n' + a + '(;SZ[9];B[cc];W[gg])\n---\n(;SZ[9];B[ee];W[cg])\n```\n').join('\n') + '\nafter\n' },
	live: ['N.md'],
}, async (page) => {
	await sleep(300);
	const rows = await page.evaluate(() => [...document.querySelectorAll('.kifu-row')].map((r) => r.className));
	assert.deepEqual(rows, ['kifu-row kifu-row-left', 'kifu-row', 'kifu-row kifu-row-right']);
	const [l, , c, , r] = await layout(page);
	assert.ok(l.left < c.left && c.left < r.left, JSON.stringify([l, c, r]));
});

await scenario("Obsidian's edit button stays clear of the last board's lock in a row as wide as the note", {
	files: { 'W.md': 'top\n\n```kifu\nview: full\n(;SZ[19]AB[pd])\n---\nview: full\n(;SZ[19]AW[dp])\n```\n\nend' }, live: ['W.md'],
}, async (page) => {
	await sleep(300);
	await hover(page, 1);
	await sleep(200);
	const [a, b] = await layout(page);
	assert.ok(beside(a, b), JSON.stringify([a, b]));
	const edit = await page.locator('.edit-block-button').boundingBox();
	const lock = await lockBtn(page, 1).boundingBox();
	assert.ok(edit && lock);
	const apart = edit.x >= lock.x + lock.width || edit.x + edit.width <= lock.x || edit.y >= lock.y + lock.height || edit.y + edit.height <= lock.y;
	assert.ok(apart, `edit button ${JSON.stringify(edit)} covers the lock ${JSON.stringify(lock)}`);
});

for (const [name, lp] of each([{}, { syncRender: false }, { syncUnload: false }])) {
	await scenario(`a board of a row edited: written into its own lines, and the boards beside it go on as they were [${name}]`, {
		files: { 'R.md': '# R\n\n```kifu\n(;SZ[9];B[cc];W[gg];B[cg])\n---\n(;SZ[9];B[ee])\n---\n(;SZ[9];W[dd])\n```\n\nafter\n' }, live: ['R.md'], autosave: 150, lp,
	}, async (page) => {
		await sleep(200);
		// the first stepped back a move, the third unlocked
		await stepBack(page, 0);
		assert.deepEqual(await stones(page, 0), { black: 1, white: 1 });
		await toggleLock(page, 2);
		// a move on the second, written a moment later: the whole row is drawn again
		await toggleLock(page, 1);
		// (points next to the stones: a board of a few stones is drawn cropped to them)
		await clickPoint(page, 1, 'ed');
		await sleep(700);
		const one = '# R\n\n```kifu\n(;SZ[9];B[cc];W[gg];B[cg])\n---\n(;SZ[9];B[ee];W[ed])\n---\n(;SZ[9];W[dd])\n```\n\nafter\n';
		assert.equal(await doc(page), one);
		assert.equal(await boardCount(page), 3);
		assert.deepEqual(await stones(page, 0), { black: 1, white: 1 });
		assert.deepEqual(await isEditing(page), [false, true, true]);
		assert.equal(await page.evaluate(() => [...document.querySelectorAll('.kifu')].indexOf(document.activeElement)), 1);
		// the third, unlocked all along, is written into its own lines too
		await clickPoint(page, 2, 'de');
		await sleep(700);
		const two = one.replace('W[dd])', 'W[dd];B[de])');
		assert.equal(await doc(page), two);
		assert.deepEqual(await stones(page, 0), { black: 1, white: 1 });
		assert.deepEqual(await stones(page, 1), { black: 1, white: 1 });
		assert.deepEqual(await isEditing(page), [false, true, true]);
		// and the second goes on where it was
		await clickPoint(page, 1, 'fe');
		await sleep(700);
		assert.equal(await doc(page), two.replace('W[ed])', 'W[ed];B[fe])'));
		await toggleLock(page, 1);
		await toggleLock(page, 2);
		await sleep(300);
		assert.deepEqual(await isEditing(page), [false, false, false]);
		assert.deepEqual(await stones(page, 0), { black: 1, white: 1 });
		assert.deepEqual(await editorLog(page), []);
		assert.deepEqual(await notices(page), []);
	});
}

const PAIR = '# P\n\n```kifu\n(;SZ[9];B[cc];W[gg];B[cg])\n---\n(;SZ[9];B[ee])\n```\n\nafter\n';
// (the old board may be unloaded before the new one is drawn, as CodeMirror does it, or after)
for (const [name, lp] of each([{}, { syncRender: false }, { syncUnload: false }])) {
	await scenario(`the board beside the one being written has the keyboard: it keeps it when the row is drawn again [${name}]`, { files: { 'P.md': PAIR }, live: ['P.md'], autosave: 150, saveDelay: 1000, lp }, async (page) => {
		await sleep(200);
		const withKeyboard = () => page.evaluate(() => [...document.querySelectorAll('.kifu')].indexOf(document.activeElement));
		// a move on the second board, and before it is written (a second later) the keyboard goes to the first: a step back there
		await toggleLock(page, 1);
		await clickPoint(page, 1, 'ed');
		await stepBack(page, 0);
		assert.equal(await doc(page), PAIR);
		assert.equal(await withKeyboard(), 0);
		await sleep(1400);
		assert.equal(await doc(page), PAIR.replace('B[ee])', 'B[ee];W[ed])'));
		// the first board, drawn again, still has the keyboard, and steps back once more
		assert.equal(await withKeyboard(), 0);
		await page.keyboard.press('ArrowLeft');
		await sleep(100);
		assert.deepEqual(await stones(page, 0), { black: 1, white: 0 });
		assert.deepEqual(await isEditing(page), [false, true]);
		assert.deepEqual(await editorLog(page), []);
		assert.deepEqual(await notices(page), []);
	});
}

await scenario('a press held on the board beside the one to be written: the write waits, and the board under the press is not drawn again', { files: { 'P.md': PAIR }, live: ['P.md'], autosave: 150 }, async (page) => {
	await sleep(200);
	await toggleLock(page, 0);
	await toggleLock(page, 1);
	await clickPoint(page, 1, 'ed');
	// (the move on the second board is written 400 ms after it is played)
	await page.evaluate(() => { document.querySelectorAll('.kifu')[0].dataset.same = 'yes'; });
	const p = await pointXY(page, 0, 'cd');
	await page.mouse.move(p.x, p.y);
	await page.mouse.down();
	await sleep(1000);
	assert.equal(await doc(page), PAIR);
	assert.equal(await page.evaluate(() => document.querySelectorAll('.kifu')[0].dataset.same), 'yes');
	await page.mouse.up();
	await sleep(1500);
	// the press was a move on the first board: both are written, each into its own lines
	assert.equal(await doc(page), PAIR.replace('B[cg])', 'B[cg];W[cd])').replace('B[ee])', 'B[ee];W[ed])'));
	assert.deepEqual(await isEditing(page), [true, true]);
	assert.deepEqual(await stones(page, 0), { black: 2, white: 2 });
	assert.deepEqual(await editorLog(page), []);
	assert.deepEqual(await notices(page), []);
});

await scenario('a board typed in by hand between two boards of a row, and taken out again: the boards on either side go on as they were', { files: { 'P.md': PAIR }, live: ['P.md'], autosave: 150 }, async (page) => {
	await sleep(200);
	await stepBack(page, 0);
	await toggleLock(page, 1);
	// typed into the note itself, under the first board's game: a line of --- and a game
	await page.evaluate(() => window.harness.views[0].editor.replaceRange('---\n(;SZ[9];B[aa])\n', { line: 4, ch: 0 }));
	await sleep(300);
	const three = PAIR.replace('B[cg])\n', 'B[cg])\n---\n(;SZ[9];B[aa])\n');
	assert.equal(await doc(page), three);
	assert.equal(await boardCount(page), 3);
	assert.deepEqual(await stones(page, 0), { black: 1, white: 1 });
	assert.deepEqual(await isEditing(page), [false, false, true]);
	// the one that was unlocked is written into its own lines, where they are now
	await clickPoint(page, 2, 'ed');
	await sleep(700);
	assert.equal(await doc(page), three.replace('B[ee])', 'B[ee];W[ed])'));
	assert.deepEqual(await isEditing(page), [false, false, true]);
	// the board in the middle deleted by hand
	await page.evaluate(() => window.harness.views[0].editor.replaceRange('', { line: 4, ch: 0 }, { line: 6, ch: 0 }));
	await sleep(300);
	assert.equal(await doc(page), PAIR.replace('B[ee])', 'B[ee];W[ed])'));
	assert.equal(await boardCount(page), 2);
	assert.deepEqual(await stones(page, 0), { black: 1, white: 1 });
	assert.deepEqual(await isEditing(page), [false, true]);
	await clickPoint(page, 1, 'fe');
	await sleep(700);
	assert.equal(await doc(page), PAIR.replace('B[ee])', 'B[ee];W[ed];B[fe])'));
	assert.deepEqual(await notices(page), []);
});

await scenario('two boards side by side that read the same: each edit goes into the board it was made on', {
	files: { 'T.md': '# T\n\n```kifu\n(;SZ[9];B[ee])\n---\n(;SZ[9];B[ee])\n```\n\nafter\n' }, live: ['T.md'], autosave: 150,
}, async (page) => {
	await sleep(200);
	await toggleLock(page, 1);
	await clickPoint(page, 1, 'ed');
	await sleep(700);
	assert.equal(await doc(page), '# T\n\n```kifu\n(;SZ[9];B[ee])\n---\n(;SZ[9];B[ee];W[ed])\n```\n\nafter\n');
	assert.deepEqual(await isEditing(page), [false, true]);
	await toggleLock(page, 0);
	await clickPoint(page, 0, 'fe');
	await sleep(700);
	assert.equal(await doc(page), '# T\n\n```kifu\n(;SZ[9];B[ee];W[fe])\n---\n(;SZ[9];B[ee];W[ed])\n```\n\nafter\n');
	assert.deepEqual(await isEditing(page), [true, true]);
	assert.deepEqual(await notices(page), []);
});

// (`rest`: how long the second board is left before it is used again. Long enough, the first
// board's own write is no longer a late one while the second's still is: the one case in which
// the first, taken for the second's, has no session of its own to go back to, and ends up locked.)
for (const [how, lp, rest] of [['', {}, 700], [' [new board drawn after the editor update]', { syncRender: false }, 700], [' [board unloaded after the editor update, the write of the first board an old one]', { syncUnload: false }, 4400]]) {
	await scenario('two boards side by side cropped alike, so that they read the same: each keeps its own tools, and they act on it' + how, {
		files: { 'T.md': '# T\n\n```kifu\n(;SZ[9];B[cc];W[gg])\n---\n(;SZ[9];B[cc];W[gg])\n```\n\nafter\n' }, live: ['T.md'], autosave: 150, lp,
	}, async (page) => {
		const GAME = '(;SZ[9];B[cc];W[gg])';
		const note = (a, b) => '# T\n\n```kifu\nview: B4-F8\n' + a + '\n---\nview: B4-F8\n' + b + '\n```\n\nafter\n';
		const inHand = (title) => rowTool(page, title).evaluate((b) => b.classList.contains('is-active'));
		await sleep(200);
		await toggleLock(page, 0);
		await toggleLock(page, 1);
		// the same part chosen on one, then on the other: from then on the two read the same,
		// and the second was written a moment ago
		await use(page, 0);
		await rowTool(page, 'Choose the part').click();
		await dragPoints(page, 0, ['bb', 'dd', 'ff']);
		await sleep(700);
		await use(page, 1);
		await rowTool(page, 'Choose the part').click();
		await dragPoints(page, 1, ['bb', 'dd', 'ff']);
		await sleep(rest);
		assert.equal(await doc(page), note(GAME, GAME));
		assert.deepEqual(await isEditing(page), [true, true]);
		// a stone on the second at once (it wrote the text the two share a moment ago): the first is left as it was
		await rowTool(page, 'Black stone').click();
		await clickPoint(page, 1, 'ff');
		await sleep(700);
		assert.equal(await doc(page), note(GAME, GAME.replace(')', 'AB[ff])')));
		assert.deepEqual(await isEditing(page), [true, true]);
		// the first board: still choosing its part (a plain click chooses nothing); then a black stone
		await use(page, 0);
		assert.equal(await inHand('Choose the part'), true);
		await clickPoint(page, 0, 'dd');
		await sleep(200);
		await rowTool(page, 'Black stone').click();
		assert.equal(await inHand('Black stone'), true);
		await clickPoint(page, 0, 'ee');
		await sleep(700);
		assert.equal(await doc(page), note(GAME.replace(')', 'AB[ee])'), GAME.replace(')', 'AB[ff])')));
		assert.deepEqual(await isEditing(page), [true, true]);
		// the second board was left with the black stone in hand, and has it: a white stone on it
		await use(page, 1);
		assert.equal(await inHand('Black stone'), true);
		await rowTool(page, 'White stone').click();
		assert.equal(await inHand('White stone'), true);
		await clickPoint(page, 1, 'dd');
		await sleep(700);
		assert.equal(await doc(page), note(GAME.replace(')', 'AB[ee])'), GAME.replace(')', 'AB[ff]AW[dd])')));
		// and the first has its black stone in hand yet
		await use(page, 0);
		assert.equal(await inHand('Black stone'), true);
		assert.deepEqual(await isEditing(page), [true, true]);
		assert.deepEqual(await notices(page), []);
	});
}

await scenario('a line of --- in a comment is part of the comment, not a break between boards', {
	files: { 'C.md': '# C\n\n```kifu\n(;SZ[9];B[cc]C[first\n---\nsecond])\n---\n(;SZ[9];B[ee])\n```\n\nafter\n' }, live: ['C.md'], autosave: 150,
}, async (page) => {
	await sleep(200);
	assert.equal(await boardCount(page), 2);
	assert.equal(await cap(page, 0), 'first\n---\nsecond');
	await toggleLock(page, 0);
	await clickPoint(page, 0, 'cd');
	await sleep(700);
	assert.equal(await doc(page), '# C\n\n```kifu\n(;SZ[9];B[cc]C[first\n---\nsecond];W[cd])\n---\n(;SZ[9];B[ee])\n```\n\nafter\n');
	assert.equal(await boardCount(page), 2);
	assert.deepEqual(await notices(page), []);
});

const LOOKS = '# A\n\n```kifu\nscale: 80%\ncoords: on\n(;SZ[9];B[cc];W[gg])\n```\n\nafter\n';
await scenario('"Add a board beside": an empty board after the one in focus, with its look and size, unlocked; one step to undo', { files: { 'A.md': LOOKS }, live: ['A.md'], autosave: 150 }, async (page) => {
	await sleep(200);
	await command(page, 'add-board-beside', 0);
	await sleep(300);
	assert.equal(await doc(page), LOOKS.replace('W[gg])\n', 'W[gg])\n---\nscale: 80%\ncoords: on\nsize: 9\n'));
	assert.equal(await boardCount(page), 2);
	assert.deepEqual(await isEditing(page), [false, true]);
	assert.deepEqual(await stones(page, 1), { black: 0, white: 0 });
	// set up at once: a stone on it is written into its own lines
	await tool(page, 'Black stone', 0).click();
	await clickPoint(page, 1, 'ee');
	await sleep(700);
	assert.equal(await doc(page), LOOKS.replace('W[gg])\n', 'W[gg])\n---\nscale: 80%\ncoords: on\nsize: 9\n(;GM[1]FF[4]CA[UTF-8]SZ[9]AB[ee])\n'));
	await toggleLock(page, 1);
	// two undos in the editor: the stone, then the board
	await setCursor(page, 0, 0);
	await page.keyboard.press('Control+z');
	await sleep(200);
	await page.keyboard.press('Control+z');
	await sleep(200);
	assert.equal(await doc(page), LOOKS);
	assert.equal(await boardCount(page), 1);
	assert.deepEqual(await notices(page), []);
});

await scenario('"Add a board beside" the first board of a row: it goes between it and the next; the boards go on as they were', {
	files: { 'B.md': '# B\n\n```kifu\n(;SZ[9];B[cc];W[gg];B[cg])\n---\n(;SZ[9];B[ee])\n```\n\nafter\n' }, live: ['B.md'], autosave: 150,
}, async (page) => {
	await sleep(200);
	await stepBack(page, 0);
	await toggleLock(page, 1);
	await command(page, 'add-board-beside', 0);
	await sleep(300);
	assert.equal(await doc(page), '# B\n\n```kifu\n(;SZ[9];B[cc];W[gg];B[cg])\n---\nsize: 9\n---\n(;SZ[9];B[ee])\n```\n\nafter\n');
	assert.equal(await boardCount(page), 3);
	// the board in focus is still a move back; the new one is unlocked, and so is the one that was
	assert.deepEqual(await stones(page, 0), { black: 1, white: 1 });
	assert.deepEqual(await isEditing(page), [false, true, true]);
	// beside an empty board, another: the new one is the one unlocked
	await toggleLock(page, 1);
	await toggleLock(page, 2);
	await command(page, 'add-board-beside', 1);
	await sleep(300);
	assert.equal(await doc(page), '# B\n\n```kifu\n(;SZ[9];B[cc];W[gg];B[cg])\n---\nsize: 9\n---\nsize: 9\n---\n(;SZ[9];B[ee])\n```\n\nafter\n');
	assert.deepEqual(await isEditing(page), [false, false, true, false]);
	assert.deepEqual(await stones(page, 0), { black: 1, white: 1 });
	assert.deepEqual(await notices(page), []);
});

const USUAL = '# E\n\n```kifu\n(;SZ[19];B[pd];W[dp])\n```\n\nafter\n';
await scenario('"Add a board beside" twice from the same board: each new one comes in unlocked next to it, and the one before stays unlocked', {
	files: { 'E.md': USUAL }, live: ['E.md'], autosave: 150, height: 1400,
}, async (page) => {
	await sleep(200);
	await command(page, 'add-board-beside', 0);
	await sleep(300);
	// (a board of the usual size with no option lines: the new board has no text at all, only its line of ---)
	assert.equal(await doc(page), USUAL.replace('W[dp])\n', 'W[dp])\n---\n'));
	assert.deepEqual(await isEditing(page), [false, true]);
	await command(page, 'add-board-beside', 0);
	await sleep(300);
	assert.equal(await doc(page), USUAL.replace('W[dp])\n', 'W[dp])\n---\n---\n'));
	assert.equal(await boardCount(page), 3);
	assert.deepEqual(await isEditing(page), [false, true, true]);
	// a stone on the last (the one that came first) is written into its own place, after the second ---
	// (one strip of tools under the row, the newest board's: a press beside the last brings its own up)
	await use(page, 2);
	await rowTool(page, 'Black stone').click();
	await clickPoint(page, 2, 'dd');
	await sleep(700);
	assert.equal(await doc(page), USUAL.replace('W[dp])\n', 'W[dp])\n---\n---\n(;GM[1]FF[4]CA[UTF-8]SZ[19]AB[dd])\n'));
	assert.deepEqual(await isEditing(page), [false, true, true]);
	assert.deepEqual(await stones(page, 1), { black: 0, white: 0 });
	assert.deepEqual(await stones(page, 2), { black: 1, white: 0 });
	assert.deepEqual(await notices(page), []);
});

const BARE = '# E\n\n```kifu\n```\n\nafter\n';
await scenario('"Add a board beside" an empty board whose look was changed a moment ago: the change is written first, and the new board, which reads the same, comes in unlocked as a board of its own', {
	files: { 'E.md': BARE }, live: ['E.md'], autosave: 150, saveDelay: 1500, height: 1400,
}, async (page) => {
	await sleep(200);
	await toggleLock(page, 0);
	await page.locator('.cm-content .kifu-ctl .kifu-btn[aria-label^="This board\'s own look"]').click();
	await page.evaluate(() => {
		const item = window.__obsidian.Menu.last.items.find((i) => i.title.startsWith('Coordinates:'));
		item.submenu.items.find((s) => s.title === 'On').click(new MouseEvent('click'));
	});
	await sleep(100);
	assert.equal(await doc(page), BARE);
	await command(page, 'add-board-beside', 0);
	await sleep(400);
	// (the board that was just written and the new one read the same: the new one is not taken for it)
	assert.equal(await doc(page), BARE.replace('```kifu\n', '```kifu\ncoords: on\n---\ncoords: on\n'));
	assert.equal(await boardCount(page), 2);
	assert.deepEqual(await isEditing(page), [true, true]);
	// a stone on the new one goes into its own lines
	await tool(page, 'Black stone', 1).click();
	await clickPoint(page, 1, 'dd');
	await sleep(2100);
	assert.equal(await doc(page), BARE.replace('```kifu\n', '```kifu\ncoords: on\n---\ncoords: on\n(;GM[1]FF[4]CA[UTF-8]SZ[19]AB[dd])\n'));
	assert.deepEqual(await isEditing(page), [true, true]);
	assert.deepEqual(await stones(page, 0), { black: 0, white: 0 });
	assert.deepEqual(await stones(page, 1), { black: 1, white: 0 });
	assert.deepEqual(await notices(page), []);
});

await scenario('"Add a board beside" an unlocked board with a move not written yet: the move first, and both unlocked; in a callout', {
	files: { 'U.md': '> [!note] Two\n> ```kifu\n> (;SZ[9];B[cc];W[gg])\n> ```\n\nend\n' }, live: ['U.md'], autosave: 5000,
}, async (page) => {
	await sleep(200);
	await toggleLock(page, 0);
	await clickPoint(page, 0, 'ee');
	await command(page, 'add-board-beside', 0);
	await sleep(300);
	assert.equal(await doc(page), '> [!note] Two\n> ```kifu\n> (;SZ[9];B[cc];W[gg];B[ee])\n> ---\n> size: 9\n> ```\n\nend\n');
	assert.deepEqual(await isEditing(page), [true, true]);
	assert.deepEqual(await stones(page, 0), { black: 2, white: 1 });
	// the first goes on: a move, written when it is locked
	await clickPoint(page, 0, 'aa');
	await toggleLock(page, 0);
	await sleep(700);
	assert.equal(await doc(page), '> [!note] Two\n> ```kifu\n> (;SZ[9];B[cc];W[gg];B[ee];W[aa])\n> ---\n> size: 9\n> ```\n\nend\n');
	assert.deepEqual(await isEditing(page), [false, true]);
	assert.deepEqual(await notices(page), []);
});

const STUDY_ROW = '# Study\n\n```kifu\ncoords: on\nmove: 2\n(;GM[1]FF[4]CA[UTF-8]SZ[9];B[ba];W[aa];B[ab];W[gg])\n---\n(;SZ[9];B[ee])\n```\n\nend\n';
await scenario('"Duplicate board beside as starting position": the copy goes beside the board, locked; one step to undo. And under a row, the copy under the whole block', { files: { 'S.md': STUDY_ROW }, live: ['S.md'], autosave: 150 }, async (page) => {
	await sleep(200);
	await command(page, 'duplicate-board-beside', 0);
	await sleep(300);
	const copy = '---\ncoords: on\n(;GM[1]FF[4]CA[UTF-8]SZ[9]AB[ba][ab]AW[gg])\n';
	assert.equal(await doc(page), STUDY_ROW.replace('W[gg])\n', 'W[gg])\n' + copy));
	assert.equal(await boardCount(page), 3);
	assert.deepEqual(await isEditing(page), [false, false, false]);
	assert.deepEqual(await stones(page, 1), { black: 2, white: 1 });
	await setCursor(page, 0, 0);
	await page.keyboard.press('Control+z');
	await sleep(200);
	assert.equal(await doc(page), STUDY_ROW);
	assert.equal(await boardCount(page), 2);
	// "Duplicate board as starting position" from a board of a row: under the block, not inside it
	await command(page, 'duplicate-board', 1);
	await sleep(300);
	assert.equal(await doc(page), STUDY_ROW.replace('B[ee])\n```\n', 'B[ee])\n```\n\n```kifu\n(;GM[1]FF[4]CA[UTF-8]SZ[9]AB[ee])\n```\n'));
	assert.equal(await boardCount(page), 3);
	assert.deepEqual(await notices(page), []);
});

await scenario('the right-click menu on a board of a row: a board beside it, a copy beside it, a copy under it', {
	files: { 'M.md': '# M\n\n```kifu\n(;SZ[9];B[cc])\n---\n(;SZ[9];B[ee])\n```\n\nend\n' }, live: ['M.md'], autosave: 150,
}, async (page) => {
	await sleep(200);
	// right-click the board, then the editor's menu (flat: as where submenus are missing)
	const menuOn = async (i, pt, flat = false) => {
		const p = await pointXY(page, i, pt);
		await page.mouse.click(p.x, p.y, { button: 'right' });
		return page.evaluate((flat) => {
			const h = window.harness;
			const { Menu } = window.__obsidian;
			Menu.noSubmenu = flat;
			const m = new Menu();
			h.app.workspace.trigger('editor-menu', m, h.views[0].editor, h.views[0]);
			Menu.noSubmenu = false;
			window.__items = flat ? m.items : m.items[0].submenu.items;
			return window.__items.map((i) => i.title).slice(8, 12);
		}, flat);
	};
	const pick = (title) => page.evaluate((title) => window.__items.find((i) => i.title === title).click(new MouseEvent('click')), title);
	assert.deepEqual(await menuOn(1, 'ee'), ['Problem board', 'Add a board beside', 'Duplicate board beside as starting position', 'Duplicate board as starting position']);
	await pick('Add a board beside');
	await sleep(300);
	assert.equal(await doc(page), '# M\n\n```kifu\n(;SZ[9];B[cc])\n---\n(;SZ[9];B[ee])\n---\nsize: 9\n```\n\nend\n');
	assert.deepEqual(await isEditing(page), [false, false, true]);
	assert.deepEqual(await menuOn(0, 'cc', true), ['Kifu problem board', 'Add a Kifu board beside', 'Duplicate Kifu board beside as starting position', 'Duplicate Kifu board as starting position']);
	await pick('Duplicate Kifu board beside as starting position');
	await sleep(300);
	assert.equal(await doc(page), '# M\n\n```kifu\n(;SZ[9];B[cc])\n---\n(;GM[1]FF[4]CA[UTF-8]SZ[9]AB[cc])\n---\n(;SZ[9];B[ee])\n---\nsize: 9\n```\n\nend\n');
	assert.deepEqual(await isEditing(page), [false, false, false, true]);
	await menuOn(2, 'ee');
	await pick('Duplicate board as starting position');
	await sleep(300);
	assert.equal(await doc(page), '# M\n\n```kifu\n(;SZ[9];B[cc])\n---\n(;GM[1]FF[4]CA[UTF-8]SZ[9]AB[cc])\n---\n(;SZ[9];B[ee])\n---\nsize: 9\n```\n\n```kifu\n(;GM[1]FF[4]CA[UTF-8]SZ[9]AB[ee])\n```\n\nend\n');
	assert.deepEqual(await isEditing(page), [false, false, false, true, false]);
	assert.deepEqual(await notices(page), []);
});

await scenario('boards beside: with no board in focus, or one with no game to copy, a notice says why; an empty one can still be put beside it', {
	files: { 'G.md': '# G\n\n```kifu\nsgf: [[Missing.sgf]]\n```\n' }, live: ['G.md'], autosave: 150,
}, async (page) => {
	await sleep(200);
	await command(page, 'add-board-beside', null);
	await sleep(100);
	assert.deepEqual(await notices(page), ['Kifu: no board is in focus. Click a board first, then run this command.']);
	await command(page, 'duplicate-board-beside', 0);
	await sleep(100);
	assert.equal((await notices(page))[1], 'Kifu: this board has no game to copy yet.');
	assert.equal(await doc(page), '# G\n\n```kifu\nsgf: [[Missing.sgf]]\n```\n');
	await command(page, 'add-board-beside', 0);
	await sleep(300);
	assert.equal(await doc(page), '# G\n\n```kifu\nsgf: [[Missing.sgf]]\n---\n```\n');
	assert.deepEqual(await isEditing(page), [false, true]);
	assert.equal((await notices(page)).length, 2);
});

/* Two blocks, one after the other, made one: their boards side by side. */
const APART =
	'# C\n\nbefore\n\n```kifu\n(;SZ[9];B[cc];W[gg])\n```\n\n```kifu\n(;SZ[9];B[ee];W[cg])\n```\n\n\n```kifu\n(;SZ[9];B[gc];W[cg])\n---\n(;SZ[9];B[cc];W[gc])\n```\n\nafter\n';
await scenario('"Combine with the board below", then again: the blocks are made one, and each board goes on as it was', {
	files: { 'C.md': APART }, live: ['C.md'], autosave: 150, height: 1500,
}, async (page) => {
	await sleep(300);
	await setCursor(page, 2, 3);
	// the second board with a move taken back; the first unlocked, with a tool in hand
	await stepBack(page, 1);
	await toggleLock(page, 0);
	await tool(page, 'Black stone').click();
	await command(page, 'combine-board-below', 0);
	await sleep(400);
	const once = APART.replace('W[gg])\n```\n\n```kifu\n', 'W[gg])\n---\n');
	assert.equal(await doc(page), once);
	assert.equal(await boardCount(page), 4);
	assert.deepEqual(await isEditing(page), [true, false, false, false]);
	assert.deepEqual(await stones(page, 1), { black: 1, white: 0 });
	const [a, b, c] = await layout(page);
	assert.ok(beside(a, b) && c.top > a.top, JSON.stringify([a, b, c]));
	// its tools, now under the row, with the tool it had; a stone goes into its own lines
	assert.equal(await rowTool(page, 'Black stone').evaluate((x) => x.classList.contains('is-active')), true);
	await clickPoint(page, 0, 'dd');
	await sleep(700);
	assert.equal(await doc(page), once.replace('B[cc];W[gg])', 'B[cc];W[gg]AB[dd])'));
	assert.deepEqual(await stones(page, 1), { black: 1, white: 0 });
	// from the second, with the block of two below: four in a row (two blank lines between them go too)
	await command(page, 'combine-board-below', 1);
	await sleep(400);
	const twice = once.replace('B[cc];W[gg])', 'B[cc];W[gg]AB[dd])').replace('W[cg])\n```\n\n\n```kifu\n', 'W[cg])\n---\n');
	assert.equal(await doc(page), twice);
	assert.equal(blocks(twice).length, 1);
	assert.deepEqual(await isEditing(page), [true, false, false, false]);
	assert.deepEqual(await stones(page, 1), { black: 1, white: 0 });
	// each board still writes into its own lines
	await toggleLock(page, 3);
	await rowTool(page, 'White stone').click();
	await clickPoint(page, 3, 'ff');
	await sleep(700);
	assert.equal(await doc(page), twice.replace('B[cc];W[gc])', 'B[cc];W[gc]AW[ff])'));
	// one undo for the stone, one for the blocks made one
	await page.evaluate(() => window.harness.views[0].undo());
	await page.evaluate(() => window.harness.views[0].undo());
	await sleep(400);
	assert.equal(blocks(await doc(page)).length, 2);
	assert.deepEqual(await editorLog(page), []);
	assert.deepEqual(await cursor(page), { line: 2, ch: 3 });
	assert.deepEqual(await notices(page), []);
});

await scenario('"Combine with the board above", from a board of a row and from the right-click menu; in a callout', {
	files: { 'C.md': APART + '\n> [!note]\n> ```kifu\n> (;SZ[9];B[dd];W[ff])\n> ```\n>\n> ```kifu\n> (;SZ[9];B[ff];W[dd])\n> ```\n' }, live: ['C.md'], autosave: 150, height: 1900,
}, async (page) => {
	await sleep(300);
	// the last board of the row of two, unlocked: the row joins the block above it
	await toggleLock(page, 3);
	await command(page, 'combine-board-above', 3);
	await sleep(400);
	const once = APART.replace('W[cg])\n```\n\n\n```kifu\n', 'W[cg])\n---\n');
	assert.equal((await doc(page)).startsWith(once), true, await doc(page));
	assert.deepEqual(await isEditing(page), [false, false, false, true, false, false]);
	const [, b, c, d] = await layout(page);
	assert.ok(beside(b, c, d), JSON.stringify([b, c, d]));
	// from the menu of the board right-clicked (the last, in the callout), not the one with the keyboard
	assert.equal(await boardInFocus(page), 3);
	await page.locator('.kifu-svg').nth(5).scrollIntoViewIfNeeded();
	await page.locator('.kifu-svg').nth(5).dispatchEvent('contextmenu', { bubbles: true, button: 2 });
	assert.equal(await boardInFocus(page), 3);
	const titles = await page.evaluate(() => {
		const h = window.harness;
		const m = new window.__obsidian.Menu();
		h.app.workspace.trigger('editor-menu', m, h.views[0].editor, h.views[0]);
		window.__items = m.items[0].submenu.items;
		return window.__items.map((i) => i.title);
	});
	assert.deepEqual(titles.filter((x) => x.startsWith('Combine')), ['Combine with the board above', 'Combine with the board below']);
	await page.evaluate(() => window.__items.find((i) => i.title === 'Combine with the board above').click(new MouseEvent('click')));
	await sleep(400);
	// in a callout: the line of --- is in it too
	assert.equal(blocks(await doc(page)).length, 3);
	assert.equal((await doc(page)).startsWith(once), true, await doc(page));
	assert.equal((await doc(page)).endsWith('\n> [!note]\n> ```kifu\n> (;SZ[9];B[dd];W[ff])\n> ---\n> (;SZ[9];B[ff];W[dd])\n> ```\n'), true, await doc(page));
	// and the row of three with the first block: four in a row
	await page.locator('.kifu-svg').nth(1).scrollIntoViewIfNeeded();
	await command(page, 'combine-board-above', 2);
	await sleep(400);
	assert.equal(blocks(await doc(page)).length, 2);
	assert.equal(blocks(await doc(page))[0].split('\n---\n').length, 4);
	assert.deepEqual(await isEditing(page), [false, false, false, true, false, false]);
	assert.deepEqual(await notices(page), []);
});

await scenario('two blocks that read the same, combined: each board goes on as it was, and writes into its own lines', {
	files: { 'C.md': '# C\n\nbefore\n\n```kifu\n(;SZ[9];B[cc];W[gg])\n```\n\n```kifu\n(;SZ[9];B[cc];W[gg])\n```\n\nafter\n' }, live: ['C.md'], autosave: 150, height: 1300,
}, async (page) => {
	await sleep(300);
	await stepBack(page, 1);
	await command(page, 'combine-board-above', 1);
	await sleep(400);
	assert.equal(blocks(await doc(page))[0], '(;SZ[9];B[cc];W[gg])\n---\n(;SZ[9];B[cc];W[gg])');
	assert.deepEqual([await stones(page, 0), await stones(page, 1)], [{ black: 1, white: 1 }, { black: 1, white: 0 }]);
	await toggleLock(page, 1);
	await rowTool(page, 'Black stone').click();
	await clickPoint(page, 1, 'dd');
	await sleep(700);
	assert.equal(blocks(await doc(page))[0], '(;SZ[9];B[cc];W[gg])\n---\n(;SZ[9];B[cc]AB[dd];W[gg])');
	await toggleLock(page, 0);
	await rowTool(page, 'White stone').click();
	await clickPoint(page, 0, 'ff');
	await sleep(700);
	assert.equal(blocks(await doc(page))[0], '(;SZ[9];B[cc];W[gg]AW[ff])\n---\n(;SZ[9];B[cc]AB[dd];W[gg])');
	assert.deepEqual(await notices(page), []);
});

await scenario('boards are not combined across text, nor where there is none on that side, nor out of a callout: a notice says why', {
	files: { 'C.md': '# C\n\n```kifu\n(;SZ[9];B[cc];W[gg])\n```\n\nA word between them.\n\n```kifu\n(;SZ[9];B[ee];W[cg])\n```\n\n> ```kifu\n> (;SZ[9];B[dd];W[ff])\n> ```\n' }, live: ['C.md'], autosave: 150, height: 1500,
}, async (page) => {
	await sleep(300);
	const before = await doc(page);
	for (const [id, i] of [['combine-board-above', 0], ['combine-board-below', 0], ['combine-board-above', 1], ['combine-board-below', 1], ['combine-board-below', 2], ['combine-board-above', null]]) {
		await command(page, id, i);
		await sleep(100);
	}
	assert.deepEqual(await notices(page), [
		'Kifu: there is no board above this one to combine it with.',
		'Kifu: there is text between this board and the one below it, so they were not combined.',
		'Kifu: there is text between this board and the one above it, so they were not combined.',
		'Kifu: the two boards are not in the same quote or list, or not fenced alike, so they were not combined.',
		'Kifu: there is no board below this one to combine it with.',
		// (the last board asked about is still the one in focus)
		'Kifu: the two boards are not in the same quote or list, or not fenced alike, so they were not combined.',
	]);
	assert.equal(await doc(page), before);
	assert.equal(await boardCount(page), 3);
});

/* A board flipped over or turned a quarter: its game is rewritten that way round. */
await scenario('"Flip board horizontally", "Flip board vertically", "Rotate board clockwise" and "counterclockwise": the game and the view are rewritten, in the lines of that board', {
	files: { 'F.md': '# F\n\nbefore\n\n```kifu\nview: top-right 6\n(;SZ[9];B[gc];W[fd];B[he]LB[gc:A]AR[gc:fd])\n---\n(;SZ[9];B[cc];W[gg])\n```\n\n```kifu\n(;SZ[9];B[cc]\n```\n\nend\n' }, live: ['F.md'], autosave: 150, height: 1300,
}, async (page) => {
	await sleep(300);
	await setCursor(page, 2, 3);
	const first = async () => blocks(await doc(page))[0].split('\n---\n');
	// (a locked board: it is the note that is changed, as by the other commands)
	await command(page, 'rotate-board-clockwise', 0);
	await sleep(700);
	assert.deepEqual(await first(), ['view: bottom-right 6\n(;SZ[9];B[gg];W[ff];B[eh]LB[gg:A]AR[gg:ff])', '(;SZ[9];B[cc];W[gg])']);
	assert.deepEqual(await isEditing(page), [false, false, false]);
	assert.deepEqual(await stones(page, 0), { black: 2, white: 1 });
	// one undo in the editor takes it back
	await page.evaluate(() => window.harness.views[0].undo());
	await sleep(400);
	assert.deepEqual(await first(), ['view: top-right 6\n(;SZ[9];B[gc];W[fd];B[he]LB[gc:A]AR[gc:fd])', '(;SZ[9];B[cc];W[gg])']);
	await command(page, 'flip-board-horizontally', 0);
	await sleep(700);
	assert.equal((await first())[0], 'view: top-left 6\n(;SZ[9];B[cc];W[dd];B[be]LB[cc:A]AR[cc:dd])');
	await command(page, 'flip-board-vertically', 0);
	await sleep(700);
	assert.equal((await first())[0], 'view: bottom-left 6\n(;SZ[9];B[cg];W[df];B[be]LB[cg:A]AR[cg:df])');
	await command(page, 'rotate-board-counterclockwise', 0);
	await sleep(700);
	assert.equal((await first())[0], 'view: bottom-right 6\n(;SZ[9];B[gg];W[ff];B[eh]LB[gg:A]AR[gg:ff])');
	// the board beside it, unlocked, with a stone just put down: turned with it, in its own lines, and still unlocked
	await toggleLock(page, 1);
	await rowTool(page, 'Black stone').click();
	await clickPoint(page, 1, 'cg');
	await command(page, 'rotate-board-clockwise', 1);
	await sleep(900);
	assert.deepEqual(await first(), ['view: bottom-right 6\n(;SZ[9];B[gg];W[ff];B[eh]LB[gg:A]AR[gg:ff])', '(;SZ[9];B[gc];W[cg]AB[cc])']);
	assert.deepEqual(await isEditing(page), [false, true, false]);
	assert.deepEqual(await stones(page, 1), { black: 2, white: 1 });
	assert.deepEqual(await notices(page), []);
	// a board that can not be edited is not turned either, and with no board in focus there is nothing to turn
	await page.locator('.kifu-svg').nth(2).scrollIntoViewIfNeeded();
	await command(page, 'flip-board-horizontally', 2);
	await sleep(100);
	assert.deepEqual(await notices(page), ['Kifu: the SGF in this block has no closing parenthesis, so it can be looked at but not edited.']);
	assert.equal(blocks(await doc(page))[1], '(;SZ[9];B[cc]');
	assert.deepEqual(await editorLog(page), []);
	assert.deepEqual(await cursor(page), { line: 2, ch: 3 });
});

await scenario('with no board in focus, the commands that flip and turn say so', { files: { 'F.md': '# F\n\n```kifu\n(;SZ[9];B[cc])\n```\n' }, live: ['F.md'] }, async (page) => {
	await sleep(200);
	for (const id of ['flip-board-horizontally', 'flip-board-vertically', 'rotate-board-clockwise', 'rotate-board-counterclockwise', 'combine-board-above', 'combine-board-below']) await command(page, id, null);
	await sleep(100);
	assert.deepEqual(await notices(page), Array(6).fill('Kifu: no board is in focus. Click a board first, then run this command.'));
	assert.equal(await doc(page), '# F\n\n```kifu\n(;SZ[9];B[cc])\n```\n');
});

await scenario('the button under the lock of an unlocked board puts an empty board beside it, and one undo takes it out', {
	files: { 'E.md': USUAL }, live: ['E.md'], autosave: 150, height: 1400,
}, async (page) => {
	await sleep(200);
	const plus = (i) => page.locator('.kifu').nth(i).locator('.kifu-ctl .kifu-btn[aria-label="Add a board beside"]');
	// (not on a locked board: there the buttons are for playing)
	await hover(page, 0);
	assert.equal(await plus(0).isVisible(), false);
	await toggleLock(page, 0);
	// with the other buttons of an unlocked board, in the room beside it, the last of them
	const [look, btn, board] = [await page.locator('.kifu-ctl .kifu-btn[aria-label^="This board"]').first().boundingBox(), await plus(0).boundingBox(), await page.locator('.kifu-svg').first().boundingBox()];
	assert.ok(btn.x >= board.x + board.width && btn.y > look.y && btn.x === look.x, JSON.stringify([look, btn, board]));
	await plus(0).click();
	await sleep(300);
	assert.equal(await doc(page), USUAL.replace('W[dp])\n', 'W[dp])\n---\n'));
	assert.deepEqual(await isEditing(page), [true, true]);
	// the tools under the row are the new board's (the first was alone until now, and pressed before it was there)
	await rowTool(page, 'White stone').click();
	await clickPoint(page, 1, 'dd');
	await sleep(700);
	await hover(page, 0);
	await plus(0).click();
	await sleep(300);
	assert.equal(blocks(await doc(page))[0].split('\n---').length, 3);
	assert.equal(blocks(await doc(page))[0].split('\n---')[1], '');
	assert.deepEqual(await isEditing(page), [true, true, true]);
	assert.deepEqual([await stones(page, 1), await stones(page, 2)], [{ black: 0, white: 0 }, { black: 0, white: 1 }]);
	await page.evaluate(() => window.harness.views[0].undo());
	await sleep(300);
	assert.equal(blocks(await doc(page))[0].split('\n---').length, 2);
	assert.equal(await boardCount(page), 2);
	assert.deepEqual(await notices(page), []);
});

/* The tools of an unlocked board beside others: under the whole row, as they are under a board alone. */

/** The strips of tools in sight: under a row or not, in a cell or not, where, how large, how far under the lowest thing above them. */
const strips = (page) =>
	page.evaluate(() =>
		[...document.querySelectorAll('.kifu-tools')].filter((t) => t.offsetParent !== null).map((t) => {
			const r = t.getBoundingClientRect();
			const over = [...(t.closest('.kifu-row') ?? t.closest('.kifu')).querySelectorAll('.kifu-frame, .kifu-cap:not([hidden])')].map((e) => e.getBoundingClientRect().bottom);
			return { row: !!t.closest('.kifu-row'), cell: !!t.closest('.kifu-cell'), left: Math.round(r.left), width: Math.round(r.width), height: Math.round(r.height), gap: Math.round(r.top - Math.max(...over)) };
		}),
	);
/** How everything in the kth strip in sight looks: each button, the palette, the label box. */
const looks = (page, k) =>
	page.evaluate((k) => {
		const strip = [...document.querySelectorAll('.kifu-tools')].filter((t) => t.offsetParent !== null)[k];
		return [...strip.querySelectorAll('.kifu-btn, .kifu-palette, .kifu-label')].map((e) => {
			const c = getComputedStyle(e);
			return [e.getAttribute('aria-label') ?? e.className, c.display, c.width, c.height, c.backgroundColor, c.boxShadow, c.color, c.opacity, c.position, c.fontFamily, c.fontSize, c.fontWeight].join(' | ');
		});
	}, k);
const TOOLROW =
	'# T\n\nbefore\n\n```kifu\n(;SZ[9];B[cc];W[gg]C[a comment under the first board, long enough to take two lines of it])\n---\n(;SZ[9];B[ee];W[cg])\n---\n(;SZ[9];B[gc];W[cg])\n```\n\n' +
	'between\n\n```kifu\n(;SZ[9];B[ee];W[cg])\n```\n\nafter\n';
for (const [width, name] of [[1280, 'a wide pane'], [500, 'a narrow one'], [1900, 'a note as wide as the window']]) {
	await scenario(`an unlocked board beside others has its tools under the whole row, as they are under a board alone [${name}]`, {
		files: { 'T.md': TOOLROW }, live: ['T.md'], autosave: 150, width, height: 1500,
	}, async (page) => {
		if (width === 1900) await page.addStyleTag({ content: '.cm-content { max-width: none !important; }' });
		await sleep(300);
		await setCursor(page, 2, 3);
		await toggleLock(page, 3);
		await toggleLock(page, 1);
		await page.mouse.move(5, 5);
		await sleep(200);
		// one strip under the row, not in the board's cell; as wide, as tall and in the same place across the note as the one under the board alone, and as far under the lowest board or comment
		const [inRow, alone] = await strips(page);
		assert.deepEqual([inRow.row, inRow.cell, alone.row], [true, false, false], JSON.stringify([inRow, alone]));
		assert.deepEqual({ ...inRow, row: false }, alone);
		assert.ok(alone.gap >= 6, JSON.stringify(alone));
		assert.deepEqual(await looks(page, 0), await looks(page, 1));
		// a press on a tool gives the board the keyboard, and the tool is this board's
		await rowTool(page, 'Black stone').click();
		assert.equal(await boardInFocus(page), 1);
		await clickPoint(page, 1, 'dd');
		await sleep(700);
		const parts = blocks(await doc(page))[0].split('\n---\n');
		assert.deepEqual([parts[0], parts[2]], ['(;SZ[9];B[cc];W[gg]C[a comment under the first board, long enough to take two lines of it])', '(;SZ[9];B[gc];W[cg])']);
		assert.match(parts[1], /AB\[dd\]/);
		// the row was drawn again: the tools are where they were, and the keyboard is the board's
		assert.deepEqual(await isEditing(page), [false, true, false, true]);
		assert.deepEqual((await strips(page))[0], inRow);
		assert.equal(await boardInFocus(page), 1);
		await page.keyboard.press('t');
		assert.match(await rowTool(page, 'Triangle').getAttribute('class'), /is-active/);
		// the labels' palette comes up over the strip, with its box; what is typed there stays there
		await rowTool(page, 'Letter or number').click();
		const pal = page.locator('.kifu-row-tools .kifu-palette');
		assert.equal(await pal.isVisible(), true);
		await page.mouse.move(5, 5);
		await sleep(250); // (a palette comes up with a short rise: both are looked at once they are there)
		const inRowOpen = await looks(page, 0);
		const before = await doc(page);
		await page.locator('.kifu-row-tools .kifu-label').click();
		assert.equal(await active(page), 'INPUT.kifu-label');
		await page.keyboard.type('x');
		await page.keyboard.press('Backspace');
		await page.keyboard.type('y');
		assert.equal(await page.locator('.kifu-row-tools .kifu-label').inputValue(), 'y');
		await page.keyboard.press('Escape');
		assert.equal(await pal.isVisible(), false);
		assert.equal(await boardInFocus(page), 1);
		assert.equal(await doc(page), before);
		// (the palette and what is in it look as they do under the board alone)
		await page.locator('.kifu').nth(3).locator('.kifu-tools .kifu-btn[aria-label^="Letter or number"]').click();
		await page.mouse.move(5, 5);
		await sleep(250);
		// (but for undo, which only the board that was edited has a step for)
		const but = (ls) => ls.filter((l) => !l.startsWith('Undo'));
		assert.deepEqual(but(inRowOpen), but(await looks(page, 1)));
		assert.deepEqual(await editorLog(page), []);
		assert.deepEqual(await cursor(page), { line: 2, ch: 3 });
		// locked again: nothing is left under the row
		await toggleLock(page, 1);
		await sleep(300);
		assert.equal(await page.locator('.kifu-row-tools').count(), 0);
		assert.deepEqual((await strips(page)).map((s) => s.row), [false]);
		assert.deepEqual(await notices(page), []);
	});
}

for (const [align, width] of [['left', 1280], ['right', 1280], ['left', 500], ['right', 500]]) {
	await scenario(`the tools under a row stand where a board alone has them (align: ${align}, ${width} wide)`, {
		files: { 'A.md': `# A\n\n\`\`\`kifu\nalign: ${align}\n(;SZ[9];B[cc];W[gg])\n---\n(;SZ[9];B[ee];W[cg])\n\`\`\`\n\n\`\`\`kifu\nalign: ${align}\n(;SZ[9];B[ee];W[cg])\n\`\`\`\n\nafter\n` }, live: ['A.md'], width, height: 1300,
	}, async (page) => {
		await page.addStyleTag({ content: '.cm-content { max-width: 900px !important; }' });
		await sleep(300);
		await toggleLock(page, 2);
		await toggleLock(page, 1);
		await page.mouse.move(5, 5);
		await sleep(200);
		const [inRow, alone] = await strips(page);
		assert.deepEqual({ ...inRow, row: false }, alone);
		if (width === 500) return;
		// (and not in the middle)
		const note = await page.evaluate(() => { const r = document.querySelector('.kifu-row').getBoundingClientRect(); return (r.left + r.right) / 2; });
		assert.ok(align === 'left' ? inRow.left + inRow.width / 2 < note - 50 : inRow.left + inRow.width / 2 > note + 50, JSON.stringify([inRow, note]));
	});
}

await scenario('boards side by side, two of them unlocked: one strip of tools under the row, those of the board pressed last', {
	files: { 'R.md': '# R\n\nbefore\n\n```kifu\n(;SZ[9];B[cc];W[gg])\n---\n(;SZ[9];B[ee];W[cg])\n---\n(;SZ[9];B[gc];W[cg])\n```\n\nafter\n' }, live: ['R.md'], autosave: 150, height: 1300,
}, async (page) => {
	await sleep(300);
	const held = () => page.evaluate(() => [...document.querySelectorAll('.kifu-row-tools')].map((h) => !h.hidden));
	const pointed = () => page.evaluate(() => [...document.querySelectorAll('.kifu')].map((k) => k.classList.contains('is-pointed')));
	const lit = (title) => rowTool(page, title).evaluate((b) => b.classList.contains('is-active'));
	const overStrip = async () => {
		const box = await page.locator('.kifu-row-tools:not([hidden]) .kifu-tools').boundingBox();
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	};
	await toggleLock(page, 0);
	await page.mouse.move(5, 5);
	const one = await strips(page);
	// (one board unlocked: the mouse over its tools marks nothing)
	await overStrip();
	assert.deepEqual(await pointed(), [false, false, false]);
	await toggleLock(page, 2);
	await page.mouse.move(5, 5);
	await sleep(100);
	// each has its own tools, and one board's are shown, where the first one's were: the board unlocked last
	assert.equal((await held()).filter(Boolean).length, 1);
	assert.equal((await held()).length, 2);
	assert.deepEqual(await strips(page), one);
	await rowTool(page, 'White stone').click();
	assert.equal(await boardInFocus(page), 2);
	// the mouse over the tools shows which board they are for; the mouse going over another board changes nothing
	await overStrip();
	assert.deepEqual(await pointed(), [false, false, true]);
	await hover(page, 0);
	await sleep(400);
	assert.deepEqual(await pointed(), [false, false, false]);
	assert.equal(await lit('White stone'), true);
	await clickPoint(page, 2, 'dd');
	// a press beside the first board: its tools, with its own tool in hand
	await use(page, 0);
	assert.equal(await lit('White stone'), false);
	await rowTool(page, 'Black stone').click();
	assert.equal(await boardInFocus(page), 0);
	await clickPoint(page, 0, 'dd');
	await sleep(900);
	const parts = blocks(await doc(page))[0].split('\n---\n');
	assert.match(parts[0], /AB\[dd\]/);
	assert.equal(parts[1], '(;SZ[9];B[ee];W[cg])');
	assert.match(parts[2], /AW\[dd\]/);
	// the row was drawn again for each write: still the first board's tools, one strip, in its place
	assert.deepEqual(await isEditing(page), [true, false, true]);
	assert.equal((await held()).filter(Boolean).length, 1);
	assert.equal((await held()).length, 2);
	assert.deepEqual(await strips(page), one);
	assert.deepEqual([await lit('Black stone'), await lit('White stone')], [true, false]);
	await overStrip();
	assert.deepEqual(await pointed(), [true, false, false]);
	// a click on the last board puts its stone there and brings its tools up
	await clickPoint(page, 2, 'ff');
	assert.deepEqual([await lit('Black stone'), await lit('White stone')], [false, true]);
	assert.deepEqual(await stones(page, 2), { black: 1, white: 3 });
	// the keyboard given to the first (Tab, or a command): its tools
	await page.evaluate(() => document.querySelectorAll('.kifu')[0].focus());
	assert.deepEqual([await lit('Black stone'), await lit('White stone')], [true, false]);
	// a palette open when the keyboard goes to the other board is put away with its tools
	await page.evaluate(() => document.querySelectorAll('.kifu')[2].focus());
	await rowTool(page, 'Letter or number').click();
	assert.equal(await page.locator('.kifu-row-tools:not([hidden]) .kifu-palette').isVisible(), true);
	await page.evaluate(() => document.querySelectorAll('.kifu')[0].focus());
	await page.evaluate(() => document.querySelectorAll('.kifu')[2].focus());
	assert.equal(await lit('Letter or number'), true);
	assert.equal(await page.locator('.kifu-row-tools:not([hidden]) .kifu-palette').isVisible(), false);
	await page.evaluate(() => document.querySelectorAll('.kifu')[0].focus());
	// locked (Esc): the tools of the board still unlocked are the ones under the row
	await page.keyboard.press('Escape');
	await sleep(300);
	assert.deepEqual(await isEditing(page), [false, false, true]);
	assert.deepEqual(await held(), [true]);
	assert.equal(await lit('Letter or number'), true);
	assert.deepEqual(await notices(page), []);
});

/* The label box of a board beside others is under the row, outside the board: a write that draws the row again leaves the keyboard in it. */
const LABELROW = '# L\n\nSome text.\n\n```kifu\n(;SZ[9]AB[cc][gg])\n---\n(;SZ[9]AB[cg][gc])\n```\n\nend\n';
for (const [name, lp] of each([{}, { syncRender: false }, { syncUnload: false }, { ignoreEvents: false }])) {
	await scenario(`typing in the label box of a board beside another across a save of that board [${name}]`, {
		files: { 'L.md': LABELROW }, live: ['L.md'], autosave: 150, lp,
	}, async (page) => {
		await setCursor(page, 2, 10);
		await toggleLock(page, 1);
		await rowTool(page, 'Letter or number').click();
		await clickPoint(page, 1, 'ee'); // places "a"; it is written 400 ms from now (and the palette goes)
		await rowTool(page, 'Letter or number').hover();
		const box = page.locator('.kifu-row-tools:not([hidden]) .kifu-label');
		await box.click();
		assert.equal(await active(page), 'INPUT.kifu-label');
		await page.keyboard.type('1');
		await page.mouse.move(5, 5);
		await sleep(700); // the save lands and the row is drawn again
		assert.equal(blocks(await doc(page))[0], '(;SZ[9]AB[cc][gg])\n---\n(;SZ[9]AB[cg][gc]LB[ee:a])');
		assert.equal(await page.locator('.kifu-row-tools .kifu-palette').isVisible(), true);
		assert.equal(await active(page), 'INPUT.kifu-label');
		await page.keyboard.type('2');
		assert.equal(await box.inputValue(), '12');
		const before = await doc(page);
		await page.keyboard.press('Backspace');
		await page.keyboard.press('ArrowLeft');
		await page.keyboard.press('Delete');
		await page.keyboard.type('7');
		assert.equal(await box.inputValue(), '7');
		assert.equal(await doc(page), before);
		assert.deepEqual(await editorLog(page), []);
		await clickPoint(page, 1, 'ff');
		await sleep(700);
		assert.equal(blocks(await doc(page))[0], '(;SZ[9]AB[cc][gg])\n---\n(;SZ[9]AB[cg][gc]LB[ee:a][ff:7])');
		assert.deepEqual(await isEditing(page), [false, true]);
		assert.deepEqual(await cursor(page), { line: 2, ch: 10 });
		assert.deepEqual(await notices(page), []);
	});

	await scenario(`typing in the label box of a board beside another across a save of the other board [${name}]`, {
		files: { 'L.md': LABELROW }, live: ['L.md'], autosave: 150, saveDelay: 900, lp,
	}, async (page) => {
		await setCursor(page, 2, 10);
		await toggleLock(page, 0);
		await toggleLock(page, 1);
		await use(page, 0);
		await rowTool(page, 'Letter or number').click();
		await clickPoint(page, 0, 'ee'); // "a" on the first board, written in a moment
		// meanwhile, the second board's next label
		await use(page, 1);
		await rowTool(page, 'Letter or number').click();
		const box = page.locator('.kifu-row-tools:not([hidden]) .kifu-label');
		await box.click();
		await page.keyboard.type('5');
		assert.equal(await active(page), 'INPUT.kifu-label');
		await page.mouse.move(5, 5);
		await sleep(1500); // the first board is written, and the whole row drawn again
		assert.equal(blocks(await doc(page))[0], '(;SZ[9]AB[cc][gg]LB[ee:a])\n---\n(;SZ[9]AB[cg][gc])');
		assert.deepEqual(await isEditing(page), [true, true]);
		// the second board's tools are still the ones shown, its palette up, the keyboard in its box
		assert.equal(await active(page), 'INPUT.kifu-label');
		await page.keyboard.type('6');
		assert.equal(await box.inputValue(), '56');
		assert.deepEqual(await editorLog(page), []);
		await clickPoint(page, 1, 'ee');
		await sleep(1500);
		assert.equal(blocks(await doc(page))[0], '(;SZ[9]AB[cc][gg]LB[ee:a])\n---\n(;SZ[9]AB[cg][gc]LB[ee:56])');
		assert.deepEqual(await cursor(page), { line: 2, ch: 10 });
		assert.deepEqual(await notices(page), []);
	});
}

await browser.close();
process.exit(report() ? 1 : 0);
