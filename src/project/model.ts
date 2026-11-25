/**
 * Data model of a .tdproject test data project.
 *
 * As with table/model.ts this is the "truth" the project webview works with;
 * the extension host builds it from the document's TOML text (see
 * project/toml.ts) and serializes it back to TOML after every change.
 */

/** One of the tables belonging to this project (selected on the tables tab of the project editor). */
export interface ProjectTable {
	/** Workspace-relative path (POSIX separators) of the associated `.td` file. */
	path: string;
	/**
	 * Number of records to generate, as a compact string. For tables without a
	 * valid outgoing foreign key (primary tables) a fixed number ("100"); for
	 * tables with an outgoing foreign key (referenced, i.e. secondary tables)
	 * the count per record of the referenced table — a fixed number ("5") or a
	 * range ("1..3"), see table/cardinality.ts. Mandatory for every selected
	 * table; a missing value is reported in the Problems view (see
	 * validateProjectRecords in project/validation.ts).
	 */
	records?: string;
}

/** The Python interpreter linked to this project (used by the generator run). */
export interface PythonLink {
	/** Path to the Python interpreter or to the environment folder. */
	path: string;
	/** ID of the environment from the Python extension, if known — best effort for re-resolution (see project/python.ts). */
	id?: string;
}

/** A complete `.tdproject` test data project. */
export interface Project {
	name: string;
	description: string;
	/** `null` while no Python interpreter has been linked yet. */
	python: PythonLink | null;
	/**
	 * Output folder of the generator run, relative to the project file
	 * (absolute paths allowed), as a template with `{…}` variables (date,
	 * timestamp, project name, … — resolved in python/generate.py). Empty ->
	 * `output`.
	 */
	outputPath: string;
	/**
	 * Path to a `requirements.txt` listing the Python packages this project's
	 * generators need beyond the built-in ones — relative to the project file
	 * (absolute paths allowed). Before a run the linked interpreter is checked
	 * against it, and anything missing is offered for installation (see
	 * checkRequirements in project/requirements.ts). Empty -> nothing extra is required.
	 */
	requirements: string;
	/**
	 * Seed of the generator run, as typed (digits) — every random value derives
	 * from it, so the same project with the same seed produces the same records
	 * again (see Runner.stream in python/generate.py). Empty -> every run draws
	 * a seed of its own and reports it. Kept as a string like `records`, so an
	 * invalid value survives for validation to report.
	 */
	seed: string;
	/**
	 * "Today" for generated values, e.g. "2026-01-31" or "2026-01-31T14:30:00":
	 * dates that are generated relative to now count from here instead. Empty ->
	 * the moment of the run. Together with the seed this is what makes a run
	 * repeatable on another day.
	 */
	referenceDate: string;
	tables: ProjectTable[];
}

/** Creates a blank project, used when a new `.tdproject` file is created. */
export function createEmptyProject(name = ''): Project {
	return { name, description: '', python: null, outputPath: '', requirements: '', seed: '', referenceDate: '', tables: [] };
}

/**
 * Parses a seed: digits only, and exact as a number (the plan carries it as
 * JSON). `null` for anything else.
 */
export function parseSeed(raw: string): number | null {
	const text = (raw ?? '').trim();
	if (!/^\d+$/.test(text)) {
		return null;
	}
	const seed = Number(text);
	return Number.isSafeInteger(seed) ? seed : null;
}

/** A date, optionally with a time of day: `2026-01-31`, `2026-01-31 14:30`, `2026-01-31T14:30:00`. */
const REFERENCE_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/;

/**
 * Parses a reference date into the form the runner reads
 * (`2026-01-31T14:30:00`); `null` for anything that is not a real date or time
 * (a 30th of February, an hour 25).
 */
export function parseReferenceDate(raw: string): string | null {
	const match = REFERENCE_DATE_PATTERN.exec((raw ?? '').trim());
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
