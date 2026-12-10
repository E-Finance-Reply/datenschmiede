/**
 * Data model of a .tdproject test data project.
 *
 * As with table/model.ts this is the "truth" the project webview works with;
 * the extension host builds it from the document's TOML text (see
 * project/toml.ts) and serializes it back to TOML after every change.
 */

import { parseDateTimeText } from '../dateText';
import { ChainStep } from '../chain/model';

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

/**
 * One of the chains of linked records this project has a run create (selected
 * on the chains tab of the project editor). The chain itself — its steps,
 * what joins them and what their records have to meet — is a file of its own
 * (see Chain in chain/model.ts); the project names it and says how often it is
 * created, as it does for its tables.
 */
export interface ProjectChain {
	/**
	 * Name of the chain (see chainNameOf in chain/model.ts). Unlike its tables,
	 * a project refers to a chain by NAME: the file may move, a rename of the
	 * chain is followed (see refs/rename.ts).
	 */
	name: string;
	/**
	 * How many such chains a run creates ON TOP of what the tables get anyway,
	 * as typed — kept as a string like `ProjectTable.records`, so that
	 * validation can report what is no number.
	 */
	records: string;
	/**
	 * The steps of a chain that is still written INTO the project — the form
	 * chains had before they became files of their own. Only read so that
	 * nothing is lost and the project editor can move the chain into a file
	 * (see moveInlineChains in project/editorProvider.ts); a run does not
	 * create a chain that is still here.
	 */
	steps?: ChainStep[];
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
	/**
	 * The chains of linked records a run creates on top (see ProjectChain).
	 * Absent in a project that has none — and in one handed over by a form that
	 * predates them, hence optional; read it with chainsOf.
	 */
	chains?: ProjectChain[];
}

/** The chains of a project, an empty list where it has none. */
export function chainsOf(project: Pick<Project, 'chains'>): ProjectChain[] {
	return Array.isArray(project.chains) ? project.chains : [];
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

/**
 * Parses a reference date (`2026-01-31`, optionally with a time) into the form
 * the runner reads (`2026-01-31T14:30:00`); `null` for anything that is not a
 * real date or time.
 */
export function parseReferenceDate(raw: string): string | null {
	return parseDateTimeText(raw);
}
