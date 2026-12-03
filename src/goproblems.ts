/**
 * Importing a problem from goproblems.com: its public API hands out each problem's SGF,
 * variations and comments included. (The request itself is made by the plugin, only when
 * the import command is used; everything here is plain work on what came back.)
 */

import { Fetched, ImportError } from './importing';
import { t } from './i18n';
import { eachNode, getText, parseSgf, serializeSgf, setText } from './sgf';

export { ImportError };

const API = 'https://goproblems.com/api/v2/problems/';
const SITE = 'https://www.goproblems.com/problems/';

/** The problem number in what was typed: "5", "#5", or a link to the problem on the site. */
export function problemId(input: string): number | null {
	const s = input.trim();
	const m = /^#?(\d+)$/.exec(s) ?? /goproblems\.com\/(?:[a-z-]+\/)*problems?\/(\d+)/i.exec(s) ?? /[?&](?:id|prob)=(\d+)/i.exec(s);
	const n = m ? parseInt(m[1]) : NaN;
	return n > 0 ? n : null;
}

export function problemUrl(id: number): string {
	return SITE + id;
}

/**
 * The site's sessions: things with numbers of their own that serve problems to the
 * account that started them, as its routes name them. A link to one is not a link to a
 * problem, and there is no problem behind it that a board could show.
 */
const SESSIONS: Record<string, string> = {
	'time-trials': 'time trial',
	rushes: 'rush',
	rush: 'rush',
	'collection-tests': 'collection test',
	tournaments: 'tournament',
	invasions: 'invasion',
	leaderboard: 'leaderboard',
	'daily-leaderboard': 'leaderboard',
};

/**
 * A link to a session on goproblems.com rather than to a problem (a time trial, a rush,
 * a collection test, a tournament, an invasion, or a leaderboard; their results pages
 * too): what kind it is, or null. The path's first part says; a leaderboard of a kind
 * of session (`/rushes/leaderboard`) is a leaderboard.
 */
export function sessionKind(href: string): string | null {
	const m = /goproblems\.com\/(?:[a-z]{2}\/)?([a-z-]+)(?:\/([a-z-]+))?/i.exec(href.trim());
	if (!m) return null;
	const first = m[1].toLowerCase();
	const second = (m[2] ?? '').toLowerCase();
	const kind = SESSIONS[first];
	if (!kind) return null;
	return second === 'leaderboard' ? 'leaderboard' : kind;
}

/** Why such a link is drawn as a line and not a board. */
export function sessionMessage(kind: string): string {
	return kind === 'leaderboard'
		? t("this is a goproblems.com leaderboard: a leaderboard, not a problem. Its number is the session's, so there is no problem to show here. To keep a problem from it, open the problem on the site and embed the link to its own page (goproblems.com/problems/…).")
		: t(
				"this is a goproblems.com {kind}: a {kind}, a session that serves one problem after another, not a problem. Its number is the session's, so there is no problem to show here. To keep a problem from it, open the problem on the site and embed the link to its own page (goproblems.com/problems/…).",
				{ kind },
			);
}

/**
 * The problem's SGF, ready for a note. goproblems.com marks a correct line by ending its
 * comment with RIGHT (often run on, as in "snapbackRIGHT"): that becomes a ✓ (TE) and
 * leaves the comment. The game gets the problem's number for a name and its page as the
 * source, and loses the placeholder players ("Black" and "White") its files carry.
 */
export function tidyProblem(sgf: string, id: number): string {
	const root = parseSgf(sgf)[0];
	if (!root) throw new Error('the problem has no SGF');
	eachNode(root, (n) => {
		const c = getText(n, 'C');
		if (!c || !(n.props.B || n.props.W)) return;
		const m = /^\s*RIGHT\b[\s.!:]*|\s*RIGHT[\s.!]*$/.exec(c);
		if (!m) return;
		setText(n, 'C', (c.slice(0, m.index) + c.slice(m.index + m[0].length)).trim());
		if (!n.props.BM) n.props.TE = ['1'];
	});
	for (const [key, placeholder] of [['PB', /^black$/i], ['PW', /^white$/i]] as const) {
		if (placeholder.test(getText(root, key))) delete root.props[key];
	}
	setText(root, 'GN', `goproblems.com #${id}`);
	setText(root, 'SO', problemUrl(id));
	return serializeSgf(root);
}


const label = (s: unknown): string => (typeof s === 'string' && s ? s.charAt(0).toUpperCase() + s.slice(1) : '');

export const problemApi = (id: number): string => API + id;

/**
 * Read what the API answered for problem `id` (`status`, and `json`: a getter, as it
 * throws on what is not JSON). `withKey`: an API token was sent.
 */
export function readProblem(id: number, status: number, json: () => unknown, withKey: boolean): Fetched {
	if (status === 404) throw new ImportError(t('goproblems.com has no problem {id}.', { id }));
	if (status === 401 || status === 403) {
		throw new ImportError(
			withKey ? t('goproblems.com refused the API token for problem {id}.', { id }) : t('problem {id} is not public. An API token (in the settings) may let it in.', { id }),
		);
	}
	if (status !== 200) throw new ImportError(t('goproblems.com answered {status} for problem {id}.', { status, id }));
	let data: Record<string, unknown> | null = null;
	try {
		data = json() as Record<string, unknown>;
	} catch {
		// (handled below)
	}
	if (!data || typeof data.sgf !== 'string' || !data.sgf.includes('(')) throw new ImportError(t('problem {id} came without its SGF.', { id }));
	let sgf: string;
	try {
		sgf = tidyProblem(data.sgf, id);
	} catch {
		throw new ImportError(t('the SGF of problem {id} could not be read.', { id }));
	}
	const rank = data.rank as { value?: number; unit?: string } | undefined;
	const author = (data.author as { name?: string } | undefined)?.name;
	const about = [label(data.genre), rank?.value && rank.unit ? `${rank.value} ${rank.unit}` : '', author ? t('by {name}', { name: author }) : '']
		.filter(Boolean)
		.join(', ');
	return { sgf, about };
}
