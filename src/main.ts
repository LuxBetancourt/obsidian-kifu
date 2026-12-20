import {
	Command,
	Editor,
	FuzzySuggestModal,
	Keymap,
	MarkdownPostProcessorContext,
	MarkdownView,
	Menu,
	MenuItem,
	Modal,
	Notice,
	Platform,
	Plugin,
	Setting,
	TAbstractFile,
	TFile,
	TFolder,
	WorkspaceLeaf,
	addIcon,
	getLanguage,
	requestUrl,
} from 'obsidian';
import { BLOCK_LANG, DEFAULT_SETTINGS, HANDBACK, KifuSettings, VIEW_TYPE } from './config';
import { FoundBlock, Note, Place, addBlockUnder, addBoardBeside, alike, bodyLines, combined, combining, fences, follow, linesBeside, linesUnder, normalize, reading, replaceBody, sameText, squash } from './blocks';
import { duplicateBody, emptyBody, trimBlank } from './duplicate';
import { Host, Session } from './session';
import type { Turn } from './turn';
import { problemApi, problemId, problemUrl, readProblem, sessionMessage } from './goproblems';
import { Fetched, ImportError } from './importing';
import { LinkTarget, LinkedBoard, linkTarget } from './linked';
import { linkedBoards } from './livelinks';
import { BASES_VIEW, KifuBasesView } from './basesview';
import { readSgfLink } from './sgflink';
import { ServerTarget, readDgs, readFox, readGoQuest } from './servers';
import { OgsKind, OgsTarget, ogsApi, ogsName, ogsPage, ogsTarget, readOgsGame, readOgsPuzzle } from './ogs';
import { composeBlock, parseBlock, setOption, splitBoards } from './options';
import { KifuSettingTab, sanitize } from './settings';
import { Outcome, RETRY_WAITS, SaveHooks, Seen, blockUnder, editorTexts, editorsHold, evidence, loadGame, read, refreshGame, replaceLines, rewriteBlocks, saveSession } from './store';
import { LinkWorld, makeRetarget, relinkBody, rewriteComments, rewriteLinks, sgfRef } from './links';
import { JosekiTarget, fetchJoseki, josekiApi, josekiTarget } from './josekipedia';
import { SenseisTarget, senseisBody, senseisDiagramUrl, senseisPage, senseisTarget, senseisTitle, tidySenseisSgf } from './senseis';
import { WhatsNew, newsSince } from './whatsnew';
import { SGF_VIEW, SgfView } from './sgfview';
import { registerSgfEmbeds } from './sgfembed';
import { BoardView, undoAsked } from './ui/boardview';
import { TREE_ICON, icon } from './ui/dom';
import { LOCK_SHOT } from './ui/lockshot';
import { TreePanel } from './ui/panel';
import { addLookItems } from './ui/lookmenu';
import { PanelPlace } from './panelplace';
import { initLanguage, language, msg, setLanguage, t } from './i18n';

/**
 * How long an unlocked board waits after the last edit before writing it. Writing
 * redraws the block, which swaps the board for a new one under the pointer: a click
 * that is pressed on the old board and let go on the new one is lost. So nothing is
 * written while someone is still at work, only after a pause, or when the board is
 * locked or goes away (scrolled off, note closed) and when the plugin stops.
 */
const SAVE_DELAY = 3000;
/** While a press on the board is held, a write that is due waits this long and looks again. */
const PRESS_WAIT = 250;
/** How long what a board drawn from a link shows is kept before it is fetched again. */
const LINK_KEEP = 5 * 60 * 1000;
/** The board sizes the editor menu offers to insert. */
const MENU_SIZES = [19, 13, 9];
/** How many boards that are off the page but were left unlocked or played out are remembered. */
const KEEP = 24;
/** How many frames a board is given to arrive on the page before it is asked where it stands. */
const FRAMES = 40;
/** While a note is being typed in, how often what is known about its boards is brought up to date. */
const CARRY_DELAY = 200;
/** How long a board inserted by a command has to appear and be unlocked, in ms. */
const UNLOCK_NEW = 3000;
/** How long after the last change the settings are written (a slider being dragged changes them many times a second). */
const SETTINGS_DELAY = 400;

export default class KifuPlugin extends Plugin implements Host {
	settings: KifuSettings = { ...DEFAULT_SETTINGS };
	/** The board the move tree panel follows. */
	activeSession: Session | null = null;
	#sessions: Session[] = [];
	/** The panel's board while it is off screen; it gets the panel back if it returns. */
	#dormant: Session | null = null;
	#settingsLoad: Promise<void> | null = null;
	#settingsReady = false;
	#timers = new Map<Session, { id: number }>();
	#loads = new Map<Session, Promise<void>>();
	#watching = false;
	#retry = 0;
	/** Files renamed a moment ago (old path → new path): their links are seen to once the renames stop coming. */
	#renamed = new Map<string, string>();
	#relinkTimer = 0;
	/** Notes that were typed in a moment ago, each with the timer that will bring its boards up to date. */
	#carrying = new Map<string, number>();
	/** Notes that were written to a while ago, each with the timer for one more look at their boards. */
	#late = new Map<string, number>();
	/** Counts the times a note's file was read to that end (per note), so that an answer that comes late is not used. */
	#reads = new Map<string, number>();
	#unloaded = false;
	/** Boards that were given an existing session by their text, and have not yet shown that they stand on its block. */
	#unsure = new WeakSet<BoardView>();
	/** Boards of a row drawn again with the rest of it, that may go on with the session of their old drawing (see #heir). */
	#heirs = new WeakSet<BoardView>();
	#hooks: SaveHooks = {
		elementOf: (v) => (v instanceof BoardView ? v.containerEl : null),
		settled: (v) => v instanceof BoardView && !this.#unsure.has(v),
		wrote: (s, before, after, ord, was) => this.#wrote(s, before, after, ord, was),
		astray: (v) => {
			if (v instanceof BoardView && !this.#unloaded) this.#rehome(v);
		},
		dropped: (s, lost) => {
			if (this.#unloaded) return;
			for (const v of Array.from(s.views)) {
				if (v instanceof BoardView) this.#ownSession(v, s.notePath).lost = lost;
			}
		},
	};

	/**
	 * Nothing here reads a file, parses anything or touches the workspace: it only
	 * tells Obsidian what exists. The work happens the first time a board is shown.
	 */
	onload(): void {
		initLanguage(this.app, getLanguage());
		addIcon('kifu-tree', TREE_ICON);
		this.registerMarkdownCodeBlockProcessor(BLOCK_LANG, (source, el, ctx) => this.#renderBlock(source, el, ctx));
		// ![](link) to OGS or goproblems.com: a board, in the reading view and in Live Preview
		this.registerMarkdownPostProcessor((el, ctx) => this.#linkBoards(el, ctx));
		this.registerEditorExtension(linkedBoards(this));
		// ![[game.sgf#50]]: an SGF file of the vault, embedded, at a move (or a point: #Q16)
		registerSgfEmbeds(this);
		// a Bases view: the notes of a base as cards, each with its first board
		this.registerBasesView(BASES_VIEW, {
			name: t('Kifu boards'),
			icon: 'kifu-tree',
			factory: (controller, el) => new KifuBasesView(controller, el, this),
			options: () => [
				{ type: 'slider', key: 'boardScale', displayName: t('Board size'), min: 30, max: 150, step: 5, default: 60 },
				{ type: 'toggle', key: 'playable', displayName: t('Playable boards'), default: true },
			],
		});
		this.registerView(VIEW_TYPE, (leaf) => new TreePanel(leaf, this));
		// an SGF file opened by itself: a board in a tab of its own
		this.registerView(SGF_VIEW, (leaf) => new SgfView(leaf, this));
		try {
			this.registerExtensions(['sgf'], SGF_VIEW);
		} catch {
			// (another plugin opens SGF files already: it keeps them)
		}
		this.addSettingTab(new KifuSettingTab(this.app, this));
		this.#command({
			id: 'insert-board',
			name: msg('Insert board'),
			editorCallback: (editor, ctx) => this.#insertEmpty(editor, '', ctx.file?.path ?? ''),
		});
		this.#command({
			id: 'insert-sgf',
			name: msg('Insert board from an SGF file'),
			editorCallback: (editor, ctx) => this.#insertSgf(editor, ctx.file?.path ?? ''),
		});
		this.#command({
			id: 'import-goproblems',
			name: msg('Import a problem from goproblems.com'),
			editorCallback: (editor) => this.#promptImport(editor),
		});
		this.#command({
			id: 'import-ogs',
			name: msg('Import a game or puzzle from online-go.com'),
			editorCallback: (editor) => this.#promptOgs(editor),
		});
		this.#command({
			id: 'import-senseis',
			name: msg("Import a diagram from Sensei's Library"),
			editorCallback: (editor) => this.#promptSenseis(editor),
		});
		this.#command({
			id: 'import-josekipedia',
			name: msg('Import a joseki from Josekipedia'),
			editorCallback: (editor) => this.#promptJoseki(editor),
		});
		this.#command({
			id: 'migrate-to-sgf',
			name: msg('Move the focused board to an SGF file'),
			callback: () => void this.#migrateToSgf(),
		});
		this.#command({
			id: 'duplicate-board',
			name: msg('Duplicate board as starting position'),
			callback: () => void this.#addBoard('under'),
		});
		this.#command({
			id: 'duplicate-board-beside',
			name: msg('Duplicate board beside as starting position'),
			callback: () => void this.#addBoard('beside'),
		});
		this.#command({
			id: 'add-board-beside',
			name: msg('Add a board beside'),
			callback: () => void this.#addBoard('empty'),
		});
		this.#command({
			id: 'combine-board-above',
			name: msg('Combine with the board above'),
			callback: () => void this.#combine(true),
		});
		this.#command({
			id: 'combine-board-below',
			name: msg('Combine with the board below'),
			callback: () => void this.#combine(false),
		});
		for (const [id, name, how] of [
			['flip-board-horizontally', msg('Flip board horizontally'), 'flip-h'],
			['flip-board-vertically', msg('Flip board vertically'), 'flip-v'],
			['rotate-board-clockwise', msg('Rotate board clockwise'), 'cw'],
			['rotate-board-counterclockwise', msg('Rotate board counterclockwise'), 'ccw'],
		] as const) {
			this.#command({ id, name, callback: () => this.#turn(how) });
		}
		this.#command({
			id: 'show-tree',
			name: msg('Show move tree'),
			callback: () => void this.showPanel(true),
		});
		this.registerEvent(this.app.workspace.on('editor-menu', (menu, editor, info) => this.#editorMenu(menu, editor, info.file?.path ?? '')));
		// A renamed file may be linked to from inside code blocks (the comments of games, "sgf:"
		// lines), which Obsidian does not rewrite: whether or not a board has been shown yet,
		// those links follow it. Renames come in bursts (a folder's files one after another),
		// so they are gathered and seen to in one go once they stop coming.
		this.registerEvent(
			this.app.vault.on('rename', (file, oldPath) => {
				if (!(file instanceof TFile)) return;
				this.#renamed.set(oldPath, file.path);
				window.clearTimeout(this.#relinkTimer);
				this.#relinkTimer = window.setTimeout(() => void this.#relink(), 300);
			}),
		);
		this.register(() => window.clearTimeout(this.#relinkTimer));
		// a folder in the file explorer: "New SGF", under "New base"
		this.registerEvent(
			this.app.workspace.on('file-menu', (menu, file, source) => {
				if (source !== 'file-explorer-context-menu' || !(file instanceof TFolder)) return;
				menu.addItem((item) => item.setSection('action-primary').setIcon('kifu-tree').setTitle(t('New SGF')).onClick((evt) => void this.#newSgf(file, evt)));
			}),
		);
		this.app.workspace.onLayoutReady(() => this.#navigatorMenu());
		// after an update, once: what is new (a while after Obsidian is up, not as part of its start)
		this.app.workspace.onLayoutReady(() => {
			const id = window.setTimeout(() => void this.#whatsNew(), this.whatsNewDelay);
			this.register(() => window.clearTimeout(id));
		});
	}

	/**
	 * Notebook Navigator draws a folder's menu itself, with no "file-menu" event for other
	 * plugins: "New SGF" goes into it through its API's menus. The API is made as that plugin
	 * loads, which may finish a moment after Obsidian's layout is ready, so it is looked for
	 * again a few times.
	 */
	#navigatorMenu(tries = 10): void {
		if (this.#unloaded) return;
		const plugins = (this.app as unknown as { plugins?: { enabledPlugins?: Set<string>; getPlugin?: (id: string) => { api?: NavigatorApi } | null } }).plugins;
		if (!plugins?.enabledPlugins?.has('notebook-navigator')) return;
		const menus = plugins.getPlugin?.('notebook-navigator')?.api?.menus;
		if (typeof menus?.registerFolderMenu !== 'function') {
			if (tries > 0) {
				const id = window.setTimeout(() => this.#navigatorMenu(tries - 1), 1000);
				this.register(() => window.clearTimeout(id));
			}
			return;
		}
		const off = menus.registerFolderMenu(({ addItem, folder }) => {
			if (!(folder instanceof TFolder)) return;
			addItem((item) => item.setIcon('kifu-tree').setTitle(t('New SGF')).onClick((evt) => void this.#newSgf(folder, evt)));
		});
		if (typeof off === 'function') this.register(off);
	}

	/** A new, empty SGF file in a folder (of the default board size), opened in its tab. */
	async #newSgf(folder: TFolder, evt: MouseEvent | KeyboardEvent): Promise<void> {
		await this.settingsLoaded();
		const base = folder.isRoot() ? '' : `${folder.path}/`;
		const untitled = t('Untitled');
		let path = `${base}${untitled}.sgf`;
		for (let n = 1; this.app.vault.getAbstractFileByPath(path); n++) path = `${base}${untitled} ${n}.sgf`;
		try {
			const file = await this.app.vault.create(path, `(;GM[1]FF[4]CA[UTF-8]SZ[${this.settings.boardSize}])\n`);
			await this.app.workspace.getLeaf(Keymap.isModEvent(evt)).openFile(file);
		} catch (e) {
			new Notice('Kifu: ' + t('could not create {file}.', { file: path }));
			console.error('Kifu: new SGF file', e);
		}
	}

	/** How long after Obsidian is up the news of an update are shown, in ms. */
	whatsNewDelay = 3000;

	/** Show what is new since the version last seen, once; then that version counts as seen. */
	async #whatsNew(): Promise<void> {
		await this.settingsLoaded();
		if (this.#unloaded) return;
		const now = this.manifest.version;
		const seen = this.settings.seenVersion;
		if (seen === now) return;
		// A fresh install has no settings file yet: everything is new, which is no news (the
		// README tells it). Not told by onUserEnable(): Obsidian calls that after an update too.
		const fresh = !seen && !(await this.app.vault.adapter.exists(`${this.manifest.dir ?? ''}/data.json`));
		const items = fresh ? [] : newsSince(seen, now);
		this.settings.seenVersion = now;
		// (new to Kifu: the first click on a locked board will say what the lock is for)
		if (fresh) this.settings.unlockHint = true;
		await this.#writeSettings();
		if (!this.settings.whatsNew || !items.length) return;
		new WhatsNew(this.app, now, items, () => {
			this.settings.whatsNew = false;
			void this.#writeSettings();
		}).open();
	}

	/** In the reading view an embedded link is an image: one to OGS or goproblems.com becomes a board. */
	#linkBoards(el: HTMLElement, ctx: MarkdownPostProcessorContext): void {
		for (const img of Array.from(el.querySelectorAll('img[src]'))) {
			const target = linkTarget(img.getAttribute('src') ?? '');
			if (!target) continue;
			const host = el.createDiv({ cls: 'kifu-linked-embed' });
			img.replaceWith(host);
			ctx.addChild(new LinkedBoard(host, this, target, ctx.sourcePath, ctx));
		}
	}

	/** Ask which problem to import from goproblems.com, then import it. */
	#promptImport(editor: Editor): void {
		new ImportPrompt(
			this,
			{
				title: t('Import a problem from goproblems.com'),
				desc: t('Its number, or a link to it.'),
				wrong: t("That is not a problem number, or a link to a problem's page. (A time trial, a rush, a collection test, a tournament or an invasion is a session, not a problem: take the link from the problem's own page.)"),
				parse: (text) => problemId(text),
			},
			(id) => void this.#importProblem(editor, id),
		).open();
	}

	/** Ask which game, review or puzzle to import from OGS, then import it. */
	#promptOgs(editor: Editor): void {
		new ImportPrompt(
			this,
			{
				title: t('Import from online-go.com'),
				desc: t('Its number, or a link to it.'),
				wrong: t('That is not a number, or a link to a game, review or puzzle on online-go.com.'),
				kinds: { game: t('Game'), review: t('Review or demo board'), puzzle: t('Puzzle') },
				kindOf: (text) => (/^#?\d+$/.test(text.trim()) ? null : (ogsTarget(text, 'game')?.kind ?? null)),
				parse: (text, kind) => ogsTarget(text, kind as OgsKind),
			},
			(target) => void this.#importOgs(editor, target),
		).open();
	}

	/** Fetch a game, review or puzzle from OGS and put it where the cursor is, with a link back to it. */
	async #importOgs(editor: Editor, target: OgsTarget): Promise<void> {
		const name = ogsName(target);
		try {
			const { sgf, about } = await this.#getOgs(target);
			insertBlock(editor, (target.kind === 'puzzle' ? 'problem: yes\n' : '') + sgf, `[OGS ${name}](${ogsPage(target)})` + (about ? ` · ${about}` : ''));
		} catch (e) {
			new Notice('Kifu: ' + (e instanceof ImportError ? e.message : t('importing OGS {what} failed.', { what: name })));
			if (!(e instanceof ImportError)) console.error('Kifu: import from OGS', e);
		}
	}

	/** Fetch a problem from goproblems.com and put it where the cursor is, with a link back to it. */
	/** Ask goproblems.com for problem `id`. */
	async #getProblem(id: number): Promise<Fetched> {
		await this.settingsLoaded();
		const name = this.settings.goproblemsKey;
		const key = name ? this.app.secretStorage.getSecret(name) : null;
		let res;
		try {
			const headers: Record<string, string> = { accept: 'application/json' };
			if (key) headers['X-Api-Key'] = key;
			res = await requestUrl({ url: problemApi(id), headers, throw: false });
		} catch {
			throw new ImportError(t('could not reach {site}. Are you online?', { site: 'goproblems.com' }));
		}
		const answer = res;
		return readProblem(id, answer.status, () => answer.json, !!key);
	}

	/** Fetch an SGF file from anywhere. */
	async #getSgfFile(url: string): Promise<string> {
		let res;
		try {
			res = await requestUrl({ url, throw: false });
		} catch {
			let host = url;
			try {
				host = new URL(url).host;
			} catch {
				// (keep the whole link)
			}
			throw new ImportError(t('could not reach {site}. Are you online, and is the server running?', { site: host }));
		}
		const answer = res;
		return readSgfLink(url, answer.status, () => answer.arrayBuffer);
	}

	/** Ask Josekipedia for the nodes along a path, one request a move. */
	#getJoseki(target: JosekiTarget): Promise<Fetched & { moves: number }> {
		return fetchJoseki(target, async (id) => {
			let res;
			try {
				res = await requestUrl({ url: josekiApi(id), throw: false });
			} catch {
				throw new ImportError(t('could not reach {site}. Are you online?', { site: 'Josekipedia' }));
			}
			return { status: res.status, text: res.status === 200 ? res.text : '' };
		});
	}

	/**
	 * A diagram of a page on Sensei's Library: the page is read for its diagram links (it
	 * is in Latin-1, as the site serves it), then the diagram's SGF file is fetched.
	 */
	/** Pages of Sensei's Library read lately: several links to one page read it once. */
	#senseisPages = new Map<string, { at: number; page: Promise<{ status: number; html: string }> }>();

	#readSenseisPage(url: string): Promise<{ status: number; html: string }> {
		const hit = this.#senseisPages.get(url);
		if (hit && Date.now() - hit.at < LINK_KEEP) return hit.page;
		const page = (async () => {
			let res;
			try {
				res = await requestUrl({ url, throw: false });
			} catch {
				throw new ImportError(t('could not reach {site}. Are you online?', { site: "Sensei's Library" }));
			}
			// (the site serves its pages in Latin-1)
			return { status: res.status, html: res.status === 200 ? new TextDecoder('iso-8859-1').decode(res.arrayBuffer) : '' };
		})();
		this.#senseisPages.set(url, { at: Date.now(), page });
		page.catch(() => {
			if (this.#senseisPages.get(url)?.page === page) this.#senseisPages.delete(url);
		});
		return page;
	}

	async #getSenseis(target: SenseisTarget): Promise<Fetched> {
		const page = await this.#readSenseisPage(target.url);
		const html = page.html;
		const file = senseisDiagramUrl(target, page.status, html);
		const title = senseisTitle(html);
		const sgf = senseisBody(tidySenseisSgf(await this.#getSgfFile(file), senseisPage(target)));
		return { sgf, about: [title, `diagram ${target.diagram}`].filter(Boolean).join(', ') };
	}

	/** Ask which page of Sensei's Library (and which of its diagrams) to import, then import it. */
	#promptSenseis(editor: Editor): void {
		new ImportPrompt(
			this,
			{
				title: t("Import a diagram from Sensei's Library"),
				desc: t('A link to the page, or its name; with #2, #3… for a diagram other than the first.'),
				wrong: t("That is not a link to a page on Sensei's Library."),
				parse: (text) => senseisTarget(text),
			},
			(target) => void this.#importSenseis(editor, target),
		).open();
	}

	/** Fetch a diagram from Sensei's Library and put it where the cursor is, with a link back to its page. */
	async #importSenseis(editor: Editor, target: SenseisTarget): Promise<void> {
		try {
			const { sgf, about } = await this.#getSenseis(target);
			insertBlock(editor, sgf, `[Sensei's Library](${senseisPage(target)})${about ? ` · ${about}` : ''}`);
		} catch (e) {
			new Notice('Kifu: ' + (e instanceof ImportError ? e.message : t('importing {url} failed.', { url: target.url })));
			if (!(e instanceof ImportError)) console.error("Kifu: import from Sensei's Library", e);
		}
	}

	/** Ask which Josekipedia position to import, then import it. */
	#promptJoseki(editor: Editor): void {
		new ImportPrompt(
			this,
			{
				title: t('Import a joseki from Josekipedia'),
				desc: t('A link to the position (or its moves, as the link has them after #path:).'),
				wrong: t('That is not a link to a position on Josekipedia.'),
				parse: (text) => josekiTarget(text),
			},
			(target) => void this.#importJoseki(editor, target),
		).open();
	}

	/** Fetch a Josekipedia position and put it where the cursor is, with a link back to it. */
	async #importJoseki(editor: Editor, target: JosekiTarget): Promise<void> {
		try {
			const got = await this.#getJoseki(target);
			insertBlock(editor, josekiBody(got), `[Josekipedia](${target.url}) · ${got.about}`);
		} catch (e) {
			new Notice('Kifu: ' + (e instanceof ImportError ? e.message : t('importing {url} failed.', { url: target.url })));
			if (!(e instanceof ImportError)) console.error('Kifu: import from Josekipedia', e);
		}
	}

	/** Fetch a game from Dragon Go Server, Fox or GoQuest. */
	async #getServerGame(target: ServerTarget): Promise<string> {
		let res;
		try {
			res = await requestUrl({ url: target.api, throw: false });
		} catch {
			throw new ImportError(t('could not reach {site}. Are you online?', { site: new URL(target.api).host }));
		}
		const answer = res;
		if (target.server === 'dgs') return readDgs(target, answer.status, () => answer.arrayBuffer);
		if (target.server === 'fox') return readFox(target, answer.status, () => answer.text);
		return readGoQuest(target, answer.status, () => answer.text);
	}

	/** Ask OGS for a game, review or puzzle. */
	async #getOgs(target: OgsTarget): Promise<Fetched> {
		let res;
		try {
			res = await requestUrl({ url: ogsApi(target), headers: { accept: target.kind === 'puzzle' ? 'application/json' : 'application/x-go-sgf' }, throw: false });
		} catch {
			throw new ImportError(t('could not reach {site}. Are you online?', { site: 'OGS (online-go.com)' }));
		}
		const answer = res;
		return target.kind === 'puzzle' ? readOgsPuzzle(target, answer.status, () => answer.json) : readOgsGame(target, answer.status, answer.status === 200 ? answer.text : '');
	}

	/** Boards drawn from links, and when what they show was fetched: kept a few minutes, so a note shown again does not ask again. */
	#linked = new Map<string, { at: number; body: Promise<string> }>();
	/**
	 * The sessions of the boards on screen that belong to no block of a note (drawn from a
	 * link, shown in a base, or an SGF file in its own tab): settings that change redraw them too.
	 */
	#detached = new Set<Session>();

	/** What a board drawn from a link shows: a block's text, made from what the site sent. */
	fetchLinked(target: LinkTarget): Promise<string> {
		const hit = this.#linked.get(target.url);
		if (hit && Date.now() - hit.at < LINK_KEEP) return hit.body;
		const body = (async () => {
			if (target.site === 'goproblems') return 'problem: yes\n' + (await this.#getProblem(target.id)).sgf;
			// (a timed session there: nothing to fetch; the line in the board's place says why)
			if (target.site === 'goproblems-session') throw new ImportError(sessionMessage(target.kind));
			if (target.site === 'sgf') return this.#getSgfFile(target.url);
			if (target.site === 'server') return this.#getServerGame(target.server);
			if (target.site === 'josekipedia') return josekiBody(await this.#getJoseki(target.joseki));
			if (target.site === 'senseis') return (await this.#getSenseis(target.senseis)).sgf;
			const { sgf } = await this.#getOgs(target.ogs);
			return (target.ogs.kind === 'puzzle' ? 'problem: yes\n' : '') + sgf;
		})();
		// (what was fetched long ago goes as new links come, so the cache does not grow for ever)
		const now = Date.now();
		for (const [url, e] of this.#linked) if (now - e.at >= LINK_KEEP) this.#linked.delete(url);
		this.#linked.set(target.url, { at: now, body });
		// (a failure is not kept: the next time it is asked again)
		body.catch(() => {
			if (this.#linked.get(target.url)?.body === body) this.#linked.delete(target.url);
		});
		return body;
	}

	/** A board that belongs to no block of a note is on screen, or gone. */
	detachedShown(s: Session, on: boolean): void {
		if (on) this.#detached.add(s);
		else this.#detached.delete(s);
	}

	/** Fetch a problem from goproblems.com and put it where the cursor is, with a link back to it. */
	async #importProblem(editor: Editor, id: number): Promise<void> {
		try {
			const { sgf, about } = await this.#getProblem(id);
			insertBlock(editor, 'problem: yes\n' + sgf, `[goproblems.com #${id}](${problemUrl(id)})` + (about ? ` · ${about}` : ''));
		} catch (e) {
			new Notice('Kifu: ' + (e instanceof ImportError ? e.message : t('importing problem {id} failed.', { id })));
			if (!(e instanceof ImportError)) console.error('Kifu: import from goproblems.com', e);
		}
	}

	/**
	 * A new board of size `n`. The default size needs no line: that board keeps following
	 * the setting. (The settings are read first: they may not have been yet.)
	 */
	async #insertSized(editor: Editor, n: number, from: string): Promise<void> {
		await this.settingsLoaded();
		this.#insertEmpty(editor, n === this.settings.boardSize ? '' : `size: ${n}`, from);
	}

	/** An empty board, inserted where the cursor is and unlocked as soon as it is drawn. */
	#insertEmpty(editor: Editor, body: string, from: string): void {
		this.#unlockNew = { path: from, text: normalize(body), until: Date.now() + UNLOCK_NEW };
		insertBlock(editor, body);
	}

	#insertSgf(editor: Editor, from: string): void {
		new SgfPicker(this, (file) => {
			insertBlock(editor, `sgf: [[${this.app.metadataCache.fileToLinktext(file, from, false)}]]`);
		}).open();
	}

	/**
	 * Pull the game of the focused board (the one the move tree panel follows) out into
	 * a new SGF file, and point its block at that file instead of holding the game inline.
	 * The board keeps its option lines, so it looks the same; only where the game lives
	 * changes. Nothing is changed unless both the file is made and the block is rewritten:
	 * if the note can not be changed, the new file is removed again.
	 */
	async #migrateToSgf(): Promise<void> {
		const s = this.activeSession;
		if (!s) {
			new Notice('Kifu: ' + t('no board is in focus. Click a board first, then run this command.'));
			return;
		}
		const why = this.#cantMigrate(s);
		if (why) {
			new Notice('Kifu: ' + why);
			return;
		}
		const file = this.app.vault.getAbstractFileByPath(s.notePath);
		if (!(file instanceof TFile)) {
			new Notice('Kifu: ' + t("can't find this board's note."));
			return;
		}
		if (file.extension.toLowerCase() !== 'md') {
			new Notice('Kifu: ' + t('this board is not in a note, so its game can not be moved to a file.'));
			return;
		}

		// The game is copied out as it stands, so write any pending edits into the block
		// first. A board that can not be saved can not be migrated either.
		if (s.dirtyTree || s.dirtyHeader) {
			const out = await saveSession(this.app, s, this.#hooks);
			if (out !== 'ok') {
				new Notice('Kifu: ' + t("couldn't save this board, so it was not moved to a file."));
				return;
			}
		}

		const game = s.gameText();
		let sgfFile: TFile;
		try {
			sgfFile = await this.#createSgfNear(s.notePath, game.endsWith('\n') ? game : game + '\n');
		} catch (e) {
			new Notice('Kifu: ' + t('could not create the SGF file.'));
			console.error('Kifu: migrate, create file', e);
			return;
		}

		const link = this.app.metadataCache.fileToLinktext(sgfFile, s.notePath, false);
		// The block loses its inline game and its "game:" line (the file holds one game),
		// and gains an "sgf:" line. Everything else written in the block is kept.
		const rewrite = (blockBody: string): string => {
			const parsed = parseBlock(blockBody);
			const header = setOption(setOption(parsed.header, 'sgf', `[[${link}]]`), 'game', null);
			const range = parsed.games[s.gameNumber() - 1] ?? null;
			return composeBlock(header, parsed.rest, null, range);
		};
		const undo = async (): Promise<void> => {
			try {
				await this.app.fileManager.trashFile(sgfFile);
			} catch {
				// leave the file: better an extra file than a thrown error on top of one
			}
		};

		try {
			const editor = this.#editorFor(s.notePath);
			if (editor) {
				// through the editor, so its cursor, folds and undo history are kept
				const note = read(editor.editor.getValue());
				const found = this.#ourBlock(note, s);
				if (!found) {
					await undo();
					new Notice('Kifu: ' + t("couldn't tell which block this board is. Click the board again, then retry."));
					return;
				}
				const body = bodyLines(found.block, rewrite(found.block.body));
				editor.editor.replaceRange(
					body.length ? body.join('\n') + '\n' : '',
					{ line: found.block.open + 1, ch: 0 },
					{ line: found.block.close, ch: 0 },
				);
			} else {
				// no editor open on the note: change the file itself, but only if the block
				// still reads as the board's does
				let changed = false;
				await this.app.vault.process(file, (data) => {
					const found = this.#ourBlock(read(data), s);
					if (!found) return data;
					changed = true;
					return replaceBody(data, found.block, rewrite(found.block.body));
				});
				if (!changed) {
					await undo();
					new Notice('Kifu: ' + t("couldn't tell which block this board is. Open its note, then retry."));
					return;
				}
			}
		} catch (e) {
			await undo();
			new Notice('Kifu: ' + t('the note could not be changed, so nothing was moved.'));
			console.error('Kifu: migrate, rewrite block', e);
			return;
		}
		new Notice('Kifu: ' + t('this board now reads from {file}.', { file: sgfFile.path }));
	}

	/** The button under an unlocked board's lock: an empty board beside it. */
	addBeside(s: Session): void {
		void this.#addBoard('empty', s);
	}

	/**
	 * Put a board in the note by the focused board (the one the move tree panel follows), or by
	 * `board`. `under`: a copy of it in a block of its own under its block, and `beside`: a copy
	 * beside it in its block, each starting from the position at the end of its main line (see
	 * duplicate.ts) and with its look. `empty`: an empty board with its look, beside it. Written
	 * the way the note is being edited, through its editor (one step to undo), or into the file
	 * when no editor has the note open; only where the board's own block can be told for sure.
	 */
	async #addBoard(how: 'under' | 'beside' | 'empty', board: Session | null = null): Promise<void> {
		const s = board ?? this.activeSession;
		if (!s) {
			new Notice('Kifu: ' + t('no board is in focus. Click a board first, then run this command.'));
			return;
		}
		const why = this.#cantAdd(s, how);
		if (why) {
			new Notice('Kifu: ' + why);
			return;
		}
		const file = this.app.vault.getAbstractFileByPath(s.notePath);
		if (!(file instanceof TFile)) {
			new Notice('Kifu: ' + t("can't find this board's note."));
			return;
		}
		if (file.extension.toLowerCase() !== 'md') {
			new Notice('Kifu: ' + this.#notInNote(how));
			return;
		}
		// Edits not written yet go into the block first: the new board's option lines are read from
		// the block (a copy's game comes from the board itself, edits and all).
		if (s.dirtyTree || s.dirtyHeader) {
			const out = await saveSession(this.app, s, this.#hooks);
			if (out !== 'ok') {
				new Notice('Kifu: ' + (how === 'empty' ? t("couldn't save this board, so no board was added beside it.") : t("couldn't save this board, so it was not copied.")));
				return;
			}
		}
		const size: [number, number] | null = s.ready && !s.error ? [s.w, s.h] : null;
		// (beside another board, a board's text has no blank lines at either end: those go with the `---` line)
		const made = (body: string): string =>
			how === 'under' ? duplicateBody(body, s.root, s.w, s.h) : trimBlank(how === 'beside' ? duplicateBody(body, s.root, s.w, s.h) : emptyBody(body, size, this.settings.boardSize));
		// (an empty board is there to be set up: it arrives unlocked, see #renderBoard)
		const unlock = (block: FoundBlock, body: string): void => {
			if (how === 'empty') this.#unlockNew = { path: s.notePath, text: normalize(body), until: Date.now() + UNLOCK_NEW, part: (block.row?.index ?? 0) + 1, count: (block.row?.count ?? 1) + 1 };
		};
		try {
			// (the editor of the pane the board was used in, where a copy under it is to be brought
			// into sight; the note may be open in another pane too)
			const pane = this.#leafOf(s)?.view;
			const view = pane instanceof MarkdownView && pane.file?.path === s.notePath ? pane : this.#editorFor(s.notePath);
			if (view) {
				const note = read(view.editor.getValue());
				const found = this.#ourBlock(note, s);
				if (!found) {
					new Notice('Kifu: ' + t("couldn't tell which block this board is. Click the board again, then retry."));
					return;
				}
				const { block } = found;
				const body = made(block.body);
				if (how === 'under') {
					const [open, close] = fences(block);
					const editor = view.editor;
					const lines = linesUnder(note.lines[open], block, body);
					editor.replaceRange('\n' + lines.join('\n'), { line: close, ch: editor.getLine(close).length });
					// The page stays where it was unless the copy went in out of sight (below the bottom
					// of the pane, where nothing would seem to have happened): then as little as brings
					// it into sight, the whole of it, or its top when it is taller than the pane. (The
					// range is given from its end to its start: CodeMirror keeps a range's head in sight.
					// And this is the last scroll asked for, so it is the one done: not replaceRange's own,
					// to the cursor, which may be anywhere.)
					editor.scrollIntoView({ from: { line: close + lines.length, ch: 0 }, to: { line: close + 2, ch: 0 } });
				} else {
					unlock(block, body);
					// (beside the board, which is in sight: the page stays where it is)
					replaceLines(view, block.close, block.close, linesBeside(block, body).join('\n') + '\n');
					this.#placedBeside(s.notePath, note, read(view.editor.getValue()), found.ord);
				}
			} else {
				let changed = false;
				await this.app.vault.process(file, (data) => {
					const before = read(data);
					const found = this.#ourBlock(before, s);
					if (!found) return data;
					changed = true;
					const body = made(found.block.body);
					if (how === 'under') return addBlockUnder(data, found.block, body);
					unlock(found.block, body);
					const after = addBoardBeside(data, found.block, body);
					// (said before the note is written: a pane may draw the row again as soon as it is)
					this.#placedBeside(s.notePath, before, read(after), found.ord);
					return after;
				});
				if (!changed) {
					new Notice('Kifu: ' + t("couldn't tell which block this board is. Open its note, then retry."));
					return;
				}
			}
		} catch (e) {
			new Notice('Kifu: ' + (how === 'empty' ? t('the note could not be changed, so no board was added.') : t('the note could not be changed, so no copy was made.')));
			console.error('Kifu: add a board', e);
		}
	}

	/**
	 * A board was put beside board `ord` of the note, which read `before` and reads `after` now.
	 * The new lines went in among that board's own (between its text and the line after it), so
	 * where its block stands can not be followed through the change (see follow), nor always
	 * where the next is (an empty board has no lines of its own to be followed by). What was
	 * done says where every block is: the boards up to this one where they were, the new one
	 * after it, and every board after that one further on. That is where the sessions are told
	 * their blocks are. (The boards of the row are drawn again, and go on with their sessions:
	 * see #heir.) With `ord` null no board was put in: two blocks were made one (see #combine),
	 * the fences between them gone, and every board is the same one of the note that it was.
	 */
	#placedBeside(path: string, before: Note, after: Note, ord: number | null): void {
		const total = after.blocks.length;
		// (only what was done, as it was meant: one board more, or none, and each other reading as it did)
		if (total !== before.blocks.length + (ord === null ? 0 : 1)) return;
		const moved = (k: number): number => (ord !== null && k > ord ? k + 1 : k);
		const same = (k: number): boolean => normalize(after.blocks[moved(k)].body) === normalize(before.blocks[k].body);
		if (!before.blocks.every((_, k) => same(k))) return;
		for (const o of this.#sessions) {
			if (o.notePath !== path || !o.place || o.known === null) continue;
			// (where its block stood a moment ago)
			const at = follow(read(o.known), o.place, before);
			if (!at) continue;
			// (a change of ours that leaves each block where it was or moves it on: a place that was certain before it is as certain after)
			if (o.witnessed !== null && sameText(o.witnessed, before.text)) o.witnessed = after.text;
			o.place = { ord: moved(at.ord), total };
			o.known = after.text;
		}
	}

	/**
	 * Make one block of the focused board's block (or `board`'s) and the block above it or below
	 * it, so that their boards stand side by side: the fences between the two give way to a line
	 * of `---` (see combining in blocks.ts). Only where nothing but blank lines is between them:
	 * what is written there is not moved out of the way. One step to undo. Every board stays the
	 * board it was, with what was played on it and its lock.
	 */
	async #combine(above: boolean, board: Session | null = null): Promise<void> {
		const s = board ?? this.activeSession;
		if (!s) {
			new Notice('Kifu: ' + t('no board is in focus. Click a board first, then run this command.'));
			return;
		}
		const why = s.gone
			? t('this board is no longer in its note.')
			: s.fileView
				? t('this board is not in a note, so there is no board to combine it with.')
				: s.link
					? t('this board was brought in from a link, so it is not part of a note.')
					: s.fixed;
		if (why) {
			new Notice('Kifu: ' + why);
			return;
		}
		const file = this.app.vault.getAbstractFileByPath(s.notePath);
		if (!(file instanceof TFile) || file.extension.toLowerCase() !== 'md') {
			new Notice('Kifu: ' + t('this board is not in a note, so there is no board to combine it with.'));
			return;
		}
		const refused = (how: 'none' | 'between' | 'apart'): string =>
			how === 'none'
				? above
					? t('there is no board above this one to combine it with.')
					: t('there is no board below this one to combine it with.')
				: how === 'between'
					? above
						? t('there is text between this board and the one above it, so they were not combined.')
						: t('there is text between this board and the one below it, so they were not combined.')
					: t('the two boards are not in the same quote or list, or not fenced alike, so they were not combined.');
		try {
			const pane = this.#leafOf(s)?.view;
			const view = pane instanceof MarkdownView && pane.file?.path === s.notePath ? pane : this.#editorFor(s.notePath);
			if (view) {
				const note = read(view.editor.getValue());
				const found = this.#ourBlock(note, s);
				if (!found) {
					new Notice('Kifu: ' + t("couldn't tell which block this board is. Click the board again, then retry."));
					return;
				}
				const how = combining(note, found.ord, above);
				if (typeof how === 'string') {
					new Notice('Kifu: ' + refused(how));
					return;
				}
				replaceLines(view, how.from, how.to + 1, how.line + '\n');
				this.#placedBeside(s.notePath, note, read(view.editor.getValue()), null);
			} else {
				// (what the note said no to, if it did)
				const out: { said: string | null } = { said: null };
				await this.app.vault.process(file, (data) => {
					const before = read(data);
					const found = this.#ourBlock(before, s);
					if (!found) {
						out.said = t("couldn't tell which block this board is. Open its note, then retry.");
						return data;
					}
					const how = combining(before, found.ord, above);
					if (typeof how === 'string') {
						out.said = refused(how);
						return data;
					}
					const after = combined(data, how);
					// (said before the note is written: a pane may draw the row as soon as it is)
					this.#placedBeside(s.notePath, before, read(after), null);
					return after;
				});
				if (out.said !== null) new Notice('Kifu: ' + out.said);
			}
		} catch (e) {
			new Notice('Kifu: ' + t('the note could not be changed, so the boards were not combined.'));
			console.error('Kifu: combine boards', e);
		}
	}

	/** Flip the focused board over, or turn it a quarter: its game is rewritten that way round (see Session.turn). */
	#turn(how: Turn): void {
		const s = this.activeSession;
		if (!s) {
			new Notice('Kifu: ' + t('no board is in focus. Click a board first, then run this command.'));
			return;
		}
		const why = s.gone ? t('this board is no longer in its note.') : s.cantEdit;
		if (why) {
			new Notice('Kifu: ' + why);
			return;
		}
		s.turn(how);
	}

	/** Why no board can be put by this one (null when one can). */
	#cantAdd(s: Session, how: 'under' | 'beside' | 'empty'): string | null {
		if (s.gone) return t('this board is no longer in its note.');
		// (an SGF file in a tab of its own, first: it counts as brought in from a link as well, by its path)
		if (s.fileView) return this.#notInNote(how);
		if (s.link) return t('this board was brought in from a link, so it is not part of a note.');
		if (how !== 'empty' && (!s.ready || s.error)) return t('this board has no game to copy yet.');
		if (s.fixed) return s.fixed;
		return null;
	}

	#notInNote(how: 'under' | 'beside' | 'empty'): string {
		return how === 'under' ? t("this board is not in a note, so a copy can't be put under it.") : t('this board is not in a note, so nothing can be put beside it.');
	}

	/** Why the focused board can not be moved to a file ('' reason, or null when it can). */
	#cantMigrate(s: Session): string | null {
		if (s.gone) return t('this board is no longer in its note.');
		// (an SGF file in a tab of its own, first: it counts as brought in from a link as well, by its path)
		if (s.fileView) return t('this board already reads its game from an SGF file.');
		if (s.link) return t('this board was brought in from a link, so it is not part of a note.');
		if (s.fileRef) return t('this board already reads its game from an SGF file.');
		if (!s.ready || s.error) return t('this board has no game to move yet.');
		if (s.fixed) return s.fixed;
		return null;
	}

	/** An open Markdown editor showing the note at `path`, if there is one. */
	#editorFor(path: string): MarkdownView | null {
		for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
			const view = leaf.view;
			if (view instanceof MarkdownView && view.file?.path === path) return view;
		}
		return null;
	}

	/**
	 * Which block of the note is the focused board's. Its text and, where blocks read
	 * the same, its carried place tell them apart; null when that can not be settled.
	 */
	#ourBlock(note: Note, s: Session): { block: FoundBlock; ord: number } | null {
		const alikeOnes = note.blocks.filter((b) => alike(b.body, s.body));
		if (alikeOnes.length === 1) {
			const block = alikeOnes[0];
			return { block, ord: note.blocks.indexOf(block) };
		}
		if (alikeOnes.length === 0) return null;
		// blocks read the same: go by where ours was last known to stand
		if (s.place && s.known !== null) {
			const place = follow(read(s.known), s.place, note);
			const block = place ? note.blocks[place.ord] : undefined;
			if (place && block && alike(block.body, s.body)) return { block, ord: place.ord };
		}
		return null;
	}

	/** A new, uniquely named SGF file beside the note at `notePath`, holding `text`. */
	async #createSgfNear(notePath: string, text: string): Promise<TFile> {
		const slash = notePath.lastIndexOf('/');
		const dir = slash < 0 ? '' : notePath.slice(0, slash + 1);
		const base = (slash < 0 ? notePath : notePath.slice(slash + 1)).replace(/\.md$/i, '') || 'Game';
		let path = `${dir}${base}.sgf`;
		for (let n = 1; this.app.vault.getAbstractFileByPath(path); n++) path = `${dir}${base} ${n}.sgf`;
		return await this.app.vault.create(path, text);
	}

	/** The board that was right-clicked last, and when: the editor menu that follows is about it. */
	#menuBoard: { session: Session; at: number } | null = null;

	menuOn(session: Session): void {
		this.#menuBoard = { session, at: Date.now() };
	}

	/**
	 * The editor's right-click menu gets a Kifu submenu: the insert commands and, for
	 * the board that was right-clicked (or the block the cursor is in), whether it is
	 * a problem.
	 */
	#editorMenu(menu: Menu, editor: Editor, from: string): void {
		// A board that was just right-clicked: the menu is about it.
		const pressed = this.#menuBoard;
		this.#menuBoard = null;
		const p = pressed?.session;
		const board = p && Date.now() - (pressed?.at ?? 0) < 1000 && p.notePath === from && !p.gone && p.ready ? p : null;
		type Entry = { title: string; flat: string; run: () => void; checked?: boolean; disabled?: boolean };
		const entries: Entry[] = [
			...MENU_SIZES.map((n) => ({
				title: t('Insert {size} board', { size: `${n} × ${n}` }),
				flat: t('Insert {size} Kifu board', { size: `${n} × ${n}` }),
				run: () => void this.#insertSized(editor, n, from),
			})),
			{ title: t('Display SGF file…'), flat: t('Display SGF file with Kifu…'), run: () => this.#insertSgf(editor, from) },
			// (OGS first: it is the more widely used)
			{ title: t('Import from online-go.com…'), flat: t('Import a game or puzzle from online-go.com…'), run: () => this.#promptOgs(editor) },
			{ title: t('Import from goproblems.com…'), flat: t('Import a problem from goproblems.com…'), run: () => this.#promptImport(editor) },
			{ title: t('Import from Josekipedia…'), flat: t('Import a joseki from Josekipedia…'), run: () => this.#promptJoseki(editor) },
			{ title: t("Import from Sensei's Library…"), flat: t("Import a diagram from Sensei's Library…"), run: () => this.#promptSenseis(editor) },
		];
		const problem = this.#problemEntry(editor, from, board);
		// (and that board's own look: coordinates, size, colors…)
		const looks = board && !board.cantEdit && !board.fileView ? board : null;
		if (problem) entries.push({ title: t('Problem board'), flat: t('Kifu problem board'), ...problem });
		// (and boards to put by that board: as the commands do for the board in focus)
		if (looks) {
			entries.push(
				{ title: t('Add a board beside'), flat: t('Add a Kifu board beside'), run: () => void this.#addBoard('empty', looks) },
				{ title: t('Duplicate board beside as starting position'), flat: t('Duplicate Kifu board beside as starting position'), run: () => void this.#addBoard('beside', looks) },
				{ title: t('Duplicate board as starting position'), flat: t('Duplicate Kifu board as starting position'), run: () => void this.#addBoard('under', looks) },
				{ title: t('Combine with the board above'), flat: t('Combine with the Kifu board above'), run: () => void this.#combine(true, looks) },
				{ title: t('Combine with the board below'), flat: t('Combine with the Kifu board below'), run: () => void this.#combine(false, looks) },
			);
		}
		const fill = (i: MenuItem, e: Entry, title: string): void => {
			i.setTitle(title).onClick(e.run);
			if (e.checked !== undefined) i.setChecked(e.checked);
			if (e.disabled) i.setDisabled(true);
		};
		menu.addItem((item) => {
			// Submenus work in Obsidian but are not in its published API, so check first
			// and fall back to plain items, named so they still read as Kifu's.
			const sub = (item as MenuItem & { setSubmenu?: () => Menu }).setSubmenu?.();
			if (sub) {
				item.setTitle('Kifu').setIcon('kifu-tree').setSection('insert');
				for (const e of entries) sub.addItem((i) => fill(i, e, e.title));
				if (looks) addLookItems(sub, looks, this.settings, 'kifu-look');
				return;
			}
			const [first, ...others] = entries;
			fill(item.setIcon('kifu-tree').setSection('insert'), first, first.flat);
			for (const e of others) menu.addItem((i) => fill(i.setIcon('kifu-tree').setSection('insert'), e, e.flat));
			if (looks) addLookItems(menu, looks, this.settings, 'kifu-look');
		});
	}

	/** The "Problem board" switch for the menu, or null when the menu is about no board. */
	#problemEntry(editor: Editor, from: string, board: Session | null): { run: () => void; checked: boolean; disabled: boolean } | null {
		// A board that was just right-clicked: through its session, like its own button.
		if (board) {
			const s = board;
			return {
				checked: s.problem,
				disabled: !!s.cantEdit,
				run: () => {
					s.setProblem(!s.problem);
					// what the solver sees changes: start again from the resting position
					if (!s.edit) s.reset();
				},
			};
		}
		// Otherwise the block the cursor is in: its text is changed in the editor itself,
		// exactly there, and the board is drawn again from it.
		const line = editor.getCursor().line;
		const block = read(editor.getValue()).blocks.find((b) => b.open <= line && b.close >= line);
		if (!block) return null;
		const probe = new Session(this, from, block.body);
		if (probe.error) return null;
		const on = probe.problem;
		return {
			checked: on,
			disabled: false,
			run: () => {
				const now = read(editor.getValue()).blocks.find((b) => b.open === block.open && b.close === block.close && b.body === block.body);
				if (!now) return; // (the note changed meanwhile)
				const parsed = parseBlock(now.body);
				const body = composeBlock(setOption(parsed.header, 'problem', on ? null : 'yes'), parsed.rest, null, null);
				const text = body === '' ? '' : body.split('\n').map((l) => now.prefix + l).join('\n') + '\n';
				editor.replaceRange(text, { line: now.open + 1, ch: 0 }, { line: now.close, ch: 0 });
			},
		};
	}

	/** First time the plugin is switched on: put the panel in its sidebar, quietly. */
	onUserEnable(): void {
		void this.showPanel(false, false);
	}

	/** Switched off: write what is still pending and leave the boards on the page as pictures. */
	onunload(): void {
		this.#unloaded = true;
		window.clearTimeout(this.#retry);
		// (settings changed a moment ago and not written yet: written now)
		if (this.#writeTimer) {
			window.clearTimeout(this.#writeTimer);
			this.#writeTimer = 0;
			void this.#writeSettings().catch((e: unknown) => console.error('Kifu: could not write settings', e));
		}
		for (const timer of this.#timers.values()) window.clearTimeout(timer.id);
		this.#timers.clear();
		for (const id of [...this.#carrying.values(), ...this.#late.values()]) window.clearTimeout(id);
		this.#carrying.clear();
		this.#late.clear();
		// (every edit that is not in its note yet: also one whose last write failed and has no timer running)
		for (const s of this.#sessions) {
			if ((s.dirtyTree || s.dirtyHeader) && !s.gone) void this.#lastSave(s);
		}
		for (const s of this.#sessions) {
			for (const v of Array.from(s.views)) if (v instanceof BoardView) v.freeze();
		}
		this.#sessions = [];
		this.activeSession = null;
		this.#dormant = null;
	}

	async onExternalSettingsChange(): Promise<void> {
		Object.assign(this.settings, sanitize(await this.loadData()));
		this.#refreshAll();
	}

	/* --------------------------------------------------------------- settings */

	/** Have the settings been read yet? */
	get settingsReady(): boolean {
		return this.#settingsReady;
	}

	/** Settings are read on first use rather than at startup. */
	settingsLoaded(): Promise<void> {
		return (this.#settingsLoad ??= (async () => {
			try {
				Object.assign(this.settings, sanitize(await this.loadData()));
				// (chosen on another device since this one last knew: what was named at start is named again)
				const was = language();
				setLanguage(this.settings.language);
				if (language() !== was) this.languageChanged();
			} catch (e) {
				console.error('Kifu: could not read settings', e);
			}
			this.#settingsReady = true;
		})());
	}

	/** A redraw of every board that a settings change asked for, until it has been done. */
	#refresh: Promise<void> | null = null;
	/** The write of the settings that a change asked for, while it waits for the changes to pause. */
	#writeTimer = 0;

	/**
	 * The settings changed: draw every board again, and write them. A run of changes (a
	 * slider being dragged changes them many times a second) redraws once a frame and
	 * writes once it pauses. The promise is the redraw's.
	 */
	saveSettings(): Promise<void> {
		this.#refresh ??= new Promise((resolve) =>
			window.requestAnimationFrame(() => {
				this.#refresh = null;
				this.#refreshAll();
				resolve();
			}),
		);
		window.clearTimeout(this.#writeTimer);
		this.#writeTimer = window.setTimeout(() => {
			this.#writeTimer = 0;
			void this.#writeSettings().catch((e: unknown) => console.error('Kifu: could not write settings', e));
		}, SETTINGS_DELAY);
		return this.#refresh;
	}

	/** Write the settings, and only that (the boards are not drawn again). */
	async #writeSettings(): Promise<void> {
		// Only what differs from the defaults is written, so a default that changes in a
		// later version reaches everyone who never chose otherwise.
		const changed: Partial<KifuSettings> = {};
		for (const k of Object.keys(DEFAULT_SETTINGS) as (keyof KifuSettings)[]) {
			if (this.settings[k] !== DEFAULT_SETTINGS[k]) Object.assign(changed, { [k]: this.settings[k] });
		}
		await this.saveData(changed);
	}

	#refreshAll(): void {
		for (const s of this.#sessions) if (s.ready) s.refresh();
		for (const s of this.#detached) if (s.ready) s.refresh();
	}

	/* ----------------------------------------------------------------- boards */

	async #renderBlock(source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext): Promise<void> {
		if (!this.#settingsReady) await this.settingsLoaded();
		if (this.#unloaded) return;
		this.#watch();
		const text = normalize(source);
		const boards = splitBoards(text);
		if (boards.length === 1) {
			await this.#renderBoard(el, ctx, text, null);
			return;
		}
		// Several boards side by side (see boardSpans), each a board of its own in a cell of the row
		const row = el.createDiv({ cls: 'kifu-row' });
		const cells = boards.map(() => row.createDiv({ cls: 'kifu-cell' }));
		await Promise.all(boards.map((b, part) => this.#renderBoard(cells[part], ctx, normalize(b), { part, count: boards.length })));
	}

	/** One board of a block: the block's only one (`row` null), or one of several side by side. */
	async #renderBoard(el: HTMLElement, ctx: MarkdownPostProcessorContext, text: string, row: { part: number; count: number } | null): Promise<void> {
		const path = ctx.sourcePath;
		const view = new BoardView(el, this, ctx, text, row);
		ctx.addChild(view);
		// A board a command just put in the note: it arrives unlocked, ready to set up. (Only the
		// first drawing of it; a reading pane beside the editor draws it too.) One put beside
		// another is known by where it is in its row too, and never takes up another's session: a
		// board beside an empty one reads the same as an empty one.
		const fresh = this.#unlockNew;
		const added =
			fresh !== null &&
			fresh.path === path &&
			fresh.text === text &&
			Date.now() < fresh.until &&
			(fresh.part === undefined || (row?.part === fresh.part && row.count === fresh.count));
		// (Beside other boards, only the session that has just written this text is taken up here.
		// One that waits for its board is found once the board is on the page and knows its pane,
		// see #heir: where the note is open in two panes, the same row is drawn again in both.)
		const known = added && fresh.part !== undefined ? null : this.#sessionFor(path, text, !row, row?.part ?? null);
		const s = known ?? this.#newSession(path, text);
		view.attach(s);
		if (!known && added) {
			this.#unlockNew = null;
			this.toggleLock(s);
			// (beside other boards it is drawn again whenever one of them changes, and goes on with
			// this session then only if the session knows where its block is: unlocked, it has
			// something to go on with, though it has not been used yet)
			if (row) this.#learnSoon(s, view);
		}
		if (known) {
			// The text fits; whether this is that session's block is another matter (a block
			// further down may read the same). The board has to show where it stands.
			this.#unsure.add(view);
			this.#confirmSoon(view, FRAMES);
		} else if (row && !added) {
			// A row is drawn again whenever one of its boards changes, and so are those that did
			// not: each of those goes on with its session (where it was in its game, unlocked or
			// not, its undo), once its old drawing has left the page and it can tell where it
			// stands (see #heir). Until then it has a new one, as any new board has.
			this.#heirs.add(view);
			this.#unsure.add(view);
			this.#keepKeyboard(path, text);
			this.#confirmSoon(view, FRAMES);
		}
		// (once this round of drawing is over, see whether the session's other boards still belong)
		if (s.views.size > 1) queueMicrotask(() => this.#settle(s));
		if (!s.ready && !s.error) await this.#loadFile(s);
	}

	/**
	 * The empty board a command just put in, to be unlocked when it is drawn: its note and text,
	 * until when, and for one put beside another, where it is in its row (number `part` of `count`).
	 */
	#unlockNew: { path: string; text: string; until: number; part?: number; count?: number } | null = null;

	#newSession(path: string, text: string): Session {
		const s = new Session(this, path, text);
		if (/\.canvas$/i.test(path)) s.fixed = t('a board on a canvas card can be played, but not edited.');
		s.stamp = Date.now();
		this.#sessions.push(s);
		return s;
	}

	/** Has this session written `loose` (a block's text, white space removed) lately, and may a drawing of it be its block? */
	#wroteLately(s: Session, loose: string, now: number): number {
		const at = s.wroteAt(loose, now - HANDBACK);
		// A text we wrote but have replaced since: a pane that lags behind the editor may
		// still draw that, and it is our block all the same. But the note may also have
		// gone back to it (an undo in the editor), and then it no longer is.
		if (at && squash(s.body) !== loose && !this.#noteHolds(s)) return 0;
		return at;
	}

	/**
	 * Is this a session whose board left the page and that would read like `text`? One
	 * with an edit still to write does not count (it writes it the moment its board
	 * goes, and then knows its block by another text) unless the write is failing and
	 * being tried again: the board that comes back should show what is waiting.
	 */
	#waits(s: Session, text: string): boolean {
		const unwritten = s.dirtyTree || s.dirtyHeader;
		return s.views.size === 0 && (!unwritten || s.failures > 0) && s.place !== null && normalize(s.body) === text;
	}

	/**
	 * A session that a block being drawn may belong to, going by its text. There are two
	 * kinds, and they are what lets a board keep its state when it is drawn again: the
	 * session that has just written this text, and one that was left behind by a board
	 * of this text when it left the page. The text alone settles nothing, though; see
	 * #confirm. (`waiting` false: only the first kind.)
	 */
	#sessionFor(path: string, text: string, waiting = true, part: number | null = null): Session | null {
		const now = Date.now();
		const loose = squash(text);
		let hit: Session | null = null;
		let newest = 0;
		for (const s of this.#sessions) {
			if (s.notePath !== path || s.gone || !s.place) continue;
			// Boards of one row may read the same (the same position twice, cropped alike): the one
			// that wrote is the one at the session's place in the row. (A session that was told no
			// place in a row, or an old one, is looked at again once the board is on the page.)
			if (part !== null && s.rowPart !== null && s.rowPart !== part) continue;
			const at = this.#wroteLately(s, loose, now);
			if (at > newest) {
				newest = at;
				hit = s;
			}
		}
		if (!hit && waiting) {
			const left = this.#sessions.filter((s) => s.notePath === path && !s.gone && this.#waits(s, text));
			if (left.length) hit = left.reduce((a, b) => (b.stamp > a.stamp ? b : a));
		}
		if (hit) hit.stamp = now;
		return hit;
	}

	/** Where a session's block stands in `note`, going by where it stood when the session last knew. */
	#expected(s: Session, note: Note): Place | null {
		return s.place && s.known !== null ? follow(read(s.known), s.place, note) : null;
	}

	/**
	 * Is this board a drawing of this session's block? It is when it stands where the
	 * session's block has got to and, if it shows the text as the session has it, when
	 * the note holds that text letter for letter as the session last saw it (otherwise
	 * it was changed by hand since, and the session's picture of it is out of date).
	 * Null: the board can not say where it stands.
	 */
	#fits(view: BoardView, s: Session, seen: Seen | null): boolean | null {
		if (!seen || seen.ord === null) return null;
		if (seen.ord < 0 || !s.place) return false;
		if (!alike(view.source, s.body)) {
			// A drawing of an older text of ours (from a pane that is behind): its block
			// can not be followed through our own rewriting of it. Its number has to do.
			return s.place.ord === seen.ord && s.place.total === seen.note.blocks.length;
		}
		if (this.#expected(s, seen.note)?.ord !== seen.ord) return false;
		if (s.raw !== null && normalize(seen.note.blocks[seen.ord].body) !== normalize(s.raw)) return false;
		// Blocks that read the same can change places without the text showing which went
		// where. So among look-alikes a board is only taken for the session's if the note
		// has not changed at all since the session's place was last seen for a fact.
		return reading(seen.note.blocks, s.body).length === 1 || this.#unchanged(s, seen.note);
	}

	/** Does the note read as it did when the session's place was last witnessed (rather than carried along)? */
	#unchanged(s: Session, note: Note): boolean {
		return s.witnessed !== null && sameText(s.witnessed, note.text);
	}

	/** Keep asking a board that was given a session by its text where it stands, until it is on the page and can say. */
	#confirmSoon(view: BoardView, frames: number): void {
		const step = (left: number): void => {
			if (this.#unloaded || !this.#unsure.has(view) || !view.session) return;
			// (a board that is on the page and still can not say after a few frames is not going to)
			const last = left <= 0 || (view.connected() && left < frames - 4);
			this.#confirm(view, last);
			if (this.#unsure.has(view)) (view.containerEl.ownerDocument.defaultView ?? window).requestAnimationFrame(() => step(left - 1));
		};
		queueMicrotask(() => step(frames));
	}

	/**
	 * A board beside others is about to be drawn again from `text`, because another of its row
	 * changed. Its old drawing is still on the page at this moment: if that has the keyboard, its
	 * session notes it, and the board that goes on with the session takes the keyboard back (see
	 * BoardView.attach), as the board that was written does (see refocus in store.ts).
	 */
	#keepKeyboard(path: string, text: string): void {
		for (const s of this.#sessions) {
			if (s.notePath !== path || s.gone || s.refocus || !alike(s.body, text)) continue;
			for (const v of s.views) {
				const f = v.focusState();
				if (f) s.refocus = { pane: f.pane, label: f.label, typed: f.typed, until: Date.now() + HANDBACK };
			}
		}
	}

	/** Learn where a new board's block is as soon as the board is on the page and can say (see #learn). */
	#learnSoon(s: Session, view: BoardView): void {
		const step = (left: number): void => {
			if (this.#unloaded || view.session !== s || s.place || s.gone) return;
			if (view.connected()) this.#learn(s, view);
			if (!s.place && left > 0) (view.containerEl.ownerDocument.defaultView ?? window).requestAnimationFrame(() => step(left - 1));
		};
		queueMicrotask(() => step(FRAMES));
	}

	/**
	 * Settle whether a board that was given a session by its text keeps it. `last`: now or
	 * never (the board is about to be used, or has had its time to appear).
	 */
	#confirm(view: BoardView, last: boolean): void {
		const s = view.session;
		if (!s || !this.#unsure.has(view)) return;
		const seen = evidence(this.app, s.notePath, view, view.containerEl, view.source);
		if (this.#heirs.has(view)) {
			// (a board of a row drawn again with the rest of it: see #renderBoard)
			if ((!seen || seen.ord === null) && !last) return;
			const heir = seen && seen.ord !== null && seen.ord >= 0 ? this.#heir(view, seen) : null;
			// One whose board was in another pane is that pane's board's to go on with, if that
			// pane draws its row again too (two panes on one note do it in the same moment): that
			// board first. Left over at the last try, its pane has gone (the note was moved to
			// another tab, say), and it is this board's.
			if (heir && !heir.here && !last) return;
			this.#heirs.delete(view);
			this.#unsure.delete(view);
			if (heir) this.#take(view, heir.session);
			return;
		}
		let fits = this.#fits(view, s, seen);
		if (fits === null) {
			if (!last) return;
			// Nothing says where this board stands (in an embedded note, say). Then it is
			// the board of the session that wrote this text a moment ago, if no other
			// block read the same when it did. Anything less is a guess.
			fits = s.alone && normalize(s.body) === view.source && this.#wroteLately(s, squash(view.source), Date.now()) > 0;
		}
		this.#unsure.delete(view);
		if (!fits) {
			this.#rehome(view, seen);
			return;
		}
		if (s === this.#dormant) {
			this.#dormant = null;
			this.activeSession = s;
			this.#syncPanels();
		}
	}

	/**
	 * The session a board of a row that was drawn again goes on with: one whose board read the
	 * same and has left the page (the old drawing of this one), and whose block is the one this
	 * board stands on. Where the note is open in two panes, each has its own board and session:
	 * of two such, the one whose board was in this board's pane (`here` says whether it was).
	 */
	#heir(view: BoardView, seen: Seen): { session: Session; here: boolean } | null {
		const from = view.session;
		const pane = view.pane();
		let best: Session | null = null;
		let mine = false;
		for (const o of this.#sessions) {
			if (o === from || o.notePath !== from?.notePath || o.gone || !o.place || !alike(o.body, view.source)) continue;
			const boards = Array.from(o.views).filter((v): v is BoardView => v instanceof BoardView);
			// (a board of it that is still on the page is not being drawn again: this is another)
			if (boards.some((v) => v.connected()) || this.#fits(view, o, seen) !== true) continue;
			// (its old board may still be with it, off the page, or gone from it: then the session says where it was)
			const here = boards.some((v) => v.lastPane() === pane) || o.lastPane === pane;
			if (!best || (here && !mine) || (here === mine && o.stamp > best.stamp)) {
				best = o;
				mine = here;
			}
		}
		return best && { session: best, here: mine };
	}

	/** Give a board the session that turned out to be its own, in place of the one it had. */
	#take(view: BoardView, s: Session): void {
		const from = view.session;
		view.attach(s);
		s.stamp = Date.now();
		if (from && from !== s && from.views.size === 0) this.sessionReleased(from);
		if (s === this.#dormant) {
			this.#dormant = null;
			this.activeSession = s;
			this.#syncPanels();
		}
	}

	/**
	 * This board is not its session's. Give it the session whose block it does stand
	 * on, if one is waiting for its board, or else one of its own.
	 */
	#rehome(view: BoardView, seen: Seen | null = null): Session {
		const from = view.session;
		const path = from?.notePath ?? '';
		this.#unsure.delete(view);
		seen ??= evidence(this.app, path, view, view.containerEl, view.source);
		if (seen && seen.ord !== null && seen.ord >= 0) {
			const now = Date.now();
			const loose = squash(view.source);
			const pane = view.pane();
			const other = this.#sessions.find(
				(o) =>
					o !== from &&
					o.notePath === path &&
					!o.gone &&
					(this.#waits(o, view.source) || this.#wroteLately(o, loose, now) > 0) &&
					this.#fits(view, o, seen) === true &&
					// (two boards in one pane are two blocks, never one)
					!Array.from(o.views).some((v) => v instanceof BoardView && v.pane() === pane && v.connected()),
			);
			if (other) {
				this.#take(view, other);
				return other;
			}
		}
		return this.#ownSession(view, path);
	}

	/** Does an editor that has the note open hold this session's block, as the session knows it? */
	#noteHolds(s: Session): boolean {
		return editorsHold(this.app, s.notePath, s.body) === true;
	}

	/** Read the SGF file behind a board (once, however many boards are waiting for it). */
	#loadFile(s: Session): Promise<void> {
		let p = this.#loads.get(s);
		if (!p) {
			p = loadGame(this.app, s).then(() => {
				this.#loads.delete(s);
				s.emit();
			});
			this.#loads.set(s, p);
		}
		return p;
	}

	/**
	 * A board whose drawing is older than its session's text is normally about to be
	 * drawn again. But a renderer may just as well keep such a drawing and use it for
	 * another block that reads the same, and then it must not go on showing this
	 * session. The renderer's own copy of the note tells the two apart: once that holds
	 * the block as we wrote it, a drawing made from the older text is not of our block.
	 */
	#displaced(view: BoardView, s: Session): boolean {
		if (alike(view.source, s.body)) return false;
		const info = view.sectionInfo();
		if (info) {
			if (reading(read(info.text).blocks, s.body).length > 0) return true;
		} else {
			// (no word from the renderer; an editor may still know which block the board stands on)
			const under = blockUnder(this.app, s.notePath, view.containerEl, view.part);
			if (under !== null) {
				if (!alike(under, s.body)) return true;
			} else if (view.connected()) {
				// Nothing at all says where this drawing stands (an embedded note is the likely
				// case). Then there are two signs that its pane is not going to replace it: the
				// pane has drawn the text as it stands now, or it has had ample time to.
				if (this.#drawn(s.notePath, view.pane(), s.body, view) || Date.now() - s.lastWrite > HANDBACK) return true;
			}
		}
		// Otherwise the new drawing is still to come (a pane that follows the editor late).
		// Unless no editor holds what we wrote any more: an undo there took it back before
		// this pane ever saw it. Then no drawing is coming, and the board can only be
		// what it was drawn from.
		return editorsHold(this.app, s.notePath, s.body) === false;
	}

	/** Is there a board in this pane, other than `but`, that was drawn from this text of this note? */
	#drawn(path: string, pane: unknown, body: string, but: BoardView): boolean {
		for (const o of this.#sessions) {
			if (o.notePath !== path) continue;
			for (const v of o.views) {
				if (v !== but && v instanceof BoardView && v.connected() && v.pane() === pane && alike(v.source, body)) return true;
			}
		}
		return false;
	}

	/**
	 * Does this board stand on another block than its session's? That is so when the
	 * session's block can be followed through the note's changes to one place and the
	 * board stands on another: a renderer that keeps drawings by their text has put
	 * this one on a block that reads the same. (When the block can not be followed,
	 * because the note was rearranged around it, the board is the one that knows.)
	 */
	#misplaced(view: BoardView, s: Session, seen: Seen | null = null): boolean {
		if (!s.place || !alike(view.source, s.body)) return false;
		seen ??= evidence(this.app, s.notePath, view, view.containerEl, view.source);
		// (an editor moves a board with its block, whatever happens to the note: there the board is always right)
		if (!seen || seen.editor || seen.ord === null || seen.ord < 0) return false;
		const at = this.#expected(s, seen.note);
		return at !== null && at.ord !== seen.ord;
	}

	/** Give a board a session of its own, made from the text it was drawn from. */
	#ownSession(view: BoardView, path: string): Session {
		const from = view.session;
		this.#unsure.delete(view);
		const own = this.#newSession(path, view.source);
		view.attach(own);
		if (!own.ready && !own.error) void this.#loadFile(own);
		if (from && from.views.size === 0) this.sessionReleased(from);
		return own;
	}

	/** Several boards show one session: see that each of them really is a drawing of its block. */
	#settle(s: Session): void {
		if (this.#unloaded) return;
		const kept: BoardView[] = [];
		for (const v of Array.from(s.views)) {
			if (!(v instanceof BoardView) || this.#unsure.has(v)) continue;
			if (this.#displaced(v, s)) {
				this.#ownSession(v, s.notePath).lost = true;
			} else if (alike(v.source, s.body) && v.connected()) {
				// Two drawings of the block as it stands, in one pane: those are two blocks
				// that read the same. The newcomer goes its own way.
				if (kept.some((k) => k.pane() === v.pane())) this.#rehome(v);
				else kept.push(v);
			}
		}
	}

	/** See that no board of this note shows a session whose block it is not (or no longer) a drawing of. */
	#sweep(path: string): void {
		if (this.#unloaded) return;
		// (nothing in here changes a note: what an editor holds is fetched once for all its boards)
		const held = new Map<MarkdownView, Note>();
		for (const s of this.#sessions.slice()) {
			if (s.notePath !== path) continue;
			for (const v of Array.from(s.views)) {
				if (!(v instanceof BoardView) || v.session !== s || this.#unsure.has(v)) continue;
				if (this.#displaced(v, s)) {
					// (a drawing of what the block used to read: its text says nothing about which block that is)
					this.#ownSession(v, path).lost = true;
					continue;
				}
				if (!alike(v.source, s.body)) continue;
				const seen = evidence(this.app, path, v, v.containerEl, v.source, held);
				if (this.#misplaced(v, s, seen)) this.#rehome(v, seen);
				// (and while we are here: a board that is where it should be knows the latest about its block)
				else this.#learn(s, v, seen);
			}
		}
	}

	/** Is the system's own undo being listened for? */
	#undoWatched = false;

	/**
	 * The system's own undo, meant for a board: caught before the note's text gets it (see
	 * undoAsked). Listened for once a board has been used.
	 */
	#watchUndo(): void {
		if (this.#undoWatched) return;
		this.#undoWatched = true;
		this.registerDomEvent(
			document,
			'beforeinput',
			(ev) => {
				const s = this.activeSession;
				if (!s || !s.ready || document.activeElement?.matches('input, textarea')) return;
				const view = s.lastView instanceof BoardView ? s.lastView : null;
				// (a board in the reading view takes no keys while its block is being edited)
				const board = !!view?.focusState() && !(s.edit && view.readOnlyPane());
				if (!(board || this.#panelInUse()) || !undoAsked(s, ev)) return;
				ev.preventDefault();
				ev.stopImmediatePropagation();
			},
			true,
		);
	}

	/** A board was clicked or focused: the panel follows it from now on. */
	useSession(view: BoardView): void {
		if (!view.session || this.#unloaded) return;
		this.#watchUndo();
		if (view.session.link) {
			// (drawn from a link: no block, so nothing to settle about one; it is the panel's board)
			const s = view.session;
			s.lastView = view;
			s.stamp = Date.now();
			if (this.activeSession !== s) {
				this.activeSession = s;
				this.#dormant = null;
				this.#syncPanels();
			}
			return;
		}
		// (it is about to be used: whose board it is has to be settled now)
		this.#confirm(view, true);
		let s = view.session as Session | null;
		if (!s) return;
		if (this.#displaced(view, s)) {
			s = this.#ownSession(view, s.notePath);
			s.lost = true;
		} else if (this.#misplaced(view, s)) {
			s = this.#rehome(view);
		}
		this.#checkEmbed(view, s);
		s.lastView = view;
		this.#learn(s, view);
		s.stamp = Date.now();
		if (this.activeSession !== s) {
			this.activeSession = s;
			this.#dormant = null;
			this.#syncPanels();
		}
	}

	/**
	 * A board that is shown through an embed (`![[Other note]]`) belongs to the embedded
	 * note. Obsidian is expected to say so itself; should it name the note that does the
	 * embedding instead, the block would be looked for in the wrong file. Then the board
	 * is not edited from here at all.
	 */
	#checkEmbed(view: BoardView, s: Session): void {
		if (s.fixed) return;
		const src = view.containerEl.closest('.internal-embed[src]')?.getAttribute('src');
		if (!src) return;
		const link = src.split('|')[0].split('#')[0].trim();
		// (an embed of a heading or block of the same note has no file name of its own)
		const file = link ? this.app.metadataCache.getFirstLinkpathDest(link, s.notePath) : null;
		if (file && file.path !== s.notePath) s.fixed = t('this board is shown through an embed of another note. Open that note itself to edit the board.');
	}

	/**
	 * Learn from a board on screen where its session's block stands, and what exactly
	 * the note holds there, while it can still tell. (Saving relies on both.)
	 */
	#learn(s: Session, view: BoardView, seen: Seen | null = null): void {
		// (an older drawing can not say anything about the text as it stands now;
		// what was learnt when that text was written still holds)
		if (!alike(view.source, s.body)) return;
		seen ??= evidence(this.app, s.notePath, view, view.containerEl, view.source);
		if (!seen || seen.ord === null || seen.ord < 0) return;
		let ahead: string | null = null;
		if (!seen.editor) {
			// (the board is on another block than ours has got to: not ours to learn from.
			// The caller sees to such a board.)
			const at = this.#expected(s, seen.note);
			if (at && at.ord !== seen.ord) return;
			// A renderer's copy of the note may be behind the note as an editor holds it.
			// Then what is known already is the fresher of the two: that has been carried
			// along with the note itself.
			const held = editorTexts(this.app, s.notePath);
			const copy = seen.note;
			if (held.length && !held.some((h) => sameText(h, copy.text))) {
				if (s.place) return;
				ahead = held[0];
			}
		}
		const dirty = s.dirtyTree || s.dirtyHeader || s.saving;
		s.place = { ord: seen.ord, total: seen.note.blocks.length };
		s.known = seen.note.text;
		s.witnessed = seen.note.text;
		s.lost = false;
		// An edit that is waiting was made on the block as it read then: that is what it
		// has to be checked against, whatever the note holds by now.
		if (!dirty || s.raw === null) s.raw = seen.note.blocks[seen.ord].body;
		// (learnt from a copy that is behind: brought up to the note as it stands, if the two are close enough for that)
		if (ahead !== null) this.#carry(s.notePath, ahead);
	}

	/**
	 * The note is seen to read `text` now. Whatever a session knows about where its
	 * block stands is carried over to that, so that it is never more than one change
	 * behind. (A session whose block the change itself touched keeps what it knew, for
	 * what that is worth: the text may come back, with an undo.)
	 */
	#carry(path: string, text: string): void {
		let now: Note | null = null;
		for (const s of this.#sessions) {
			if (s.notePath !== path || !s.place || s.known === null || s.known === text) continue;
			now ??= read(text);
			const next = follow(read(s.known), s.place, now);
			if (next) {
				s.place = next;
				s.known = text;
			}
		}
	}

	/** A note was changed in an editor. */
	#edited(editor: Editor, path: string | undefined): void {
		if (!path || this.#unloaded) return;
		let any = false;
		let waiting = false;
		for (const s of this.#sessions) {
			if (s.notePath !== path || !s.place) continue;
			any = true;
			waiting ||= s.dirtyTree || s.dirtyHeader || s.saving;
		}
		if (!any) return;
		if (waiting) {
			// (an edit is on its way into this note: it must not lose sight of its block for a moment)
			this.#carry(path, editor.getValue());
			return;
		}
		// Otherwise not at every key: a moment later will do.
		if (this.#carrying.has(path)) return;
		this.#carrying.set(
			path,
			window.setTimeout(() => {
				this.#carrying.delete(path);
				const held = editorTexts(this.app, path);
				if (held.length) this.#carry(path, held[0]);
			}, CARRY_DELAY),
		);
	}

	/** A board left the screen. */
	sessionReleased(s: Session): void {
		if (s.dirtyTree || s.dirtyHeader) this.requestSave(s, true);
		if (s.edit && s.views.size === 0) {
			// An unlocked board gone with its note (not one scrolled out of sight, nor drawn
			// again): what the panel was brought forward over comes back.
			window.setTimeout(() => {
				if (!this.#unloaded && s.edit && s.views.size === 0 && !this.#noteOpen(s.notePath)) this.#panelDone(s);
			}, 500);
		}
		if (s === this.activeSession && s.views.size === 0) {
			// The panel's board is gone. A re-render brings it straight back; if it does not
			// return in a moment the panel lets go of it (and takes it up again if it ever does).
			const letGo = (): void => {
				if (this.#unloaded || this.activeSession !== s || s.views.size > 0) return;
				// Not while the panel itself is being used, though: someone is writing a
				// comment for a board that has scrolled out of sight.
				if (this.#panelInUse()) {
					window.setTimeout(letGo, 500);
					return;
				}
				this.activeSession = null;
				this.#dormant = s;
				this.#syncPanels();
				this.#prune();
			};
			window.setTimeout(letGo, 500);
		}
		this.#prune();
	}

	/** Does the move tree panel have the keyboard? */
	#panelInUse(): boolean {
		return this.app.workspace.getLeavesOfType(VIEW_TYPE).some((leaf) => {
			const el = leaf.view.containerEl;
			const active = el.ownerDocument.activeElement;
			return active !== null && el.contains(active);
		});
	}

	/** Save for the last time (the plugin is being switched off, or Obsidian is closing): there will be no other try. */
	/** How a save reports back (for a board saved from outside the plugin's own list: an SGF file's tab). */
	get saveHooks(): SaveHooks {
		return this.#hooks;
	}

	async #lastSave(s: Session): Promise<void> {
		const outcome = await saveSession(this.app, s, this.#hooks);
		if (outcome === 'failed') new Notice('Kifu: ' + t('an edit could not be written before closing, and is lost.'), 10000);
	}

	/** A save has been tried. */
	#saved(s: Session, outcome: Outcome): void {
		if (this.#unloaded) return;
		if (s.gone) {
			// it left the session with nothing to show for itself: the session goes
			if (this.activeSession === s) {
				this.activeSession = null;
				this.#syncPanels();
			}
			this.#prune();
		} else if (outcome === 'failed' && (s.dirtyTree || s.dirtyHeader) && !this.#timers.has(s)) {
			// the disk said no: that may pass
			const wait = RETRY_WAITS[Math.min(s.failures, RETRY_WAITS.length) - 1] ?? RETRY_WAITS[0];
			this.requestSave(s, false, wait);
		} else if (outcome === 'ok' && !s.dirtyTree && !s.dirtyHeader) {
			// All of it is written, so the typing has paused (a write waits for a pause): a
			// comment that was being typed shows its markdown under the board again, though
			// the comment box may still have the keyboard.
			s.doneTyping();
		}
	}

	#pruning = false;

	/**
	 * Forget sessions nobody is looking at, unless there is something to come back to.
	 * (A moment later: boards leave in bunches, a whole note's worth at once, and this
	 * sorts every session each time it runs.)
	 */
	#prune(): void {
		if (this.#pruning) return;
		this.#pruning = true;
		queueMicrotask(() => {
			this.#pruning = false;
			if (!this.#unloaded) this.#pruneNow();
		});
	}

	#pruneNow(): void {
		const now = Date.now();
		const idle = (s: Session) => s.views.size === 0 && s !== this.activeSession;
		const unfinished = (s: Session) => s.dirtyTree || s.dirtyHeader || s.saving;
		const worthKeeping = (s: Session) =>
			!s.gone && (s.edit || s.moved || unfinished(s) || now - s.lastWrite < HANDBACK);
		this.#sessions = this.#sessions.filter((s) => !idle(s) || worthKeeping(s));
		const kept = this.#sessions.filter(idle).sort((a, b) => b.stamp - a.stamp);
		for (const s of kept.slice(KEEP)) {
			if (!unfinished(s)) this.#sessions.splice(this.#sessions.indexOf(s), 1);
		}
		if (this.#dormant && !this.#sessions.includes(this.#dormant)) this.#dormant = null;
	}

	toggleLock(s: Session): void {
		// (the reading view has no lock; nor has the panel, for a board shown only there)
		if (!s.edit && s.onlyRead) return;
		if (!s.edit && s.cantEdit) {
			new Notice(`Kifu: ${s.cantEdit}`);
			return;
		}
		// (someone who has used a lock knows what it is for)
		this.#hintDone();
		const unlocked = (): void => {
			// (on a phone the sidebar is a drawer that would cover the board)
			if (s.edit && this.settings.revealPanel && !Platform.isMobile) void this.showPanel(false, true, true, this.#leafOf(s));
			if (!s.edit) this.#panelDone(s);
		};
		// Moves played on the locked board would become part of the record: ask first
		// (unless "Always discard" was chosen once).
		const played = s.edit ? 0 : s.playedMoves;
		if (played > 0 && this.settings.playedMoves === 'discard') {
			s.setEdit(true, false);
			unlocked();
			return;
		}
		if (played > 0) {
			new KeepPlayedPrompt(this, played, (keep) => {
				if (s.edit || s.gone) return;
				s.setEdit(true, keep);
				unlocked();
			}).open();
			return;
		}
		s.setEdit(!s.edit);
		unlocked();
	}

	/**
	 * New to Kifu (a fresh install, no lock used yet) and clicking a locked board that could be
	 * unlocked: what the lock is for is said once, instead of the move being played. Was it?
	 * (A board typed into a note arrives locked, and someone setting it up by clicking would
	 * otherwise wonder why none of it was saved.)
	 */
	unlockHint(s: Session): boolean {
		if (!this.settings.unlockHint || s.onlyRead || s.cantEdit) return false;
		this.#hintDone();
		// (unlocked meanwhile, say in another pane, or gone: nothing to do)
		new UnlockHint(this, () => {
			if (!s.edit && !s.gone) this.toggleLock(s);
		}).open();
		return true;
	}

	/** The hint about the lock is not wanted (any more). */
	#hintDone(): void {
		if (!this.settings.unlockHint) return;
		this.settings.unlockHint = false;
		void this.#writeSettings();
	}

	/** Lock a board that was left unlocked, now that it is shown only in the reading view. */
	lockIfOnlyRead(s: Session): void {
		if (s.edit && s.onlyRead) {
			s.setEdit(false);
			this.#panelDone(s);
		}
	}

	/**
	 * One of our sessions has rewritten its block: number `ord` of the note, which read
	 * `before` and reads `after` now; the block itself read `was`. Other sessions may
	 * have been showing that very block (in another pane), every other session's block
	 * may have moved by some lines, and a renderer may answer the change by moving
	 * drawings about.
	 */
	#wrote(s: Session, before: Note, after: Note, ord: number, was: string): void {
		if (this.#unloaded) return;
		const path = s.notePath;
		for (const o of this.#sessions.slice()) {
			if (o === s || o.notePath !== path) continue;
			if (!o.place || o.known === null) {
				// It never learnt where its block is. If it reads what this block read, there is
				// no telling whether it was a drawing of this very block: its text must not lead
				// it to another block that reads the same.
				if (alike(o.body, was)) o.lost = true;
				continue;
			}
			// where its block stood a moment ago
			const at = follow(read(o.known), o.place, before);
			if (!at) continue;
			if (at.ord === ord) {
				// Theirs is the block that was rewritten. Their boards show what it used to
				// read, and vouch for nothing any more: the renderer is about to replace them,
				// or has moved them to a block that reads the same. Each starts afresh from
				// the text it was drawn from, and has to see for itself where it stands.
				for (const v of Array.from(o.views)) {
					if (v instanceof BoardView && !alike(v.source, s.body)) this.#ownSession(v, path).lost = true;
				}
				continue;
			}
			// Theirs was not touched: what they know moves on with the note. (And a write
			// of ours changes one block and nothing else: a place that was certain before
			// it is as certain after.)
			const next = follow(before, at, after);
			if (next) {
				if (o.witnessed !== null && sameText(o.witnessed, before.text)) o.witnessed = after.text;
				o.place = next;
				o.known = after.text;
			}
		}
		// The renderer may have re-used drawings for the blocks after this one...
		this.#sweep(path);
		// ...or may be about to (one that draws a moment later)...
		queueMicrotask(() => this.#sweep(path));
		// ...and a drawing that is still showing the old text when every pane has had ample
		// time to replace it is not going to be replaced (see #displaced).
		window.clearTimeout(this.#late.get(path));
		this.#late.set(
			path,
			window.setTimeout(() => {
				this.#late.delete(path);
				this.#sweep(path);
			}, HANDBACK + 250),
		);
	}

	later(fn: () => void, ms: number): () => void {
		const id = window.setTimeout(fn, ms);
		return () => window.clearTimeout(id);
	}

	/* ----------------------------------------------------------------- saving */

	/**
	 * Schedule a save. It never happens within the call itself: we may be in the
	 * middle of an editor update (a board being taken off the page), and the editor
	 * may not be changed from in there.
	 */
	/** See SAVE_DELAY. (The checks set it shorter, to get through their scenarios.) */
	saveDelay = SAVE_DELAY;

	requestSave(s: Session, now = false, delay = this.saveDelay): void {
		if (s.gone) return;
		const pending = this.#timers.get(s);
		if (pending) window.clearTimeout(pending.id);
		const fire = (): void => {
			// (not while a press on one of its boards is held: let it end first. Nor one on
			// another board of its note: a board beside it is drawn again with it, and a press
			// would lose the board under it.)
			const held = (o: Session): boolean => Array.from(o.views).some((v) => v instanceof BoardView && v.pressed);
			if (!now && (held(s) || this.#sessions.some((o) => o !== s && o.notePath === s.notePath && held(o)))) {
				this.#timers.set(s, { id: window.setTimeout(fire, PRESS_WAIT) });
				return;
			}
			this.#timers.delete(s);
			void saveSession(this.app, s, this.#hooks).then((outcome) => this.#saved(s, outcome));
		};
		this.#timers.set(s, { id: window.setTimeout(fire, now ? 0 : delay) });
	}

	/** Someone is at work on this board: a write that is waiting waits a full pause again. */
	stillBusy(s: Session): void {
		if (this.#timers.has(s) && (s.dirtyTree || s.dirtyHeader)) this.requestSave(s);
	}

	/**
	 * Keep up with what happens around the boards: notes being written, files being
	 * renamed, SGF files changing underneath open boards, Obsidian closing.
	 */
	#watch(): void {
		if (this.#watching) return;
		this.#watching = true;
		// (Obsidian waits for these before it quits: an edit made a moment ago still gets written)
		this.registerEvent(
			this.app.workspace.on('quit', (tasks) => {
				for (const s of this.#sessions) {
					if ((s.dirtyTree || s.dirtyHeader) && !s.gone) tasks.add(() => this.#lastSave(s));
				}
			}),
		);
		this.registerEvent(this.app.workspace.on('editor-change', (editor, info) => this.#edited(editor, info.file?.path)));
		const vault = this.app.vault;
		this.registerEvent(vault.on('modify', (file) => void this.#onModify(file)));
		this.registerEvent(
			vault.on('rename', (file, oldPath) => {
				for (const s of this.#sessions) {
					if (s.notePath === oldPath) s.notePath = file.path;
					if (s.filePath === oldPath) s.filePath = file.path;
				}
				this.#retryMissing();
			}),
		);
		this.registerEvent(vault.on('create', () => this.#retryMissing()));
	}

	/** A file appeared or moved: boards that could not find their SGF file look again. */
	#retryMissing(): void {
		if (!this.#sessions.some((s) => s.fileRef && !s.ready && s.error)) return;
		window.clearTimeout(this.#retry);
		this.#retry = window.setTimeout(() => {
			for (const s of this.#sessions) {
				if (!s.fileRef || s.ready || !s.error) continue;
				s.error = '';
				void this.#loadFile(s);
			}
		}, 300);
	}

	/**
	 * Files were renamed: point the links Obsidian does not see at their new names — in the
	 * comments of games (in kifu blocks and .sgf files) and in "sgf:" lines, all of them
	 * inside code blocks. Open boards are put right in memory and save the way they save
	 * any edit; every other note and file is rewritten directly. Obsidian's own setting
	 * holds here too: when it does not update links by itself, these are left alone.
	 */
	async #relink(): Promise<void> {
		const pairs = this.#renamed;
		this.#renamed = new Map();
		const config = (this.app.vault as unknown as { getConfig?: (key: string) => unknown }).getConfig?.('alwaysUpdateLinks');
		if (config === false) return;
		const vault = this.app.vault;
		const meta = this.app.metadataCache;
		const renamed = new Map<string, string>();
		for (const [from, first] of pairs) {
			// (renamed again within the same burst: where it ended up)
			let to = first;
			for (let k = 0; k < pairs.size && pairs.has(to); k++) to = pairs.get(to) as string;
			if (to !== from && vault.getAbstractFileByPath(to) instanceof TFile) renamed.set(from, to);
		}
		if (!renamed.size) return;
		const world: LinkWorld = {
			reaches: (target, source) => meta.getFirstLinkpathDest(target, source)?.path ?? null,
			name: (path, source, keepMd) => {
				const f = vault.getAbstractFileByPath(path);
				return f instanceof TFile ? meta.fileToLinktext(f, source, !keepMd) : path;
			},
		};
		const comments = (source: string): ((text: string) => string) => {
			const retarget = makeRetarget(world, renamed, source);
			return (text) => rewriteLinks(text, retarget);
		};
		const ref = (notePath: string): ((value: string) => string | null) => {
			const retarget = makeRetarget(world, renamed, notePath);
			return (value) => sgfRef(value, retarget);
		};
		// 1. Open boards. What they write is theirs: the direct rewriting below leaves it alone.
		const ownFiles = new Set<string>();
		const ownBlocks = new Map<string, string[]>();
		for (const s of this.#sessions) {
			if (s.gone || !s.ready) continue;
			if (s.filePath) ownFiles.add(s.filePath);
			ownBlocks.set(s.notePath, [...(ownBlocks.get(s.notePath) ?? []), s.body]);
			// (a file the board will not write to, it does not get written to here either)
			if (!s.readOnly) s.relink(comments(s.filePath ?? s.notePath), ref(s.notePath));
		}
		// 2. Every other note and .sgf file. A link to a renamed file has the old name in it
		//    (spaces perhaps written %20): a file with none of them is read no further.
		const olds = [...renamed.keys()].flatMap((p) => {
			const name = (p.split('/').pop() ?? p).replace(/\.[^.]+$/, '').toLowerCase();
			return [name, name.replace(/ /g, '%20')];
		});
		for (const file of vault.getFiles()) {
			const ext = file.extension.toLowerCase();
			if (ext === 'sgf' ? ownFiles.has(file.path) : ext !== 'md') continue;
			// (a note without a code block has no kifu block in it)
			if (ext === 'md' && meta.getFileCache(file)?.sections?.every((sec) => sec.type !== 'code')) continue;
			try {
				const data = await vault.cachedRead(file);
				const low = data.toLowerCase();
				if (!olds.some((o) => low.includes(o))) continue;
				const fix = comments(file.path);
				if (ext === 'sgf') {
					if (rewriteComments(data, fix) !== data) await vault.process(file, (now) => rewriteComments(now, fix));
				} else {
					const mine = ownBlocks.get(file.path) ?? [];
					const fixRef = ref(file.path);
					await rewriteBlocks(this.app, file, (body) => (mine.includes(body) ? null : relinkBody(body, fix, fixRef)));
				}
			} catch (e) {
				console.error(`Kifu: the links in ${file.path} could not be brought up to date`, e);
			}
		}
	}

	async #onModify(file: TAbstractFile): Promise<void> {
		const path = file.path;
		// (most files written are no board's note: nothing to do, now or a moment later)
		if (this.#sessions.some((s) => s.notePath === path)) {
			// A note was written. What is known about its blocks goes along with it...
			this.#catchUp(file);
			// ...and none of its boards must be left waiting for a drawing that will not come,
			// or on another block than its own (now, and once every pane has had its turn to
			// follow).
			this.#sweep(path);
			window.setTimeout(() => this.#sweep(path), 0);
		}
		for (const s of this.#sessions.slice()) {
			if (s.filePath !== path) continue;
			if (!s.ready) {
				// (a board that could not show the file as it was: the file is different now)
				if (s.error) {
					s.error = '';
					void this.#loadFile(s);
				}
				continue;
			}
			try {
				await refreshGame(this.app, s);
			} catch (e) {
				s.error = (e as Error).message;
				s.emit();
			}
		}
	}

	/** A note's file was written: carry what is known about its blocks over to what it holds now. */
	#catchUp(file: TAbstractFile): void {
		const path = file.path;
		if (!(file instanceof TFile) || !this.#sessions.some((s) => s.notePath === path && s.place)) return;
		// (an editor that has the note open holds the latest there is)
		const held = editorTexts(this.app, path);
		if (held.length) {
			this.#carry(path, held[0]);
			return;
		}
		const turn = (this.#reads.get(path) ?? 0) + 1;
		this.#reads.set(path, turn);
		void this.app.vault.cachedRead(file).then(
			(text) => {
				if (!this.#unloaded && this.#reads.get(path) === turn && !editorTexts(this.app, path).length) this.#carry(path, text);
			},
			() => undefined,
		);
	}

	/* ------------------------------------------------------------------ panel */

	#syncPanels(): void {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
			if (leaf.view instanceof TreePanel) leaf.view.setSession(this.activeSession);
		}
	}

	/** Where the panel opens, and what it is to put back. (Made when first wanted.) */
	#panelPlace: PanelPlace | null = null;

	#panels(): PanelPlace {
		return (this.#panelPlace ??= new PanelPlace(this.app.workspace));
	}

	/**
	 * Make sure the panel is open in its place (in a pane beside the note: only when it is to
	 * be shown); optionally bring it forward. `remember`: what that changes is put back once
	 * the board is locked again or its note closed. `near`: the pane of the board it is for.
	 */
	async showPanel(focus: boolean, reveal = true, remember = false, near: WorkspaceLeaf | null = null): Promise<void> {
		try {
			await this.settingsLoaded();
			const leaf = await this.#panels().open(this.settings.treePlace, { focus, reveal, remember, near });
			if (leaf?.view instanceof TreePanel) leaf.view.setSession(this.activeSession);
		} catch (e) {
			console.error('Kifu: could not open the move tree panel', e);
		}
	}

	/** The commands, each with its name in English (named again when the language changes) and what Obsidian put in front of it. */
	#commands: { cmd: Command; english: string; prefix: string }[] = [];

	/** Add a command, named (its name marked with msg()) in the language in use. */
	#command(c: Command): void {
		const english = c.name;
		const name = t(english);
		const cmd = this.addCommand({ ...c, name });
		// (Obsidian puts the plugin's name in front)
		this.#commands.push({ cmd, english, prefix: cmd.name.endsWith(name) ? cmd.name.slice(0, cmd.name.length - name.length) : '' });
	}

	/**
	 * The Language setting changed (the settings page draws itself again): the commands, the
	 * boards' buttons and the panel are named again. (Menus and prompts are made as they open.)
	 */
	languageChanged(): void {
		for (const { cmd, english, prefix } of this.#commands) cmd.name = prefix + t(english);
		this.#refreshAll();
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
			if (leaf.view instanceof TreePanel) leaf.view.relabel();
		}
	}

	/** The setting of where the panel opens changed: it goes there. */
	async panelMoved(): Promise<void> {
		try {
			await this.#panels().move(this.settings.treePlace);
		} catch (e) {
			console.error('Kifu: could not move the move tree panel', e);
		}
	}

	/** A board is locked again, or gone with its note: what bringing the panel forward covered comes back. */
	#panelDone(s: Session): void {
		// (not while another board is unlocked on screen)
		for (const o of [...this.#sessions, ...this.#detached]) if (o !== s && o.edit && o.views.size > 0) return;
		// The keyboard, on the board or in the panel, stays with the board. Obsidian gives it to
		// the note's text when it closes a sidebar that holds the pane in use, and a press in the
		// panel (on its lock, say) makes the panel that pane: Enter would then go into the note.
		// A panel put out of sight loses it too (once its sidebar has slid shut, it goes nowhere).
		// (Where the panel stays on show with the keyboard in it, it is left there.)
		const view = s.lastView instanceof BoardView ? s.lastView : null;
		const ours = !!view?.focusState() || this.#panelInUse();
		const hidden = this.#panelPlace?.putBack() ?? false;
		if (ours && view && !view.focusState() && (hidden || !this.#panelInUse())) view.takeKeyboard();
	}

	/** The pane of the board a session was last used in. */
	#leafOf(s: Session): WorkspaceLeaf | null {
		// (an element of the pane: not compared with this window's HTMLElement, it may be in a pop-out window)
		const pane = (s.lastView instanceof BoardView ? s.lastView.pane() : null) as Node | null;
		if (!pane || pane.nodeType !== Node.ELEMENT_NODE) return null;
		let found: WorkspaceLeaf | null = null;
		this.app.workspace.iterateRootLeaves((leaf) => {
			if (!found && pane.contains(leaf.view.containerEl)) found = leaf;
		});
		return found;
	}

	/** Is the note (or SGF file) open in a pane? */
	#noteOpen(path: string): boolean {
		let open = false;
		this.app.workspace.iterateAllLeaves((leaf) => {
			if ((leaf.view as unknown as { file?: { path: string } | null }).file?.path === path) open = true;
		});
		return open;
	}
}

/** Put a board block at the cursor, on lines of its own, and leave the cursor below it. */
/** Put a new board block where the cursor is (with `before`, a line of text above it). */
function insertBlock(editor: Editor, body: string, before = ''): void {
	const cur = editor.getCursor();
	const line = editor.getLine(cur.line);
	const block = (before ? before + '\n\n' : '') + '```' + BLOCK_LANG + '\n' + (body ? body + '\n' : '') + '```';
	const rows = block.split('\n').length;
	let below: number;
	if (line.trim() === '') {
		editor.replaceRange(block + '\n', { line: cur.line, ch: 0 }, { line: cur.line, ch: line.length });
		below = cur.line + rows;
	} else {
		editor.replaceRange('\n' + block, { line: cur.line, ch: line.length });
		below = cur.line + rows + 1;
		// at the very end of the note there is no line below yet
		if (below >= editor.lineCount()) editor.replaceRange('\n', { line: below - 1, ch: 3 });
	}
	// (with the cursor outside the block, Live Preview shows the board straight away)
	editor.setCursor({ line: below, ch: 0 });
}

/** What Kifu uses of Notebook Navigator's API: a place in a folder's menu (items added there and then, not later). */
interface NavigatorApi {
	menus?: {
		registerFolderMenu?: (extend: (ctx: { addItem: (fill: (item: MenuItem) => void) => void; folder: unknown }) => void) => (() => void) | void;
	};
}

interface PromptOptions<T> {
	title: string;
	/** What the text field asks for. */
	desc: string;
	/** What is said when the text is no good. */
	wrong: string;
	/** Kinds of thing a bare number can mean (a link says for itself); none: no choice. */
	kinds?: Record<string, string>;
	/** The kind a link says it is, if it says. */
	kindOf?: (text: string) => string | null;
	/** What to import, or null when the text is no good. */
	parse: (text: string, kind: string) => T | null;
}

/**
 * Asked on unlocking a board that has moves played on it while it was locked: save them
 * into the board's moves, or discard them (this once, or from now on: the "Moves played on
 * a locked board" setting). Closed without an answer, the board stays locked.
 */
class KeepPlayedPrompt extends Modal {
	#plugin: KifuPlugin;
	#count: number;
	#done: (keep: boolean) => void;

	constructor(plugin: KifuPlugin, count: number, done: (keep: boolean) => void) {
		super(plugin.app);
		this.#plugin = plugin;
		this.#count = count;
		this.#done = done;
	}

	onOpen(): void {
		const n = this.#count;
		this.setTitle(t('Keep the moves you played?'));
		this.contentEl.createEl('p', {
			text:
				n === 1
					? t("You played a move on this board while it was locked. Save it as part of the board's moves, or discard it and edit the board as it was.")
					: t("You played {count} moves on this board while it was locked. Save them as part of the board's moves, or discard them and edit the board as it was.", { count: n }),
		});
		const row = this.contentEl.createDiv({ cls: 'modal-button-container' });
		const answer = (keep: boolean): void => {
			this.close();
			this.#done(keep);
		};
		row.createEl('button', { text: t('Always discard') }).addEventListener('click', () => {
			this.#plugin.settings.playedMoves = 'discard';
			void this.#plugin.saveSettings();
			answer(false);
		});
		row.createEl('button', { text: t('Discard') }).addEventListener('click', () => answer(false));
		const save = row.createEl('button', { cls: 'mod-cta', text: t('Save') });
		save.addEventListener('click', () => answer(true));
		window.setTimeout(() => save.focus(), 0);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/**
 * New to Kifu: what the lock is for, at the first click on a locked board (see unlockHint).
 * The click plays nothing: unlocking here, the board is set up from where it was.
 */
class UnlockHint extends Modal {
	#unlock: () => void;

	constructor(plugin: KifuPlugin, unlock: () => void) {
		super(plugin.app);
		this.#unlock = unlock;
	}

	onOpen(): void {
		this.setTitle(t('This board is locked'));
		// each line beside an icon, so that their words line up: a "!" for what is not saved, and the
		// lock as the board shows it (what to look for)
		const line = (name: string, text: string): void => {
			const p = this.contentEl.createEl('p', { cls: 'kifu-hint-line' });
			icon(p, name);
			p.createSpan({ text });
		};
		line('alert', t('Plays on a locked board are not saved.'));
		line('lock', t('To unlock the board, click the lock next to it on the upper-right corner, or press Enter on it.'));
		// and where it is: a board's corner, in the theme's colors (no alt text: the words above say it)
		const dark = document.body.classList.contains('theme-dark');
		this.contentEl.createDiv({ cls: 'kifu-hint-shot' }).createEl('img', {
			attr: { src: dark ? LOCK_SHOT.dark : LOCK_SHOT.light, width: LOCK_SHOT.width, height: LOCK_SHOT.height, alt: '' },
		});
		const row = this.contentEl.createDiv({ cls: 'modal-button-container' });
		row.createEl('button', { text: t('Keep it locked') }).addEventListener('click', () => this.close());
		const unlock = row.createEl('button', { cls: 'mod-cta', text: t('Unlock it') });
		unlock.addEventListener('click', () => {
			this.close();
			this.#unlock();
		});
		window.setTimeout(() => unlock.focus(), 0);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/** Asks what to import: its number, or a link to it (and, where it matters, what kind of thing a number is). */
class ImportPrompt<T> extends Modal {
	#opts: PromptOptions<T>;
	#done: (what: T) => void;

	constructor(plugin: KifuPlugin, opts: PromptOptions<T>, done: (what: T) => void) {
		super(plugin.app);
		this.#opts = opts;
		this.#done = done;
	}

	onOpen(): void {
		const o = this.#opts;
		this.setTitle(o.title);
		let value = '';
		let kind = o.kinds ? Object.keys(o.kinds)[0] : '';
		let hint: HTMLElement | null = null;
		let pickKind: ((k: string) => void) | null = null;
		const go = (): void => {
			const what = o.parse(value, kind);
			if (what === null) {
				hint?.setText(o.wrong);
				return;
			}
			this.close();
			this.#done(what);
		};
		new Setting(this.contentEl)
			.setName(t('What'))
			.setDesc(o.desc)
			.addText((field) => {
				field.setPlaceholder(t('Number or link')).onChange((v) => {
					value = v;
					hint?.setText('');
					// a link says what it is
					const k = o.kindOf?.(v);
					if (k) pickKind?.(k);
				});
				field.inputEl.addEventListener('keydown', (ev) => {
					if (ev.key === 'Enter') {
						ev.preventDefault();
						go();
					}
				});
				window.setTimeout(() => field.inputEl.focus(), 0);
			})
			.addButton((b) => b.setButtonText(t('Import')).setCta().onClick(go));
		const kinds = o.kinds;
		if (kinds) {
			new Setting(this.contentEl)
				.setName(t('Kind'))
				.setDesc(t('What a number is. A link says for itself.'))
				.addDropdown((d) => {
					for (const [k, label] of Object.entries(kinds)) d.addOption(k, label);
					d.setValue(kind).onChange((v) => {
						kind = v;
					});
					pickKind = (k: string): void => {
						kind = k;
						d.setValue(k);
					};
				});
		}
		hint = this.contentEl.createDiv({ cls: 'kifu-import-hint' });
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

class SgfPicker extends FuzzySuggestModal<TFile> {
	#pick: (file: TFile) => void;

	constructor(plugin: KifuPlugin, choose: (file: TFile) => void) {
		super(plugin.app);
		this.#pick = choose;
		this.setPlaceholder(t('Choose an SGF file…'));
	}

	getItems(): TFile[] {
		// The one place the vault's files are listed: only while this picker is open, and
		// only the SGF files are kept.
		return this.app.vault.getFiles().filter((f) => f.extension.toLowerCase() === 'sgf');
	}

	getItemText(file: TFile): string {
		return file.path;
	}

	onChooseItem(file: TFile): void {
		this.#pick(file);
	}
}

/** A Josekipedia position as a block's text: it rests where the link is to, with what may follow after it. */
function josekiBody(got: Fetched & { moves: number }): string {
	return `move: ${got.moves}\n` + got.sgf;
}
