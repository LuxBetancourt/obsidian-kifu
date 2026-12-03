import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CATALOG, PACKED } from '../src/i18n-packed';
import { LANGUAGES, fromObsidian, language, setLanguage, t } from '../src/i18n';

const names = (s: string): string => [...new Set([...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort().join(',');

test('every text the plugin shows has a translation in every language, with its {names}', () => {
	// (run-tests.mjs gathers the texts from src/ first, so a text added there and not translated fails here)
	const english = CATALOG.split('\u001f');
	assert.ok(english.length > 300, String(english.length));
	for (const [code] of LANGUAGES) {
		if (code === 'en') continue;
		const words = PACKED[code]?.split('\u001f') ?? [];
		assert.equal(words.length, english.length, code);
		english.forEach((en, i) => {
			assert.ok(words[i], `${code}: no translation of ${JSON.stringify(en)}`);
			assert.equal(names(words[i]), names(en), `${code}: ${JSON.stringify(en)} → ${JSON.stringify(words[i])}`);
		});
	}
});

test("Obsidian's language codes, as the plugin's (one it has not got: English)", () => {
	assert.equal(fromObsidian('zh'), 'zh-CN');
	assert.equal(fromObsidian('zh-TW'), 'zh-TW');
	assert.equal(fromObsidian('ja'), 'ja');
	assert.equal(fromObsidian('ko'), 'ko');
	assert.equal(fromObsidian('de'), 'de');
	assert.equal(fromObsidian('en-GB'), 'en');
	assert.equal(fromObsidian('pt-BR'), 'en');
});

test('t(): in the language chosen, {names} filled in; English for a text it has not got', () => {
	setLanguage('auto');
	assert.equal(language(), 'en'); // (Obsidian's, never handed in here)
	assert.equal(t('Move {n}', { n: 12 }), 'Move 12');
	assert.equal(t('not one of the texts {x}', { x: 1 }), 'not one of the texts 1');
	assert.equal(t('{a} and {b}', { a: 'x' }), 'x and {b}');
	setLanguage('de');
	assert.equal(language(), 'de');
	const de = t('Move {n}', { n: 12 });
	assert.notEqual(de, 'Move 12');
	assert.match(de, /12/);
	assert.equal(t('not one of the texts'), 'not one of the texts');
	setLanguage('klingon');
	assert.equal(language(), 'en');
	assert.equal(t('Move {n}', { n: 3 }), 'Move 3');
});
