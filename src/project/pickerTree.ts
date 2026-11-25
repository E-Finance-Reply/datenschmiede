import { Project } from './model';
import type { TableEntry } from '../table/repository';
import { buildRequiredEdges, closureOf } from '../table/references';
import { logicalTableName, outgoingFkColumn } from '../table/model';
import { GeneratorBase } from '../generator/base';

/** A namespace node in the tables tab, formed from the dot-separated segments of the `schema` field (e.g. `ag.cor.sapbp` -> three levels). */
export interface ProjectPickerGroupNode {
	kind: 'group';
	segment: string;
	children: ProjectPickerNode[];
}

/** A table row in the tables tab — display and selection info for a `.td` file of the workspace, whether or not it already belongs to the project. */
export interface ProjectPickerTableNode {
	kind: 'table';
	path: string;
	/** `schema.name`, or the path as a fallback when no name is set or the TOML is broken. */
	label: string;
	/** `false` if the file is not valid TOML — it then cannot be selected. */
	found: boolean;
	/** Part of the project (selected explicitly, or pulled in automatically via an FK chain). */
	checked: boolean;
	/** `true` if `checked` came about only automatically, so the table cannot be deselected. */
	locked: boolean;
	/**
	 * `true` for a referenced (secondary) table — it has a valid outgoing
	 * foreign key (`fk_table` other than itself); its `records` value then
	 * applies per record of `referencedTable` and may also be a range ("1..3").
	 * `false` for a primary table, whose `records` value is a fixed total.
	 */
	secondary: boolean;
	/** Logical identity of the table referenced via the outgoing FK (only set when `secondary`). */
	referencedTable?: string;
	/**
	 * `true` when a leading lookup list decides the record count (one record per
	 * list row): neither a fixed count nor a cardinality applies, so the webview
	 * shows the list instead of an input — an empty value is correct here and
	 * must not be reported as missing (the same rule as in buildTableRows).
	 */
	lookupDriven?: boolean;
	/** Name of the leading lookup list (only set when `lookupDriven`). */
	drivingLookup?: string;
	/** Only relevant when `checked` and not `lookupDriven` — mandatory for both kinds of table (see `secondary` for the meaning). */
	records?: string;
}

export type ProjectPickerNode = ProjectPickerGroupNode | ProjectPickerTableNode;

/**
 * Builds the complete picker tree for the tables tab: all `.td` tables of the
 * workspace, grouped by the dot-separated segments of their `schema` field
 * (e.g. `ag.cor.sapbp` -> three levels deep) rather than by folder structure,
 * including per-table selection, lock and record state. Tables without a schema
 * (or with broken TOML) end up at the root level.
 */
export function buildPickerTree(project: Project, entries: TableEntry[], generators: GeneratorBase[] = []): ProjectPickerNode[] {
	const explicit = new Set(project.tables.map((t) => t.path));
	// Derive the reference edges from the entries ONCE (resolving FK columns +
	// generator references is the expensive part) — each of the following
	// closure computations (one per selected table, see isLockedSelection) is
	// then pure graph traversal.
	const edges = buildRequiredEdges(entries, generators);
	const required = closureOf(explicit, edges);
	const existingRecords = new Map(project.tables.map((t) => [t.path, t.records] as const));

	/**
	 * A table is locked (cannot be deselected) when the *remaining* selected
	 * tables still need it via their FK chains (or generator references) — the
	 * same rule with which setTableChecked refuses deselection. The earlier test
	 * "included automatically, not explicitly" fell short: on checking,
	 * setTableChecked writes the complete closure into project.tables, which made
	 * every automatically included table count as explicit and wrongly left its
	 * checkbox enabled.
	 */
	function isLockedSelection(path: string): boolean {
		if (!explicit.has(path)) {
			return required.has(path);
		}
		const others = new Set(explicit);
		others.delete(path);
		return closureOf(others, edges).has(path);
	}

	function toTableNode(entry: TableEntry): ProjectPickerTableNode {
		if (!entry.table) {
			return {
				kind: 'table',
				path: entry.relativePath,
				label: entry.relativePath,
				found: false,
				checked: false,
				locked: false,
				secondary: false,
			};
		}

		const checked = explicit.has(entry.relativePath) || required.has(entry.relativePath);
		const label = logicalTableName(entry.table) || entry.relativePath;
		const outgoing = outgoingFkColumn(entry.table, label);
		// A leading lookup list wins over an outgoing FK: the list length is the
		// record count, so the table is neither primary nor referenced here (the
		// same rule as in buildTableRows and in the run, see project/run.ts).
		const drivingLookup = entry.table.drivingLookup.trim();

		const base = {
			kind: 'table' as const,
			path: entry.relativePath,
			label,
			found: true,
			checked,
			locked: checked && isLockedSelection(entry.relativePath),
			records: existingRecords.get(entry.relativePath),
		};

		if (drivingLookup) {
			return { ...base, secondary: false, lookupDriven: true, drivingLookup };
		}
		if (outgoing) {
			return { ...base, secondary: true, referencedTable: outgoing.fkTable.trim() };
		}
		return { ...base, secondary: false };
	}

	interface MutableGroup {
		segment: string;
		children: Map<string, MutableGroup>;
		entries: TableEntry[];
	}
	const root: MutableGroup = { segment: '', children: new Map(), entries: [] };
	for (const entry of entries) {
		const schema = entry.table?.schema.trim() ?? '';
		const segments = schema
			? schema
					.split('.')
					.map((s) => s.trim())
					.filter((s) => s.length > 0)
			: [];
		let node = root;
		for (const segment of segments) {
			let child = node.children.get(segment);
			if (!child) {
				child = { segment, children: new Map(), entries: [] };
				node.children.set(segment, child);
			}
			node = child;
		}
		node.entries.push(entry);
	}

	function toNodes(group: MutableGroup): ProjectPickerNode[] {
		const groups = [...group.children.values()]
			.sort((a, b) => a.segment.localeCompare(b.segment))
			.map((child): ProjectPickerNode => ({ kind: 'group', segment: child.segment, children: toNodes(child) }));
		const tables = [...group.entries]
			.sort((a, b) => (a.table?.name.trim() || a.relativePath).localeCompare(b.table?.name.trim() || b.relativePath))
			.map((entry) => toTableNode(entry));
		return [...groups, ...tables];
	}

	return toNodes(root);
}
