/**
 * The keys of an unlocked board that has the keyboard: one for each tool, and for some of the
 * strip's buttons. Each can be given another key in the settings; `keys` there holds only the
 * ones that differ from these. (The keys that move about the game, Enter, Esc and Delete are
 * the board's own and cannot be changed.)
 */

import { msg } from './i18n';

export interface KeyAction {
	id: string;
	/** What the key does, as the settings list it. */
	name: string;
	/** Its key unless the settings give it another. */
	key: string;
}

export const KEY_ACTIONS: readonly KeyAction[] = [
	{ id: 'play', name: msg('Play moves; again: who plays next'), key: 'p' },
	{ id: 'pass', name: msg('Pass, for the side to play'), key: 'shift+p' },
	{ id: 'black', name: msg('Black stone'), key: 'b' },
	{ id: 'white', name: msg('White stone'), key: 'w' },
	{ id: 'TR', name: msg('Triangle'), key: 't' },
	{ id: 'SQ', name: msg('Square'), key: 's' },
	{ id: 'CR', name: msg('Circle'), key: 'c' },
	{ id: 'MA', name: msg('Cross'), key: 'x' },
	{ id: 'label', name: msg('Letters and numbers; again: the next series'), key: 'a' },
	{ id: 'capitals', name: msg('Capital letters (A, B, C…)'), key: 'shift+a' },
	{ id: 'line', name: msg('Line segments and arrows; again: the other'), key: 'l' },
	{ id: 'area', name: msg('Highlight; again: dim, territory'), key: 'h' },
	{ id: 'erase', name: msg('Eraser'), key: 'e' },
	{ id: 'crop', name: msg('Choose the part of the board to show'), key: 'r' },
	{ id: 'correct', name: msg('Mark the line through this move as correct'), key: '+' },
	{ id: 'incorrect', name: msg('Mark the line through this move as incorrect'), key: '-' },
	{ id: 'figure', name: msg('Numbered figure on or off'), key: '#' },
	{ id: 'start', name: msg('Open the locked board at this position, or not'), key: 'f' },
];

/**
 * Is this a key a binding can be: a letter (written lower case, "shift+" before it for the
 * letter with Shift), or any other single character but a space, as it is typed (a "#" is
 * Shift and 3 on many keyboards, so Shift is not written for those)?
 */
export function validKey(k: unknown): k is string {
	return typeof k === 'string' && (/^(shift\+)?[a-z]$/.test(k) || (k.length === 1 && k !== ' ' && !/^[A-Z]$/.test(k) && !/\s/.test(k)));
}

/**
 * The key pressed, as a binding writes it, or null for one that cannot be bound (a key with
 * Ctrl, Cmd or Alt, one that names no character, a space, a key typed into an input method).
 * On a keyboard whose letters are not Latin ones, a letter key counts as the Latin letter
 * printed on its place (the one a US keyboard has there).
 */
export function keyName(ev: KeyboardEvent): string | null {
	if (ev.isComposing || ev.ctrlKey || ev.metaKey || ev.altKey || ev.key.length !== 1 || ev.key === ' ') return null;
	let k = ev.key;
	if (!/^[a-z]$/i.test(k)) {
		const code = /^Key([A-Z])$/.exec(ev.code ?? '');
		if (!code || /[\p{N}\p{P}\p{S}]/u.test(k)) return k;
		k = code[1];
	}
	return (ev.shiftKey ? 'shift+' : '') + k.toLowerCase();
}

/** How a key is shown: "P", "Shift+P", "#". */
export function keyLabel(k: string): string {
	return k.startsWith('shift+') ? `Shift+${k.slice(6).toUpperCase()}` : k.toUpperCase();
}

/**
 * The keys in force, from the settings' own ones (by action): each action's key ('' for none),
 * and the action of each key. A key chosen in the settings goes before a usual one: an action
 * added in a later version, with a usual key someone had already given to another action
 * (Shift+A, say), has no key until it is given one. Where two actions came to have one key all
 * the same (the settings file edited by hand), the first in the list keeps it.
 */
export function keyBindings(custom: Record<string, string>): { keyOf: Map<string, string>; actionOf: Map<string, string> } {
	const keyOf = new Map<string, string>();
	const actionOf = new Map<string, string>();
	const give = (id: string, k: string): void => {
		const free = !actionOf.has(k);
		keyOf.set(id, free ? k : '');
		if (free) actionOf.set(k, id);
	};
	for (const a of KEY_ACTIONS) if (validKey(custom[a.id])) give(a.id, custom[a.id]);
	for (const a of KEY_ACTIONS) if (!keyOf.has(a.id)) give(a.id, a.key);
	return { keyOf, actionOf };
}

/**
 * The settings' own keys once `id` has been given key `k`: an action that had that key
 * takes the one `id` had (the two change places; when `id` had none, the other goes back to
 * its usual key, if that is free). Only keys that differ from the usual ones are kept.
 */
export function rebind(custom: Record<string, string>, id: string, k: string): Record<string, string> {
	const { keyOf, actionOf } = keyBindings(custom);
	const had = keyOf.get(id) ?? '';
	const other = actionOf.get(k);
	const next = new Map(keyOf);
	next.set(id, k);
	if (other && other !== id) next.set(other, had);
	const out: Record<string, string> = {};
	for (const a of KEY_ACTIONS) {
		const v = next.get(a.id);
		if (v && v !== a.key) out[a.id] = v;
	}
	return out;
}
