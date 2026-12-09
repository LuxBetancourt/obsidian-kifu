// The animations of the "what's new" window: docs/whatsnew/*.gif. Each is a short
// recording of the built plugin in the stand-in, with a drawn pointer (a recording shows
// none) and the keys pressed shown as they are, turned into a GIF by ffmpeg (which must be
// on the PATH). Run after a build:
//   node tests/harness/whatsnew.mjs
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { chromium, open, here, pointXY, sleep, toggleLock, lockBtn, tool } from './lib.mjs';

const docs = path.resolve(here, '../../docs/whatsnew');
const tmp = path.resolve(here, '../out/whatsnew');
mkdirSync(docs, { recursive: true });
rmSync(tmp, { recursive: true, force: true });
mkdirSync(tmp, { recursive: true });

const W = 560;
const H = 560;
const browser = await chromium.launch();

/** ONLY=pattern in the environment makes just the pictures whose names match. */
const wanted = (name) => !process.env.ONLY || new RegExp(process.env.ONLY).test(name);

/**
 * Record `fn` on a fresh page and write it as docs/whatsnew/<name>.gif. `setup` (in `opts`)
 * readies the page before the GIF starts.
 */
async function record(name, { setup, ...opts }, fn) {
	if (!wanted(name)) return;
	const dir = path.join(tmp, name);
	// (the recording starts with the page, blank until the plugin has drawn: the GIF starts after that)
	const t0 = Date.now();
	const { page, errors } = await open(browser, {
		device: { viewport: { width: W, height: H }, deviceScaleFactor: 1, recordVideo: { dir, size: { width: W, height: H } } },
		...opts,
	});
	await setup?.(page);
	await page.addStyleTag({
		content: `
			.view-header { display: none }
			.markdown-preview-view, .cm-content { padding: 18px 28px }
			#kifu-pointer { position: fixed; z-index: 99; width: 18px; height: 18px; margin: -9px 0 0 -9px; border-radius: 50%;
				background: rgba(80, 140, 255, .25); border: 2px solid rgba(40, 100, 230, .9); pointer-events: none; transition: transform .08s }
			#kifu-pointer.down { transform: scale(.7) }
			#kifu-key { position: fixed; z-index: 99; right: 22px; top: 22px; min-width: 22px; padding: 5px 11px; text-align: center;
				font: 600 17px/1.2 system-ui, sans-serif; color: #222; background: #fff; border: 1px solid #b8b8b8; border-bottom-width: 3px;
				border-radius: 7px; box-shadow: 0 2px 6px rgba(0,0,0,.12); opacity: 0; transition: opacity .25s }
			#kifu-key.on { opacity: 1; transition: none }`,
	});
	// a pointer that follows the mouse, since the recording has none; and each key pressed, for a moment
	await page.evaluate(() => {
		const dot = document.createElement('div');
		dot.id = 'kifu-pointer';
		dot.style.left = '-50px';
		document.body.appendChild(dot);
		addEventListener('mousemove', (e) => { dot.style.left = e.clientX + 'px'; dot.style.top = e.clientY + 'px'; }, true);
		addEventListener('mousedown', () => dot.classList.add('down'), true);
		addEventListener('mouseup', () => dot.classList.remove('down'), true);
		const cap = document.createElement('div');
		cap.id = 'kifu-key';
		document.body.appendChild(cap);
		let off = 0;
		const arrows = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Escape: 'Esc' };
		const show = (text) => {
			cap.textContent = text;
			cap.classList.add('on');
			clearTimeout(off);
			off = setTimeout(() => cap.classList.remove('on'), 900);
		};
		window.__cap = show;
		addEventListener('keydown', (e) => {
			if (e.key === 'Shift' || e.key === 'Control') return;
			show(arrows[e.key] ?? (e.key.length === 1 ? e.key.toUpperCase() : e.key));
		}, true);
	});
	const ready = (Date.now() - t0) / 1000;
	await sleep(500);
	await fn(page);
	await sleep(900);
	const video = page.video();
	await page.context().close();
	const webm = await video.path();
	if (errors.length) console.log(name, errors);
	execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', ready.toFixed(2), '-i', webm, '-vf', 'fps=12,scale=480:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff:max_colors=64[p];[b][p]paletteuse=dither=none', '-loop', '0', path.join(docs, name + '.gif')]);
	console.log('wrote', name + '.gif');
}

/** Move the pointer to a point of the nth board, slowly enough to be followed. */
async function moveTo(page, board, pt, steps = 14) {
	const p = await pointXY(page, board, pt);
	await page.mouse.move(p.x, p.y, { steps });
	return p;
}

/** Move the pointer onto something (a button) and click it. */
async function press(page, target, steps = 9) {
	const b = await target.boundingBox();
	await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps });
	await sleep(200);
	await page.mouse.down();
	await sleep(90);
	await page.mouse.up();
}

/** A click on a point of the nth board. */
async function tap(page, board, pt) {
	await moveTo(page, board, pt, 9);
	await sleep(200);
	await page.mouse.down();
	await sleep(90);
	await page.mouse.up();
}

/** A drag from one point of the nth board to another. */
async function drag(page, board, from, to, steps = 12) {
	await moveTo(page, board, from, 9);
	await sleep(200);
	await page.mouse.down();
	await sleep(100);
	await moveTo(page, board, to, steps);
	await sleep(150);
	await page.mouse.up();
}

/** A key, then a moment to see what it did. */
async function key(page, k, after = 800) {
	await page.keyboard.press(k);
	await sleep(after);
}

// a made-up opening, long enough to step through
const GAME = '(;GM[1]FF[4]SZ[19]PB[Black]PW[White];B[pd];W[dp];B[pp];W[dc];B[de];W[ce];B[cf];W[cd];B[df];W[ec];B[jd];W[qn];B[nq];W[qf];B[nd];W[qq];B[pq];W[qp];B[qo];W[ro];B[po];W[rn];B[qh];W[of];B[mf];W[qd];B[qc];W[rc];B[pc];W[rd];B[og];W[pf];B[nf];W[rb])';

// a made-up game on a small board
const SMALL = '(;GM[1]FF[4]SZ[9];B[ee];W[gc];B[cg];W[cc];B[dc];W[cd];B[ge];W[gf])';

// 1. Dragging the current move's stone
await record('drag', {
	files: { 'Game.md': '# A game\n\n```kifu\nscale: 150%\n' + SMALL + '\n```\n' },
	panes: [{ path: 'Game.md', mode: 'source' }],
	autosave: 100,
	data: { revealPanel: false },
}, async (page) => {
	const box = await page.locator('.kifu-svg').boundingBox();
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 10 });
	await sleep(300);
	await toggleLock(page);
	await sleep(800);
	// the last move, White's at G4, put on G2
	await moveTo(page, 0, 'gf');
	await sleep(400);
	await page.mouse.down();
	await sleep(250);
	await moveTo(page, 0, 'gg', 10);
	await moveTo(page, 0, 'gh', 10);
	await sleep(300);
	await page.mouse.up();
	await sleep(1200);
	// and back again
	await page.mouse.down();
	await moveTo(page, 0, 'gg', 10);
	await moveTo(page, 0, 'gf', 10);
	await sleep(200);
	await page.mouse.up();
	await sleep(600);
});

// 2. An SGF file embedded at a move, then at a point
await record('embed', {
	files: { 'game.sgf': GAME, 'Notes.md': '' },
	panes: [{ path: 'Notes.md', mode: 'source' }],
	autosave: 100,
}, async (page) => {
	// the link as text above the board (with an invisible joiner after the "!", so that it stays text)
	const show = (link) => page.evaluate((link) => window.harness.views[0]._edit(`${link.replace('!', '!⁠')}\n\n${link}\n`), link);
	await show('![[game.sgf#10]]');
	await sleep(1600);
	await show('![[game.sgf#20]]');
	await sleep(1600);
	await show('![[game.sgf#R4]]');
	await sleep(1800);
	await show('![[game.sgf]]');
	await sleep(1400);
});

// 3. A Josekipedia position, embedded, and a continuation played on it
await record('josekipedia', {
	files: { 'Joseki.md': '# Star point, approach\n\n![](https://www.josekipedia.com/#path:pdqf)\n' },
	panes: [],
}, async (page) => {
	await page.evaluate((nodes) => {
		const { requestUrl } = window.__obsidian;
		for (const [id, text] of Object.entries(nodes)) requestUrl.answers[`https://www.josekipedia.com/db/node.php?id=${id}`] = { status: 200, text };
		const h = window.harness;
		h.views.push(h.app.workspace._open('Joseki.md', 'preview'));
	// (fetched from Josekipedia as this runs: its contributors' comments are not kept in this repository)
	}, Object.fromEntries(await Promise.all([1, 40, 42].map(async (id) => [id, await (await fetch(`https://www.josekipedia.com/db/node.php?id=${id}`)).text()]))));
	await sleep(1800);
	await moveTo(page, 0, 'nc');
	await sleep(300);
	await page.mouse.down();
	await page.mouse.up();
	await moveTo(page, 0, 'jg', 10); // (out of the way)
	await sleep(2600);
	// back, and another one
	const reset = page.locator('.kifu-ctl .kifu-btn[aria-label^="Back to the starting position"]');
	const r = await reset.boundingBox();
	await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2, { steps: 12 });
	await page.mouse.down();
	await page.mouse.up();
	await sleep(900);
	await moveTo(page, 0, 'qh');
	await page.mouse.down();
	await page.mouse.up();
	await moveTo(page, 0, 'jj', 10);
	await sleep(2600);
});

// 4. Screenshots: an SGF file in a tab of its own, with the move tree panel; the game info form
async function shot(name, opts, fn) {
	if (!wanted(name)) return;
	const { page, errors } = await open(browser, { width: W, height: H, scale: 2, ...opts });
	await page.addStyleTag({ content: '.view-header { padding: 6px 12px; font-weight: 600; border-bottom: 1px solid #ddd }' });
	const clip = await fn(page);
	await page.screenshot({ path: path.join(docs, name + '.png'), clip });
	if (errors.length) console.log(name, errors);
	await page.context().close();
	console.log('wrote', name + '.png');
}

const INFO = '(;GM[1]FF[4]SZ[19]GN[Club league, round 3]PB[Kim]BR[3d]PW[Sato]WR[2d]KM[6.5]RE[B+4.5]DT[2026-10-12]' + GAME.slice(GAME.indexOf(';B['));

await shot('viewer', { files: { 'Club game.sgf': INFO }, panes: [], width: 900, height: 600 }, async (page) => {
	await page.evaluate(() => window.harness.plugin.showPanel(true));
	await page.evaluate(() => window.harness.app.workspace._openFile('Club game.sgf'));
	await sleep(600);
	return { x: 0, y: 0, width: 900, height: 600 };
});

await shot('gameinfo', { files: { 'Club game.sgf': INFO }, panes: [], width: 640, height: 1000, data: { revealPanel: false } }, async (page) => {
	await page.evaluate(() => window.harness.app.workspace._openFile('Club game.sgf'));
	await page.evaluate(() => window.harness.plugin.showPanel(true));
	await sleep(300);
	await toggleLock(page);
	await page.locator('.kifu-p-game .kifu-btn[aria-label^="Game info"]').click();
	await sleep(300);
	// the form by itself, as Obsidian shows it: a window over the page
	await page.addStyleTag({ content: '.modal-content.kifu-game-info { position: fixed; left: 20px; right: 20px; top: 20px; z-index: 50; background: #fff; border: 1px solid #ccc; border-radius: 8px; padding: 18px 22px; box-shadow: 0 6px 24px rgba(0,0,0,.18) } .kifu-game-info .setting-item { padding: 5px 0 } .kifu-game-info::before { content: "Game info"; display: block; font-weight: 600; font-size: 1.1em; margin-bottom: 8px }' });
	const box = await page.locator('.modal-content.kifu-game-info').boundingBox();
	return box;
});

// 5. Marking up a diagram: a shape, an arrow, an area highlighted and one dimmed, with the buttons' palettes
const FIGHT = '(;GM[1]FF[4]SZ[9]AB[ee][cg][dc][ge]AW[gc][cc][cd][gf])';

await record('markup', {
	files: { 'Fight.md': '# Black to play\n\n```kifu\nview: full\nscale: 160%\n' + FIGHT + '\n```\n' },
	panes: [{ path: 'Fight.md', mode: 'source' }],
	autosave: 100,
	data: { revealPanel: false },
}, async (page) => {
	const box = await page.locator('.kifu-svg').boundingBox();
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
	await sleep(200);
	await press(page, lockBtn(page));
	await sleep(500);
	// a triangle: the button's palette comes up with it, and a click on the board puts it away
	await press(page, tool(page, 'Triangle, square'));
	await sleep(1000);
	await tap(page, 0, 'gf');
	await sleep(500);
	// an arrow, dragged
	await press(page, tool(page, 'Line segment or arrow'));
	await sleep(700);
	await drag(page, 0, 'ee', 'eg');
	await sleep(600);
	// an area highlighted, dragged across; another dimmed, chosen in the palette (with the
	// highlight in hand, it comes up as the pointer reaches the button)
	const area = tool(page, 'Highlight, dim');
	await press(page, area);
	await sleep(700);
	await drag(page, 0, 'af', 'dh');
	await sleep(600);
	const ab = await area.boundingBox();
	await page.mouse.move(ab.x + ab.width / 2, ab.y + ab.height / 2, { steps: 9 });
	await sleep(600);
	await press(page, page.locator('.kifu-palette .kifu-btn[aria-label^="Dim"]'), 6);
	await sleep(200);
	await drag(page, 0, 'aa', 'dd');
	await sleep(700);
	// locked: the diagram as it reads
	await press(page, lockBtn(page));
	await sleep(1800);
});

// 6. Territory worked out at once, and a dead stone made alive by a click, then dead again
const END = '(;GM[1]FF[4]SZ[9]AB[ca][bb][cb][gb][bc][ad][bd][cd][ce][de][ee][fe][ff][gf][cg][fg][eh][gh][fi][gi]AW[da][db][fb][cc][dc][hc][dd][ed][fd][gd][ge][he][ie][hf][bg][gg][hg][hh][hi])';

await record('territory', {
	files: { 'Count.md': '# Who is ahead?\n\n```kifu\nscale: 160%\n' + END + '\n```\n' },
	panes: [{ path: 'Count.md', mode: 'source' }],
	autosave: 100,
	data: { revealPanel: false },
}, async (page) => {
	const box = await page.locator('.kifu-svg').boundingBox();
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
	await sleep(300);
	await press(page, lockBtn(page));
	await sleep(700);
	await press(page, tool(page, 'Highlight, dim'));
	await sleep(1100);
	await press(page, page.locator('.kifu-palette .kifu-btn[aria-label^="Territory"]'), 10);
	await sleep(2200);
	// the white stone in black's corner alive after all, and black's territory shrinks; then dead again
	await tap(page, 0, 'bg');
	await sleep(1500);
	await tap(page, 0, 'bg');
	await sleep(1500);
	await press(page, lockBtn(page));
	await sleep(1500);
});

// The stand-in draws the settings page's controls and the plugin's menus plainly (a menu not at
// all): for the recordings below, they get Obsidian's look (from its app.css, light theme).
const icon = (paths, color) =>
	`url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%23${color}' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E${paths}%3C/svg%3E")`;
const CHEVRON_DOWN = "%3Cpath d='m6 9 6 6 6-6'/%3E";
const CHEVRON_RIGHT = "%3Cpath d='m9 18 6-6-6-6'/%3E";
const ROTATE_CCW = "%3Cpath d='M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8'/%3E%3Cpath d='M3 3v5h5'/%3E";
const CHECK = "%3Cpath d='M20 6 9 17l-5-5'/%3E";

const SETTINGS_LOOK = `
	#left, #right, #main > .workspace-leaf { display: none !important }
	#main { overflow: hidden }
	#main > .vertical-tab-content { flex: 1; height: 100vh; box-sizing: border-box; overflow-y: auto; max-width: none; margin: 0; padding: 12px 24px 40px }
	.setting-item { padding: 9px 0 }
	select { -webkit-appearance: none; appearance: none; font: inherit; font-size: 13px; height: 30px; padding: 0 30px 0 12px; border: 0; border-radius: 5px;
		color: var(--text-normal); background: var(--interactive-normal) ${icon(CHEVRON_DOWN, '5c5c5c')} no-repeat right 8px center;
		box-shadow: 0 1px 2px rgba(0,0,0,.25); pointer-events: none }
	input[type=checkbox] { -webkit-appearance: none; appearance: none; position: relative; flex: none; width: 36px; height: 20px; margin: 0; border-radius: 10px; background: #d4d4d4 }
	input[type=checkbox]::before { content: ''; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(0,0,0,.25) }
	input[type=checkbox]:checked { background: var(--interactive-accent) }
	input[type=checkbox]:checked::before { left: 18px }
	input[type=range] { accent-color: var(--interactive-accent) }
	.setting-item-control { display: flex; align-items: center; gap: 8px }
	.setting-item.mod-navigable { cursor: pointer }
	.setting-item.mod-navigable .setting-item-control::after { content: ''; width: 16px; height: 16px; background: ${icon(CHEVRON_RIGHT, 'ababab')} }
	.setting-item-display-value { font-size: 13px; color: var(--text-muted) }
	.setting-page-back { padding: 4px 0 12px; font-size: 15px; font-weight: 600 }
	.setting-item-heading button { width: 28px; padding: 0; background: ${icon(ROTATE_CCW, '5c5c5c')} no-repeat center !important; box-shadow: none !important }
	.kifu-key-button { min-width: 44px; font-weight: 600 }`;

/** The settings page alone, with Obsidian's look; `at`: scrolled to the heading of that name. */
async function showSettings(page, at = null) {
	await page.addStyleTag({ content: SETTINGS_LOOK });
	await page.evaluate(() => {
		const tab = window.harness.app._settingTabs[0];
		const el = tab.containerEl;
		document.getElementById('main').appendChild(el);
		// (a page opened from the tab, or the way back from it, starts at its top)
		el.addEventListener('click', (e) => {
			if (e.target.closest('.mod-navigable, .setting-page-back')) el.scrollTop = 0;
		});
		tab.display();
	});
	await sleep(300); // (the settings are read when the page is first shown, and it is drawn again)
	if (at)
		await page.evaluate((at) => {
			const el = document.querySelector('#main > .vertical-tab-content');
			const head = [...el.querySelectorAll('.setting-item-heading')].find((h) => h.textContent === at);
			el.scrollTop += head.getBoundingClientRect().top - el.getBoundingClientRect().top - 6;
		}, at);
}

const MENU_LOOK = `
	.fake-menu { position: fixed; z-index: 90; display: flex; flex-direction: column; padding: 6px; background: #f6f6f6; border: 1px solid #dadada; border-radius: 8px;
		box-shadow: 0 1px 2px rgba(0,0,0,.028), 0 3.4px 6.7px rgba(0,0,0,.042), 0 15px 30px rgba(0,0,0,.07); font-size: 13px; line-height: 1.5; color: #222 }
	.fake-menu .menu-item { display: flex; align-items: center; gap: 8px; padding: 4px 8px; border-radius: 4px; white-space: nowrap; cursor: default }
	.fake-menu .menu-item.selected { background: rgba(0,0,0,.067) }
	.fake-menu .menu-item-title { flex: 1 0 auto }
	.fake-menu .menu-item-icon { width: 16px; height: 16px; flex: none }
	.fake-menu .mod-checked { background: ${icon(CHECK, '5c5c5c')} }
	.fake-menu .mod-submenu { background: ${icon(CHEVRON_RIGHT, 'ababab')} }`;

/**
 * Draw the menu the plugin showed last (the stand-in keeps it, unseen) the way Obsidian does: an
 * item with a submenu opens it beside the menu as the pointer comes onto it, and a click on any
 * other item does what it does and closes them.
 */
async function showMenu(page) {
	await page.evaluate(() => {
		const draw = (menu, at, depth) => {
			const box = document.createElement('div');
			box.className = 'fake-menu';
			box.dataset.depth = String(depth);
			for (const item of menu.items) {
				if (item.separator) continue;
				const row = document.createElement('div');
				row.className = 'menu-item';
				const title = document.createElement('div');
				title.className = 'menu-item-title';
				title.textContent = item.title;
				row.appendChild(title);
				if (item.checked) row.insertAdjacentHTML('beforeend', '<div class="menu-item-icon mod-checked"></div>');
				if (item.submenu) row.insertAdjacentHTML('beforeend', '<div class="menu-item-icon mod-submenu"></div>');
				row.addEventListener('mouseenter', () => {
					for (const r of box.children) r.classList.toggle('selected', r === row);
					for (const m of document.querySelectorAll('.fake-menu')) if (Number(m.dataset.depth) > depth) m.remove();
					if (!item.submenu) return;
					const b = box.getBoundingClientRect();
					const sub = draw(item.submenu, { x: b.right - 2, y: row.getBoundingClientRect().top - 7 }, depth + 1);
					// (no room on the right: on the left)
					const s = sub.getBoundingClientRect();
					if (s.right > innerWidth - 4) sub.style.left = `${b.left - s.width + 2}px`;
				});
				row.addEventListener('click', () => {
					if (item.submenu) return;
					for (const m of document.querySelectorAll('.fake-menu')) m.remove();
					item.click?.(new MouseEvent('click'));
				});
				box.appendChild(row);
			}
			box.style.left = `${at.x}px`;
			box.style.top = `${at.y}px`;
			document.body.appendChild(box);
			// (kept in the window; a submenu with no room on the right goes to the left of its menu, above)
			const r = box.getBoundingClientRect();
			if (!depth && r.right > innerWidth - 4) box.style.left = `${Math.max(4, innerWidth - 4 - r.width)}px`;
			if (r.bottom > innerHeight - 4) box.style.top = `${Math.max(4, innerHeight - 4 - r.height)}px`;
			return box;
		};
		const m = window.__obsidian.Menu.last;
		draw(m, m.shownAt, 0);
	});
}

/** From a menu just shown: an option's submenu, then a value in it. */
async function pickFromMenu(page, option, value) {
	const parent = page.locator('.fake-menu[data-depth="0"] .menu-item', { hasText: `${option}:` });
	await press(page, parent, 10);
	await sleep(500);
	const sub = page.locator('.fake-menu[data-depth="1"]');
	const p = await parent.boundingBox();
	const s = await sub.boundingBox();
	// across into the submenu level with the item (not over the menu's other items), then to the value
	await page.mouse.move(s.x + s.width / 2, p.y + p.height / 2, { steps: 7 });
	await sleep(250);
	const item = sub.locator('.menu-item').filter({ has: page.locator('.menu-item-title', { hasText: new RegExp(`^${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) });
	await press(page, item, 8);
}

// 7. Kifu in another language: the settings page as the Language setting changes. (A dropdown's
// list is the system's own, not in a recording: one like it is drawn.)
await record('language', {
	files: { 'Note.md': '' },
	panes: [],
	setup: (page) => showSettings(page),
}, async (page) => {
	await page.evaluate(() => {
		window.__list = (sel) => {
			const r = sel.getBoundingClientRect();
			const box = document.createElement('div');
			box.id = 'kifu-dropdown';
			box.style.cssText = `position: fixed; z-index: 98; left: ${r.left}px; top: ${r.bottom + 3}px; min-width: ${r.width}px; box-sizing: border-box; padding: 4px; background: #fff; border: 1px solid #dadada; border-radius: 6px; box-shadow: 0 4px 14px rgba(0,0,0,.16); font-size: 13px; line-height: 1.7`;
			for (const o of sel.options) {
				const d = document.createElement('div');
				d.textContent = o.textContent;
				d.dataset.value = o.value;
				d.style.cssText = 'padding: 0 10px; border-radius: 4px; white-space: nowrap';
				d.addEventListener('mouseenter', () => {
					for (const x of box.children) x.style.background = x === d ? 'rgba(0,0,0,.08)' : '';
				});
				d.addEventListener('click', () => {
					box.remove();
					sel.value = o.value;
					sel.dispatchEvent(new Event('change', { bubbles: true }));
				});
				box.appendChild(d);
			}
			document.body.appendChild(box);
			const b = box.getBoundingClientRect();
			if (b.right > innerWidth - 6) box.style.left = `${innerWidth - 6 - b.width}px`;
		};
	});
	const select = page.locator('.setting-item select').first();
	await sleep(700);
	for (const lang of ['ja', 'zh-CN', 'zh-TW', 'ko', 'fr', 'de', 'es']) {
		await press(page, select, 8);
		await select.evaluate((s) => window.__list(s));
		await sleep(300);
		await press(page, page.locator(`#kifu-dropdown [data-value="${lang}"]`), 6);
		// (the pointer back on the dropdown, off the page being read)
		const s = await select.boundingBox();
		await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2, { steps: 5 });
		await sleep(1000);
		if ((await select.inputValue()) !== lang) throw new Error(`language: ${lang} was not chosen`);
	}
});

// 8. A board's own look, from the button under the lock while it is unlocked: coordinates, a size,
// how its highlighted points look; then locked, the diagram as it reads.
const LOOK = '(;GM[1]FF[4]SZ[9];B[ee];W[gc];B[cg];W[cc];B[dc];W[cd];B[ge];W[gf]SL[ah][bh][ch][ai][bi][ci])';

await record('look', {
	files: { 'Look.md': '# A game\n\n```kifu\nview: full\n' + LOOK + '\n```\n' },
	panes: [{ path: 'Look.md', mode: 'source' }],
	autosave: 100,
	data: { revealPanel: false },
	setup: (page) => page.addStyleTag({ content: MENU_LOOK }),
}, async (page) => {
	const box = await page.locator('.kifu-svg').boundingBox();
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
	await sleep(300);
	await press(page, lockBtn(page));
	await sleep(700);
	const options = page.locator('.kifu-ctl .kifu-btn[aria-label^="This board\'s own look"]');
	for (const [option, value] of [['Coordinates', 'On'], ['Size', '150%'], ['Highlighted points', 'Diagonal stripes']]) {
		await press(page, options);
		await sleep(150);
		await showMenu(page);
		await sleep(350);
		await pickFromMenu(page, option, value);
		await sleep(1200);
	}
	const text = await page.evaluate(() => window.harness.views[0].data);
	for (const line of ['coords: on', 'scale: 150%', 'highlight: stripes']) if (!text.includes(`\n${line}\n`)) throw new Error(`look: no "${line}" in ${JSON.stringify(text)}`);
	await press(page, lockBtn(page));
	await sleep(1600);
});

// 9. The keys: the Keys page under Editing. One action given another key (the one that had it
// takes its old one: the labels' and the lines' keys as they were before 1.9.0), then the usual keys back.
await record('keys', {
	files: { 'Note.md': '' },
	panes: [],
	// (rows closer together than on the settings tab, for the page's first ten keys to show)
	setup: (page) => page.addStyleTag({ content: '.setting-item { padding: 5px 0 !important }' }).then(() => showSettings(page, 'Editing')),
}, async (page) => {
	await sleep(500);
	await press(page, page.locator('.setting-item.mod-navigable', { hasText: 'Keys' }), 12);
	await sleep(1300);
	const keyOf = (name) => page.locator('.setting-item:not(.setting-item-heading)', { hasText: name }).locator('button');
	await press(page, keyOf('Letters and numbers'));
	await sleep(900);
	await key(page, 'l', 1800);
	if ((await keyOf('Letters and numbers').textContent()) !== 'L' || (await keyOf('Line segments and arrows').textContent()) !== 'A') throw new Error('keys: L and A did not change places');
	await press(page, page.locator('.setting-item-heading button'));
	await sleep(1800);
	if ((await keyOf('Letters and numbers').textContent()) !== 'A') throw new Error('keys: the usual keys did not come back');
});

// 10. The last move: a ring round its stone, on the board at rest; stepping back, then into a
// variation, whose moves are numbered from 1; Esc, and the board is at rest again. (The game rests
// on a black stone, whose ring shows best.)
const VARIED = '(;GM[1]FF[4]SZ[9];B[ee];W[gc];B[cg];W[cc];B[dc];W[cd];B[ge](;W[gf];B[hf])(;W[ff];B[fg];W[gf]))';

await record('lastmove', {
	files: { 'Moves.md': '# A game\n\n```kifu\nview: full\nscale: 190%\n' + VARIED + '\n```\n' },
	panes: [{ path: 'Moves.md', mode: 'source' }],
	data: { revealPanel: false },
}, async (page) => {
	await page.locator('.kifu').first().evaluate((e) => e.focus());
	await sleep(1500);
	await key(page, 'ArrowLeft', 1200);
	await key(page, 'ArrowDown', 1400);
	await key(page, 'ArrowRight', 1100);
	await key(page, 'ArrowRight', 1700);
	const numbers = await page.locator('.kifu-svg .kifu-text').allTextContents();
	if (numbers.sort().join() !== '1,2,3') throw new Error(`lastmove: the variation is numbered ${numbers.join()}`);
	await key(page, 'Escape', 1800);
});

// Obsidian's command palette, which the stand-in does not have: one like it is drawn (app.css
// values, the default light theme), listing the plugin's commands as Obsidian names them.
const PALETTE_LOOK = `
	.fake-prompt { position: fixed; z-index: 95; left: 50%; top: 84px; transform: translateX(-50%); width: 448px; display: flex; flex-direction: column;
		background: #fff; border: 1px solid #d4d4d4; border-radius: 12px; overflow: hidden; color: #222; font-size: 15px; line-height: 1.5;
		box-shadow: 0px 1.8px 7.3px rgba(0,0,0,.071), 0px 6.3px 24.7px rgba(0,0,0,.112), 0px 30px 90px rgba(0,0,0,.2) }
	.fake-prompt .prompt-input { display: flex; align-items: center; height: 40px; padding: 0 24px; border-bottom: 1px solid #f6f6f6; white-space: pre }
	.fake-prompt .prompt-input.is-empty .q { color: #ababab }
	.fake-prompt .caret { order: 1; width: 1px; height: 19px; background: #222 }
	.fake-prompt .prompt-input.is-empty .caret { order: -1 }
	.fake-prompt .prompt-results { padding: 12px; max-height: 232px; overflow: hidden }
	.fake-prompt .suggestion-item { padding: 6px 12px; border-radius: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis }
	.fake-prompt .suggestion-item.is-selected { background: rgba(0,0,0,.067) }
	.fake-prompt .suggestion-highlight { font-weight: 700 }
	.fake-prompt .prompt-instructions { display: flex; justify-content: center; gap: 12px; padding: 8px; font-size: 12px; color: #5c5c5c; border-top: 1px solid #f6f6f6 }
	.fake-prompt .prompt-instructions b { font-weight: 600; margin-right: 4px }`;

/**
 * Run one of the plugin's commands as from the command palette: Ctrl+P, a few letters typed
 * (the list narrows to the commands that have them), down to the command, Enter.
 */
async function palette(page, typed, id) {
	await page.evaluate(() => {
		window.__cap('Ctrl+P');
		const all = window.harness.app._commands.map((c) => ({ id: c.id, name: 'Kifu: ' + c.name }));
		const el = (parent, tag, cls, text = '') => {
			const e = document.createElement(tag);
			e.className = cls;
			e.textContent = text;
			parent.appendChild(e);
			return e;
		};
		const box = el(document.body, 'div', 'fake-prompt');
		const input = el(box, 'div', 'prompt-input');
		const q = el(input, 'span', 'q');
		el(input, 'span', 'caret');
		const results = el(box, 'div', 'prompt-results');
		const foot = el(box, 'div', 'prompt-instructions');
		for (const [k, what] of [['↑↓', 'to navigate'], ['↵', 'to use'], ['esc', 'to dismiss']]) el(el(foot, 'span', ''), 'b', '', k).after(what);
		let shown = [];
		const select = (i) => [...results.children].forEach((r, k) => r.classList.toggle('is-selected', k === i));
		window.__palette = {
			type(text) {
				input.classList.toggle('is-empty', !text);
				q.textContent = text || 'Select a command...';
				shown = all.filter((c) => c.name.toLowerCase().includes(text.toLowerCase()));
				results.replaceChildren();
				for (const c of shown) {
					const row = el(results, 'div', 'suggestion-item');
					const at = text ? c.name.toLowerCase().indexOf(text.toLowerCase()) : -1;
					if (at < 0) row.textContent = c.name;
					else {
						row.append(c.name.slice(0, at));
						el(row, 'span', 'suggestion-highlight', c.name.slice(at, at + text.length));
						row.append(c.name.slice(at + text.length));
					}
				}
				select(0);
				return shown.map((c) => c.id);
			},
			select,
			close: () => box.remove(),
		};
		window.__palette.type('');
	});
	await sleep(900);
	let ids = [];
	for (let i = 1; i <= typed.length; i++) {
		ids = await page.evaluate((text) => window.__palette.type(text), typed.slice(0, i));
		await sleep(170);
	}
	const at = ids.indexOf(id);
	if (at < 0) throw new Error(`palette: "${typed}" does not list ${id}: ${ids.join()}`);
	await sleep(600);
	for (let k = 1; k <= at; k++) {
		await page.evaluate((k) => { window.__cap('↓'); window.__palette.select(k); }, k);
		await sleep(500);
	}
	await sleep(400);
	await page.evaluate((id) => {
		window.__cap('Enter');
		window.__palette.close();
		window.harness.app._commands.find((c) => c.id === id).callback();
	}, id);
}

/** A button of the tools shown under a row of boards. */
const rowTool = (page, title) => page.locator(`.kifu-row-tools:not([hidden]) .kifu-tools .kifu-btn[aria-label^="${title}"]`);
const text = (page) => page.evaluate(() => window.harness.views[0].data);

// 11. Boards side by side: the button under the lock of an unlocked board puts an empty board
// beside it (both drawn smaller, to fit the note); a few stones set up on it with the tools under the row.
await record('side', {
	files: { 'Side.md': '# A game\n\n```kifu\nview: full\nscale: 150%\n' + SMALL + '\n```\n' },
	panes: [{ path: 'Side.md', mode: 'source' }],
	autosave: 100,
	data: { revealPanel: false },
}, async (page) => {
	const box = await page.locator('.kifu-svg').boundingBox();
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
	await sleep(300);
	await press(page, lockBtn(page));
	await sleep(900);
	await press(page, page.locator('.kifu-ctl .kifu-btn[aria-label="Add a board beside"]'));
	await sleep(1500);
	await press(page, rowTool(page, 'Black stone'));
	await sleep(300);
	for (const pt of ['cc', 'cd', 'dc']) await tap(page, 1, pt);
	await sleep(300);
	await press(page, rowTool(page, 'White stone'));
	await sleep(300);
	for (const pt of ['dd', 'ed', 'de']) await tap(page, 1, pt);
	await sleep(900);
	const now = await text(page);
	if (!now.includes('\n---\n') || !/AB\[cc\]\[dc\]\[cd\]AW\[dd\]\[ed\]\[de\]|AB(\[..\]){3}AW(\[..\]){3}/.test(now)) throw new Error('side: ' + JSON.stringify(now));
	await press(page, lockBtn(page, 1));
	await sleep(700);
	await press(page, lockBtn(page, 0));
	await sleep(1500);
});

// 12. "Duplicate board beside as starting position": the end of the game as a board of its own,
// its stones without their numbers, and a few moves played on from there.
await record('duplicate', {
	files: { 'Game.md': '# A game\n\n```kifu\nnumbers: on\nview: full\nscale: 150%\n' + SMALL + '\n```\n' },
	panes: [{ path: 'Game.md', mode: 'source' }],
	autosave: 100,
	data: { revealPanel: false },
	setup: (page) => page.addStyleTag({ content: PALETTE_LOOK }),
}, async (page) => {
	await page.locator('.kifu').first().evaluate((e) => e.focus());
	await sleep(900);
	await palette(page, 'dupl', 'duplicate-board-beside');
	await sleep(1700);
	const now = await text(page);
	if (!now.includes('\n---\n') || !now.includes('AB[') || (await page.locator('.kifu-svg').count()) !== 2) throw new Error('duplicate: ' + JSON.stringify(now));
	for (const pt of ['ff', 'fg', 'eg']) {
		await tap(page, 1, pt);
		await sleep(500);
	}
	await sleep(1200);
});

// 13. Flipping and turning: a corner fight turned a quarter clockwise, then flipped left to right.
const CORNER = '(;GM[1]FF[4]SZ[9];B[gc];W[gd];B[fd];W[ge];B[hd];W[fe];B[ed]LB[he:a])';

await record('turn', {
	files: { 'Corner.md': '# A corner\n\n```kifu\nnumbers: on\nview: full\nscale: 190%\n' + CORNER + '\n```\n' },
	panes: [{ path: 'Corner.md', mode: 'source' }],
	autosave: 100,
	data: { revealPanel: false },
	setup: (page) => page.addStyleTag({ content: PALETTE_LOOK }),
}, async (page) => {
	await page.locator('.kifu').first().evaluate((e) => e.focus());
	await sleep(1100);
	await palette(page, 'rot', 'rotate-board-clockwise');
	await sleep(1900);
	if (!(await text(page)).includes(';B[gg];W[fg];B[ff];W[eg];B[fh];W[ef];B[fe]LB[eh:a]')) throw new Error('turn: ' + JSON.stringify(await text(page)));
	await palette(page, 'flip', 'flip-board-horizontally');
	await sleep(1900);
	if (!(await text(page)).includes(';B[cg];W[dg];B[df];W[eg];B[dh];W[ef];B[de]LB[eh:a]')) throw new Error('turn: ' + JSON.stringify(await text(page)));
});

await browser.close();
for (const f of readdirSync(docs)) console.log(f);
