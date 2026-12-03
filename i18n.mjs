// The plugin's texts and their translations.
//
//   node i18n.mjs                 gather the texts in src/ and pack the translations into src/i18n-packed.ts
//   node i18n.mjs --check         the same, and fail when a language lacks a text or mangles one
//   node i18n.mjs --catalog FILE  also write the texts, with where each is used, as JSON (for translating)
//
// A text is the first argument of t() or msg() in src/, written as a string literal (its English is
// its key). The translations are i18n/<language>.json: { "English": "translated", … }. They are
// packed in the order of the texts, one string per language, joined by U+001F (see src/i18n.ts).

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const SEP = '\u001f';
const LANGS = ['ja', 'zh-CN', 'zh-TW', 'ko', 'fr', 'de', 'es'];
const OUT = path.join(root, 'src', 'i18n-packed.ts');
const args = process.argv.slice(2);
const check = args.includes('--check');
const catalogAt = args.includes('--catalog') ? args[args.indexOf('--catalog') + 1] : null;

/** Every .ts file under a folder. */
function sources(dir) {
	const out = [];
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		const p = path.join(dir, e.name);
		if (e.isDirectory()) out.push(...sources(p));
		else if (e.name.endsWith('.ts') && p !== OUT) out.push(p);
	}
	return out.sort();
}

// t('…'), msg("…"), t(`…`) (a template with no ${} in it)
const CALL = /(?<![\w.$#])(?:t|msg)\(\s*('(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\$]|\\.)*`)/g;
const texts = new Map(); // English → where it is used
for (const file of sources(path.join(root, 'src'))) {
	const src = readFileSync(file, 'utf8');
	for (const m of src.matchAll(CALL)) {
		const text = Function(`"use strict"; return (${m[1]});`)();
		if (text.includes(SEP)) throw new Error(`a text holds U+001F: ${text}`);
		const line = src.slice(0, m.index).split('\n').length;
		const at = `${path.relative(root, file).replace(/\\/g, '/')}:${line}`;
		if (!texts.has(text)) texts.set(text, []);
		texts.get(text).push(at);
	}
}
const catalog = [...texts.keys()];

// (the names a text fills in, each once: a translation may use one twice, or once where the English has it twice)
const names = (s) => [...new Set([...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort().join(',');
const problems = [];
const packed = {};
for (const lang of LANGS) {
	const file = path.join(root, 'i18n', `${lang}.json`);
	const table = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, '')) : {};
	const missing = catalog.filter((s) => typeof table[s] !== 'string' || table[s] === '');
	const unused = Object.keys(table).filter((s) => !texts.has(s));
	const mangled = catalog.filter((s) => typeof table[s] === 'string' && table[s] !== '' && names(table[s]) !== names(s));
	const separated = catalog.filter((s) => typeof table[s] === 'string' && table[s].includes(SEP));
	if (missing.length) problems.push(`${lang}: ${missing.length} missing, e.g. ${JSON.stringify(missing[0])}`);
	if (mangled.length) problems.push(`${lang}: {names} differ from the English in ${mangled.map((s) => JSON.stringify(s)).join(', ')}`);
	if (separated.length) problems.push(`${lang}: U+001F in ${separated.map((s) => JSON.stringify(s)).join(', ')}`);
	if (unused.length) console.log(`${lang}: ${unused.length} not used any more (kept), e.g. ${JSON.stringify(unused[0])}`);
	packed[lang] = catalog.map((s) => (missing.includes(s) || mangled.includes(s) || separated.includes(s) ? '' : table[s])).join(SEP);
}

const body =
	'// Made by i18n.mjs from i18n/*.json: do not edit it by hand.\n\n' +
	'/** The texts the plugin shows, in English, joined by U+001F. */\n' +
	`export const CATALOG = ${JSON.stringify(catalog.join(SEP))};\n\n` +
	"/** Each language's, in the same order ('' where it has none: the English is shown). */\n" +
	'export const PACKED: Record<string, string> = {\n' +
	LANGS.map((l) => `\t${JSON.stringify(l)}: ${JSON.stringify(packed[l])},\n`).join('') +
	'};\n';
const before = existsSync(OUT) ? readFileSync(OUT, 'utf8') : '';
if (body !== before) writeFileSync(OUT, body);
if (catalogAt) writeFileSync(catalogAt, JSON.stringify(catalog.map((s) => ({ text: s, used: texts.get(s) })), null, '\t'));
console.log(`i18n: ${catalog.length} texts${problems.length ? '' : ', all translated'}`);
for (const p of problems) console.log('  ' + p);
if (check && problems.length) process.exit(1);
