/**
 * From a reviewed draft to the files of an import: where each table, list and
 * the project go, what they contain, and what stands in the way — a name that
 * is taken, two tables of one name, a folder outside the workspace.
 *
 * The plan is computed anew after every change in the review (it is what the
 * review shows as target paths and problems) and once more right before the
 * files are written; nothing is written from anything but a plan.
 *
 * Free of any vscode dependency.
 */

import { serializeLookup } from '../lookup/csv';
import { serializeProject } from '../project/toml';
import { serializeTable } from '../table/toml';
import {
	DEFAULT_RECORDS,
	DEFAULT_RECORDS_PER_PARENT,
	DraftTable,
	ImportDraft,
	ImportOptions,
	draftLabel,
	draftToLookup,
	draftToProject,
	draftToTable,
} from './model';

/** What the workspace already holds, as far as an import has to know. */
export interface ExistingWorkspace {
	tables: {
		/** Logical name (`schema.name`). */
		label: string;
		/** Workspace-relative POSIX path of the `.td` file. */
		path: string;
		/** Logical names of the tables its foreign keys point at. */
		references: string[];
	}[];
	lookups: { name: string; path: string }[];
	/** Paths of project files — only their being taken matters. */
	projects: string[];
}

/** One file an import writes. */
export interface PlannedFile {
	kind: 'table' | 'lookup' | 'project';
	/** Workspace-relative POSIX path. */
	path: string;
	text: string;
	/** The file exists and is replaced (only tables, and only where the user allowed it). */
	overwrite: boolean;
}

/**
 * Something about the plan the review has to show. A problem keeps the import
 * from being written; a warning does not. `table`/`lookup` is the position in
 * the draft the message belongs to; without one it concerns the whole import.
 */
export interface PlanMessage {
	code: string;
	detail?: string;
	table?: number;
	lookup?: number;
}

export interface ImportPlan {
	files: PlannedFile[];
	/** Per draft table, by position: its target path (empty if it is not imported) and the workspace file of the same table name, if any. */
	tables: { path: string; existingPath?: string }[];
	/** Per draft lookup list, by position. */
	lookups: { path: string }[];
	/** Path of the new project, if one is created. */
	projectPath?: string;
	problems: PlanMessage[];
	warnings: PlanMessage[];
}

/** Characters no file name may contain — the union of what Windows and POSIX forbid, as in newFile.ts. */
const FORBIDDEN_IN_NAMES = /[\\/:*?"<>|\u0000-\u001f]/g;
/** Device names Windows refuses as file names, with or without an extension. */
const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * A name as a file or folder name: forbidden characters replaced, no dot or
 * space at the end, never empty and never a way out of the folder (`..`).
 */
export function safeFileName(name: string): string {
	let safe = name.trim().replace(FORBIDDEN_IN_NAMES, '_').replace(/[. ]+$/, '');
	if (safe === '') {
		safe = 'unnamed';
	}
	return RESERVED_NAMES.test(safe) ? `${safe}_` : safe;
}

/**
 * The base folder as path segments, or `null` if it is no folder below the
 * workspace folder: an absolute path, a drive, a `..`, a forbidden character.
 */
export function baseFolderSegments(baseFolder: string): string[] | null {
	const text = baseFolder.trim();
	if (/^([a-zA-Z]:|[\\/])/.test(text)) {
		return null;
	}
	const segments = text.split(/[\\/]+/).filter((segment) => segment !== '' && segment !== '.');
	for (const segment of segments) {
		if (segment === '..' || segment !== safeFileName(segment)) {
			return null;
		}
	}
	return segments;
}

/** Paths compare without case: on Windows and macOS two names that differ in case only are one file. */
function pathKey(path: string): string {
	return path.toLowerCase();
}

/**
 * Computes the plan of an import.
 *
 * @param lookupDescription Description of a new lookup list (already translated), from the source name of the table and the column it was proposed for.
 */
export function planImport(
	draft: ImportDraft,
	options: ImportOptions,
	existing: ExistingWorkspace,
	lookupDescription: (tableSourceName: string, column: string) => string = () => '',
): ImportPlan {
	const plan: ImportPlan = {
		files: [],
		tables: draft.tables.map(() => ({ path: '' })),
		lookups: draft.lookups.map(() => ({ path: '' })),
		problems: [],
		warnings: [],
	};

	const base = baseFolderSegments(options.baseFolder);
	if (!base) {
		plan.problems.push({ code: 'base-folder-invalid', detail: options.baseFolder.trim() });
		return plan;
	}
	const inBase = (...segments: string[]) => [...base, ...segments].join('/');

	const taken = new Set<string>();
	for (const path of [...existing.tables.map((item) => item.path), ...existing.lookups.map((item) => item.path), ...existing.projects]) {
		taken.add(pathKey(path));
	}
	/** A free path for a new file: the wanted one, or that with a number. */
	const freePath = (folder: string[], name: string, extension: string): string => {
		const stem = safeFileName(name);
		for (let number = 1; ; number++) {
			const path = inBase(...folder, `${number === 1 ? stem : `${stem}_${number}`}${extension}`);
			if (!taken.has(pathKey(path))) {
				taken.add(pathKey(path));
				return path;
			}
		}
	};

	// --- Tables ---
	const existingByLabel = new Map(existing.tables.map((item) => [item.label.toLowerCase(), item] as const));
	const importedLabels = new Map<string, number>();
	/** Draft tables that are written, by position, with their path. */
	const written: { index: number; table: DraftTable; path: string }[] = [];
	draft.tables.forEach((table, index) => {
		if (!table.include) {
			return;
		}
		if (table.name.trim() === '') {
			plan.problems.push({ code: 'table-without-name', table: index, detail: table.sourceName });
			return;
		}
		const label = draftLabel(table);
		const key = label.toLowerCase();
		if (importedLabels.has(key)) {
			plan.problems.push({ code: 'table-twice', table: index, detail: label });
			return;
		}
		importedLabels.set(key, index);
		if (!table.columns.some((column) => column.include && column.name.trim() !== '')) {
			plan.problems.push({ code: 'table-without-columns', table: index, detail: label });
			return;
		}
		const names = new Set<string>();
		for (const column of table.columns) {
			const name = column.name.trim();
			if (column.include && name !== '') {
				if (names.has(name)) {
					plan.problems.push({ code: 'column-twice', table: index, detail: `${label}.${name}` });
				}
				names.add(name);
			}
		}

		const same = existingByLabel.get(key);
		let path: string;
		if (same) {
			plan.tables[index].existingPath = same.path;
			if (!table.overwrite) {
				plan.problems.push({ code: 'table-exists', table: index, detail: label });
				return;
			}
			// In place: whatever names the old file — a project above all — keeps finding it.
			path = same.path;
		} else {
			const folder = options.schemaFolders
				? ['tables', ...table.schema.split('.').map((segment) => segment.trim()).filter((segment) => segment !== '').map(safeFileName)]
				: [];
			path = freePath(folder, table.name, '.td');
		}
		plan.tables[index].path = path;
		written.push({ index, table, path });
	});

	// --- Lookup lists ---
	const existingLists = new Set(existing.lookups.map((item) => item.name.toLowerCase()));
	const importedLists = new Set<string>();
	draft.lookups.forEach((lookup, index) => {
		const owner = draft.tables[lookup.table];
		const column = owner?.columns[lookup.columnIndex];
		// A list is written with the column it is for, and not without it.
		const used = lookup.include && owner?.include && column?.include && !column.fk?.enabled && lookup.rows.some((row) => row.include);
		if (!used || !written.some((item) => item.index === lookup.table)) {
			return;
		}
		const name = lookup.name.trim();
		if (name === '') {
			plan.problems.push({ code: 'lookup-without-name', lookup: index });
			return;
		}
		if (existingLists.has(name.toLowerCase())) {
			plan.problems.push({ code: 'lookup-exists', lookup: index, detail: name });
			return;
		}
		if (importedLists.has(name.toLowerCase())) {
			plan.problems.push({ code: 'lookup-twice', lookup: index, detail: name });
			return;
		}
		importedLists.add(name.toLowerCase());
		const path = freePath(options.schemaFolders ? ['lookups'] : [], name, '.lkp');
		plan.lookups[index].path = path;
		plan.files.push({
			kind: 'lookup',
			path,
			text: serializeLookup(draftToLookup(lookup, lookupDescription(owner.sourceName, column.name.trim()))),
			overwrite: false,
		});
	});

	// --- Table files, and foreign keys that lead nowhere ---
	for (const { index, table, path } of written) {
		const definition = draftToTable(draft, table, options);
		plan.files.push({ kind: 'table', path, text: serializeTable(definition), overwrite: plan.tables[index].existingPath !== undefined });
		for (const column of definition.columns) {
			if (column.fk && !importedLabels.has(column.fkTable.toLowerCase()) && !existingByLabel.has(column.fkTable.toLowerCase())) {
				plan.warnings.push({ code: 'fk-target-missing', table: index, detail: `${column.name} → ${column.fkTable}` });
			}
		}
	}

	// --- Project ---
	if (options.createProject && written.length > 0) {
		const name = options.projectName.trim();
		if (name === '') {
			plan.problems.push({ code: 'project-without-name' });
		} else {
			const path = inBase(`${safeFileName(name)}.tdproject`);
			if (taken.has(pathKey(path))) {
				plan.problems.push({ code: 'project-exists', detail: path });
			} else {
				plan.projectPath = path;
				const project = draftToProject(
					name,
					written.map((item) => item.table),
					written.map((item) => item.path),
				);
				// Tables of the workspace the imported ones point at belong to the
				// project too, and so does what those point at: a run generates the
				// parents first.
				const pending = written.flatMap((item) =>
					item.table.columns.filter((column) => column.include && column.fk?.enabled).map((column) => (column.fk?.table ?? '').toLowerCase()),
				);
				const added = new Set<string>();
				while (pending.length > 0) {
					const label = pending.pop() as string;
					const parent = existingByLabel.get(label);
					if (!parent || added.has(label) || importedLabels.has(label)) {
						continue;
					}
					added.add(label);
					const references = parent.references.map((item) => item.toLowerCase()).filter((item) => item !== label);
					project.tables.push({ path: parent.path, records: references.length > 0 ? DEFAULT_RECORDS_PER_PARENT : DEFAULT_RECORDS });
					pending.push(...references);
				}
				plan.files.push({ kind: 'project', path, text: serializeProject(project), overwrite: false });
			}
		}
	}

	if (plan.problems.length === 0 && plan.files.length === 0) {
		plan.problems.push({ code: 'nothing-selected' });
	}
	return plan;
}
