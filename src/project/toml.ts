import { Chain, ChainStep, Project, ProjectTable, PythonLink, chainsOf, createEmptyProject } from './model';
import { fkConditionLine, toFkConditions } from '../table/toml';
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

	// Every `[[chains]]` block is kept, an empty one included: the Problems view
	// finds a chain's lines by its position in the text (see findChainLineInfo).
	const chains = Array.isArray(data.chains) ? data.chains.map(toChain) : [];

	return {
		name: toStr(data.name),
		description: toStr(data.description),
		python,
		outputPath: toStr(data.output_path),
		requirements: toStr(data.requirements),
		seed: toScalarText(data.seed),
		referenceDate: toScalarText(data.reference_date),
		tables,
		...(chains.length > 0 ? { chains } : {}),
	};
}

/** Reads one `[[chains]]` block with its `[[chains.steps]]`. */
function toChain(raw: unknown): Chain {
	const c = subTable(raw);
	const steps = Array.isArray(c.steps) ? c.steps : [];
	return {
		name: toStr(c.name),
		// A number as the editor writes it, or whatever was typed (see ProjectTable.records).
		records: toScalarText(c.records),
		steps: steps.map((rawStep): ChainStep => {
			const s = subTable(rawStep);
			const link = subTable(s.link);
			const linkTable = toStr(link.table).trim();
			const linkColumn = toStr(link.column).trim();
			return {
				table: toStr(s.table).trim(),
				...(linkTable || linkColumn ? { link: { table: linkTable, column: linkColumn } } : {}),
				conditions: toFkConditions(s.conditions),
			};
		}),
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

/** Line position of a `[[tables]]` block in the raw text, used for diagnostics. */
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
 */
export function findTableLineInfo(text: string): Map<string, ProjectTableLineInfo> {
	const lines = text.split('\n');
	const result = new Map<string, ProjectTableLineInfo>();
	let currentTablesLine: number | null = null;

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (/^\s*\[\[tables\]\]/.test(line)) {
			currentTablesLine = i;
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

/** Line positions of one `[[chains]]` block in the raw text, used for diagnostics. */
export interface ChainLineInfo {
	/** 0-based line of the block's `[[chains]]` marker. */
	chainLine: number;
	/** 0-based line of each of its `[[chains.steps]]` markers, in order. */
	stepLines: number[];
}

/**
 * The line positions of every `[[chains]]` block, in text order — which is the
 * order of `Project.chains`, since parseProjectText keeps every block.
 */
export function findChainLineInfo(text: string): ChainLineInfo[] {
	const result: ChainLineInfo[] = [];
	text.split('\n').forEach((line, index) => {
		if (/^\s*\[\[chains\]\]/.test(line)) {
			result.push({ chainLine: index, stepLines: [] });
		} else if (/^\s*\[\[chains\.steps\]\]/.test(line) && result.length > 0) {
			result[result.length - 1].stepLines.push(index);
		}
	});
	return result;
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

	// Chains of linked records (see Chain): one block per chain, one per step —
	// a step's table first, then what joins it to the step before, then what its
	// record has to meet. The conditions are written like those of a foreign key.
	for (const chain of chainsOf(project)) {
		lines.push('');
		lines.push('[[chains]]');
		lines.push(`name = ${tomlString(chain.name ?? '')}`);
		const records = (chain.records ?? '').trim();
		if (records) {
			lines.push(`records = ${tomlInteger(records) ?? tomlString(records)}`);
		}
		for (const step of chain.steps ?? []) {
			lines.push('');
			lines.push('[[chains.steps]]');
			lines.push(`table = ${tomlString(step.table ?? '')}`);
			const linkTable = (step.link?.table ?? '').trim();
			const linkColumn = (step.link?.column ?? '').trim();
			if (linkTable || linkColumn) {
				lines.push(`link = { table = ${JSON.stringify(linkTable)}, column = ${JSON.stringify(linkColumn)} }`);
			}
			const conditions = Array.isArray(step.conditions) ? step.conditions : [];
			if (conditions.length > 0) {
				lines.push('conditions = [');
				lines.push(...conditions.map(fkConditionLine));
				lines.push(']');
			}
		}
	}

	lines.push('');
	return lines.join('\n');
}
