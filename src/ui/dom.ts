/** Tiny DOM helpers and the handful of line icons the plugin draws itself. */

import { App, Component, MarkdownRenderer } from 'obsidian';

const SVG_NS = 'http://www.w3.org/2000/svg';

export function el<K extends keyof HTMLElementTagNameMap>(
	parent: Node,
	tag: K,
	cls?: string,
	text?: string,
): HTMLElementTagNameMap[K] {
	// (Obsidian's helper: it makes the element in the parent's own window, popouts included)
	const e = parent.createEl(tag, cls ? { cls: cls.split(' ').filter(Boolean) } : undefined);
	if (text !== undefined) e.textContent = text;
	return e;
}

/** An SVG element with its attributes, not yet in the tree. */
export function svgNode<K extends keyof SVGElementTagNameMap>(doc: Document, tag: K, attrs?: Record<string, string | number>): SVGElementTagNameMap[K] {
	const e = doc.createElementNS(SVG_NS, tag);
	if (attrs) for (const k in attrs) e.setAttribute(k, String(attrs[k]));
	return e;
}

export function svg<K extends keyof SVGElementTagNameMap>(
	parent: Node,
	tag: K,
	attrs?: Record<string, string | number>,
): SVGElementTagNameMap[K] {
	const e = svgNode(parent.ownerDocument as Document, tag, attrs);
	parent.appendChild(e);
	return e;
}

export function clear(node: Node): void {
	while (node.firstChild) node.removeChild(node.firstChild);
}

/**
 * Render a move comment as markdown into `host` (emptied first), under `owner`'s
 * lifecycle, with links resolved against `path`. Picture and file embeds are turned into
 * plain links first, so a comment can not pull a whole file or image into the panel.
 * Returns the child component; remove it from `owner` before rendering again.
 */
export function renderComment(app: App, owner: Component, host: HTMLElement, md: string, path: string): Component {
	clear(host);
	const comp = owner.addChild(new Component());
	const done = MarkdownRenderer.render(app, md.replace(/!(?=\[)/g, ''), host, path, comp);
	// A comment is usually one paragraph; unwrap it so the text flows inline, next to a
	// verdict in the caption or along the panel's line, rather than as a block of its own.
	void Promise.resolve(done).then(() => {
		const only = host.childElementCount === 1 ? host.firstElementChild : null;
		if (only && only.tagName === 'P') {
			while (only.firstChild) host.insertBefore(only.firstChild, only);
			only.remove();
		}
	});
	return comp;
}

const CIRCLE = 'M12 3.75a8.25 8.25 0 1 0 0 16.5a8.25 8.25 0 1 0 0-16.5z';
const ONE = 'M10.2 9.4l2.3-1.7v8.8';

/**
 * Icons on a 24 x 24 grid. Paths are separated by "|". A path is a line in the
 * button's text colour unless it starts with one of these:
 *   "*" filled in the text colour     "B" a black stone     "W" a white stone
 *   "b" a line drawn on a black stone  "w" a line drawn on a white stone
 */
const ICONS: Record<string, string> = {
	lock: 'M7 11h10a1.5 1.5 0 0 1 1.5 1.5v6A1.5 1.5 0 0 1 17 20H7a1.5 1.5 0 0 1-1.5-1.5v-6A1.5 1.5 0 0 1 7 11z|M8.5 11V8a3.5 3.5 0 0 1 7 0v3',
	unlock: 'M7 11h10a1.5 1.5 0 0 1 1.5 1.5v6A1.5 1.5 0 0 1 17 20H7a1.5 1.5 0 0 1-1.5-1.5v-6A1.5 1.5 0 0 1 7 11z|M8.5 11V7.5a3.5 3.5 0 0 1 6.7-1.4',
	reset: 'M4.5 12a7.5 7.5 0 1 0 7.5-7.5a7.5 7.5 0 0 0-5.3 2.2L4.5 9|M4.5 4.8V9h4.2',
	first: 'M17 6l-6 6l6 6|M7.5 6v12',
	prev: 'M14.5 6l-6 6l6 6',
	next: 'M9.5 6l6 6l-6 6',
	last: 'M7 6l6 6l-6 6|M16.5 6v12',
	check: 'M5 12.5l4.5 4.5L19 7.5',
	cross: 'M6.5 6.5l11 11|M17.5 6.5l-11 11',
	trash: 'M4.5 7h15|M9.5 7V4.5h5V7|M6.5 7l.8 12.5h9.4L17.5 7|M10 10.5v6|M14 10.5v6',
	up: 'M12 19V5.5|M6 11.5l6-6l6 6',
	undo: 'M8.5 6.5L4 11l4.5 4.5|M4 11h9.5a4.75 4.75 0 0 1 0 9.5H11',
	erase: 'M8.5 19.5l-4.2-4.2a1.5 1.5 0 0 1 0-2.1l8.5-8.5a1.5 1.5 0 0 1 2.1 0l4.8 4.8a1.5 1.5 0 0 1 0 2.1L11.8 19.5z|M9.2 8.7l6.1 6.1|M8.5 19.5h11',
	crop: 'M6.5 2.5v15h15|M2.5 6.5h15v15',
	TR: 'M12 5l7.8 13.5H4.2z',
	SQ: 'M5.5 5.5h13v13h-13z',
	CR: 'M12 4.5a7.5 7.5 0 1 0 0 15a7.5 7.5 0 1 0 0-15z',
	MA: 'M6 6l12 12|M18 6L6 18',
	label: 'M6.5 19L12 5l5.5 14|M8.7 13.5h6.6',
	// (a line between two points, an arrow to one, a hatched square, a half-veiled stone)
	line: 'M6.5 17.5L17.5 6.5|*M6.5 15.25a2.25 2.25 0 1 0 0 4.5a2.25 2.25 0 1 0 0-4.5z|*M17.5 4.25a2.25 2.25 0 1 0 0 4.5a2.25 2.25 0 1 0 0-4.5z',
	arrow: 'M5.5 18.5L14.4 9.6|*M19 5L12.1 7.3L16.7 11.9z',
	highlight: 'M4.5 4.5h15v15h-15z|M4.5 11.5l7-7|M4.5 19.5l15-15|M11.5 19.5l8-8',
	dim: 'M12 4.5a7.5 7.5 0 1 0 0 15a7.5 7.5 0 1 0 0-15z|*M12 4.5a7.5 7.5 0 0 1 0 15z',
	// (a point of the board with black's, or white's, territory on it; and a corner of the board with both, worked out)
	territoryB: 'M12 3.5v17|M3.5 12h17|BM8.75 8.75h6.5v6.5h-6.5z',
	territoryW: 'M12 3.5v17|M3.5 12h17|WM8.75 8.75h6.5v6.5h-6.5z',
	territory: 'M8 3.5v17|M16 3.5v17|M3.5 8h17|M3.5 16h17|BM5.5 5.5h5v5h-5z|WM13.5 13.5h5v5h-5z',
	// (a graduation cap: a problem is something to study. A ? in a circle read as help.)
	problem: 'M2.5 9.5L12 5l9.5 4.5L12 14z|M6.5 11.6v4.4c0 1.5 2.5 3 5.5 3s5.5-1.5 5.5-3v-4.4|M21.5 9.5v5',
	// (a board, and a + where the next one goes: add a board beside)
	beside: 'M3 6.5h9v11h-9z|M18 8.5v7|M14.5 12h7',
	// (three sliders: a board's own look)
	options: 'M4 7h9.5|M17.5 7H20|M15.5 5a2 2 0 1 0 0 4a2 2 0 1 0 0-4z|M4 12h2.5|M10.5 12H20|M8.5 10a2 2 0 1 0 0 4a2 2 0 1 0 0-4z|M4 17h7.5|M15.5 17H20|M13.5 15a2 2 0 1 0 0 4a2 2 0 1 0 0-4z',
	shuffle: 'M3.5 7h3.2c4.6 0 5.6 10 10.2 10h3.6|M3.5 17h3.2c1.7 0 2.9-1.4 3.9-3.2|M13.2 10.2C14.2 8.4 15.4 7 17.1 7h3.4|M18 4.5L20.5 7L18 9.5|M18 14.5L20.5 17L18 19.5',
	flag: 'M6.5 20.5v-17|M6.5 4.5h11l-2.5 4l2.5 4h-11',
	figure: 'M9.75 4.5l-2 15|M16.25 4.5l-2 15|M4.75 9.25h15|M4.25 14.75h15',
	play: 'M8 5.5v13l10.5-6.5z',
	info: 'M12 4.5a7.5 7.5 0 1 0 0 15a7.5 7.5 0 1 0 0-15z|M12 11v5.5|M12 7.6v.4',
	// (a ! in a circle, something to mind: info turned upside down)
	alert: 'M12 4.5a7.5 7.5 0 1 0 0 15a7.5 7.5 0 1 0 0-15z|M12 7.5v5.5|M12 16v.4',
	pass: 'M5.5 6.5l5.5 5.5l-5.5 5.5|M12.5 6.5l5.5 5.5l-5.5 5.5',
	pause: 'M8.5 5.5v13|M15.5 5.5v13',
	eye: 'M2.75 12c2.3-4.2 5.4-6.3 9.25-6.3s6.95 2.1 9.25 6.3c-2.3 4.2-5.4 6.3-9.25 6.3S5.05 16.2 2.75 12z|M12 9.2a2.8 2.8 0 1 0 0 5.6a2.8 2.8 0 1 0 0-5.6z',
	black: 'B' + CIRCLE,
	white: 'W' + CIRCLE,
	playB: 'B' + CIRCLE + '|b' + ONE,
	playW: 'W' + CIRCLE + '|w' + ONE,
};

const PART_CLASS: Record<string, string> = {
	'*': 'kifu-ic-fill',
	B: 'kifu-ic-black',
	W: 'kifu-ic-white',
	b: 'kifu-ic-on-black',
	w: 'kifu-ic-on-white',
};

export function icon(parent: Node, name: string): SVGSVGElement {
	const s = svg(parent, 'svg', { viewBox: '0 0 24 24', class: 'kifu-ic', 'aria-hidden': 'true' });
	setIcon(s, name);
	return s;
}

export function setIcon(s: SVGSVGElement, name: string): void {
	if (s.dataset.icon === name) return;
	s.dataset.icon = name;
	clear(s);
	for (const part of (ICONS[name] ?? '').split('|')) {
		const cls = PART_CLASS[part[0]];
		if (cls) svg(s, 'path', { d: part.slice(1), class: cls });
		else svg(s, 'path', { d: part });
	}
}

/** A small round button showing one icon. */
export function iconButton(parent: Node, name: string, title: string, onClick: (ev: MouseEvent) => void): HTMLButtonElement {
	const b = el(parent, 'button', 'kifu-btn');
	b.type = 'button';
	b.setAttribute('aria-label', title);
	icon(b, name);
	b.addEventListener('click', (ev) => {
		ev.preventDefault();
		onClick(ev);
	});
	// keep focus (and the editor's cursor) where it is
	b.addEventListener('mousedown', (ev) => ev.preventDefault());
	return b;
}

/** A small button showing a character or two instead of an icon (a label series in a palette). */
export function textButton(parent: Node, text: string, title: string, onClick: (ev: MouseEvent) => void): HTMLButtonElement {
	const b = el(parent, 'button', 'kifu-btn kifu-btn-text', text);
	b.type = 'button';
	b.setAttribute('aria-label', title);
	b.addEventListener('click', (ev) => {
		ev.preventDefault();
		onClick(ev);
	});
	// keep focus (and the editor's cursor) where it is
	b.addEventListener('mousedown', (ev) => ev.preventDefault());
	return b;
}

/** Tab icon for the move tree panel (addIcon wants a 100 x 100 drawing). */
export const TREE_ICON =
	'<g fill="none" stroke="currentColor" stroke-width="7" stroke-linecap="round">' +
	'<path d="M30 30v40M30 50l40 20"/><circle cx="30" cy="20" r="11" fill="currentColor"/>' +
	'<circle cx="30" cy="82" r="11"/><circle cx="72" cy="78" r="11"/></g>';
