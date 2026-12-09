// How large a board is drawn to fill a space, and how much space it needs at a size.
// (On their own, with nothing of the page or of Obsidian in them: the unit tests check them.)

/** Drawing units per line spacing. */
export const U = 100;
/** Width of the band that holds coordinates. */
export const BAND = 80;
/** Size of the coordinates' type. */
export const COORD = 38;
/**
 * The largest the coordinates' type may be on a board drawn smaller than usual to fit a
 * space: the numbers one above the other, and the letters side by side, keep some room
 * between them.
 */
export const COORD_FIT = 60;
/** Coordinates smaller than this many pixels can not be read: a board drawn that small to fit has none. */
export const COORD_LEAST = 6;

/**
 * A board drawn to fill `room` pixels across, `cols` lines wide, with lines sized for
 * `lineCell`: the pixels between two lines (whole ones), and the cell its coordinates are
 * sized for (0: it has none). The coordinates are as on a board of the usual size while that
 * fits between the lines. On a board drawn smaller they shrink with it, and when they would be
 * too small to read they are left out, and the board has their room.
 */
export function fitCell(room: number, cols: number, lineCell: number, coords: boolean): { cell: number; coordCell: number } {
	const whole = (c: number): number => Math.max(6, Math.min(200, Math.floor(c)));
	if (coords) {
		const cell = whole((room - (BAND * lineCell) / U) / cols);
		if ((cell * COORD_FIT) / COORD >= lineCell) return { cell, coordCell: lineCell };
		// (the band, as wide as the type is large, grows with the cell)
		const small = whole(room / (cols + (BAND * COORD_FIT) / (COORD * U)));
		if ((small * COORD_FIT) / U >= COORD_LEAST) return { cell: small, coordCell: (small * COORD_FIT) / COORD };
	}
	return { cell: whole(room / cols), coordCell: 0 };
}

/**
 * The room across that fitCell needs to draw `cols` lines `cell` pixels apart, with lines
 * sized for `lineCell` and coordinates if asked for (as fitCell would have them at that size).
 */
export function roomFor(cell: number, cols: number, lineCell: number, coords: boolean): number {
	if (coords) {
		if ((cell * COORD_FIT) / COORD >= lineCell) return cell * cols + (BAND * lineCell) / U;
		if ((cell * COORD_FIT) / U >= COORD_LEAST) return cell * (cols + (BAND * COORD_FIT) / (COORD * U));
	}
	return cell * cols;
}
