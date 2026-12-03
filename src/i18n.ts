/**
 * The plugin's words, in the language chosen in its settings or else in Obsidian's own.
 *
 * Every text shown goes through t(), its English being the key; a text written into a table
 * to be shown later is marked with msg() there, and goes through t() when it is shown. The
 * translations were made by AI (the Language setting says so). They are kept in
 * i18n/<language>.json and packed into src/i18n-packed.ts by i18n.mjs, at build time: one
 * string per language, unpacked the first time a text of that language is wanted.
 *
 * Nothing of Obsidian's is imported here at run time (the unit tests load this file): its
 * language is handed in by the plugin.
 */

import type { App } from 'obsidian';
import { CATALOG, PACKED } from './i18n-packed';

/** The languages there are, each called by its own name. */
export const LANGUAGES: [string, string][] = [
	['en', 'English'],
	['ja', '日本語'],
	['zh-CN', '简体中文'],
	['zh-TW', '繁體中文'],
	['ko', '한국어'],
	['fr', 'Français'],
	['de', 'Deutsch'],
	['es', 'Español'],
];

/** Where the language chosen is kept on this device too, to be known before the settings are read. */
const KEPT = 'kifu-language';
/** The Language setting: 'auto' (as Obsidian) or a language's code. */
let chosen = 'auto';
let app: App | null = null;
/** Obsidian's language, as ours. (Obsidian is restarted when its language is changed.) */
let obsidians = 'en';
/** The language the table is for, and the table: English to that language (null: English). */
let tableFor = '';
let table: Map<string, string> | null = null;
let english: string[] | null = null;

function known(code: string): boolean {
	return LANGUAGES.some(([c]) => c === code);
}

/**
 * On start: Obsidian's language (its getLanguage()), and the one chosen last on this device. (The
 * settings are read only when they are first needed; until then, this says what they will say.)
 */
export function initLanguage(a: App, obsidian: string): void {
	app = a;
	obsidians = fromObsidian(obsidian);
	const kept: unknown = a.loadLocalStorage(KEPT);
	if (typeof kept === 'string' && known(kept)) chosen = kept;
}

/** The Language setting has been read, or changed. */
export function setLanguage(setting: string): void {
	const next = known(setting) ? setting : 'auto';
	if (next === chosen) return;
	chosen = next;
	app?.saveLocalStorage(KEPT, next === 'auto' ? null : next);
}

/** Obsidian's code for a language, as ours ('en' for one we have not got). */
export function fromObsidian(code: string): string {
	const c = code.toLowerCase();
	if (c === 'zh' || c === 'zh-cn' || c === 'zh-hans' || c === 'zh-sg') return 'zh-CN';
	if (c === 'zh-tw' || c === 'zh-hk' || c === 'zh-hant' || c === 'zh-mo') return 'zh-TW';
	const base = c.split('-')[0];
	return known(base) ? base : 'en';
}

/** Obsidian's language, as ours. */
export function obsidianLanguage(): string {
	return obsidians;
}

/** The language in use. */
export function language(): string {
	return chosen !== 'auto' ? chosen : obsidianLanguage();
}

/** `text`, written in English, in the language in use; each {name} in it filled in from `vars`. */
export function t(text: string, vars?: Record<string, string | number>): string {
	const lang = language();
	if (lang !== tableFor) {
		tableFor = lang;
		table = unpack(lang);
	}
	const out = table?.get(text) || text;
	return vars ? fill(out, vars) : out;
}

/** Marks a text written into a table, to be shown later through t(). It is left as it is. */
export function msg(text: string): string {
	return text;
}

function fill(s: string, vars: Record<string, string | number>): string {
	return s.replace(/\{(\w+)\}/g, (all, name: string) => (Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : all));
}

function unpack(lang: string): Map<string, string> | null {
	const packed = PACKED[lang];
	if (!packed) return null;
	english ??= CATALOG.split('\u001f');
	const words = packed.split('\u001f');
	const m = new Map<string, string>();
	for (let i = 0; i < english.length; i++) if (words[i]) m.set(english[i], words[i]);
	return m;
}
