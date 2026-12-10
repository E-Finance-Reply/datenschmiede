/**
 * Where a table definition names something else: every place in a `.td` file
 * that holds the name of a table, a column, a lookup list, a column of a list,
 * a custom generator or a file generator.
 *
 * Things are referenced by name throughout the extension, never by path — so
 * renaming one means following its name into every file that uses it. This is
 * the list of where to look, and it is the only one: "show usages", "rename"
 * and the warning before a file is deleted all read it (see refs/rename.ts and
 * refs/usages.ts), so they cannot disagree about what a reference is.
 *
 * A site belongs to the table object it was found in and can rewrite its own
 * place there (see ReferenceSite.rename). Callers that only look hand in the
 * table as it is; callers that rename hand in a copy.
 *
 * Free of any vscode dependency.
 */

import { GeneratorBase } from '../generator/base';
import { CUSTOM_GENERATOR_PREFIX, ownForeignKeysOf, referenceContext } from '../generator/types';
import { customFormatName, isCustomFormat } from '../filegen/model';
import { Chain } from '../chain/model';
import { Project, chainsOf } from '../project/model';
import { StructureNode, Table, fkConditionsOf } from '../table/model';
import { outputGeneratorConfig } from '../table/references';

/** Something that has a name others refer to. */
export type RefSymbol =
	/** A table, by its logical name (`schema.name`). */
	| { kind: 'table'; label: string }
	/** A column of a table. */
	| { kind: 'column'; table: string; column: string }
	| { kind: 'lookup'; name: string }
	/** A value column of a lookup list. */
	| { kind: 'lookupColumn'; lookup: string; column: string }
	/** A custom generator (`.tdgen`), by its name without the `custom:` prefix. */
	| { kind: 'generator'; name: string }
	/** A file generator (`.filegen`), by its name without the `custom:` prefix. */
	| { kind: 'fileGenerator'; name: string }
	/** A chain of linked records (`.tdchain`), by the name projects refer to it by. */
	| { kind: 'chain'; name: string };

/** What kind of place a site is — for the text that describes it (see refs/usages.ts). */
export type SiteField =
	| 'fk_table'
	| 'fk_column'
	| 'fk_condition'
	| 'generator'
	| 'param'
	| 'placeholder'
	| 'driving_lookup'
	| 'format'
	/** A value the table sets for a parameter of its file generator. */
	| 'output_param'
	| 'file_name'
	| 'sheet_name'
	| 'sql_table_name'
	| 'structure'
	| 'fixed_field';

export interface ReferenceSite {
	/** What the place refers to. */
	symbol: RefSymbol;
	/** Position of the column the place belongs to; -1 for the table itself (its output, its driving list). */
	columnIndex: number;
	field: SiteField;
	/** What tells sites of one field apart: the parameter name, the path of a structure node. Empty where there is nothing to tell. */
	detail: string;
	/**
	 * Makes the place name `value` instead: the new logical name of a table,
	 * the new name of a column, a list, a generator. Changes the table the site
	 * was found in.
	 */
	rename(value: string): void;
}

/** Two symbols are the same thing. Names are compared exactly: the run does, too. */
export function sameSymbol(a: RefSymbol, b: RefSymbol): boolean {
	if (a.kind !== b.kind) {
		return false;
	}
	switch (a.kind) {
		case 'table':
			return a.label === (b as typeof a).label;
		case 'column':
			return a.table === (b as typeof a).table && a.column === (b as typeof a).column;
		case 'lookup':
		case 'generator':
		case 'fileGenerator':
		case 'chain':
			return a.name === (b as typeof a).name;
		case 'lookupColumn':
			return a.lookup === (b as typeof a).lookup && a.column === (b as typeof a).column;
	}
}

/** `{column:name}` in a file name, a sheet name or the table name of a script: that column's value in the first record. */
const COLUMN_VARIABLE = /\{column:([^{}]+)\}/g;

/** The sites of the `{column:name}` variables of one output text. */
function variableSites(ownLabel: string, field: SiteField, read: () => string, write: (text: string) => void): ReferenceSite[] {
	const names = new Set<string>();
	for (const match of read().matchAll(COLUMN_VARIABLE)) {
		names.add(match[1].trim());
	}
	return [...names]
		.filter((name) => name !== '')
		.map((name) => ({
			symbol: { kind: 'column', table: ownLabel, column: name },
			columnIndex: -1,
			field,
			detail: '',
			rename: (value: string) => {
				write(read().replace(COLUMN_VARIABLE, (whole, found: string) => (found.trim() === name ? `{column:${value}}` : whole)));
			},
		}));
}

/**
 * The places of a target structure that name something: the leaves that take
 * their value from a column, and the `children` nodes, which name the table
 * whose records they nest and the foreign key column that links them. Below a
 * `children` node the leaves read the columns of THAT table.
 */
function structureSites(ownLabel: string, nodes: StructureNode[], path: string[], sites: ReferenceSite[]): void {
	nodes.forEach((node, index) => {
		const here = [...path, node.name.trim() || String(index + 1)];
		if (node.kind === 'children') {
			const nested = (node.table ?? '').trim();
			if (nested !== '') {
				sites.push({
					symbol: { kind: 'table', label: nested },
					columnIndex: -1,
					field: 'structure',
					detail: here.join('.'),
					rename: (value) => {
						node.table = value;
					},
				});
				if ((node.via ?? '').trim() !== '') {
					sites.push({
						symbol: { kind: 'column', table: nested, column: (node.via ?? '').trim() },
						columnIndex: -1,
						field: 'structure',
						detail: here.join('.'),
						rename: (value) => {
							node.via = value;
						},
					});
				}
			}
			structureSites(nested, node.children, here, sites);
			return;
		}
		if ((node.kind === 'value' || node.kind === 'attribute') && node.sourceKind === 'column' && node.source.trim() !== '') {
			sites.push({
				symbol: { kind: 'column', table: ownLabel, column: node.source.trim() },
				columnIndex: -1,
				field: 'structure',
				detail: here.join('.'),
				rename: (value) => {
					node.source = value;
				},
			});
		}
		structureSites(ownLabel, node.children, here, sites);
	});
}

/**
 * Every reference of a table definition.
 *
 * @param ownLabel Logical name of the table — what its own columns belong to.
 * @param generators Every generator a column may use, by id (built-in ones and the custom ones of the workspace).
 * @param fileGenerators The file generators of the workspace, by name (see fileGeneratorsByName) — what the values a table sets for its own one refer to.
 */
export function referenceSites(
	table: Table,
	ownLabel: string,
	generators: Map<string, GeneratorBase>,
	fileGenerators: ReadonlyMap<string, GeneratorBase> = new Map(),
): ReferenceSite[] {
	const sites: ReferenceSite[] = [];
	const ownColumns = table.columns.map((column) => column.name.trim()).filter((name) => name !== '');
	const ownForeignKeys = ownForeignKeysOf(table.columns);

	table.columns.forEach((column, columnIndex) => {
		if (column.fk && column.fkTable.trim() !== '') {
			const target = column.fkTable.trim();
			sites.push({
				symbol: { kind: 'table', label: target },
				columnIndex,
				field: 'fk_table',
				detail: '',
				rename: (value) => {
					column.fkTable = value;
				},
			});
			if (column.fkColumn.trim() !== '') {
				sites.push({
					symbol: { kind: 'column', table: target, column: column.fkColumn.trim() },
					columnIndex,
					field: 'fk_column',
					detail: '',
					rename: (value) => {
						column.fkColumn = value;
					},
				});
			}
			// A condition names a column of the referenced table, too.
			for (const condition of fkConditionsOf(column)) {
				if (condition.column.trim() !== '') {
					sites.push({
						symbol: { kind: 'column', table: target, column: condition.column.trim() },
						columnIndex,
						field: 'fk_condition',
						detail: '',
						rename: (value) => {
							condition.column = value;
						},
					});
				}
			}
		}

		const config = column.generator;
		if (!config) {
			return;
		}
		if (config.id.startsWith(CUSTOM_GENERATOR_PREFIX)) {
			sites.push({
				symbol: { kind: 'generator', name: config.id.slice(CUSTOM_GENERATOR_PREFIX.length) },
				columnIndex,
				field: 'generator',
				detail: '',
				rename: (value) => {
					config.id = `${CUSTOM_GENERATOR_PREFIX}${value}`;
				},
			});
		}
		const generator = generators.get(config.id);
		if (!generator) {
			return;
		}
		for (const slot of generator.referenceSlots(config, referenceContext(column, ownColumns, ownForeignKeys))) {
			const setParam = (value: string) => {
				config.params[slot.param] = value;
			};
			switch (slot.kind) {
				case 'table':
					sites.push({ symbol: { kind: 'table', label: slot.value }, columnIndex, field: 'param', detail: slot.param, rename: setParam });
					break;
				case 'lookup':
					sites.push({ symbol: { kind: 'lookup', name: slot.value }, columnIndex, field: 'param', detail: slot.param, rename: setParam });
					break;
				case 'column':
					sites.push({ symbol: { kind: 'column', table: slot.owner, column: slot.value }, columnIndex, field: 'param', detail: slot.param, rename: setParam });
					break;
				case 'lookupColumn':
					sites.push({ symbol: { kind: 'lookupColumn', lookup: slot.owner, column: slot.value }, columnIndex, field: 'param', detail: slot.param, rename: setParam });
					break;
				case 'ownColumn':
					sites.push({ symbol: { kind: 'column', table: ownLabel, column: slot.value }, columnIndex, field: 'param', detail: slot.param, rename: setParam });
					break;
				case 'placeholder':
					sites.push({
						symbol: { kind: 'column', table: ownLabel, column: slot.value },
						columnIndex,
						field: 'placeholder',
						detail: slot.param,
						rename: (value) => {
							// Every placeholder of this name in the value, and no other one.
							config.params[slot.param] = (config.params[slot.param] ?? '').replace(/\{([^{}]+)\}/g, (whole, found: string) =>
								found.trim() === slot.value ? `{${value}}` : whole,
							);
						},
					});
					break;
			}
		}
	});

	if (table.drivingLookup.trim() !== '') {
		sites.push({
			symbol: { kind: 'lookup', name: table.drivingLookup.trim() },
			columnIndex: -1,
			field: 'driving_lookup',
			detail: '',
			rename: (value) => {
				table.drivingLookup = value;
			},
		});
	}

	const output = table.output;
	if (isCustomFormat(output.format)) {
		sites.push({
			symbol: { kind: 'fileGenerator', name: customFormatName(output.format) },
			columnIndex: -1,
			field: 'format',
			detail: '',
			rename: (value) => {
				output.format = `${CUSTOM_GENERATOR_PREFIX}${value}`;
			},
		});
	}
	// The values set for the file generator name things the way those of a
	// column generator do — without placeholders, which a file has none of.
	const fileGenerator = outputGeneratorConfig(table, fileGenerators);
	for (const slot of fileGenerator ? fileGenerator.generator.referenceSlots(fileGenerator.config, fileGenerator.ctx) : []) {
		const symbol: RefSymbol | null =
			slot.kind === 'table'
				? { kind: 'table', label: slot.value }
				: slot.kind === 'lookup'
					? { kind: 'lookup', name: slot.value }
					: slot.kind === 'column'
						? { kind: 'column', table: slot.owner, column: slot.value }
						: slot.kind === 'lookupColumn'
							? { kind: 'lookupColumn', lookup: slot.owner, column: slot.value }
							: slot.kind === 'ownColumn'
								? { kind: 'column', table: ownLabel, column: slot.value }
								: null;
		if (symbol) {
			sites.push({
				symbol,
				columnIndex: -1,
				field: 'output_param',
				detail: slot.param,
				rename: (value) => {
					output.params[slot.param] = value;
				},
			});
		}
	}
	sites.push(
		...variableSites(ownLabel, 'file_name', () => output.fileName, (text) => {
			output.fileName = text;
		}),
		...variableSites(ownLabel, 'sheet_name', () => output.xlsx.sheetName, (text) => {
			output.xlsx.sheetName = text;
		}),
		...variableSites(ownLabel, 'sql_table_name', () => output.sql.tableName, (text) => {
			output.sql.tableName = text;
		}),
	);
	structureSites(ownLabel, output.json.nodes, ['json'], sites);
	structureSites(ownLabel, output.xml.nodes, ['xml'], sites);
	output.fixed.fields.forEach((field, index) => {
		if (field.column.trim() !== '') {
			sites.push({
				symbol: { kind: 'column', table: ownLabel, column: field.column.trim() },
				columnIndex: -1,
				field: 'fixed_field',
				detail: String(index + 1),
				rename: (value) => {
					field.column = value;
				},
			});
		}
	});
	return sites;
}

/** A place in a chain (see Chain in chain/model.ts) that names a table or a column. */
export interface ChainSite {
	symbol: RefSymbol;
	/** Position of the step in the chain. */
	step: number;
	/** The table of a step, the foreign key that joins it to the step before, or a column one of its conditions looks at. */
	field: 'chain_table' | 'chain_link' | 'chain_condition';
	/** Makes the place name `value` instead; changes the chain the site was found in. */
	rename(value: string): void;
}

/**
 * Where a chain names something: the table of every step, the foreign key
 * that joins it to the step before (its table and its column), and the columns
 * its conditions look at — all by their logical names, so a rename has to
 * follow them here as well.
 */
export function chainSites(chain: Chain): ChainSite[] {
	const sites: ChainSite[] = [];
	(chain.steps ?? []).forEach((step, stepIndex) => {
		const at = { step: stepIndex };
		const label = (step.table ?? '').trim();
		if (label) {
			sites.push({ ...at, symbol: { kind: 'table', label }, field: 'chain_table', rename: (value) => { step.table = value; } });
		}
		const link = step.link;
		const linkTable = (link?.table ?? '').trim();
		if (link && linkTable) {
			sites.push({ ...at, symbol: { kind: 'table', label: linkTable }, field: 'chain_link', rename: (value) => { link.table = value; } });
			const linkColumn = (link.column ?? '').trim();
			if (linkColumn) {
				sites.push({ ...at, symbol: { kind: 'column', table: linkTable, column: linkColumn }, field: 'chain_link', rename: (value) => { link.column = value; } });
			}
		}
		for (const condition of step.conditions ?? []) {
			const column = (condition.column ?? '').trim();
			if (label && column) {
				sites.push({ ...at, symbol: { kind: 'column', table: label, column }, field: 'chain_condition', rename: (value) => { condition.column = value; } });
			}
		}
	});
	return sites;
}

/** An entry of a project that selects a chain (see ProjectChain in project/model.ts). */
export interface ProjectChainSite {
	symbol: RefSymbol;
	/** Position of the entry in the project. */
	chain: number;
	/** Makes the entry name the chain `value` instead; changes the project the site was found in. */
	rename(value: string): void;
}

/**
 * Where a project names a chain: every entry of its chains. A project names
 * its tables by PATH — its chains are the one thing it refers to by name, so
 * the rename of a chain has to follow them here.
 */
export function projectChainSites(project: Project): ProjectChainSite[] {
	const sites: ProjectChainSite[] = [];
	chainsOf(project).forEach((selected, index) => {
		const name = (selected.name ?? '').trim();
		// A chain that is still written into the project refers to no file.
		if (name && !Array.isArray(selected.steps)) {
			sites.push({ symbol: { kind: 'chain', name }, chain: index, rename: (value) => { selected.name = value; } });
		}
	});
	return sites;
}
