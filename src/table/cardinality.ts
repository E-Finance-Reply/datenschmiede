/**
 * Cardinality of related records for a foreign key relationship, expressed as a
 * compact string: either a fixed number ("5") or a range ("1..3", both ends
 * inclusive). It is maintained in the project (the records field of referenced
 * tables in the project editor), no longer in the `.td` file.
 *
 * Deliberately free of any vscode dependency (easy to test); used by the
 * project validation, the run and the project editor — and, as a small,
 * standalone counterpart, by media/project.js for immediate input feedback.
 */
export interface Cardinality {
	min: number;
	max: number;
}

/** A plain count ("5") or an inclusive range ("1..3"). */
const CARDINALITY_PATTERN = /^\s*(\d+)\s*(?:\.\.\s*(\d+)\s*)?$/;

/**
 * Parses a fixed count ("100"); returns `null` for anything but digits and for
 * a number beyond Number.MAX_SAFE_INTEGER — that one is no longer exact, so it
 * can neither stand in the project file as a number (see tomlInteger in
 * tomlUtil.ts) nor be handed to the run unrounded.
 */
export function parseCount(raw: string): number | null {
	if (!/^\d+$/.test(raw ?? '')) {
		return null;
	}
	const count = Number(raw);
	return Number.isSafeInteger(count) ? count : null;
}

/** Parses a cardinality string; returns `null` for malformed input, an inverted range or a bound too large to be exact (see parseCount). */
export function parseCardinality(raw: string): Cardinality | null {
	const match = CARDINALITY_PATTERN.exec(raw ?? '');
	if (!match) {
		return null;
	}
	const min = Number(match[1]);
	const max = match[2] !== undefined ? Number(match[2]) : min;
	// `max` is the larger bound here, so it alone decides whether both are exact.
	if (min > max || !Number.isSafeInteger(max)) {
		return null;
	}
	return { min, max };
}
