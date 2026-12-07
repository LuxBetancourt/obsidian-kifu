import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KEY_ACTIONS, keyBindings, keyLabel, keyName, rebind, validKey } from '../src/keys';

// What keyName reads of a key event: the fields a KeyboardEvent has (none of the DOM is needed).
function press(key: string, more: Partial<KeyboardEvent> = {}): KeyboardEvent {
	return { key, code: '', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, isComposing: false, ...more } as KeyboardEvent;
}

test('the usual keys: A for labels (Shift+A capital letters), L for line segments and arrows, each key once', () => {
	const { keyOf, actionOf } = keyBindings({});
	assert.equal(keyOf.get('label'), 'a');
	assert.equal(keyOf.get('line'), 'l');
	assert.equal(actionOf.get('a'), 'label');
	assert.equal(actionOf.get('shift+a'), 'capitals');
	assert.equal(actionOf.get('l'), 'line');
	assert.equal(actionOf.get('shift+p'), 'pass');
	assert.equal(new Set(KEY_ACTIONS.map((a) => a.key)).size, KEY_ACTIONS.length);
	for (const a of KEY_ACTIONS) assert.ok(validKey(a.key), a.key);
});

test('the key pressed, as a binding writes it', () => {
	assert.equal(keyName(press('q', { code: 'KeyQ' })), 'q');
	assert.equal(keyName(press('Q', { code: 'KeyQ', shiftKey: true })), 'shift+q');
	// (Caps Lock: the letter is still the letter)
	assert.equal(keyName(press('Q', { code: 'KeyQ' })), 'q');
	// a symbol is as typed, Shift or not
	assert.equal(keyName(press('#', { code: 'Digit3', shiftKey: true })), '#');
	assert.equal(keyName(press('+', { code: 'Equal', shiftKey: true })), '+');
	assert.equal(keyName(press('7', { code: 'Digit7' })), '7');
	// a letter that is not Latin: the Latin letter of its place
	assert.equal(keyName(press('ф', { code: 'KeyA' })), 'a');
	assert.equal(keyName(press('Ф', { code: 'KeyA', shiftKey: true })), 'shift+a');
	// none: with Ctrl, Cmd or Alt; a key that names no character; a space; an input method's
	assert.equal(keyName(press('k', { code: 'KeyK', ctrlKey: true })), null);
	assert.equal(keyName(press('k', { code: 'KeyK', metaKey: true })), null);
	assert.equal(keyName(press('å', { code: 'KeyA', altKey: true })), null);
	assert.equal(keyName(press('Shift', { code: 'ShiftLeft', shiftKey: true })), null);
	assert.equal(keyName(press('Enter', { code: 'Enter' })), null);
	assert.equal(keyName(press(' ', { code: 'Space' })), null);
	assert.equal(keyName(press('a', { code: 'KeyA', isComposing: true })), null);
});

test('how a key is shown', () => {
	assert.equal(keyLabel('p'), 'P');
	assert.equal(keyLabel('shift+p'), 'Shift+P');
	assert.equal(keyLabel('#'), '#');
});

test('a key another action has: the two change places; only what differs from the usual is kept', () => {
	// the old keys back: L for labels, A for lines
	const old = rebind({}, 'label', 'l');
	assert.deepEqual(old, { label: 'l', line: 'a' });
	const { keyOf, actionOf } = keyBindings(old);
	assert.equal(actionOf.get('l'), 'label');
	assert.equal(actionOf.get('a'), 'line');
	assert.equal(keyOf.get('play'), 'p');
	// and back again: nothing left to keep
	assert.deepEqual(rebind(old, 'label', 'a'), {});
	// a key nobody has
	assert.deepEqual(rebind({}, 'erase', 'q'), { erase: 'q' });
	// the same key again: nothing changes
	assert.deepEqual(rebind({ erase: 'q' }, 'erase', 'q'), { erase: 'q' });
});

test('a settings file edited by hand: two actions given one key, the first in the list keeps it', () => {
	const { keyOf, actionOf } = keyBindings({ black: 'q', white: 'q' });
	assert.equal(actionOf.get('q'), 'black');
	assert.equal(keyOf.get('white'), '');
	// a key chosen for one action that is another's usual key: the other has none
	const usual = keyBindings({ black: 'w' });
	assert.equal(usual.actionOf.get('w'), 'black');
	assert.equal(usual.keyOf.get('white'), '');
	// (a key that cannot be one is not taken)
	assert.equal(keyBindings({ black: 'Enter' }).keyOf.get('black'), 'b');
	assert.equal(validKey('shift+#'), false);
	assert.equal(validKey('B'), false);
	assert.equal(validKey(' '), false);
});

test('an action that came with a usual key someone had chosen for another (Shift+A, capitals): that one keeps it', () => {
	// Shift+A given to lines before capital letters came with it
	const before = { line: 'shift+a' };
	const { keyOf, actionOf } = keyBindings(before);
	assert.equal(actionOf.get('shift+a'), 'line');
	assert.equal(keyOf.get('capitals'), '');
	assert.equal(keyOf.get('label'), 'a');
	// capital letters given a key of their own
	assert.deepEqual(rebind(before, 'capitals', 'q'), { capitals: 'q', line: 'shift+a' });
	// given Shift+A: lines go back to their usual key
	assert.deepEqual(rebind(before, 'capitals', 'shift+a'), {});
	// lines given another key: capital letters have Shift+A again
	const moved = rebind(before, 'line', 'k');
	assert.deepEqual(moved, { line: 'k' });
	assert.equal(keyBindings(moved).keyOf.get('capitals'), 'shift+a');
});
