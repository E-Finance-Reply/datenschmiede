/**
 * Dates as the files and forms of this extension write them: reading and
 * checking the text, without any vscode dependency — shared by the project
 * settings (reference date) and the generators that take dates as parameters.
 */

/** A date, optionally with a time of day: `2026-01-31`, `2026-01-31 14:30`, `2026-01-31T14:30:00`. */
const DATE_TIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/;

/**
 * Parses a date (optionally with a time) into the form the runner reads
 * (`2026-01-31T14:30:00`); `null` for anything that is not a real date or time
 * (a 30th of February, an hour 25).
 */
export function parseDateTimeText(raw: string): string | null {
	const match = DATE_TIME_PATTERN.exec((raw ?? '').trim());
	if (!match) {
		return null;
	}
	const [year, month, day, hour, minute, second] = match.slice(1).map((part) => Number(part ?? '0'));
	const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
	const real =
		date.getUTCFullYear() === year &&
		date.getUTCMonth() === month - 1 &&
		date.getUTCDate() === day &&
		hour < 24 &&
		minute < 60 &&
		second < 60;
	if (!real) {
		return null;
	}
	const two = (value: number) => String(value).padStart(2, '0');
	return `${match[1]}-${match[2]}-${match[3]}T${two(hour)}:${two(minute)}:${two(second)}`;
}

/** A time of day: `08:30` or `08:30:15`. */
const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;

/** Parses a time of day into `HH:MM:SS`; `null` for anything else. */
export function parseTimeText(raw: string): string | null {
	const match = TIME_PATTERN.exec((raw ?? '').trim());
	return match ? `${match[1]}:${match[2]}:${match[3] ?? '00'}` : null;
}

/**
 * A moment relative to the day of the run (or to the project's reference date):
 * `today` or `now`, optionally moved by a number of days (d), weeks (w), months
 * (m), years (y) or hours (h) — `today-90d`, `now+12h`. Resolved by the runner
 * (see Runner.resolve_moment in python/generate.py).
 */
const RELATIVE_MOMENT_PATTERN = /^(today|now)\s*(?:[+-]\s*\d+\s*[dwmyh])?$/i;

/** `true` for `today`, `now` and their shifted forms (see RELATIVE_MOMENT_PATTERN). */
export function isRelativeMoment(raw: string): boolean {
	return RELATIVE_MOMENT_PATTERN.test((raw ?? '').trim());
}
