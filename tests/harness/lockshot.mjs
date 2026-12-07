// The picture in the window that a first click on a locked board brings up after a fresh install
// (UnlockHint in main.ts): a board's upper right corner and the lock beside it, ringed, as the
// light and the dark theme show them. Run after a build, with ffmpeg on the PATH:
//   node tests/harness/lockshot.mjs
// It writes src/ui/lockshot.ts; build again to take the pictures in. (The PNGs, as the browser
// took them and made small, are left in tests/out/lockshot.)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { chromium, open, here, out, hover, lockBtn, sleep } from './lib.mjs';

// the whole board, with a few stones in its corner (put there, not played: a game would have a ▶
// under the lock)
const NOTE = { 'K.md': '# K\n\n```kifu\nview: full\n(;GM[1]SZ[19]AB[pd][qd][od]AW[qc][pc][ob])\n```\n' };
// what is shown around the lock, in CSS pixels (the picture is taken at twice that, for sharp screens)
const LEFT = 236;
const RIGHT = 20;
const ABOVE = 16;
const BELOW = 116;
const SCALE = 2;
// the ring around the lock: Obsidian's accent color in each theme (its default one)
const RING = { light: '#8a5cf5', dark: '#a68af9' };
const RING_SIZE = 36;

const dir = path.join(out, 'lockshot');
mkdirSync(dir, { recursive: true });
const browser = await chromium.launch();
const shots = {};
let size = null;
for (const theme of ['light', 'dark']) {
	const { page, errors } = await open(browser, { files: NOTE, live: ['K.md'], width: 900, height: 700, scale: SCALE, dark: theme === 'dark' });
	await sleep(300);
	// The buttons beside a board are made when the mouse first comes over it. Then the mouse goes
	// away (no stone about to be played under it, no frame around the block) and the lock stays as
	// the mouse shows it.
	await hover(page);
	await sleep(100);
	await page.mouse.move(1, 1);
	await page.addStyleTag({ content: '.kifu-ctl { opacity: 1 !important; transition: none !important }' });
	const lock = await lockBtn(page).boundingBox();
	await page.evaluate(([x, y, color, d]) => {
		const ring = document.createElement('div');
		ring.style.cssText = `position: fixed; z-index: 99; left: ${x - d / 2}px; top: ${y - d / 2}px; width: ${d}px; height: ${d}px;
			box-sizing: border-box; border: 2.5px solid ${color}; border-radius: 50%; pointer-events: none`;
		document.body.append(ring);
	}, [lock.x + lock.width / 2, lock.y + lock.height / 2, RING[theme], RING_SIZE]);
	await sleep(100);
	const clip = { x: Math.round(lock.x - LEFT), y: Math.round(lock.y - ABOVE), width: LEFT + Math.round(lock.width) + RIGHT, height: ABOVE + BELOW };
	size = { width: clip.width, height: clip.height };
	const raw = path.join(dir, theme + '-raw.png');
	await page.screenshot({ path: raw, clip });
	if (errors.length) console.log(theme, errors);
	await page.context().close();
	// A few dozen colors are all it has (black, white, greys, the ring): kept to a palette and stored
	// as lossless WebP, it is a quarter of the size the browser wrote (it goes into main.js).
	const flat = path.join(dir, theme + '.png');
	execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', raw, '-vf', 'split[a][b];[a]palettegen=max_colors=48:reserve_transparent=0[p];[b][p]paletteuse=dither=none', flat]);
	const small = path.join(dir, theme + '.webp');
	execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', flat, '-c:v', 'libwebp', '-lossless', '1', '-compression_level', '6', small]);
	shots[theme] = 'data:image/webp;base64,' + readFileSync(small).toString('base64');
	console.log(theme, readFileSync(raw).length, '->', readFileSync(small).length, 'bytes');
}
await browser.close();

const ts = `// Made by tests/harness/lockshot.mjs: run it again when the board or its lock looks different.
// Where the lock is, for the window a first click on a locked board brings up (UnlockHint in
// main.ts): a board's upper right corner, its lock ringed, in a light and a dark theme. The
// pictures are twice the size they are shown at (width and height here, in CSS pixels).
export const LOCK_SHOT = {
	width: ${size.width},
	height: ${size.height},
	light: '${shots.light}',
	dark: '${shots.dark}',
};
`;
writeFileSync(path.resolve(here, '../../src/ui/lockshot.ts'), ts);
console.log('wrote src/ui/lockshot.ts,', ts.length, 'bytes');
