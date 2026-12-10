import { Project, ProjectSet, ProjectTable, PythonLink, createEmptyProject } from './model';
import { parseToml, subTable, toStr, tomlInteger, tomlString } from '../tomlUtil';

/** Parses the TOML text of a .tdproject file into our project model. */
export function parseProjectText(text: string): Project {
	if (!text.trim()) {
		return createEmptyProject();
	}

	const data = parseToml(text);
	const pythonPath = toStr(data.python_path);
	const python: PythonLink | null = pythonPath ? { path: pythonPath, id: toStr(data.python_id) || undefined } : null;

	const rawTables = Array.isArray(data.tables) ? data.tables : [];
	const tables: ProjectTable[] = [];
	for (const raw of rawTables) {
		const table = toProjectTable(raw);
		if (table) {
			tables.push(table);
		}
	}

	// One `[[sets]]` block per selected set operation; an entry without a path
	// names none and is skipped, like a table's.
	const sets: ProjectSet[] = [];
	for (const raw of Array.isArray(data.sets) ? data.sets : []) {
		const path = toStr(subTable(raw).path);
		if (path && !sets.some((entry) => entry.path === path)) {
			sets.push({ path });
		}
	}

	// The `[[chains]]` blocks of a project from the time of link chains are not
	// read: link chains are gone (see findLegacyChainsLine for the warning).
	return {
		name: toStr(data.name),
		description: toStr(data.description),
		python,
		outputPath: toStr(data.output_path),
		requirements: toStr(data.requirements),
		seed: toScalarText(data.seed),
		referenceDate: toScalarText(data.reference_date),
		tables,
		sets,
	};
}

/**
 * Reads a value the editor writes as a number or a string, as text. A seed is
 * written unquoted and a reference date quoted; a hand-edited file may hold
 * either form — also a bare TOML date (`reference_date = 2026-01-31`), which
 * the parser hands over as a date object that prints itself as it was written.
 * An invalid value is kept as text, so that validation can report it.
 */
function toScalarText(value: unknown): string {
	if (typeof value === 'string') {
		return value.trim();
	}
	if (typeof value === 'number' && Number.isFinite(value)) {
		return String(value);
	}
	if (value instanceof Date) {
		return value.toISOString();
	}
	return '';
}

/** Reads one `[[tables]]` block; returns `null` for entries without a usable path. */
function toProjectTable(raw: unknown): ProjectTable | null {
	const t = subTable(raw);
	const path = toStr(t.path);
	if (!path) {
		// An entry without a path cannot point at a table -> skip it instead of
		// carrying a broken entry into the model.
		return null;
	}
	// In the model `records` is a string (a number "100" or a range "1..3", see
	// project/model.ts); in TOML a fixed number is unquoted (`records = 100`,
	// including in older files) while a range is a string (`records = "1..3"`).
	// An invalid value is preserved as a string so validation can report it
	// instead of it being silently dropped.
	let records: string | undefined;
	if (typeof t.records === 'number' && Number.isFinite(t.records)) {
		records = String(t.records);
	} else if (typeof t.records === 'string' && t.records.trim() !== '') {
		records = t.records.trim();
	}
	return records !== undefined ? { path, records } : { path };
}

/** Line position of a `[[tables]]` (or `[[sets]]`) block in the raw text, used for diagnostics. */
export interface ProjectTableLineInfo {
	/** 0-based line of this block's `[[tables]]` marker. */
	tablesLine: number;
	/** 0-based line of the `path` entry. */
	pathLine: number;
}

/**
 * Determines the line position of every `[[tables]]` block in the raw text,
 * keyed by its `path` value rather than by its order in the text: unlike
 * findColumnLineInfo in table/toml.ts, `parseProjectText` may skip blocks
 * without a (readable) path, so text order and `Project.tables` order could
 * drift apart — a lookup by path stays correct regardless.
 *
 * @param block Which blocks to look at: `tables`, or `sets` for the selected set operations.
 */
export function findTableLineInfo(text: string, block: 'tables' | 'sets' = 'tables'): Map<string, ProjectTableLineInfo> {
	const lines = text.split('\n');
	const result = new Map<string, ProjectTableLineInfo>();
	let currentTablesLine: number | null = null;

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (new RegExp(`^\\s*\\[\\[\\s*${block}\\s*\\]\\]`).test(line)) {
			currentTablesLine = i;
			continue;
		}
		if (/^\s*\[/.test(line)) {
			// Any other section: its `path` is not one of these blocks'.
			currentTablesLine = null;
			continue;
		}
		if (currentTablesLine === null) {
			continue;
		}
		const match = /^\s*path\s*=\s*(.+?)\s*$/.exec(line);
		if (match) {
			const path = parseTomlStringLiteral(match[1]);
			if (path !== null && !result.has(path)) {
				result.set(path, { tablesLine: currentTablesLine, pathLine: i });
			}
		}
	}

	return result;
}

/**
 * 0-based line of the first `[[chains]]` marker, or `null` when the text has
 * none. Link chains are no longer supported: parseProjectText does not read
 * these blocks and serializeProject does not write them, so they are gone the
 * next time the project is saved — which is what the Problems view says on
 * this line (see checkProject in workspace/validate.ts).
 */
export function findLegacyChainsLine(text: string): number | null {
	const index = text.split('\n').findIndex((line) => /^\s*\[\[\s*chains\s*\]\]/.test(line));
	return index < 0 ? null : index;
}

/** Deliberately only the simple cases serializeProject itself ever writes (`"..."`) plus TOML literal strings (`'...'`); anything else returns `null` rather than guessing. */
function parseTomlStringLiteral(raw: string): string | null {
	try {
		if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
			return JSON.parse(raw);
		}
		if (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2) {
			return raw.slice(1, -1);
		}
	} catch {
		// Invalid escape or similar -> determine no position, treat it as not found.
	}
	return null;
}

/**
 * 0-based line of a top-level key (`seed`, `reference_date`) — the one before
 * the first TOML section. `null` when the key is not there.
 */
export function findProjectKeyLine(text: string, key: string): number | null {
	const lines = text.split('\n');
	const pattern = new RegExp(`^\\s*${key}\\s*=`);
	for (let index = 0; index < lines.length; index++) {
		if (/^\s*\[/.test(lines[index])) {
			break;
		}
		if (pattern.test(lines[index])) {
			return index;
		}
	}
	return null;
}

/**
 * Writes our project model as TOML text — like toml.ts#serializeTable this
 * deliberately emits a lean, fixed format instead of smol-toml's generic output.
 */
export function serializeProject(project: Project): string {
	const lines: string[] = [];
	lines.push('# Datenschmiede Testdatenprojekt');
	lines.push(`name = ${tomlString(project.name)}`);
	lines.push(`description = ${tomlString(project.description)}`);
	if (project.python) {
		lines.push(`python_path = ${tomlString(project.python.path)}`);
		if (project.python.id) {
			lines.push(`python_id = ${tomlString(project.python.id)}`);
		}
	}
	if (project.outputPath.trim()) {
		// Only written when set — empty means the default `output`.
		lines.push(`output_path = ${tomlString(project.outputPath)}`);
	}
	if (project.requirements.trim()) {
		// Only written when set — empty means no extra packages are required.
		lines.push(`requirements = ${tomlString(project.requirements.trim())}`);
	}
	// Both may be missing altogether: the project also arrives from the webview,
	// whose form may predate these fields.
	const seed = (project.seed ?? '').trim();
	if (seed) {
		// Only written when set — without one every run draws its own. A value
		// that is no TOML integer is written as a string, like `records`.
		lines.push(`seed = ${tomlInteger(seed) ?? tomlString(seed)}`);
	}
	const referenceDate = (project.referenceDate ?? '').trim();
	if (referenceDate) {
		// Only written when set — without one "today" is the moment of the run.
		lines.push(`reference_date = ${tomlString(referenceDate)}`);
	}

	for (const table of project.tables) {
		lines.push('');
		lines.push('[[tables]]');
		lines.push(`path = ${tomlString(table.path)}`);
		if (table.records !== undefined) {
			// Fixed number unquoted (as before), a range ("1..3") as a TOML
			// string — the counterpart to toProjectTable. A number TOML has no
			// integer for (see tomlInteger) is written as a string as well: the
			// file stays readable and validation reports the value, instead of
			// one typed count making the whole project unparseable.
			lines.push(`records = ${tomlInteger(table.records) ?? tomlString(table.records)}`);
		}
	}

	// May be missing altogether: the project also arrives from the webview.
	for (const set of project.sets ?? []) {
		lines.push('');
		lines.push('[[sets]]');
		lines.push(`path = ${tomlString(set.path)}`);
	}

	lines.push('');
	return lines.join('\n');
}
