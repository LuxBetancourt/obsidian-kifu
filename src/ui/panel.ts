/** The sidebar panel: the move tree of the board in use, and the comment on the current move. */

import { Component, ItemView, Menu, ViewStateResult, WorkspaceLeaf } from 'obsidian';
import type KifuPlugin from '../main';
import { VIEW_TYPE } from '../config';
import { pointName } from '../options';
import { shownColor, shownSize, swapWords, toShown } from '../orient';
import type { Session } from '../session';
import { nodeMark } from '../session';
import { SgfNode, getMove, getText, pathTo } from '../sgf';
import { STRIDE, TreeLayout, layoutLine, layoutTree } from '../tree';
import { clear, el, icon, iconButton, renderComment, setIcon, svg } from './dom';
import { toolKey } from './boardview';
import { GameInfoPrompt } from './gameinfo';
import { t } from '../i18n';

/** Size of one tree cell, and of the stones in it. */
const CELL = 26;
const RAD = 9;
const PAD = 6;
/** Beyond this many moves the numbers are left out to keep drawing instant. */
const MAX_LABELS = 3000;

const dot = (cx: number, cy: number, r: number): string => `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;

// Members are #private: see the note in boardview.ts.
export class TreePanel extends ItemView {
	#plugin: KifuPlugin;
	#session: Session | null = null;
	#empty!: HTMLElement;
	#main!: HTMLElement;
	#pos!: HTMLElement;
	#game!: HTMLElement;
	#gameText!: HTMLElement;
	#treeBox!: HTMLElement;
	#treeSvg!: SVGSVGElement;
	#ring!: SVGCircleElement;
	/** The flag over the position a "move:" line opens the board at, and the halo under it. */
	#flag!: SVGPathElement;
	#flagHalo!: SVGPathElement;
	#info!: HTMLElement;
	#text!: HTMLElement;
	#comment!: HTMLTextAreaElement;
	/** The comment's part of the panel, and its height when one was chosen by dragging the line above it (null: as tall as it needs). */
	#foot: HTMLElement | null = null;
	#footHeight: number | null = null;
	#btn: Record<string, HTMLButtonElement> = {};
	#layout: TreeLayout | null = null;
	#layoutKey = '';
	#commentNode: SgfNode | null = null;
	/** The rendered-comment child (markdown), and the text it was last rendered from. */
	#textComp: Component | null = null;
	#shownMd: string | null = null;
	#onChange = (): void => this.#update();

	constructor(leaf: WorkspaceLeaf, plugin: KifuPlugin) {
		super(leaf);
		this.#plugin = plugin;
		this.navigation = false;
	}

	getViewType(): string {
		return VIEW_TYPE;
	}

	getDisplayText(): string {
		return t('Move tree');
	}

	getIcon(): string {
		return 'kifu-tree';
	}

	async onOpen(): Promise<void> {
		const root = this.contentEl;
		clear(root);
		root.classList.add('kifu-panel');
		this.#empty = el(root, 'div', 'kifu-p-empty', t('Click a board in a note to see its moves here.'));
		const main = (this.#main = el(root, 'div', 'kifu-p-main'));
		main.tabIndex = 0;

		const nav = el(main, 'div', 'kifu-p-nav');
		const act = (fn: (s: Session) => void) => () => {
			if (this.#session) fn(this.#session);
		};
		this.#btn.first = iconButton(nav, 'first', t('First position'), act((s) => s.first()));
		this.#btn.prev = iconButton(nav, 'prev', t('Previous move'), act((s) => s.prev()));
		this.#pos = el(nav, 'span', 'kifu-p-pos');
		this.#btn.next = iconButton(nav, 'next', t('Next move'), act((s) => s.next()));
		this.#btn.last = iconButton(nav, 'last', t('End of this line'), act((s) => s.last()));
		el(nav, 'span', 'kifu-p-gap');
		this.#btn.reveal = iconButton(nav, 'eye', t('Show the saved lines'), act((s) => s.setReveal(!s.reveal)));
		this.#btn.reset = iconButton(nav, 'reset', t('Back to the starting position'), act((s) => s.reset()));
		this.#btn.lock = iconButton(nav, 'lock', t('Unlock to edit'), act((s) => this.#plugin.toggleLock(s)));

		// the game's heading (players, result…), and while editing a button to change it all
		this.#game = el(main, 'div', 'kifu-p-game');
		this.#gameText = el(this.#game, 'span', 'kifu-p-game-text');
		this.#btn.info = iconButton(this.#game, 'info', t('Game info: players, ranks, komi, result…'), act((s) => {
			new GameInfoPrompt(this.app, s.gameInfo(), (info) => s.setGameInfo(info)).open();
		}));
		this.#treeBox = el(main, 'div', 'kifu-p-tree');
		this.#treeSvg = svg(this.#treeBox, 'svg', { class: 'kifu-t' });
		this.#treeSvg.addEventListener('click', (ev) => this.#onTreeClick(ev));
		this.#treeSvg.addEventListener('contextmenu', (ev) => this.#onTreeMenu(ev));

		this.#makeSplit(el(main, 'div', 'kifu-p-split'));
		const foot = (this.#foot = el(main, 'div', 'kifu-p-foot'));
		this.#applyFoot();
		this.#info = el(foot, 'div', 'kifu-p-info');
		this.#text = el(foot, 'div', 'kifu-p-text');
		this.#comment = el(foot, 'textarea', 'kifu-p-comment');
		this.#comment.placeholder = t('Comment on this position…');
		this.#comment.addEventListener('input', () => this.#session?.setComment(this.#comment.value));
		// (the board shows the comment as plain text while it is typed, and as markdown again now)
		this.#comment.addEventListener('blur', () => this.#session?.doneTyping());

		main.addEventListener('keydown', (ev) => this.#onKey(ev));
		this.setSession(this.#plugin.activeSession);
	}

	async onClose(): Promise<void> {
		this.setSession(null);
	}

	/** The language was changed in the settings: the panel is made again, in it, and its tab named again. */
	relabel(): void {
		if (!this.#main) return; // (not open yet)
		this.#layoutKey = '';
		this.#commentNode = null;
		void this.onOpen();
		(this.leaf as WorkspaceLeaf & { updateHeader?: () => void }).updateHeader?.();
	}

	/** (what the workspace keeps of the panel: the comment's height, once it was chosen) */
	getState(): Record<string, unknown> {
		const state = super.getState();
		if (this.#footHeight !== null) state.commentHeight = this.#footHeight;
		return state;
	}

	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		const h = (state as { commentHeight?: unknown } | null)?.commentHeight;
		if (typeof h === 'number' && h > 0) this.#setFoot(h);
		await super.setState(state, result);
	}

	/**
	 * The line between the tree and the comment: drag it to give the comment more room or
	 * less; the tree keeps the rest, never less than its least (when the panel is short, the
	 * comment gives way first). A double click goes back to the comment's own size, as tall as
	 * it needs. The height chosen is kept with the workspace, so it is there after a restart.
	 */
	#makeSplit(split: HTMLElement): void {
		split.setAttribute('role', 'separator');
		split.setAttribute('aria-orientation', 'horizontal');
		split.setAttribute('aria-label', t('Drag to resize the comment (double-click: its own size)'));
		let drag: { id: number; y: number; h: number; max: number; moved: boolean } | null = null;
		split.addEventListener('pointerdown', (ev) => {
			const foot = this.#foot;
			if (ev.button !== 0 || !foot) return;
			// (no text is selected, and the keyboard stays where it is: in the comment box, say)
			ev.preventDefault();
			const h = foot.getBoundingClientRect().height;
			const room = this.#treeBox.getBoundingClientRect().height - (parseFloat(getComputedStyle(this.#treeBox).minHeight) || 0);
			drag = { id: ev.pointerId, y: ev.clientY, h, max: h + Math.max(0, room), moved: false };
			split.setPointerCapture(ev.pointerId);
		});
		split.addEventListener('pointermove', (ev) => {
			if (!drag || ev.pointerId !== drag.id) return;
			const dy = drag.y - ev.clientY;
			// (a click, or the first of a double click, is not a drag)
			if (!drag.moved && Math.abs(dy) < 3) return;
			drag.moved = true;
			split.addClass('is-dragging');
			this.#setFoot(Math.max(this.#footLeast(), Math.min(drag.max, drag.h + dy)));
		});
		const end = (ev: PointerEvent): void => {
			if (!drag || ev.pointerId !== drag.id) return;
			const moved = drag.moved;
			drag = null;
			split.removeClass('is-dragging');
			if (split.hasPointerCapture(ev.pointerId)) split.releasePointerCapture(ev.pointerId);
			if (!moved) return;
			this.app.workspace.requestSaveLayout();
			// (the current move kept in sight in a tree that may have shrunk)
			this.#update();
		};
		split.addEventListener('pointerup', end);
		split.addEventListener('pointercancel', end);
		split.addEventListener('dblclick', () => {
			if (this.#footHeight === null) return;
			this.#setFoot(null);
			this.app.workspace.requestSaveLayout();
		});
	}

	/** The least the comment can be given: its line about the move, with its padding. */
	#footLeast(): number {
		const foot = this.#foot;
		if (!foot) return 0;
		const cs = getComputedStyle(foot);
		return parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + parseFloat(cs.borderTopWidth) + this.#info.offsetHeight;
	}

	#setFoot(h: number | null): void {
		this.#footHeight = h === null ? null : Math.round(h);
		this.#applyFoot();
	}

	#applyFoot(): void {
		const foot = this.#foot;
		if (!foot) return;
		foot.toggleClass('is-sized', this.#footHeight !== null);
		if (this.#footHeight === null) foot.style.removeProperty('--kifu-foot-h');
		else foot.style.setProperty('--kifu-foot-h', `${this.#footHeight}px`);
	}

	setSession(s: Session | null): void {
		if (s !== this.#session) {
			this.#session?.off(this.#onChange);
			// (a click on another board keeps the keyboard in the comment box: the box is no
			// longer this board's, so its typing is over)
			this.#session?.doneTyping();
			this.#session = s;
			s?.on(this.#onChange);
			this.#layoutKey = '';
			this.#commentNode = null;
		}
		if (this.#main) this.#update();
	}

	#onKey(ev: KeyboardEvent): void {
		const s = this.#session;
		// (in the comment box every key is the text's own, undo included)
		if (!s || ev.target === this.#comment || ev.altKey) return;
		if (ev.ctrlKey || ev.metaKey) {
			// Undo and redo: the board's while it is unlocked, a step back or forth otherwise.
			// Either way they are taken here, or the browser would undo something in the note.
			const key = ev.key.toLowerCase();
			const undo = key === 'z' && !ev.shiftKey;
			const redo = (key === 'z' && ev.shiftKey) || key === 'y';
			if (!undo && !redo) return;
			if (s.edit && undo) s.undo();
			else if (s.edit) s.redo();
			else if (undo) s.stepBack();
			else s.stepForth();
			ev.preventDefault();
			ev.stopPropagation();
			return;
		}
		switch (ev.key) {
			case 'ArrowLeft':
				s.prev();
				break;
			case 'ArrowRight':
				s.next();
				break;
			case 'ArrowUp':
				s.sibling(-1);
				break;
			case 'ArrowDown':
				s.sibling(1);
				break;
			case 'Home':
				s.first();
				break;
			case 'End':
				s.last();
				break;
			case 'Escape':
				if (s.edit) this.#plugin.toggleLock(s);
				else if (s.moved) s.reset();
				else return;
				break;
			case 'Delete':
			case 'Backspace':
				// unlocked: the current move goes, and what follows it (one press, one move)
				if (!s.edit) return;
				if (!ev.repeat) s.deleteNode();
				break;
			case 'Enter':
				// locked: unlock, as on the board (a button that has the keyboard keeps its own Enter)
				if (s.edit || s.onlyRead || ev.target !== this.#main) return;
				if (!ev.repeat) this.#plugin.toggleLock(s);
				break;
			default:
				// unlocked: the keys of the tools and of the board's buttons, as on the board itself
				if (!s.edit || !toolKey(s, ev, this.#plugin.settings.keys)) return;
		}
		ev.preventDefault();
		ev.stopPropagation();
	}

	/** The node drawn under a point of the tree, if any. */
	#nodeAt(ev: MouseEvent): SgfNode | null {
		if (!this.#layout) return null;
		const box = this.#treeSvg.getBoundingClientRect();
		const col = Math.floor((ev.clientX - box.left - PAD) / CELL);
		const row = Math.floor((ev.clientY - box.top - PAD) / CELL);
		return this.#layout.cells.get(row * STRIDE + col) ?? null;
	}

	#onTreeClick(ev: MouseEvent): void {
		const s = this.#session;
		if (!s) return;
		const node = this.#nodeAt(ev);
		if (node) s.goto(node);
		this.#main.focus({ preventScroll: true });
	}

	/**
	 * A right-click on a move: what the toolbar does to the current move, done to this
	 * one (the board goes there first, so what is acted on is what is shown). The
	 * editing items are always listed, so the menu has one shape, but they can be used
	 * only while the board is unlocked (and never on a move that is not saved): locked,
	 * they are greyed out, which says what unlocking would allow.
	 */
	#onTreeMenu(ev: MouseEvent): void {
		const s = this.#session;
		if (!s) return;
		const node = this.#nodeAt(ev);
		if (!node) return;
		ev.preventDefault();
		const menu = new Menu();
		const here = (): void => {
			if (s.cur !== node) s.goto(node);
		};
		menu.addItem((i) => i.setTitle(t('Go here')).setIcon('lucide-crosshair').onClick(() => here()));
		const can = s.edit && !node.temp;
		const own = node.props.TE ? 'correct' : node.props.BM ? 'incorrect' : null;
		const isMove = node !== s.root;
		// (promoting and the start switch go by the current move: look from this node's place)
		let promotable = false;
		for (let n = node; n.parent; n = n.parent) if (n.parent.children.indexOf(n) > 0) promotable = true;
		const isStart = s.hasStart && node === s.home;
		menu.addSeparator();
		menu.addItem((i) =>
			i.setTitle(t('Mark line correct')).setIcon('lucide-check').setChecked(own === 'correct').setDisabled(!can || !isMove).onClick(() => {
				here();
				s.mark('correct');
			}),
		);
		menu.addItem((i) =>
			i.setTitle(t('Mark line incorrect')).setIcon('lucide-x').setChecked(own === 'incorrect').setDisabled(!can || !isMove).onClick(() => {
				here();
				s.mark('incorrect');
			}),
		);
		menu.addItem((i) =>
			i.setTitle(t('Move variation up')).setIcon('lucide-arrow-up').setDisabled(!can || !promotable).onClick(() => {
				here();
				s.promote();
			}),
		);
		menu.addItem((i) =>
			i.setTitle(t('Open the board here')).setIcon('lucide-flag').setChecked(isStart).setDisabled(!can).onClick(() => {
				here();
				s.toggleStart();
			}),
		);
		menu.addSeparator();
		menu.addItem((i) =>
			i.setTitle(t('Edit comment')).setIcon('lucide-message-square').setDisabled(!can).onClick(() => {
				here();
				this.#comment.focus();
			}),
		);
		menu.addItem((i) =>
			i.setTitle(t('Delete this move and what follows')).setIcon('lucide-trash-2').setDisabled(!can || !isMove).onClick(() => {
				here();
				s.deleteNode();
			}),
		);
		menu.showAtMouseEvent(ev);
	}

	/* ----------------------------------------------------------------- render */

	#update(): void {
		const s = this.#session;
		const usable = !!s && s.ready && !s.error;
		this.#empty.hidden = usable;
		this.#main.hidden = !usable;
		if (!s || !usable) return;

		const pos = s.position();
		this.#pos.textContent = pos.moveNo ? t('Move {n}', { n: pos.moveNo }) : t('Start');
		this.#btn.first.disabled = this.#btn.prev.disabled = !s.cur.parent;
		this.#btn.next.disabled = this.#btn.last.disabled = !s.cur.children.length;
		this.#btn.reset.disabled = s.edit || !s.moved;
		// (only a problem that is being solved has anything to keep out of sight)
		const secretive = this.#plugin.settings.hideAnswers && !s.edit && s.problem;
		this.#btn.reveal.hidden = !secretive;
		this.#btn.reveal.classList.toggle('is-active', secretive && s.reveal);
		this.#btn.reveal.setAttribute('aria-label', s.reveal ? t('Hide the saved lines again') : t('Show the saved lines'));
		setIcon(this.#btn.lock.firstChild as SVGSVGElement, s.edit ? 'unlock' : 'lock');
		this.#btn.lock.setAttribute('aria-label', s.edit ? t('Lock (stop editing)') : t('Unlock to edit'));
		this.#btn.lock.classList.toggle('is-active', s.edit);
		this.#btn.lock.hidden = !s.edit && s.onlyRead;

		const p = s.root.props;
		const who = (name: string, rank: string) => {
			const n = getText(s.root, name);
			const r = getText(s.root, rank);
			return n ? n + (r ? ` (${r})` : '') : '';
		};
		const players = [who('PB', 'BR'), who('PW', 'WR')].filter(Boolean).join(' – ');
		const title = [getText(s.root, 'GN'), players, p.RE ? getText(s.root, 'RE') : ''].filter(Boolean).join(' · ');
		this.#gameText.textContent = title || t('No game info yet');
		this.#gameText.classList.toggle('is-empty', !title);
		this.#game.hidden = !title && !s.edit;
		this.#btn.info.hidden = !s.edit;

		this.#drawTree(s);
		this.#drawInfo(s);
	}

	#drawTree(s: Session): void {
		// While a problem is being solved only the line that is on the board is drawn.
		const concealed = s.concealed;
		// (a randomized board shows its stones recoloured while locked, as recorded while editing)
		const o = s.orientation;
		const key = (concealed ? `line ${s.rev}` : `${s.treeRev}`) + (o?.swap ? ' swapped' : '');
		const x = (col: number) => PAD + col * CELL + CELL / 2;
		const y = (row: number) => PAD + row * CELL + CELL / 2;
		if (key !== this.#layoutKey || !this.#layout || !this.#layout.at.has(s.root)) {
			this.#layoutKey = key;
			const L = (this.#layout = concealed ? layoutLine(pathTo(s.cur)) : layoutTree(s.root));
			const g = this.#treeSvg;
			clear(g);
			const width = PAD * 2 + L.cols * CELL;
			const height = PAD * 2 + L.rows * CELL;
			g.setAttribute('width', String(width));
			g.setAttribute('height', String(height));
			g.setAttribute('viewBox', `0 0 ${width} ${height}`);
			let edges = '';
			let black = '';
			let white = '';
			let tblack = '';
			let twhite = '';
			let other = '';
			let notes = '';
			const labels = L.count <= MAX_LABELS;
			const texts = svg(g, 'g'); // moved to the end below
			const halos = svg(g, 'g'); // (these two too)
			const badges = svg(g, 'g');
			// Walk the tree, counting moves as we go. A variation counts its own from 1 where it
			// leaves the main line, and a variation of it carries the count on: each node takes
			// along what is taken off (the number where its line left the main line), unless the
			// file numbers the line itself (MN). As Session.variationBase, for the board.
			const ownCount = !s.problem;
			const stack: [SgfNode, number, number, boolean][] = [[s.root, 0, 0, true]];
			while (stack.length) {
				const [n, before, taken, main] = stack.pop() as [SgfNode, number, number, boolean];
				let off = taken;
				const at = L.at.get(n) as number;
				const col = at % STRIDE;
				const row = Math.floor(at / STRIDE);
				const cx = x(col);
				const cy = y(row);
				if (n.parent) {
					const pa = L.at.get(n.parent) as number;
					const pc = pa % STRIDE;
					const pr = Math.floor(pa / STRIDE);
					edges += `M${x(pc)} ${y(pr)}`;
					if (col === pc) edges += `V${cy}`;
					else edges += (col - 1 > pc ? `H${x(col - 1)}` : '') + `L${cx} ${cy}`;
				}
				const m = getMove(n, s.w, s.h);
				let no = before;
				if (m) {
					const mn = parseInt(n.props.MN?.[0] ?? '');
					no = mn > 0 ? mn : before + 1;
					if (mn > 0) off = 0;
					const d = dot(cx, cy, RAD);
					const shown = shownColor(o, m.color);
					if (shown === 1) {
						if (n.temp) tblack += d;
						else black += d;
					} else if (n.temp) twhite += d;
					else white += d;
					if (labels) {
						const num = no - off;
						const numEl = svg(texts, 'text', {
							x: cx,
							y: cy + (num > 99 ? 3 : 3.6),
							class: `kifu-t-num ${shown === 1 ? 'kifu-t-on-b' : 'kifu-t-on-w'}${num > 99 ? ' is-small' : ''}`,
						});
						numEl.textContent = m.pass ? '–' : String(num);
					}
				} else {
					other += `M${cx} ${cy - 6}l6 6l-6 6l-6-6z`;
				}
				if (!n.temp) {
					const mk = concealed ? null : (nodeMark(n) ?? s.verdict(n));
					if (mk) {
						const bx = cx + RAD - 1;
						const by = cy - RAD + 1;
						const d = mk === 'correct' ? `M${bx - 3.5} ${by}l2.5 2.5l4.5-5` : `M${bx - 3} ${by - 3}l6 6M${bx + 3} ${by - 3}l-6 6`;
						svg(halos, 'path', { d, class: 'kifu-t-badge-halo' });
						svg(badges, 'path', { d, class: `kifu-t-badge is-${mk}` });
					}
					if (n.props.C && n.props.C[0]) notes += dot(cx + RAD + 1.5, cy + RAD - 2.5, 1.8);
				}
				for (let i = n.children.length - 1; i >= 0; i--) {
					const c = n.children[i];
					if (!L.at.has(c)) continue;
					// the first child goes on with this node's line; another leaves it, and if
					// that line is the main line, a variation begins: its moves count from 1
					const leaves = ownCount && main && i > 0;
					stack.push([c, no, leaves ? no : off, main && i === 0]);
				}
			}
			const add = (d: string, cls: string) => {
				if (d) svg(g, 'path', { d, class: cls });
			};
			g.insertBefore(svg(g, 'path', { d: edges, class: 'kifu-t-edge' }), g.firstChild);
			add(other, 'kifu-t-other');
			add(black, 'kifu-t-b');
			add(white, 'kifu-t-w');
			add(tblack, 'kifu-t-b is-temp');
			add(twhite, 'kifu-t-w is-temp');
			add(notes, 'kifu-t-note');
			g.appendChild(texts);
			this.#ring = svg(g, 'circle', { class: 'kifu-t-cur', r: RAD + 3 });
			// The ✓ and ✗ over the ring, each on a halo in the background colour: they sit at the
			// stone's upper right, just where the ring round the current move runs, and the ring
			// drawn over them cut a ✗ in half. (The halo also keeps them clear of a black stone.)
			g.appendChild(halos);
			g.appendChild(badges);
			// (the flag over a halo in the background colour, so it reads over the ring, an edge or a verdict)
			this.#flagHalo = svg(g, 'path', { class: 'kifu-t-flag-halo' });
			this.#flag = svg(g, 'path', { class: 'kifu-t-flag' });
		}
		// the position a "move:" line opens the board at: a little flag over it, at the
		// upper left (the ✓ and ✗ sit at the upper right, a comment's dot at the lower right)
		const home = s.hasStart ? this.#layout.at.get(s.home) : undefined;
		if (home === undefined) {
			this.#flagHalo.setAttribute('display', 'none');
			this.#flag.setAttribute('display', 'none');
		} else {
			// Where the ✓ and ✗ go, at the stone's upper right (a flagged move with a verdict
			// shows the flag; the verdict is in the board's caption). The pole's foot rests
			// on the ring that marks the current move, not inside it: they never cross.
			const bx = x(home % STRIDE) + RAD - 1;
			const by = y(Math.floor(home / STRIDE)) - RAD + 1;
			const d = `M${bx - 2.5} ${by + 3.5}v-8.5M${bx - 2.5} ${by - 5}h6l-1.5 2.5l1.5 2.5h-6`;
			this.#flagHalo.setAttribute('d', d);
			this.#flag.setAttribute('d', d);
			this.#flagHalo.removeAttribute('display');
			this.#flag.removeAttribute('display');
		}
		const at = this.#layout.at.get(s.cur);
		if (at === undefined) return;
		const cx = x(at % STRIDE);
		const cy = y(Math.floor(at / STRIDE));
		this.#ring.setAttribute('cx', String(cx));
		this.#ring.setAttribute('cy', String(cy));
		// keep the current move in sight
		const box = this.#treeBox;
		const m = CELL * 1.5;
		if (cy - m < box.scrollTop) box.scrollTop = Math.max(0, cy - m);
		else if (cy + m > box.scrollTop + box.clientHeight) box.scrollTop = cy + m - box.clientHeight;
		if (cx - m < box.scrollLeft) box.scrollLeft = Math.max(0, cx - m);
		else if (cx + m > box.scrollLeft + box.clientWidth) box.scrollLeft = cx + m - box.clientWidth;
	}

	#drawInfo(s: Session): void {
		const info = this.#info;
		clear(info);
		const n = s.cur;
		const m = getMove(n, s.w, s.h);
		// (on a randomized board: the colour and the point as the board shows them)
		const o = s.orientation;
		if (m) {
			const color = shownColor(o, m.color);
			el(info, 'span', `kifu-st ${color === 1 ? 'kifu-st-b' : 'kifu-st-w'}`);
			let where = t('pass');
			if (!m.pass) {
				const [x, y] = o ? toShown(o, m.x, m.y, s.w, s.h) : [m.x, m.y];
				where = pointName(x, y, o ? shownSize(o, s.w, s.h)[1] : s.h);
			}
			// (in a variation, its own count, as on the tree; the header above keeps the game's)
			const no = s.position().moveNo - (s.variationBase() ?? 0);
			el(info, 'span', 'kifu-p-move', color === 1 ? t('Black {n} · {point}', { n: no, point: where }) : t('White {n} · {point}', { n: no, point: where }));
		} else {
			el(info, 'span', 'kifu-p-move', n.parent ? t('Position') : t('Start'));
		}
		if (n.temp) el(info, 'span', 'kifu-p-temp', t('not saved'));
		const verdict = s.status() ?? (n.temp || s.concealed ? null : nodeMark(n));
		if (verdict) {
			const v = el(info, 'span', `kifu-verdict is-${verdict}`);
			icon(v, verdict === 'correct' ? 'check' : 'cross');
			v.appendChild(info.ownerDocument.createTextNode(verdict === 'correct' ? t('Correct') : t('Incorrect')));
		}

		const text = getText(n, 'C');
		const editing = s.edit && !n.temp;
		this.#comment.hidden = !editing;
		this.#text.hidden = editing || !text;
		if (editing) {
			const active = this.#comment.ownerDocument.activeElement === this.#comment;
			if (this.#commentNode !== n || (!active && this.#comment.value !== text)) this.#comment.value = text;
			this.#commentNode = n;
			this.#showComment(null, '');
		} else {
			this.#commentNode = null;
			this.#showComment(swapWords(o, text), s.notePath);
		}
	}

	/** Show the comment as rendered markdown ('' or null clears it); re-renders only on change. */
	#showComment(md: string | null, path: string): void {
		if (md === this.#shownMd) return;
		this.#shownMd = md;
		if (this.#textComp) {
			this.removeChild(this.#textComp);
			this.#textComp = null;
		}
		clear(this.#text);
		if (md) this.#textComp = renderComment(this.app, this, this.#text, md, path);
	}
}
