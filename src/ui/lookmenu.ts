/**
 * A board's own look, chosen from a menu: the options a single board can have apart from the
 * settings (coordinates, size, colors and so on). A choice writes the option line into the
 * block; "As in the settings" takes the line out again.
 */

import { Menu, MenuItem } from 'obsidian';
import type { KifuSettings } from '../config';
import { parseBool, parseScale } from '../options';
import type { Session } from '../session';
import { msg, t } from '../i18n';

interface LookOption {
	/** The option line's name. */
	key: string;
	/** What the menu calls it. */
	name: string;
	/** Each value as it is written, and what the menu calls it. */
	choices: [string, string][];
	/** The settings' value, as one of the choices'. */
	usual(set: KifuSettings): string;
	/** A value as written, read as one of the choices' (null: not one of them). */
	read(v: string): string | null;
}

const onOff: [string, string][] = [
	['on', msg('On')],
	['off', msg('Off')],
];
const readBool = (v: string): string | null => {
	const b = parseBool(v.trim());
	return b === null ? null : b ? 'on' : 'off';
};
const oneOf =
	(choices: [string, string][]) =>
	(v: string): string | null => {
		const w = v.trim().toLowerCase().replace(/^gray$/, 'grey').replace(/\s+/g, '-');
		return choices.some(([c]) => c === w) ? w : null;
	};
const SCALES: [string, string][] = [...['50%', '75%', '100%', '125%', '150%', '200%'].map((p): [string, string] => [p, p]), ['fit', msg('As wide as the note')]];
const percent = (n: number): string => `${Math.round(n * 100)}%`;

const HIGHLIGHT_CHOICES: [string, string][] = [
	['grey', msg('Light grey')],
	['stripes', msg('Diagonal stripes')],
	['stripes-border', msg('Diagonal stripes with a border')],
	['stripes-animated', msg('Animated stripes')],
	['stripes-border-animated', msg('Animated stripes with a border')],
	['square', msg('Small square')],
];
const ARROW_CHOICES: [string, string][] = [
	['filled', msg('Filled head')],
	['open', msg('Open head')],
	['double', msg('Double line')],
];
const STYLE_CHOICES: [string, string][] = [
	['paper', msg('White paper')],
	['theme', msg('Follow the theme')],
];
const ALIGN_CHOICES: [string, string][] = [
	['left', msg('Left')],
	['center', msg('Center')],
	['right', msg('Right')],
];

/** The options, in the menu's order. */
export const LOOKS: LookOption[] = [
	{ key: 'coords', name: msg('Coordinates'), choices: onOff, usual: (s) => (s.coords ? 'on' : 'off'), read: readBool },
	{
		key: 'scale',
		name: msg('Size'),
		choices: SCALES,
		usual: (s) => percent(s.scale),
		read: (v) => (/^fit$/i.test(v.trim()) ? 'fit' : ((n) => (n === null ? null : percent(n)))(parseScale(v))),
	},
	{ key: 'style', name: msg('Colors'), choices: STYLE_CHOICES, usual: (s) => s.style, read: oneOf(STYLE_CHOICES) },
	{ key: 'align', name: msg('Alignment'), choices: ALIGN_CHOICES, usual: (s) => s.align, read: oneOf(ALIGN_CHOICES) },
	{ key: 'last', name: msg('Ring on the last move'), choices: onOff, usual: (s) => (s.lastMove ? 'on' : 'off'), read: readBool },
	{ key: 'comments', name: msg('Comments under the board'), choices: onOff, usual: (s) => (s.showComments ? 'on' : 'off'), read: readBool },
	{ key: 'highlight', name: msg('Highlighted points'), choices: HIGHLIGHT_CHOICES, usual: (s) => s.highlight, read: oneOf(HIGHLIGHT_CHOICES) },
	{ key: 'arrows', name: msg('Arrows'), choices: ARROW_CHOICES, usual: (s) => s.arrows, read: oneOf(ARROW_CHOICES) },
];

/** What a value is called in the menu (one not in the list: as written). */
function labelOf(o: LookOption, v: string): string {
	const c = o.choices.find(([w]) => w === v);
	return c ? t(c[1]) : v;
}

/** A menu item's title: the option, and a value of it. */
function titled(o: LookOption, value: string): string {
	return t('{option}: {value}', { option: t(o.name), value });
}

/**
 * The look options of a board, added to `menu`: each a submenu of its values, the one in
 * force checked, "As in the settings" first. (Submenus work in Obsidian but are not in its
 * published API: without them, each value is an item of its own, named with its option.)
 */
export function addLookItems(menu: Menu, s: Session, set: KifuSettings, section: string): void {
	for (const o of LOOKS) {
		const written = s.opts[o.key];
		const own = written === undefined ? null : (o.read(written) ?? written.trim());
		const usual = labelOf(o, o.usual(set));
		const values: [string | null, string][] = [[null, t('As in the settings ({value})', { value: usual })]];
		for (const [v, label] of o.choices) values.push([v, t(label)]);
		// (a value of the board's own that the list has not got: shown, checked, all the same)
		if (own !== null && !o.choices.some(([c]) => c === own)) values.push([written ?? own, labelOf(o, own)]);
		const fill = (i: MenuItem, [v, label]: [string | null, string], title: string): void => {
			const value = v === null ? null : (o.read(v) ?? v);
			i.setTitle(title)
				.setChecked(value === own)
				.onClick(() => {
					if (value !== own) s.setLook(o.key, v);
				});
		};
		menu.addItem((item) => {
			const sub = (item as MenuItem & { setSubmenu?: () => Menu }).setSubmenu?.();
			if (sub) {
				item.setTitle(titled(o, own === null ? t('as in the settings') : labelOf(o, own))).setSection(section);
				for (const v of values) sub.addItem((i) => fill(i, v, v[1]));
				return;
			}
			const [first, ...others] = values;
			fill(item.setSection(section), first, titled(o, t('as in the settings ({value})', { value: usual })));
			for (const v of others) menu.addItem((i) => fill(i.setSection(section), v, titled(o, v[1])));
		});
	}
}
