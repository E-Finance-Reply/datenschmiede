/**
 * Data model of a .tdproject test data project.
 *
 * As with table/model.ts this is the "truth" the project webview works with;
 * the extension host builds it from the document's TOML text (see
 * project/toml.ts) and serializes it back to TOML after every change.
 */

import { parseDateTimeText } from '../dateText';
import { FkCondition } from '../table/model';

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
 * The foreign key that joins a step of a chain to the step before it. It
 * belongs to one of the two tables and points at the other — which of them
 * carries it decides the direction: the record of the carrying table points at
 * the record of the other step.
 */
export interface ChainLink {
	/** Logical identity (`schema.name`) of the table that carries the foreign key column. */
	table: string;
	/** Name of the foreign key column in that table. */
	column: string;
}

/**
 * One step of a chain: a record of `table` that meets `conditions`, joined to
 * the record of the step before by `link`.
 */
export interface ChainStep {
	/** Logical identity (`schema.name`) of the table the step's record belongs to. */
	table: string;
	/** How the step is joined to the one before; absent on the first step. */
	link?: ChainLink;
	/** What the step's record has to meet — written and read like the conditions of a foreign key (see FkCondition). */
	conditions: FkCondition[];
}

/**
 * A chain of linked records: "an account that is private → a transfer above
 * 10,000 → an account abroad → a transfer that is still open". A run creates
 * `records` such chains ON TOP of what the tables get anyway — one record per
 * step, each meeting the conditions of its step and joined to exactly the
 * records of the steps next to it (see buildChainGroups in project/chains.ts
 * and Runner.link_records in python/generate.py).
 */
export interface Chain {
	/** What the chain is called in the editor and in the messages of a run; may be empty. */
	name: string;
	/** How many such chains a run creates, as typed — kept as a string like `ProjectTable.records`, so that validation can report what is no number. */
	records: string;
	steps: ChainStep[];
}

/** A blank chain (used by the project editor's "add chain"). */
export function createChain(name = ''): Chain {
	return { name, records: '1', steps: [] };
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
	 * Chains of linked records a run creates on top (see Chain). Absent in a
	 * project that has none — and in one handed over by a form that predates
	 * them, hence optional; read it with chainsOf.
	 */
	chains?: Chain[];
}

/** The chains of a project, an empty list where it has none. */
export function chainsOf(project: Pick<Project, 'chains'>): Chain[] {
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
