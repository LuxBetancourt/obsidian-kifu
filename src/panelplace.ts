/**
 * Where the move tree panel opens: the right or the left sidebar, or a pane of its own beside
 * the note. And, once the board it was brought forward for is locked or its note closed, the
 * workspace put back the way it was before (a sidebar closed again, the tab that was on show
 * shown again, a pane made for it closed), unless it has been changed by hand since.
 */

import { Platform, Workspace, WorkspaceLeaf } from 'obsidian';
import { VIEW_TYPE } from './config';

export type TreePlace = 'right' | 'left' | 'main';

/*
 * Which tab of a group is on show, and showing another, are not in Obsidian's API. Its tab
 * groups have had these for years; each use is checked, and without them nothing is put back.
 */
interface Tabs {
	children: WorkspaceLeaf[];
	currentTab: number;
	selectTab(leaf: WorkspaceLeaf): void;
}

function tabsOf(leaf: WorkspaceLeaf): Tabs | null {
	const p = leaf.parent as unknown as Partial<Tabs> | null;
	return p && Array.isArray(p.children) && typeof p.currentTab === 'number' && typeof p.selectTab === 'function' ? (p as Tabs) : null;
}

/** The leaf on show in a leaf's tab group (null when that cannot be told). */
function shownTab(leaf: WorkspaceLeaf): WorkspaceLeaf | null {
	const t = tabsOf(leaf);
	return t ? (t.children[t.currentTab] ?? null) : null;
}

/** A sidebar (open or closed), as far as is used here. */
interface Dock {
	collapsed: boolean;
	collapse(): void;
}

/** What bringing the panel forward changed. */
interface Change {
	leaf: WorkspaceLeaf;
	/** A pane made for it beside the note (closed again), and the tab group it was put in. */
	made: unknown;
	/** The sidebar it is in, and whether that was closed before. */
	dock: Dock | null;
	wasCollapsed: boolean;
	/** The tab of its group that was on show before it. */
	tab: WorkspaceLeaf | null;
}

export class PanelPlace {
	#ws: Workspace;
	#change: Change | null = null;

	constructor(ws: Workspace) {
		this.#ws = ws;
	}

	/** The panel's leaf, wherever it is (moved by hand, it stays where it was put). */
	leaf(): WorkspaceLeaf | null {
		return this.#ws.getLeavesOfType(VIEW_TYPE)[0] ?? null;
	}

	/**
	 * Make sure the panel is open in `place` (beside the note: only when it is to be shown);
	 * with `reveal`, bring it forward, and with `remember`, keep what that changed for
	 * putBack(); with `focus`, give it the keyboard. `near`: the pane of the board it is for.
	 */
	async open(
		place: TreePlace,
		o: { focus: boolean; reveal: boolean; remember: boolean; near: WorkspaceLeaf | null; state?: Record<string, unknown> },
	): Promise<WorkspaceLeaf | null> {
		const ws = this.#ws;
		// (shown when it was asked for: nothing to put back afterwards)
		if (o.reveal && !o.remember) this.#change = null;
		let leaf = this.leaf();
		// (a phone has no room for a pane beside the note: its sidebar, a drawer, it is)
		const side = place === 'main' && Platform.isPhone ? 'right' : place;
		if (!leaf && side === 'main') {
			if (!o.reveal) return null;
			const base = o.near ?? ws.getMostRecentLeaf();
			if (!base) return null;
			leaf = ws.createLeafBySplit(base, 'vertical');
			await leaf.setViewState({ type: VIEW_TYPE, active: o.focus, state: o.state });
			narrow(base, leaf);
			// (the split made it the active pane. Unless it is to have the keyboard, the note stays
			// the one in use, and the keyboard where it was: with the board just unlocked.)
			if (o.focus) ws.setActiveLeaf(leaf, { focus: true });
			else ws.setActiveLeaf(base, { focus: false });
			if (o.remember) this.#change = { leaf, made: leaf.parent, dock: null, wasCollapsed: false, tab: null };
			return leaf;
		}
		if (!leaf) leaf = await ws.ensureSideLeaf(VIEW_TYPE, side === 'left' ? 'left' : 'right', { active: false, reveal: false, state: o.state });
		if (o.reveal) {
			const root = leaf.getRoot();
			const dock = root === ws.leftSplit || root === ws.rightSplit ? (root as unknown as Dock) : null;
			const shown = shownTab(leaf);
			const change: Change = {
				leaf,
				made: null,
				dock,
				wasCollapsed: !!dock?.collapsed,
				tab: shown !== leaf ? shown : null,
			};
			await ws.revealLeaf(leaf);
			// Kept only if something changed; and an earlier change not yet put back is the one
			// that says how things were before.
			const keep = o.remember && (change.wasCollapsed || change.tab !== null);
			if (keep && this.#change?.leaf !== leaf) this.#change = change;
		}
		if (o.focus) ws.setActiveLeaf(leaf, { focus: true });
		return leaf;
	}

	/**
	 * Put back what bringing the panel forward changed, unless it has been changed by hand since.
	 * Is the panel out of sight now (its pane closed, another tab shown over it, its sidebar closed)?
	 */
	putBack(): boolean {
		const c = this.#change;
		this.#change = null;
		if (!c) return false;
		const { leaf } = c;
		if (!this.#ws.getLeavesOfType(VIEW_TYPE).includes(leaf)) return false; // closed since
		if (c.made) {
			// the pane made for it: closed, if it is where it was put
			if (leaf.parent !== c.made) return false;
			leaf.detach();
			return true;
		}
		// another tab chosen, the sidebar closed, the panel moved: all left as it is
		if (shownTab(leaf) !== leaf) return false;
		if (c.dock && (c.dock.collapsed || (leaf.getRoot() as unknown) !== c.dock)) return false;
		const tabs = tabsOf(leaf);
		let hidden = false;
		if (c.tab && tabs?.children.includes(c.tab)) {
			tabs.selectTab(c.tab);
			hidden = true;
		}
		if (c.dock && c.wasCollapsed) {
			c.dock.collapse();
			hidden = true;
		}
		return hidden;
	}

	/**
	 * The setting changed: the panel goes to its new place, with its own state (the comment's
	 * height). On show before, it is on show there; else it waits there (beside the note: it is
	 * made when next shown).
	 */
	async move(place: TreePlace): Promise<void> {
		const leaves = this.#ws.getLeavesOfType(VIEW_TYPE);
		const old = leaves[0];
		if (!old) return;
		const root = old.getRoot() as unknown;
		const dock = root === this.#ws.leftSplit || root === this.#ws.rightSplit ? (root as Dock) : null;
		const shown = shownTab(old) === old && !dock?.collapsed;
		const state = old.getViewState().state;
		this.#change = null;
		for (const l of leaves) l.detach();
		await this.open(place, { focus: false, reveal: shown, remember: false, near: null, state });
	}
}

/**
 * A pane made beside the note gets a third of the room rather than half, when the two are
 * alone side by side. (The sizes of panes are not in Obsidian's API either: each is checked.)
 */
function narrow(note: WorkspaceLeaf, panel: WorkspaceLeaf): void {
	type Sized = { dimension?: number | null; setDimension?: (d: number | null) => void; parent?: { children?: unknown[] } | null };
	const a = note.parent as unknown as Sized | null;
	const b = panel.parent as unknown as Sized | null;
	if (!a || !b || a === b || typeof a.setDimension !== 'function' || typeof b.setDimension !== 'function') return;
	if (!a.parent || a.parent !== b.parent || a.parent.children?.length !== 2) return;
	const total = (a.dimension ?? 50) + (b.dimension ?? 50);
	a.setDimension(Math.round(total * 0.65));
	b.setDimension(Math.round(total * 0.35));
}
