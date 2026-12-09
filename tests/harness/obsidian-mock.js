/*
 * A stand-in for the parts of the Obsidian API this plugin uses, so the plugin can be
 * exercised in a plain browser. It mimics documented behaviour only:
 *   - code block processors get (source, el, ctx) with el = div.block-language-xxx
 *   - a section is re-rendered (and its render children unloaded) when its text changes
 *   - reading views follow the file; editing views own their text and save it later
 * Where Obsidian's behaviour is not documented, the mock has a switch and the checks
 * are run both ways (asyncRender, lagReading, reuse).
 */
(function () {
	const listeners = () => new Map();

	// Obsidian adds createEl to every node: make an element in the node's document, give it
	// classes, text and attributes, and append it.
	Node.prototype.createDiv = function (o) { return this.createEl('div', o); };
	Node.prototype.createSpan = function (o) { return this.createEl('span', o); };
	// (the global one makes an element on its own)
	window.createDiv = (o) => document.createDocumentFragment().createDiv(o);
	HTMLElement.prototype.setText = function (t) { this.textContent = t; };
	HTMLElement.prototype.empty = function () { this.replaceChildren(); };
	Element.prototype.addClass = function (...c) { this.classList.add(...c); };
	Element.prototype.removeClass = function (...c) { this.classList.remove(...c); };
	Element.prototype.toggleClass = function (c, on) { this.classList.toggle(c, on); };
	// (as Obsidian's: a click and a click of another button, the middle one opening in a new tab)
	HTMLElement.prototype.onClickEvent = function (listener, options) {
		this.addEventListener('click', listener, options);
		this.addEventListener('auxclick', listener, options);
	};
	Node.prototype.createEl = function (tag, o) {
		const e = (this.ownerDocument ?? this).createElement(tag);
		if (typeof o === 'string') o = { cls: o };
		if (o) {
			if (o.cls) for (const c of Array.isArray(o.cls) ? o.cls : [o.cls]) e.classList.add(c);
			if (o.text !== undefined) e.textContent = o.text;
			if (o.attr) for (const k in o.attr) if (o.attr[k] != null) e.setAttribute(k, String(o.attr[k]));
		}
		this.appendChild(e);
		return e;
	};

	class Events {
		constructor() { this._ev = listeners(); }
		on(name, cb) { const l = this._ev.get(name) ?? []; l.push(cb); this._ev.set(name, l); return { name, cb, src: this }; }
		offref(ref) { const l = this._ev.get(ref.name) ?? []; const i = l.indexOf(ref.cb); if (i >= 0) l.splice(i, 1); }
		trigger(name, ...args) { for (const cb of (this._ev.get(name) ?? []).slice()) cb(...args); }
	}

	class Component {
		constructor() { this._loaded = false; this._children = []; this._cleanup = []; }
		load() { if (this._loaded) return; this._loaded = true; this.onload(); for (const c of this._children) c.load(); }
		onload() {}
		unload() {
			if (!this._loaded) return; this._loaded = false;
			for (const c of this._children.splice(0)) c.unload();
			for (const fn of this._cleanup.splice(0)) fn();
			this.onunload();
		}
		onunload() {}
		addChild(c) { this._children.push(c); if (this._loaded) c.load(); return c; }
		removeChild(c) { const i = this._children.indexOf(c); if (i >= 0) { this._children.splice(i, 1); c.unload(); } return c; }
		register(fn) { this._cleanup.push(fn); }
		registerEvent(ref) { this._cleanup.push(() => ref.src.offref(ref)); }
		registerDomEvent(el, type, fn, opts) { el.addEventListener(type, fn, opts); this._cleanup.push(() => el.removeEventListener(type, fn, opts)); }
		registerInterval(id) { this._cleanup.push(() => clearInterval(id)); return id; }
	}

	class MarkdownRenderChild extends Component {
		constructor(containerEl) { super(); this.containerEl = containerEl; }
	}

	/** A small stand-in for Obsidian's renderer: just the inline markdown Kifu comments use. */
	const MarkdownRenderer = {
		render(_app, md, el, _path, _comp) {
			const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
			let h = esc(String(md));
			h = h.replace(/`([^`]+)`/g, (_, c) => `<code>${c}</code>`);
			h = h.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
			h = h.replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');
			h = h.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, link, label) => `<a class="internal-link" href="${link}">${label ?? link}</a>`);
			h = h.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');
			el.innerHTML = `<p>${h}</p>`;
			return Promise.resolve();
		},
	};

	class TAbstractFile { constructor(path) { this.path = path; this.name = path.split('/').pop(); } }
	class TFile extends TAbstractFile {
		constructor(path) { super(path); const i = this.name.lastIndexOf('.'); this.extension = i < 0 ? '' : this.name.slice(i + 1); this.basename = i < 0 ? this.name : this.name.slice(0, i); this.stat = { mtime: Date.now(), size: 0 }; }
	}
	class TFolder extends TAbstractFile { isRoot() { return this.path === '' || this.path === '/'; } }

	const normalizePath = (p) => p.replace(/[\\/]+/g, '/').replace(/^\/|\/$/g, '').replace(/ /g, ' ').normalize();

	class Vault extends Events {
		constructor() {
			super(); this.files = new Map(); this.binary = new Map(); this.writes = [];
			// (files outside the vault's notes, such as a plugin's data.json, are answered by _outside)
			this.adapter = { exists: async (path) => this._outside?.(path) ?? this.files.has(path) };
			// (the app's own settings, as Obsidian keeps them; a scenario may change them)
			this._config = { alwaysUpdateLinks: true };
		}
		getConfig(key) { return this._config[key]; }
		_add(path, data, bytes) { const f = new TFile(path); this.files.set(path, { file: f, data }); if (bytes) this.binary.set(path, bytes); return f; }
		getAbstractFileByPath(p) { return this.files.get(p)?.file ?? null; }
		getFileByPath(p) { return this.getAbstractFileByPath(p); }
		getFiles() { return [...this.files.values()].map((e) => e.file); }
		async cachedRead(f) { await 0; return this.files.get(f.path).data; }
		async read(f) { return this.cachedRead(f); }
		async readBinary(f) { await 0; return this.binary.get(f.path) ?? new TextEncoder().encode(this.files.get(f.path).data).buffer; }
		async modify(f, data) { await 0; this._set(f, data); }
		async delete(f) { await 0; this.files.delete(f.path); this.binary.delete(f.path); this.trigger('delete', f); }
		async create(path, data) {
			await 0;
			if (this.files.has(path)) throw new Error('File already exists.');
			const f = this._add(path, data);
			this.trigger('create', f);
			return f;
		}
		async process(f, fn) {
			await 0;
			const e = this.files.get(f.path);
			const out = fn(e.data);
			if (out !== e.data) this._set(f, out);
			return out;
		}
		_set(f, data) {
			const e = this.files.get(f.path);
			e.data = data; f.stat.mtime = Date.now();
			this.writes.push({ path: f.path, data });
			this.trigger('modify', f);
		}
		_rename(f, to) {
			const old = f.path; const e = this.files.get(old); this.files.delete(old);
			f.path = to; f.name = to.split('/').pop(); this.files.set(to, e);
			const i = f.name.lastIndexOf('.'); f.extension = i < 0 ? '' : f.name.slice(i + 1); f.basename = i < 0 ? f.name : f.name.slice(0, i);
			this.trigger('rename', f, old);
		}
	}

	class MetadataCache extends Events {
		constructor(vault) { super(); this.vault = vault; }
		getFirstLinkpathDest(link, _source) {
			const want = normalizePath(link);
			const all = this.vault.getFiles();
			const low = want.toLowerCase();
			return all.find((f) => f.path === want) ?? all.find((f) => f.path === want + '.md')
				?? all.find((f) => f.name === want) ?? all.find((f) => f.path.endsWith('/' + want))
				// (as Obsidian does: case does not matter, and a note's bare name finds it in any folder)
				?? all.find((f) => f.path.toLowerCase() === low || f.path.toLowerCase() === low + '.md')
				?? all.find((f) => f.extension === 'md' && (f.basename.toLowerCase() === low || f.path.toLowerCase().endsWith('/' + low + '.md')))
				?? null;
		}
		fileToLinktext(file, _source, omitMdExtension = true) {
			const same = this.vault.getFiles().filter((f) => f.name === file.name);
			const text = same.length > 1 ? file.path : file.name;
			return omitMdExtension && file.extension === 'md' ? text.replace(/\.md$/, '') : text;
		}
		// (no cached sections here: whoever asks reads the file itself)
		getFileCache(_file) { return null; }
	}

	/* ---------------------------------------------------------------- markdown */

	const FENCE = /^([ \t>]*)(`{3,}|~{3,})\s*(\S*)/;

	/** Split a note into sections: fenced blocks (incl. callouts wrapping them) and paragraphs. */
	function sections(text) {
		const lines = text.split('\n');
		const out = [];
		let i = 0;
		while (i < lines.length) {
			if (!lines[i].trim()) { i++; continue; }
			const m = FENCE.exec(lines[i]);
			if (m) {
				let j = i + 1;
				const strip = (l) => l.startsWith(m[1]) ? l.slice(m[1].length) : l.replace(/^[ \t>]+/, '');
				while (j < lines.length && !(strip(lines[j]).trim().startsWith(m[2]) && strip(lines[j]).trim().replace(new RegExp(m[2][0] === '`' ? '`' : '~', 'g'), '') === '')) j++;
				// a callout/quote section runs over all its quoted lines
				let start = i, end = Math.min(j, lines.length - 1);
				if (m[1].includes('>')) {
					while (start > 0 && lines[start - 1].startsWith('>')) start--;
					while (end + 1 < lines.length && lines[end + 1].startsWith('>')) end++;
				}
				out.push({ type: 'code', lang: m[3], lineStart: start, lineEnd: end, source: lines.slice(i + 1, j).map(strip).join('\n') + '\n', raw: lines.slice(start, end + 1).join('\n') });
				i = end + 1;
			} else {
				let j = i;
				while (j + 1 < lines.length && lines[j + 1].trim() && !FENCE.test(lines[j + 1])) j++;
				out.push({ type: 'text', lineStart: i, lineEnd: j, raw: lines.slice(i, j + 1).join('\n') });
				i = j + 1;
			}
		}
		return out;
	}

	let docCounter = 0;

	/** Renders a note, re-using the DOM of sections whose text did not change. */
	class Renderer extends Component {
		constructor(app, container, sourcePath, live) {
			super();
			this.app = app; this.container = container; this.sourcePath = sourcePath; this.live = live;
			this.docId = 'doc' + (++docCounter);
			this.rendered = []; // { raw, el, child components }
			this.text = '';
			this.load();
		}
		set(text) {
			this.text = text;
			const next = sections(text);
			const old = this.rendered;
			const result = new Array(next.length);
			let pool;
			if (this.app._reuse === 'ends') {
				// The way a diff would: what is unchanged at the start and at the end of the
				// note keeps its drawing, everything in between is drawn afresh.
				let a = 0;
				while (a < old.length && a < next.length && old[a].raw === next[a].raw) { old[a].sec = next[a]; result[a] = old[a]; a++; }
				let b = 0;
				while (b < old.length - a && b < next.length - a && old[old.length - 1 - b].raw === next[next.length - 1 - b].raw) {
					const r = old[old.length - 1 - b]; r.sec = next[next.length - 1 - b]; result[next.length - 1 - b] = r; b++;
				}
				pool = old.slice(a, old.length - b);
				for (let i = a; i < next.length - b; i++) result[i] = this.make(next[i]);
			} else {
				// By text alone, wherever it stood: a drawing may end up on another section
				// that reads the same. (Nothing says a renderer may not do this.)
				pool = old.slice();
				next.forEach((sec, i) => {
					const k = pool.findIndex((r) => r.raw === sec.raw);
					if (k >= 0) { const r = pool.splice(k, 1)[0]; r.sec = sec; result[i] = r; }
					else result[i] = this.make(sec);
				});
			}
			for (const r of pool) { r.el.remove(); for (const c of r.children) this.removeChild(c); }
			// put them in order
			let prev = null;
			for (const r of result) {
				if (prev ? prev.el.nextSibling !== r.el : this.container.firstChild !== r.el) this.container.insertBefore(r.el, prev ? prev.el.nextSibling : this.container.firstChild);
				prev = r;
			}
			this.rendered = result;
		}
		make(sec) {
			const r = { raw: sec.raw, sec, children: [], el: null };
			const doc = this.container.ownerDocument;
			if (sec.type === 'text') {
				const h = /^(#{1,6})\s+(.*)$/.exec(sec.raw);
				r.el = doc.createElement('div');
				r.el.className = h ? 'el-h' + h[1].length : 'el-p';
				const inner = doc.createElement(h ? 'h' + h[1].length : 'p');
				// ![alt](link) is an image, as Obsidian draws it; ![[file#sub]] an embed of a vault
				// file (drawn by whoever registered its extension); the rest is text
				const text = h ? h[2] : sec.raw;
				const embed = /!\[([^\]\n]*)\]\(\s*<?(https?:\/\/[^\s)>]+)>?\s*\)|!\[\[([^\]|\n]+)(?:\|[^\]\n]*)?\]\]/g;
				let at = 0;
				for (let m; (m = embed.exec(text)); ) {
					inner.append(text.slice(at, m.index));
					at = m.index + m[0].length;
					if (m[3] !== undefined) {
						const span = doc.createElement('span');
						span.className = 'internal-embed';
						span.setAttribute('src', m[3]);
						inner.append(span);
						const hash = m[3].indexOf('#');
						const linkpath = hash < 0 ? m[3] : m[3].slice(0, hash);
						const subpath = hash < 0 ? '' : m[3].slice(hash);
						const file = this.app.metadataCache.getFirstLinkpathDest(linkpath, this.sourcePath);
						const make = file && this.app.embedRegistry._exts.get(file.extension);
						if (!make) { span.textContent = m[3]; continue; }
						const c = make({ app: this.app, containerEl: span, sourcePath: this.sourcePath }, file, subpath);
						r.children.push(c);
						this.addChild(c);
						c.loadFile();
						continue;
					}
					const img = doc.createElement('img');
					img.setAttribute('src', m[2]);
					img.setAttribute('alt', m[1]);
					inner.append(img);
				}
				inner.append(text.slice(at));
				r.el.appendChild(inner);
				// the plugins' post processors, in the reading view
				if (!this.live) {
					const ctx = {
						docId: this.docId, sourcePath: this.sourcePath, frontmatter: null,
						addChild: (c) => { r.children.push(c); this.addChild(c); },
						getSectionInfo: () => null,
					};
					for (const fn of this.app._postProcessors ?? []) { try { fn(r.el, ctx); } catch (e) { console.error('post processor failed', e); } }
				}
				return r;
			}
			const handler = this.app._processors.get(sec.lang);
			const block = doc.createElement('div');
			if (!handler) {
				r.el = doc.createElement('div'); r.el.className = 'el-pre';
				const pre = doc.createElement('pre'); const code = doc.createElement('code'); code.textContent = sec.source; pre.appendChild(code); r.el.appendChild(pre);
				return r;
			}
			block.className = 'block-language-' + sec.lang;
			if (this.live) {
				r.el = doc.createElement('div');
				r.el.className = 'cm-preview-code-block cm-embed-block markdown-rendered cm-lang-' + sec.lang;
				r.el.contentEditable = 'false';
				r.el.appendChild(block);
				const actions = doc.createElement('div'); actions.className = 'embed-actions';
				const edit = doc.createElement('div'); edit.className = 'edit-block-button'; edit.textContent = '</>';
				actions.appendChild(edit); r.el.appendChild(actions);
			} else {
				r.el = doc.createElement('div'); r.el.className = 'el-pre';
				r.el.appendChild(block);
			}
			const ctx = {
				docId: this.docId, sourcePath: this.sourcePath, frontmatter: null,
				addChild: (c) => { r.children.push(c); this.addChild(c); },
				getSectionInfo: (el) => {
					// (embeds, hover previews and the like give none)
					if (this.app._noSectionInfo) return null;
					const hit = this.rendered.find((x) => x.el.contains(el)) ?? (r.el.contains(el) ? r : null);
					return hit ? { text: this.text, lineStart: hit.sec.lineStart, lineEnd: hit.sec.lineEnd } : null;
				},
			};
			const run = () => { try { const p = handler(sec.source, block, ctx); if (p && p.catch) p.catch((e) => console.error('processor failed', e)); } catch (e) { console.error('processor failed', e); } };
			run();
			return r;
		}
		clear() { this.set(''); }
	}

	class Editor {
		constructor(view) { this.view = view; this.cursor = { line: 0, ch: 0 }; }
		getValue() { return this.view.data; }
		lineCount() { return this.view.data.split('\n').length; }
		getLine(n) { return this.view.data.split('\n')[n] ?? ''; }
		getCursor() { return this.cursor; }
		setCursor(pos) { this.cursor = pos; }
		_offset(pos) { const lines = this.view.data.split('\n'); let o = 0; for (let i = 0; i < pos.line && i < lines.length; i++) o += lines[i].length + 1; return Math.min(this.view.data.length, o + pos.ch); }
		replaceRange(text, from, to) {
			const a = this._offset(from); const b = this._offset(to ?? from);
			this.view._edit(this.view.data.slice(0, a) + text + this.view.data.slice(b));
		}
		// (this plain editor has nothing to scroll: what it was asked to bring into view is kept)
		scrollIntoView(range, center) { this._scrolled = { range, center: !!center }; }
	}

	class View extends Component {
		constructor(leaf) { super(); this.leaf = leaf; this.app = leaf.app; this.containerEl = leaf.containerEl; this.navigation = true; this.scope = null; }
		getIcon() { return 'document'; }
		async onOpen() {} async onClose() {}
		// (what the workspace layout keeps of a view, and gives back when it is made again)
		getState() { return {}; }
		async setState() {}
		// (told it has the keyboard, a view takes it where it wants it; Obsidian's own does nothing)
		setEphemeralState() {}
	}
	class ItemView extends View {
		constructor(leaf) {
			super(leaf);
			const doc = leaf.containerEl.ownerDocument;
			const header = doc.createElement('div'); header.className = 'view-header';
			this.contentEl = doc.createElement('div'); this.contentEl.className = 'view-content';
			leaf.containerEl.append(header, this.contentEl);
			this._header = header;
		}
	}

	/** A view of one file (what a plugin registers for a file type of its own). */
	class FileView extends ItemView {
		constructor(leaf) { super(leaf); this.file = null; this.allowNoFile = false; }
		// (as Obsidian: a file view hears of every rename in the vault, and puts its title right when it is its file)
		onload() { super.onload(); this.registerEvent(this.app.vault.on('rename', (f, old) => void this.onRename(f, old))); }
		async onRename(file) { if (file === this.file) this._header.textContent = this.getDisplayText(); }
		async onLoadFile() {} async onUnloadFile() {}
		/** (what Obsidian does when the view is given a file) */
		async _setFile(file) {
			if (this.file) await this.onUnloadFile(this.file);
			this.file = file;
			this._header.textContent = this.getDisplayText();
			await this.onLoadFile(file);
		}
		unload() { if (this.file) void this.onUnloadFile(this.file); super.unload(); }
	}

	/** A note open in a pane, either as a reading view or as an editor with live preview. */
	class MarkdownView extends ItemView {
		constructor(leaf, file, mode) {
			super(leaf);
			this.file = file; this.mode = mode; this.data = ''; this.dirty = false;
			this.editor = new Editor(this);
			this.contentEl.classList.add(mode === 'source' ? 'markdown-source-view' : 'markdown-reading-view');
			if (mode === 'source') this.contentEl.classList.add('mod-cm6', 'is-live-preview');
			const inner = this.contentEl.ownerDocument.createElement('div');
			inner.className = mode === 'source' ? 'cm-content cm-contentContainer' : 'markdown-preview-view markdown-rendered';
			if (mode === 'source') inner.contentEditable = 'true';
			this.contentEl.appendChild(inner);
			this._inner = inner;
			this._header.textContent = file.basename + (mode === 'source' ? '  ·  live preview' : '  ·  reading view');
			this.renderer = new Renderer(this.app, inner, file.path, mode === 'source');
			this.data = this.app.vault.files.get(file.path).data;
			this.renderer.set(this.data);
		}
		getViewType() { return 'markdown'; }
		getMode() { return this.mode; }
		getViewData() { return this.data; }
		/** (as Obsidian's: given the keyboard, the editor takes it, or the reading view) */
		setEphemeralState(e) {
			if (!e?.focus) return;
			if (this.mode !== 'source') this._inner.tabIndex = -1;
			this._inner.focus({ preventScroll: true });
		}
		/** An edit made through the editor: every view of the note follows; the file is written later. */
		_edit(text) {
			this.data = text; this.dirty = true;
			// (with _lagReading, a reading view beside the editor only follows once the file has been written)
			const lags = (v) => this.app._lagReading && v !== this && v.mode === 'preview';
			const apply = () => { for (const v of this.app.workspace._markdownViews(this.file.path)) { if (lags(v)) continue; v.data = text; v.renderer.set(text); } };
			if (this.app._asyncRender) Promise.resolve().then(apply); else apply();
			// (only an editor says so; "typing" into a reading view is a way of the checks to change a note it shows)
			if (this.mode === 'source' && this.app._editorChange !== false) this.app.workspace.trigger('editor-change', this.editor, this);
			clearTimeout(this._saveTimer);
			this._saveTimer = setTimeout(() => this.save(), this.app._autosave ?? 2000);
		}
		async save() {
			clearTimeout(this._saveTimer);
			if (!this.dirty) return;
			this.dirty = false;
			for (const v of this.app.workspace._markdownViews(this.file.path)) v.dirty = false;
			this._saving = true;
			await this.app.vault.modify(this.file, this.data);
			this._saving = false;
		}
		/** The file changed on disk. */
		_external(data) {
			if (this.data === data) return;
			this.data = data; this.dirty = false;
			this.renderer.set(data);
		}
		unload() { this.renderer.unload(); super.unload(); }
	}

	/*
	 * The layout, as far as the plugin reaches into it: the main area is a split of tab groups
	 * side by side, each sidebar a dock holding one tab group. A tab group shows one of its
	 * leaves (as Obsidian's: a tab added at the end is not shown until chosen; when the one on
	 * show goes, the one after it, or else before it, is). (Not in Obsidian's typings: a tab
	 * group's children, currentTab, selectTab; an item's dimension, setDimension.)
	 */
	class WorkspaceTabs {
		constructor(parent) { this.parent = parent; this.children = []; this.currentTab = 0; this.dimension = null; }
		_show() { this.children.forEach((l, i) => { l.containerEl.style.display = i === this.currentTab ? '' : 'none'; }); }
		insertChild(i, leaf) {
			if (i < 0 || i >= this.children.length) i = this.children.length;
			this.children.splice(i, 0, leaf);
			leaf.parent = this;
			this._show();
		}
		removeChild(leaf) {
			const i = this.children.indexOf(leaf);
			if (i < 0) return;
			const shown = this.children[this.currentTab];
			this.children.splice(i, 1);
			leaf.parent = null;
			this.currentTab = i === this.currentTab ? Math.max(0, Math.min(i, this.children.length - 1)) : this.children.indexOf(shown);
			this._show();
			// (an empty group in the main area goes; a sidebar keeps its own)
			if (!this.children.length && this.parent instanceof WorkspaceRoot) this.parent.children.splice(this.parent.children.indexOf(this), 1);
		}
		selectTab(leaf) {
			const i = this.children.indexOf(leaf);
			if (i < 0) return;
			this.currentTab = i;
			this._show();
		}
		/** Its share of the split's room (flex-grow, as Obsidian's). */
		setDimension(d) {
			this.dimension = d > 0 && d < 100 ? d : null;
			for (const l of this.children) l.containerEl.style.flexGrow = this.dimension ? String(this.dimension) : '';
		}
		getRoot() { let p = this; while (p.parent) p = p.parent; return p; }
	}
	class WorkspaceRoot {
		constructor() { this.parent = null; this.children = []; }
		getRoot() { return this; }
	}
	class WorkspaceSidedock {
		constructor(el, ws) { this.containerEl = el; this.workspace = ws; this.parent = null; this.children = [new WorkspaceTabs(this)]; }
		get collapsed() { return this.containerEl.classList.contains('is-collapsed'); }
		/** (as Obsidian's on a desktop: closing the sidebar that holds the pane in use gives the keyboard to the main area's last pane used) */
		collapse() {
			if (this.collapsed) return;
			this.containerEl.classList.add('is-collapsed');
			const ws = this.workspace;
			if (ws.activeLeaf && ws.activeLeaf.getRoot() === this) ws.setActiveLeaf(ws.getMostRecentLeaf(ws.rootSplit), { focus: true });
		}
		expand() { this.containerEl.classList.remove('is-collapsed'); }
		toggle() { if (this.collapsed) this.expand(); else this.collapse(); }
		getRoot() { return this; }
	}

	class WorkspaceLeaf {
		/** A leaf in `parent`, the element of the main area or of a sidebar; `after`: in the main area, split off that leaf. */
		constructor(app, parent, after = null) {
			this.app = app;
			this.containerEl = parent.ownerDocument.createElement('div');
			this.containerEl.className = 'workspace-leaf';
			parent.insertBefore(this.containerEl, after ? after.containerEl.nextSibling : null);
			this.view = null;
			this.parent = null;
			this.activeTime = 0;
			// (as Obsidian's: a pane becomes the one in use when something in it takes the keyboard,
			// or when it is pressed, before the press does anything else)
			this.containerEl.addEventListener('focusin', () => app.workspace.setActiveLeaf(this));
			this.containerEl.addEventListener('pointerdown', () => app.workspace.setActiveLeaf(this), { capture: true });
			const ws = app.workspace;
			const dock = parent === app._dom.right ? ws.rightSplit : parent === app._dom.left ? ws.leftSplit : null;
			if (dock) {
				dock.children[0].insertChild(-1, this);
			} else {
				const tabs = new WorkspaceTabs(ws.rootSplit);
				const at = after ? ws.rootSplit.children.indexOf(after.parent) + 1 : ws.rootSplit.children.length;
				ws.rootSplit.children.splice(at, 0, tabs);
				tabs.insertChild(0, this);
			}
		}
		getRoot() { return this.parent ? this.parent.getRoot() : this; }
		get isDeferred() { return false; }
		async loadIfDeferred() {}
		async setViewState(state) {
			const factory = this.app._views.get(state.type);
			this._setView(factory(this));
			await this.view.onOpen();
			// (as Obsidian: the view is opened, then given the state it was saved with)
			if (state.state) await this.view.setState(state.state, { history: false });
		}
		getViewState() { return { type: this.view?.getViewType(), state: this.view?.getState() ?? {} }; }
		/**
		 * (as Obsidian's setEphemeralState({ focus: true }), what giving a pane the keyboard comes to:
		 * whatever has it outside the pane lets go of it, and the view takes it, if it takes any)
		 */
		_focus() {
			const doc = this.containerEl.ownerDocument;
			const a = doc.activeElement;
			if (a instanceof HTMLElement && a !== doc.body && a !== this.containerEl && !this.containerEl.contains(a)) {
				a.blur();
				doc.getSelection()?.removeAllRanges();
			}
			this.view?.setEphemeralState?.({ focus: true });
		}
		_setView(view) { this.view = view; view.load(); }
		/** A file in this pane: a note as a reading view, a file of a registered type in its plugin's view. */
		async openFile(file) {
			this.view?.unload();
			this.containerEl.replaceChildren();
			const type = this.app._extensions.get(file.extension);
			this.app.workspace._activate(this);
			if (type) {
				this._setView(this.app._views.get(type)(this));
				await this.view._setFile(file);
			} else {
				this._setView(new MarkdownView(this, file, 'preview'));
			}
			(this.app._opened ??= []).push([file.path, true]);
		}
		detach() {
			this.view?.unload();
			this.containerEl.remove();
			this.parent?.removeChild(this);
			const l = this.app.workspace._leaves;
			l.splice(l.indexOf(this), 1);
			if (this.app.workspace.activeLeaf === this) this.app.workspace.activeLeaf = null;
		}
	}

	class Workspace extends Events {
		constructor(app) {
			super(); this.app = app; this._leaves = []; this.layoutReady = true; this.activeEditor = null; this.revealed = [];
			this.rootSplit = new WorkspaceRoot();
			this.rightSplit = new WorkspaceSidedock(app._dom.right, this);
			this.leftSplit = new WorkspaceSidedock(app._dom.left, this);
			this._clock = 0;
		}
		onLayoutReady(cb) { cb(); }
		/** (Obsidian saves the layout, each view's state in it, a moment later; here it is counted) */
		requestSaveLayout() { this._layoutSaves = (this._layoutSaves ?? 0) + 1; }
		openLinkText(path, source, newLeaf) { (this.app._opened ??= []).push([path, !!newLeaf]); return Promise.resolve(); }
		iterateAllLeaves(cb) { for (const l of this._leaves.slice()) cb(l); }
		getLeavesOfType(type) { return this._leaves.filter((l) => l.view && l.view.getViewType() === type); }
		getActiveViewOfType(cls) {
			// (the pane with the focus, when one was given it; else, as before, the first of the kind)
			if (this.activeLeaf !== undefined) return this.activeLeaf?.view instanceof cls ? this.activeLeaf.view : null;
			const l = this._leaves.find((x) => x.view instanceof cls); return l ? l.view : null;
		}
		_markdownViews(path) { return this._leaves.map((l) => l.view).filter((v) => v instanceof MarkdownView && v.file.path === path); }
		/** (as Obsidian's: a leaf of the type anywhere, else a new one in that sidebar) */
		async ensureSideLeaf(type, side, opts = {}) {
			const { active, reveal = true, state } = opts;
			let leaf = this.getLeavesOfType(type)[0];
			if (!leaf) leaf = side === 'left' ? this.getLeftLeaf() : this.getRightLeaf();
			if (state || leaf.view?.getViewType() !== type) await leaf.setViewState({ type, state });
			if (reveal) await this.revealLeaf(leaf);
			if (active) this.setActiveLeaf(leaf, { focus: true });
			return leaf;
		}
		/** (as Obsidian's: its sidebar opened, its tab chosen) */
		async revealLeaf(leaf) {
			this.revealed.push(leaf.view.getViewType());
			const root = leaf.getRoot();
			if (root instanceof WorkspaceSidedock && root.collapsed) root.expand();
			leaf.parent?.selectTab(leaf);
		}
		/** A pane for something to be opened in (always a new one here). */
		getLeaf() { const leaf = new WorkspaceLeaf(this.app, this.app._dom.main); this._leaves.push(leaf); return leaf; }
		getRightLeaf() { const leaf = new WorkspaceLeaf(this.app, this.app._dom.right); this._leaves.push(leaf); return leaf; }
		getLeftLeaf() { const leaf = new WorkspaceLeaf(this.app, this.app._dom.left); this._leaves.push(leaf); return leaf; }
		/** (as Obsidian's: a new pane beside that one, made the active one; "vertical": side by side) */
		createLeafBySplit(leaf, direction = 'vertical') {
			const n = new WorkspaceLeaf(this.app, this.app._dom.main, leaf);
			n._direction = direction;
			this._leaves.push(n);
			this.setActiveLeaf(n);
			return n;
		}
		/** (as Obsidian's: of the panes on show there, the one used last; else the first) */
		getMostRecentLeaf(root = this.rootSplit) {
			const leaves = this._leaves.filter((l) => l.getRoot() === root);
			let last = null;
			for (const l of leaves) if (l.containerEl.style.display !== 'none' && (!last || last.activeTime < l.activeTime)) last = l;
			return last ?? leaves[0] ?? null;
		}
		iterateRootLeaves(cb) { for (const l of this._leaves.slice()) if (l.getRoot() === this.rootSplit) cb(l); }
		/** (as Obsidian's: the pane already in use is not made so again; given the keyboard, it is) */
		setActiveLeaf(leaf, params, focus = false) {
			if (params && typeof params === 'object') focus = !!params.focus;
			if (!leaf || !leaf.containerEl.isConnected) return;
			if (this.activeLeaf !== leaf) this._activate(leaf);
			if (focus) leaf._focus();
		}
		/** test helper: open a file of a type a plugin registered, in a new pane, in that plugin's view */
		async _openFile(path) {
			const file = this.app.vault.getAbstractFileByPath(path);
			const type = this.app._extensions.get(file.extension);
			const leaf = new WorkspaceLeaf(this.app, this.app._dom.main);
			this._leaves.push(leaf);
			leaf._setView(this.app._views.get(type)(leaf));
			// (as when a file is opened from the file explorer: its tab gets the focus)
			this._activate(leaf);
			await leaf.view._setFile(file);
			return leaf.view;
		}
		/** test helper: give a pane the focus, as a click on its tab does */
		_activate(leaf) {
			this.activeLeaf = leaf;
			if (leaf) leaf.activeTime = ++this._clock;
			this.trigger('active-leaf-change', leaf);
		}
		/** test helper: open a note in a new pane */
		_open(path, mode) {
			const leaf = new WorkspaceLeaf(this.app, this.app._dom.main);
			this._leaves.push(leaf);
			leaf._setView(new MarkdownView(leaf, this.app.vault.getAbstractFileByPath(path), mode));
			return leaf.view;
		}
	}

	class App {
		constructor(dom) {
			this._dom = dom;
			this._extensions = new Map();
			this._processors = new Map(); this._views = new Map(); this._commands = []; this._settingTabs = []; this._icons = new Map(); this._notices = [];
			this.vault = new Vault();
			this.renderContext = {};
			// (not in Obsidian's typings: how it is told to embed a file type)
			this.embedRegistry = {
				_exts: new Map(),
				registerExtension: (ext, make) => {
					if (this.embedRegistry._exts.has(ext)) throw new Error('Attempting to register an existing file extension');
					this.embedRegistry._exts.set(ext, make);
				},
				unregisterExtension: (ext) => this.embedRegistry._exts.delete(ext),
			};
			const secrets = new Map();
			this.secretStorage = { setSecret: (id, v) => secrets.set(id, v), getSecret: (id) => secrets.get(id) ?? null, listSecrets: () => [...secrets.keys()] };
			this.metadataCache = new MetadataCache(this.vault);
			this.fileManager = { trashFile: (f) => this.vault.delete(f) };
			// (not in Obsidian's typings: the community plugins, by id)
			this.plugins = { enabledPlugins: new Set(), plugins: {}, getPlugin(id) { return this.plugins[id] ?? null; } };
			this.workspace = new Workspace(this);
			// (the vault's own corner of the browser's storage, on this device)
			const local = new Map();
			this.loadLocalStorage = (key) => (local.has(key) ? local.get(key) : null);
			this.saveLocalStorage = (key, data) => { if (data === undefined || data === null) local.delete(key); else local.set(key, data); };
			this.vault.on('modify', (f) => {
				for (const v of this.workspace._markdownViews(f.path)) if (!v._saving) v._external(this.vault.files.get(f.path).data);
			});
			// (Obsidian's keymap: on the window, in the capture phase, so before anything else; a
			// modifier key by itself goes to no scope)
			const stack = [];
			this.keymap = {
				pushScope: (s) => { stack.push(s); },
				popScope: (s) => { const i = stack.lastIndexOf(s); if (i >= 0) stack.splice(i, 1); },
			};
			window.addEventListener('keydown', (evt) => {
				const top = stack[stack.length - 1];
				if (!top || ['Shift', 'Control', 'Alt', 'Meta'].includes(evt.key)) return;
				const modifiers = [evt.altKey && 'Alt', evt.ctrlKey && 'Ctrl', evt.metaKey && 'Meta', evt.shiftKey && 'Shift'].filter(Boolean).sort().join(',');
				if (top.handleKey(evt, { modifiers, key: evt.key, vkey: evt.code }) === false) {
					evt.preventDefault();
					evt.stopPropagation();
				}
			}, true);
		}
	}

	class Plugin extends Component {
		constructor(app, manifest) { super(); this.app = app; this.manifest = manifest; this._data = null; }
		registerMarkdownCodeBlockProcessor(lang, handler) {
			if (this.app._processors.has(lang)) throw new Error(`Code block postprocessor for language ${lang} is already registered`);
			this.app._processors.set(lang, handler);
			this.register(() => this.app._processors.delete(lang));
		}
		registerView(type, factory) { this.app._views.set(type, factory); }
		registerExtensions(exts, type) {
			for (const e of exts) if (this.app._extensions.has(e)) throw new Error('Attempting to register an existing file extension "' + e + '"');
			for (const e of exts) this.app._extensions.set(e, type);
			this.register(() => { for (const e of exts) this.app._extensions.delete(e); });
		}
		registerBasesView(id, registration) { (this.app._basesViews ??= new Map()).set(id, registration); return true; }
		registerEditorExtension(ext) { (this.app._editorExtensions ??= []).push(ext); }
		registerMarkdownPostProcessor(fn) {
			(this.app._postProcessors ??= []).push(fn);
			this.register(() => { this.app._postProcessors = this.app._postProcessors.filter((f) => f !== fn); });
		}
		addSettingTab(tab) { this.app._settingTabs.push(tab); }
		addCommand(cmd) { this.app._commands.push(cmd); return cmd; }
		async loadData() { await 0; return this._data ? JSON.parse(this._data) : null; }
		async saveData(d) { await 0; this._data = JSON.stringify(d); }
	}

	class SettingTab { constructor(app) { this.app = app; this.containerEl = document.createElement('div'); this.containerEl.className = 'vertical-tab-content'; } }
	// As in Obsidian 1.13: a tab that returns setting definitions is drawn from them (display()
	// stands for the settings window opening it); controls read and write plugin.settings unless
	// the tab overrides getControlValue / setControlValue.
	class PluginSettingTab extends SettingTab {
		constructor(app, plugin) { super(app); this.plugin = plugin; this._cleanups = []; this._shown = false; }
		getControlValue(key) { return this.plugin.settings?.[key]; }
		async setControlValue(key, value) { this.plugin.settings[key] = value; await this.plugin.saveData(this.plugin.settings); }
		display() {
			const defs = this.getSettingDefinitions ? this.getSettingDefinitions() : [];
			if (!defs.length) return;
			this._shown = true;
			for (const fn of this._cleanups.splice(0)) fn();
			this.containerEl.replaceChildren();
			const doc = this.containerEl.ownerDocument;
			// A sub-page that was opened (Obsidian slides it in over the tab, a back arrow by its
			// title): shown in the tab's place here, found again by its name among the fresh
			// definitions each time the tab is drawn.
			const find = (items) => {
				for (const d of items ?? []) {
					if (d.type === 'page' && d.name === this._page) return d;
					const inner = d.items && find(d.items);
					if (inner) return inner;
				}
				return null;
			};
			const page = this._page ? find(defs) : null;
			if (page) {
				const back = doc.createElement('div');
				back.className = 'setting-page-back';
				back.textContent = '‹ ' + page.name;
				back.addEventListener('click', () => { this._page = null; this.display(); });
				this.containerEl.appendChild(back);
			}
			const row = (def) => {
				if (def.type === 'group') {
					const head = new Setting(this.containerEl).setName(def.heading ?? '').setHeading();
					for (const b of def.extraButtons ?? []) head.addExtraButton(b);
					for (const d of def.items) row(d);
					return;
				}
				if (def.type === 'page') {
					// an entry: its name, what it is set to, and a click opens it
					const st = new Setting(this.containerEl).setName(def.name);
					if (def.desc) st.setDesc(def.desc);
					const value = typeof def.displayValue === 'function' ? def.displayValue() : def.displayValue;
					if (value) {
						const v = doc.createElement('div');
						v.className = 'setting-item-display-value';
						v.textContent = value;
						st.controlEl.appendChild(v);
					}
					st.settingEl.classList.add('mod-navigable');
					st.settingEl.addEventListener('click', () => { this._page = def.name; this.display(); });
					return;
				}
				const st = new Setting(this.containerEl).setName(def.name);
				if (def.desc) st.setDesc(def.desc);
				if (def.render) {
					const done = def.render(st);
					if (typeof done === 'function') this._cleanups.push(done);
				} else if (def.control) {
					const c = def.control;
					const value = this.getControlValue(c.key) ?? c.defaultValue;
					const set = (v) => void this.setControlValue(c.key, v);
					if (c.type === 'toggle') st.addToggle((t) => t.setValue(value).onChange(set));
					else if (c.type === 'slider') st.addSlider((t) => t.setLimits(c.min, c.max, c.step).setValue(value).onChange(set));
					else if (c.type === 'dropdown') st.addDropdown((t) => { for (const k in c.options) t.addOption(k, c.options[k]); t.setValue(value).onChange(set); });
					else throw new Error('control type not in the stand-in: ' + c.type);
				}
			};
			for (const d of page ? page.items : defs) row(d);
		}
		update() { if (this._shown) this.display(); }
		hide() {}
	}

	class Setting {
		constructor(containerEl) {
			const d = containerEl.ownerDocument;
			this.settingEl = d.createElement('div'); this.settingEl.className = 'setting-item';
			this.infoEl = d.createElement('div'); this.infoEl.className = 'setting-item-info';
			this.nameEl = d.createElement('div'); this.nameEl.className = 'setting-item-name';
			this.descEl = d.createElement('div'); this.descEl.className = 'setting-item-description';
			this.controlEl = d.createElement('div'); this.controlEl.className = 'setting-item-control';
			this.infoEl.append(this.nameEl, this.descEl); this.settingEl.append(this.infoEl, this.controlEl);
			containerEl.appendChild(this.settingEl);
		}
		setName(t) { this.nameEl.textContent = t; return this; }
		setDesc(t) { this.descEl.textContent = t; return this; }
		setHeading() { this.settingEl.classList.add('setting-item-heading'); return this; }
		_control(tag, type, build) {
			const input = this.controlEl.ownerDocument.createElement(tag); if (type) input.type = type; this.controlEl.appendChild(input);
			let handler = () => {};
			const api = {
				inputEl: input, selectEl: input, sliderEl: input, toggleEl: input, buttonEl: input, extraSettingsEl: input,
				setLimits(min, max, step) { input.min = min; input.max = max; input.step = step; return api; },
				setValue(v) { if (type === 'checkbox') input.checked = !!v; else input.value = v; return api; },
				getValue() { return type === 'checkbox' ? input.checked : type === 'range' ? Number(input.value) : input.value; },
				setDynamicTooltip() { return api; }, setPlaceholder(p) { input.placeholder = p; return api; }, setTooltip(t) { input.setAttribute('aria-label', t); return api; }, setIcon() { return api; }, setButtonText(t) { input.textContent = t; return api; }, setCta() { input.classList.add('mod-cta'); return api; },
				addOption(value, label) { const o = input.ownerDocument.createElement('option'); o.value = value; o.textContent = label; input.appendChild(o); return api; },
				onChange(fn) { handler = fn; return api; }, onClick(fn) { input.addEventListener('click', fn); return api; },
			};
			input.addEventListener(type === 'range' || type === 'text' ? 'input' : 'change', () => handler(api.getValue()));
			build(api);
			return this;
		}
		addSlider(cb) { return this._control('input', 'range', cb); }
		addToggle(cb) { return this._control('input', 'checkbox', cb); }
		addText(cb) { return this._control('input', 'text', cb); }
		addDropdown(cb) { return this._control('select', null, cb); }
		addButton(cb) { return this._control('button', null, cb); }
		addExtraButton(cb) { return this._control('button', null, cb); }
		addComponent(cb) { cb(this.controlEl); return this; }
	}

	// The secret picker: shows the name of the secret chosen (the value stays in the store)
	class SecretComponent {
		constructor(app, el) {
			this.app = app;
			this.inputEl = el.ownerDocument.createElement('input');
			this.inputEl.className = 'secret-component';
			el.appendChild(this.inputEl);
			this.inputEl.addEventListener('change', () => this._cb?.(this.inputEl.value));
		}
		setValue(v) { this.inputEl.value = v; return this; }
		onChange(cb) { this._cb = cb; return this; }
	}

	// Requests to the network never leave the page: a check says what each URL answers
	// (requestUrl.answers: url -> { status, json } or 'offline'); every request is logged.
	async function requestUrl(param) {
		const p = typeof param === 'string' ? { url: param } : param;
		requestUrl.log.push({ url: p.url, headers: { ...(p.headers ?? {}) } });
		await 0;
		const a = requestUrl.answers[p.url];
		if (a === 'offline') throw new Error('net::ERR_INTERNET_DISCONNECTED');
		const status = a?.status ?? 404;
		const text = a?.text ?? (a?.json !== undefined ? JSON.stringify(a.json) : '');
		const res = { status, headers: {}, text, arrayBuffer: a?.bytes ? new Uint8Array(a.bytes).buffer : new TextEncoder().encode(text).buffer };
		Object.defineProperty(res, 'json', { get() { return JSON.parse(res.text); } });
		if (p.throw !== false && status >= 400) throw Object.assign(new Error('Request failed, status ' + status), { status });
		return res;
	}
	requestUrl.answers = {};
	requestUrl.log = [];

	// A Bases view as a plugin sees it: the controller hands over the app, the view's
	// config and the query's results (a check builds them; see the Bases scenario).
	class BasesView extends Component {
		constructor(controller) { super(); this.app = controller.app; this.config = controller.config; this.data = controller.data; this.allProperties = []; }
	}
	// (Obsidian's says "tab" for the middle button too)
	const Keymap = { isModEvent: (e) => !!(e && (e.ctrlKey || e.metaKey || (e instanceof MouseEvent && e.button === 1))) };

	/**
	 * Key handlers, as Obsidian has them: a key goes to the scope on top of the keymap's stack
	 * first, before anything on the page hears it (see App: the window, in the capture phase).
	 * The first handler that fits gets it (null modifiers or key: any); a catch-all that returns
	 * nothing lets the next try, then the parent. One that returns false takes the key.
	 */
	class Scope {
		constructor(parent) { this.parent = parent ?? null; this.keys = []; }
		register(modifiers, key, func) {
			const h = { scope: this, modifiers: modifiers ? modifiers.slice().sort().join(',') : null, key, func };
			this.keys.push(h);
			return h;
		}
		unregister(h) { const i = this.keys.indexOf(h); if (i >= 0) this.keys.splice(i, 1); }
		handleKey(evt, info) {
			for (const h of this.keys) {
				if (h.modifiers !== null && h.modifiers !== info.modifiers) continue;
				if (h.key !== null && h.key.toLowerCase() !== info.key.toLowerCase()) continue;
				const r = h.func(evt, info);
				if (r !== undefined || h.key !== null || h.modifiers !== null) return r;
			}
			return this.parent?.handleKey(evt, info);
		}
	}

	class Notice { constructor(message) { Notice.log.push(String(message)); console.log('[notice]', message); } }
	Notice.log = [];

	class Modal {
		constructor(app) { this.app = app; Modal.last = this; this.contentEl = document.createElement('div'); this.contentEl.className = 'modal-content'; }
		setTitle(t) { this.title = String(t); return this; }
		// (as Obsidian's: what had the keyboard lets go of it while the modal is open, and has it back when it closes)
		open() {
			if (this.isOpen) return;
			this.isOpen = true;
			this._focusBefore = document.activeElement;
			this._focusBefore?.blur?.();
			document.body.appendChild(this.contentEl);
			this.onOpen?.();
		}
		close() {
			if (!this.isOpen) return;
			this.isOpen = false;
			this.onClose?.();
			this.contentEl.remove();
			this._focusBefore?.focus?.({ preventScroll: true });
			this._focusBefore = null;
		}
	}
	class SuggestModal extends Modal { setPlaceholder(p) { this.placeholder = p; } }
	class FuzzySuggestModal extends SuggestModal {}

	// Menus as plugins see them. setSubmenu is not in the published API; Menu.noSubmenu
	// takes it away, to check the fallback.
	class MenuItem {
		constructor() { this.title = ''; this.icon = null; this.section = null; this.submenu = null; this.click = null; }
		setTitle(t) { this.title = String(t); return this; }
		setIcon(i) { this.icon = i; return this; }
		setSection(s) { this.section = s; return this; }
		onClick(fn) { this.click = fn; return this; }
		setChecked(c) { this.checked = c; return this; }
		setDisabled(d) { this.disabled = d; return this; }
	}
	MenuItem.prototype.setSubmenu = function () { return (this.submenu = new Menu()); };
	class Menu {
		constructor() { this.items = []; }
		addItem(cb) {
			const item = new MenuItem();
			if (Menu.noSubmenu) item.setSubmenu = undefined;
			this.items.push(item);
			cb(item);
			return this;
		}
		addSeparator() { this.items.push({ separator: true }); return this; }
		/** (a menu the plugin shows itself: kept, for the checks to look at and pick from) */
		showAtMouseEvent(ev) { this.shownAt = { x: ev.clientX, y: ev.clientY }; Menu.last = this; return this; }
		showAtPosition(pos) { this.shownAt = pos; Menu.last = this; return this; }
		hide() { if (Menu.last === this) Menu.last = null; return this; }
	}
	Menu.noSubmenu = false;
	Menu.last = null;

	const icons = new Map();

	window.__obsidian = {
		App, Plugin, Component, Events, MarkdownRenderChild, MarkdownRenderer, MarkdownView, ItemView, FileView, View, WorkspaceLeaf, Editor,
		TFile, TFolder, TAbstractFile, Vault, PluginSettingTab, Setting, Notice, Modal, SuggestModal, FuzzySuggestModal, Menu, MenuItem, SecretComponent, requestUrl, BasesView, Keymap, Scope,
		normalizePath,
		addIcon: (id, content) => icons.set(id, content),
		setIcon: () => {}, setTooltip: () => {},
		debounce: (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; },
		Platform: { isMobile: false, isDesktop: true },
		// (Obsidian's language: as a test sets it, English otherwise)
		getLanguage: () => window.__obsidian._language ?? 'en',
		requireApiVersion: () => true,
		_icons: icons,
	};
})();
