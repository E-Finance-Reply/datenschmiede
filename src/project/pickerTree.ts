import { Project } from './model';
import type { SetItem, TableItem } from '../workspace/items';
import { buildRequiredEdges, closureOf } from '../table/references';
import { logicalTableName, outgoingFkColumn } from '../table/model';
import { GeneratorBase } from '../generator/base';
import { addSetEdges } from '../setop/references';
import { setOperationOf } from '../setop/model';

/** A namespace node in the tables tab, formed from the dot-separated segments of the `schema` field (e.g. `ag.cor.sapbp` -> three levels). */
export interface ProjectPickerGroupNode {
	kind: 'group';
	segment: string;
	children: ProjectPickerNode[];
}

/**
 * A table row in the tables tab — display and selection info for a `.td` file
 * of the workspace, whether or not it already belongs to the project.
 *
 * The record count is deliberately not part of it: the form holds that value
 * itself (`Project.tables`) and is ahead of this tree with every keystroke. A
 * copy in here would be older than the field showing it, and a field filled
 * from it would write the older count back.
 */
export interface ProjectPickerTableNode {
	kind: 'table';
	path: string;
	/** `schema.name`, or the path as a fallback when no name is set or the TOML is broken. */
	label: string;
	/** `false` if the file is not valid TOML — it then cannot be selected. */
	found: boolean;
	/**
	 * Listed in the project file — what a run generates. Selecting a table lists
	 * everything it needs as well; a table needed but not listed (a reference
	 * added later) stays unchecked, so a click adds it.
	 */
	checked: boolean;
	/** `true` if another listed table needs this one, so it cannot be deselected. */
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
	/**
	 * `true` for a set operation (`.tdset`) rather than a table: it sits in the
	 * tree like a table and is selected like one, but has no record count —
	 * what it holds follows from the tables it combines. Selecting it selects
	 * those tables as well.
	 */
	set?: boolean;
	/** The tables a set operation combines, in order, each with how it is combined (only set when `set`). */
	operands?: { table: string; operation: string }[];
}

export type ProjectPickerNode = ProjectPickerGroupNode | ProjectPickerTableNode;

/**
 * Builds the complete picker tree for the tables tab: all `.td` tables of the
 * workspace, grouped by the dot-separated segments of their `schema` field
 * (e.g. `ag.cor.sapbp` -> three levels deep) rather than by folder structure,
 * including per-table selection and lock state. Tables without a schema (or
 * with broken TOML) end up at the root level.
 *
 * The set operations (`.tdset`) of the workspace sit in the same tree, under
 * their own schema: they are selected next to the tables they combine.
 */
export function buildPickerTree(
	project: Project,
	entries: TableItem[],
	generators: GeneratorBase[] = [],
	sets: SetItem[] = [],
): ProjectPickerNode[] {
	const selectedSets = new Set((project.sets ?? []).map((s) => s.path));
	// Tables and set operations in one selection: their paths differ by the
	// extension, and a selected set operation needs its tables like a table
	// needs the ones it references.
	const explicit = new Set([...project.tables.map((t) => t.path), ...selectedSets]);
	// Derive the reference edges from the entries ONCE (resolving FK columns +
	// generator references is the expensive part) — each of the following
	// closure computations (one per selected table, see isLockedSelection) is
	// then pure graph traversal.
	const edges = addSetEdges(buildRequiredEdges(entries, generators), sets, entries, generators);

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
		const others = new Set(explicit);
		others.delete(path);
		return closureOf(others, edges).has(path);
	}

	function toTableNode(entry: TableItem): ProjectPickerTableNode {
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

		const checked = explicit.has(entry.relativePath);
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
		};

		if (drivingLookup) {
			return { ...base, secondary: false, lookupDriven: true, drivingLookup };
		}
		if (outgoing) {
			return { ...base, secondary: true, referencedTable: outgoing.fkTable.trim() };
		}
		return { ...base, secondary: false };
	}

	/** A set operation as a row of the tree: selectable while its file parses, and never locked — nothing needs it. */
	function toSetNode(entry: SetItem): ProjectPickerTableNode {
		const base = { kind: 'table' as const, path: entry.relativePath, locked: false, secondary: false, set: true };
		if (!entry.set) {
			return { ...base, label: entry.relativePath, found: false, checked: false };
		}
		return {
			...base,
			label: entry.label,
			found: true,
			checked: selectedSets.has(entry.relativePath),
			operands: entry.set.operands
				.filter((operand) => operand.table.trim() !== '')
				.map((operand, index) => ({
					table: operand.table.trim(),
					operation: index === 0 ? '' : (setOperationOf(operand) ?? operand.operation.trim()),
				})),
		};
	}

	interface MutableGroup {
		segment: string;
		children: Map<string, MutableGroup>;
		entries: TableItem[];
		sets: SetItem[];
	}
	const root: MutableGroup = { segment: '', children: new Map(), entries: [], sets: [] };
	/** The group of a schema, created on the way (e.g. `shop.core` -> two levels). */
	function groupOf(schema: string): MutableGroup {
		let node = root;
		for (const segment of schema.split('.').map((s) => s.trim()).filter((s) => s.length > 0)) {
			let child = node.children.get(segment);
			if (!child) {
				child = { segment, children: new Map(), entries: [], sets: [] };
				node.children.set(segment, child);
			}
			node = child;
		}
		return node;
	}
	for (const entry of sets) {
		groupOf(entry.set?.schema.trim() ?? '').sets.push(entry);
	}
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
				child = { segment, children: new Map(), entries: [], sets: [] };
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
		// After the tables of the same schema: they are what it is made of.
		const setNodes = [...group.sets]
			.sort((a, b) => (a.set?.name.trim() || a.relativePath).localeCompare(b.set?.name.trim() || b.relativePath))
			.map((entry) => toSetNode(entry));
		return [...groups, ...tables, ...setNodes];
	}

	return toNodes(root);
}
