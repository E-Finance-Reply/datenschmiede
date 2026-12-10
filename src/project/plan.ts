import { ChainGroup, ChainSource, buildChainGroups, chainTitle, validateProjectChains } from './chains';
import { Project, chainsOf, parseReferenceDate, parseSeed } from './model';
import { validateProjectSettings, validateRequiredTables } from './validation';
import { formatProjectIssueMessage, formatTableIssueMessage, projectChainIssueRunMessages } from '../diagnosticMessages';
import { l10n } from '../l10n';
import { parseCardinality, parseCount } from '../table/cardinality';
import {
	StructureNode,
	Table,
	createDefaultParquetOptions,
	createDefaultSqlOptions,
	fkAdditionalRecordsOf,
	fkConditionsOf,
	fkDeferredOf,
	outgoingFkColumn,
	parseAdditionalRecords,
	parseNullPercent,
} from '../table/model';
import { GeneratorConfig, ownForeignKeysOf, referenceContext } from '../generator/types';
import { GeneratorBase, fileGeneratorsByName, generatorsById } from '../generator/base';
import { CustomGenerator } from '../generator/custom';
import { LookupList } from '../lookup/model';
import { FileGeneratorFile } from '../filegen/model';
import { outputGeneratorConfig, outputParamTableLabels } from '../table/references';
import { tableLabel } from '../workspace/items';

/**
 * The plan of a run: everything python/generate.py needs to know, as one JSON
 * document — and how it is built from a project, its tables, the lookup lists
 * and the generators. Without VS Code, so the generator run of the editor
 * (project/run.ts), the table preview (table/preview.ts) and the command line
 * (src/cli) build the very same plan.
 */

/** One column as handed to python/generate.py (snake_case: this is the wire format). */
export interface PlanColumn {
	name: string;
	type: string;
	pk: boolean;
	fk: boolean;
	fk_table: string;
	fk_column: string;
	/**
	 * Conditions the referenced record has to meet (see Column.fkConditions):
	 * the foreign key only points at records of `fk_table` that meet all of
	 * them — and, where it decides the table's rows, only those get records.
	 */
	fk_conditions: { column: string; operator: string; value: string }[];
	/**
	 * How many records that meet the conditions the foreign key adds to
	 * `fk_table` (see Column.fkAdditionalRecords), 0 for none. What a run acts
	 * on is the list the referenced table carries: PlanTable.additional_records.
	 */
	fk_additional_records: number;
	/**
	 * The foreign key is filled in only once the table it points at exists (see
	 * Column.fkDeferred) — what lets two tables reference each other. The
	 * runner generates it, and every column that reads it, after that table
	 * (see Runner.late_columns).
	 */
	fk_deferred: boolean;
	/** Column is generated but not written to the output file (see Column.hidden). */
	hidden: boolean;
	/** The values must be distinct (see Column.unique); a primary key is read from `pk`. */
	unique: boolean;
	/** Share of the values to leave empty, 0..100 (see Column.nullPercent). */
	null_percent: number;
	generator: (GeneratorConfig & { table_refs: string[]; own_column_refs: string[] }) | null;
}

/**
 * Records a table gets on top of its own count: `count` records that meet
 * `conditions`, appended to the others. Either a foreign key of another table
 * asks for them (see Column.fkAdditionalRecords), or they are one step of a
 * chain of linked records (see Chain in chain/model.ts) — then the group
 * also says which of its foreign keys point at the records of which other
 * group.
 */
export interface PlanAdditionalRecords {
	count: number;
	conditions: { column: string; operator: string; value: string }[];
	/** The foreign key that asks for them — its table and column, for the messages of a run. Empty for a step of a chain. */
	table: string;
	column: string;
	/** A step of a chain only (see ChainGroup): what identifies the group in the plan, and what the messages of a run call it. */
	id?: string;
	chain?: string;
	step?: number;
	/** Foreign key columns of this table that point at the records of another group — of the same chain, record by record. */
	links?: { column: string; table: string; group: string }[];
	/** Columns of this table that the links of other groups read: never left empty. */
	keep?: string[];
	/**
	 * Name of the table's deciding foreign key when a link runs over it: the
	 * records are then taken from the ones the linked parent gets anyway instead
	 * of being added (see ChainGroup.claim).
	 */
	claim?: string | null;
}

/** One table of the plan, including its record count and output settings. */
export interface PlanTable {
	path: string;
	schema: string;
	name: string;
	label: string;
	records: number | { min: number; max: number };
	driving_fk: { table: string; column: string } | null;
	driving_fk_column: string | null;
	/**
	 * Name of the lookup list leading this table: it then gets exactly one
	 * record per list row (each row used once, in list order) and `records` is
	 * ignored — see Table.drivingLookup and run_table in python/generate.py.
	 */
	driving_lookup: string | null;
	/** What foreign keys of other tables add to this one (see attachAdditionalRecords); empty for most. */
	additional_records: PlanAdditionalRecords[];
	columns: PlanColumn[];
	output: PlanOutput;
}

/** One node of the JSON/XML target structure in plan format (see StructureNode). */
export interface PlanStructureNode {
	name: string;
	kind: string;
	value_type: string;
	source_kind: string;
	source: string;
	/** `children` nodes only: the table whose records are nested, and its foreign key column that links them. */
	table?: string;
	via?: string;
	children: PlanStructureNode[];
}

/** A table's output configuration in plan format (snake_case: this is the wire format). */
export interface PlanOutput {
	file_name: string;
	format: string;
	/** The values set for the parameters of the table's file generator (see OutputConfig.params), by name; only the ones that hold a value. */
	params: Record<string, string>;
	/**
	 * Labels of the tables the file generator reads through those values: they
	 * have to exist when the file is written (see Runner.file_tables in
	 * python/generate.py), not when the table is generated.
	 */
	table_refs: string[];
	csv: {
		delimiter: string;
		quote_all: boolean;
		decimal: string;
		date_format: string;
		datetime_format: string;
		include_header: boolean;
		encoding: string;
		line_ending: string;
		null_token: string;
		bool_true: string;
		bool_false: string;
	};
	xlsx: {
		sheet_name: string;
		start_cell: string;
		include_header: boolean;
		freeze_header: boolean;
		auto_filter: boolean;
		auto_fit_columns: boolean;
		date_format: string;
		datetime_format: string;
	};
	json: {
		root_name: string;
		indent: number;
		json_lines: boolean;
		ascii_only: boolean;
		date_format: string;
		datetime_format: string;
		encoding: string;
		omit_nulls: boolean;
		nodes: PlanStructureNode[];
	};
	xml: {
		root_element: string;
		record_element: string;
		indent: number;
		declaration: boolean;
		date_format: string;
		datetime_format: string;
		encoding: string;
		null_handling: string;
		nodes: PlanStructureNode[];
	};
	fixed: {
		include_header: boolean;
		truncate: boolean;
		line_ending: string;
		date_format: string;
		datetime_format: string;
		decimal: string;
		encoding: string;
		fields: { column: string; width: number; align: string; pad: string }[];
	};
	sql: {
		dialect: string;
		table_name: string;
		create_table: string;
		constraints: boolean;
		batch_size: number;
		transaction: boolean;
		line_ending: string;
		encoding: string;
	};
	parquet: {
		compression: string;
		timestamp_unit: string;
		/** Scale of exact decimals, or `null` to write `decimal` columns as floating point numbers. */
		decimal_scale: number | null;
	};
}

/** The complete job handed to the Python runner on stdin. */
export interface Plan {
	/** Folder of the project (or table) file — the anchor for the (relative) output folder. */
	project_dir: string;
	/** Output folder template with `{…}` variables (empty -> `output`), resolved in python/generate.py. */
	output_path: string;
	/** Project name for the `{project}` variable. */
	project_name: string;
	tables: PlanTable[];
	lookups: { name: string; columns: string[]; rows: { values: string[]; weight: string }[] }[];
	custom_generators: {
		name: string;
		parameters: { name: string; type: string }[];
		generate: string;
		parse_params: string;
		display_value: string;
		validate: string;
	}[];
	/** Custom file generators (.filegen) used by the plan's tables. */
	file_generators: { name: string; extension: string; structure: string; parameters: { name: string; type: string }[]; write: string }[];
	/** Preview mode (see table/preview.ts): write nothing, report this table's rows back instead. */
	preview?: { table: string; limit: number };
	/**
	 * Seed all random values derive from (see Project.seed). Left out, the
	 * runner draws one per run and reports it with its `start` event.
	 */
	seed?: number;
	/** "Today" for generated values, as `2026-01-31T14:30:00` (see Project.referenceDate); left out, the moment of the run. */
	reference_date?: string;
}

/** A table file as the plan building needs it (see TableItem in workspace/items.ts). */
export interface PlanTableSource {
	relativePath: string;
	table: Table | null;
}

/** A lookup list as the plan building needs it (see LookupItem). */
export interface PlanLookupSource {
	name: string;
	lookup: LookupList | null;
}

/** A file generator as the plan building needs it (see FileGeneratorItem). */
export interface PlanFileGeneratorSource {
	file: FileGeneratorFile | null;
}

/** The files of the workspace a plan is built from, each list in path order. */
export interface PlanSources {
	tables: PlanTableSource[];
	/** Built-in and custom generators (see toGeneratorList). */
	generators: GeneratorBase[];
	lookups: PlanLookupSource[];
	fileGenerators: PlanFileGeneratorSource[];
	/** The chain files (see ChainItem) — what the chains a project selects are read from. */
	chains: ChainSource[];
}

/**
 * Builds a table's output configuration in plan format (counterpart to Table.output).
 *
 * @param ownLabel The table's label in the plan (see tableLabel).
 * @param generators The generators of the workspace (see toGeneratorList): the
 * file generator among them says which of the values it is handed name tables.
 */
export function toPlanOutput(table: Table, ownLabel = '', generators: readonly GeneratorBase[] = []): PlanOutput {
	const fileGenerators = fileGeneratorsByName(generators);
	const fileGenerator = outputGeneratorConfig(table, fileGenerators);
	const { csv, xlsx, json, xml, fixed } = table.output;
	// A table handed over by a form that predates these two blocks has none.
	const sql = { ...createDefaultSqlOptions(), ...(table.output.sql ?? {}) };
	const parquet = { ...createDefaultParquetOptions(), ...(table.output.parquet ?? {}) };
	const decimalScale = (parquet.decimalScale ?? '').trim();
	return {
		file_name: table.output.fileName,
		format: table.output.format || 'csv',
		params: fileGenerator ? fileGenerator.generator.encodeParams(fileGenerator.config.params) : {},
		table_refs: outputParamTableLabels(table, ownLabel, fileGenerators),
		csv: {
			delimiter: csv.delimiter,
			quote_all: csv.quoteAll,
			decimal: csv.decimal,
			date_format: csv.dateFormat,
			datetime_format: csv.datetimeFormat,
			include_header: csv.includeHeader,
			encoding: csv.encoding,
			line_ending: csv.lineEnding || '',
			null_token: csv.nullToken ?? '',
			bool_true: csv.boolTrue || 'True',
			bool_false: csv.boolFalse || 'False',
		},
		xlsx: {
			sheet_name: xlsx.sheetName,
			start_cell: xlsx.startCell,
			include_header: xlsx.includeHeader,
			freeze_header: xlsx.freezeHeader,
			auto_filter: xlsx.autoFilter,
			auto_fit_columns: xlsx.autoFitColumns,
			date_format: xlsx.dateFormat,
			datetime_format: xlsx.datetimeFormat,
		},
		json: {
			root_name: json.rootName,
			indent: json.indent,
			json_lines: json.jsonLines,
			ascii_only: json.asciiOnly,
			date_format: json.dateFormat,
			datetime_format: json.datetimeFormat,
			encoding: json.encoding,
			omit_nulls: !!json.omitNulls,
			nodes: toPlanStructureNodes(json.nodes),
		},
		xml: {
			root_element: xml.rootElement,
			record_element: xml.recordElement,
			indent: xml.indent,
			declaration: xml.declaration,
			date_format: xml.dateFormat,
			datetime_format: xml.datetimeFormat,
			encoding: xml.encoding,
			null_handling: xml.nullHandling || 'empty',
			nodes: toPlanStructureNodes(xml.nodes),
		},
		fixed: {
			include_header: fixed.includeHeader,
			truncate: fixed.truncate,
			line_ending: fixed.lineEnding,
			date_format: fixed.dateFormat,
			datetime_format: fixed.datetimeFormat,
			decimal: fixed.decimal,
			encoding: fixed.encoding,
			fields: fixed.fields.map((field) => ({
				column: field.column.trim(),
				width: Math.max(0, Math.trunc(field.width)),
				align: field.align || 'left',
				pad: field.pad || ' ',
			})),
		},
		sql: {
			dialect: sql.dialect || 'ansi',
			table_name: sql.tableName,
			create_table: sql.createTable || 'none',
			constraints: sql.constraints,
			batch_size: Math.max(0, Math.trunc(sql.batchSize) || 0),
			transaction: sql.transaction,
			line_ending: sql.lineEnding || 'lf',
			encoding: sql.encoding || 'utf-8',
		},
		parquet: {
			compression: parquet.compression || 'snappy',
			timestamp_unit: parquet.timestampUnit || 'us',
			decimal_scale: /^\d+$/.test(decimalScale) ? Number(decimalScale) : null,
		},
	};
}

/** The JSON/XML target structure in plan format — nested, unlike the flat list on disk. */
function toPlanStructureNodes(nodes: StructureNode[]): PlanStructureNode[] {
	return nodes.map((node) => ({
		name: node.name.trim(),
		kind: node.kind,
		value_type: node.valueType || 'auto',
		source_kind: node.sourceKind || 'column',
		source: node.source,
		...(node.kind === 'children' ? { table: (node.table ?? '').trim(), via: (node.via ?? '').trim() } : {}),
		children: toPlanStructureNodes(node.children),
	}));
}

/**
 * Builds a table's plan columns including the resolved generator references
 * (table_refs/own_column_refs, which drive the generation order in
 * python/generate.py). Unresolvable generators are appended to `errors` as a
 * message; custom generators actually used are collected in
 * `usedCustomGenerators`. Shared basis for the full run (buildPlan) and the
 * table preview (table/preview.ts).
 */
export function buildPlanColumns(
	table: Table,
	label: string,
	generators: GeneratorBase[],
	errors: string[],
	usedCustomGenerators: Map<string, CustomGenerator>,
): PlanColumn[] {
	const ownColumns = table.columns.map((c) => c.name.trim()).filter((c) => c.length > 0);
	const ownForeignKeys = ownForeignKeysOf(table.columns);
	const byId = generatorsById(generators);
	return table.columns.map((column, columnIndex): PlanColumn => {
		let generator: PlanColumn['generator'] = null;
		const config = column.generator;
		if (config?.id.trim()) {
			const resolved = byId.get(config.id);
			if (!resolved) {
				errors.push(l10n.t('Column "{0}.{1}": generator "{2}" was not found.', label, column.name, config.id));
			} else {
				if (resolved instanceof CustomGenerator) {
					usedCustomGenerators.set(resolved.name, resolved);
				}
				const refs = resolved.requiredRefs(config, referenceContext(column, ownColumns, ownForeignKeys));
				generator = { ...config, table_refs: refs.tables, own_column_refs: refs.ownColumns };
			}
		}
		// A share that is no number stops the run with the message the Problems
		// view shows for it — generating without gaps would hide the mistake.
		const rawNullPercent = (column.nullPercent ?? '').trim();
		const nullPercent = rawNullPercent === '' ? 0 : parseNullPercent(rawNullPercent);
		if (nullPercent === null) {
			errors.push(
				formatTableIssueMessage({ columnIndex, columnName: column.name, kind: 'null-invalid', detail: rawNullPercent }),
			);
		}
		// The same goes for a number of additional records that is none, and for
		// a hierarchy that asks for some: its records are the ones that point.
		const rawAdditional = fkAdditionalRecordsOf(column);
		let additionalRecords = 0;
		if (rawAdditional !== '') {
			const parsed = parseAdditionalRecords(rawAdditional);
			if (parsed === null) {
				errors.push(formatTableIssueMessage({ columnIndex, columnName: column.name, kind: 'fk-additional-invalid', detail: rawAdditional }));
			} else if (column.fkTable.trim() === label) {
				errors.push(formatTableIssueMessage({ columnIndex, columnName: column.name, kind: 'fk-additional-self' }));
			} else {
				additionalRecords = parsed;
			}
		}
		return {
			name: column.name,
			type: column.type,
			pk: column.pk,
			fk: column.fk,
			fk_table: column.fkTable.trim(),
			fk_column: column.fkColumn.trim(),
			fk_conditions: fkConditionsOf(column).map((condition) => ({
				column: condition.column.trim(),
				operator: condition.operator.trim() || '=',
				value: condition.value.trim(),
			})),
			fk_additional_records: additionalRecords,
			fk_deferred: fkDeferredOf(column),
			hidden: column.hidden,
			unique: !!column.unique,
			null_percent: nullPercent ?? 0,
			generator,
		};
	});
}

/** Condenses the custom generators actually used into the plan format. */
export function toPlanCustomGenerators(usedCustomGenerators: Map<string, CustomGenerator>): Plan['custom_generators'] {
	return [...usedCustomGenerators.values()].map((generator) => ({
		name: generator.name,
		parameters: generator.file.parameters.map((p) => ({ name: p.name, type: p.type })),
		generate: generator.file.code.generate,
		parse_params: generator.file.code.parseParams,
		display_value: generator.file.code.displayValue,
		validate: generator.file.code.validate,
	}));
}

/** All readable lookup lists in plan format — custom code can address any list via ctx.lookup(...). */
export function toPlanLookups(lookupEntries: PlanLookupSource[]): Plan['lookups'] {
	// Of two lists with the same name the first one counts, as in the editors
	// and in validation (see toLookupRefs) — the runner would take the last.
	const seen = new Set<string>();
	return lookupEntries
		.filter((entry) => {
			if (!entry.lookup || seen.has(entry.name)) {
				return false;
			}
			seen.add(entry.name);
			return true;
		})
		.map((entry) => ({
			name: entry.name,
			columns: entry.lookup?.columns ?? [],
			rows: (entry.lookup?.rows ?? []).map((row) => ({ values: row.values, weight: row.weight })),
		}));
}

/**
 * The readable file generators in plan format — the runner compiles the `write`
 * body and calls it once per table that points at the generator.
 */
export function toPlanFileGenerators(entries: PlanFileGeneratorSource[]): Plan['file_generators'] {
	const result: Plan['file_generators'] = [];
	const seen = new Set<string>();
	for (const entry of entries) {
		const file = entry.file;
		const name = file?.name.trim();
		if (!file || !name || seen.has(name)) {
			continue;
		}
		seen.add(name);
		result.push({
			name,
			extension: (file.extension || 'txt').trim().replace(/^\./, '') || 'txt',
			structure: file.structure || 'none',
			parameters: (file.parameters ?? []).map((p) => ({ name: p.name, type: p.type })),
			write: file.code.write,
		});
	}
	return result;
}

/**
 * Hands every table the records that foreign keys of the others add to it (see
 * Column.fkAdditionalRecords): the table a foreign key points at is generated
 * first, so it has to know what will be asked of it. A foreign key whose table
 * is not among `tables` adds nothing — it is not generated.
 *
 * @param limit An upper bound for each number (the preview's handful of records).
 */
export function attachAdditionalRecords(tables: PlanTable[], errors: string[], limit?: number): void {
	const byLabel = new Map(tables.map((table) => [table.label, table] as const));
	for (const table of tables) {
		for (const column of table.columns) {
			const target = column.fk_additional_records > 0 && column.fk_table !== table.label ? byLabel.get(column.fk_table) : undefined;
			if (!target) {
				continue;
			}
			if (target.driving_lookup) {
				// One record per list row, each row once: there is no row left for another record.
				errors.push(
					l10n.t(
						'Column "{0}.{1}": table "{2}" gets exactly one record per row of lookup list "{3}", so no additional records can be created in it.',
						table.label,
						column.name,
						target.label,
						target.driving_lookup,
					),
				);
				continue;
			}
			target.additional_records.push({
				count: limit === undefined ? column.fk_additional_records : Math.min(column.fk_additional_records, limit),
				conditions: column.fk_conditions,
				table: table.label,
				column: column.name,
			});
		}
	}
}

/**
 * Hands every table the records the chains of the project ask of it (see
 * buildChainGroups): one group per step, in the list the records asked for by
 * foreign keys are in — the runner creates both the same way.
 */
export function attachChainGroups(tables: PlanTable[], groups: ChainGroup[]): void {
	const byLabel = new Map(tables.map((table) => [table.label, table] as const));
	for (const group of groups) {
		byLabel.get(group.table)?.additional_records.push({
			count: group.count,
			conditions: group.conditions,
			table: '',
			column: '',
			id: group.id,
			chain: group.chain,
			step: group.step,
			links: group.links,
			keep: group.keep,
			claim: group.claim,
		});
	}
}

/**
 * Builds the plan for python/generate.py — or a list of errors if the project
 * is not runnable yet (missing files, missing or invalid record counts,
 * unresolvable generators). The errors mirror the editors' diagnostics; here
 * they are merely summarized briefly for the run notification.
 *
 * @param projectDir Folder of the project file — the anchor of a relative output folder.
 */
export function buildPlan(projectDir: string, project: Project, sources: PlanSources): { plan: Plan } | { errors: string[] } {
	const { tables: entries, generators, lookups: lookupEntries, fileGenerators: fileGeneratorEntries, chains: chainEntries } = sources;
	// A seed or reference date that cannot be used stops the run with the
	// message the Problems view shows for it — silently generating with another
	// one would defeat what they are for.
	const errors: string[] = validateProjectSettings(project).map(formatProjectIssueMessage);
	// A table that a selected one needs but the project does not list would
	// not be generated, and the run would fail on the reference — said here
	// in the words of the Problems view instead.
	const labelled = entries.map((entry) => ({ ...entry, label: entry.table ? tableLabel(entry.table, entry.relativePath) : entry.relativePath }));
	errors.push(...validateRequiredTables(project, labelled, generators).map(formatProjectIssueMessage));
	const seed = parseSeed(project.seed);
	const referenceDate = parseReferenceDate(project.referenceDate);
	const byPath = new Map(entries.map((entry) => [entry.relativePath, entry] as const));

	const usedCustomGenerators = new Map<string, CustomGenerator>();
	const tables: PlanTable[] = [];

	for (const projectTable of project.tables) {
		const entry = byPath.get(projectTable.path);
		if (!entry?.table) {
			errors.push(l10n.t('"{0}" was not found.', projectTable.path));
			continue;
		}
		const table = entry.table;
		const label = tableLabel(table, entry.relativePath);

		// Driving FK column: the first FK column pointing at another table —
		// together with the cardinality it determines the row count (see
		// python/generate.py#run_table). The same rule as in the project editor
		// and the Problems view (outgoingFkColumn); that its table is part of
		// the project is checked above.
		const driving = outgoingFkColumn(table, label);

		// A leading lookup list determines the record count entirely (one per
		// list row), so neither a fixed count nor a cardinality is read.
		const drivingLookup = table.drivingLookup.trim();
		if (drivingLookup && !lookupEntries.some((entry) => entry.name === drivingLookup)) {
			errors.push(
				l10n.t('Table "{0}": leading lookup list "{1}" was not found.', label, drivingLookup),
			);
			continue;
		}

		const rawRecords = (projectTable.records ?? '').trim();
		let records: number | { min: number; max: number };
		if (drivingLookup) {
			// Ignored by the runner; kept as a number so the plan type stays simple.
			records = 0;
		} else if (driving) {
			const cardinality = parseCardinality(rawRecords);
			if (!cardinality) {
				errors.push(l10n.t('Table "{0}": invalid number of related records (use e.g. "5" or "1..3").', label));
				continue;
			}
			records = cardinality;
		} else {
			const count = parseCount(rawRecords);
			if (count === null) {
				errors.push(l10n.t('Table "{0}": invalid number of records (use e.g. "100").', label));
				continue;
			}
			records = count;
		}

		const columns = buildPlanColumns(table, label, generators, errors, usedCustomGenerators);

		tables.push({
			path: entry.relativePath,
			schema: table.schema.trim(),
			name: table.name.trim() || entry.relativePath,
			label,
			records,
			driving_fk: driving && !drivingLookup ? { table: driving.fkTable.trim(), column: driving.fkColumn.trim() } : null,
			driving_fk_column: driving && !drivingLookup ? driving.name : null,
			driving_lookup: drivingLookup || null,
			additional_records: [],
			columns,
			output: toPlanOutput(table, label, generators),
		});
	}
	attachAdditionalRecords(tables, errors);
	// A chain that cannot be created stops the run with the message the
	// Problems view shows for it — leaving it out would look like success.
	const chains = chainsOf(project);
	for (const issue of validateProjectChains(project, chainEntries, labelled)) {
		errors.push(...projectChainIssueRunMessages(issue, chainTitle(chains[issue.chain], issue.chain)));
	}
	attachChainGroups(tables, buildChainGroups(project, chainEntries, labelled));

	if (errors.length > 0) {
		return { errors };
	}

	return {
		plan: {
			project_dir: projectDir,
			output_path: project.outputPath,
			project_name: project.name.trim(),
			tables,
			lookups: toPlanLookups(lookupEntries),
			custom_generators: toPlanCustomGenerators(usedCustomGenerators),
			file_generators: toPlanFileGenerators(fileGeneratorEntries),
			...(seed !== null ? { seed } : {}),
			...(referenceDate !== null ? { reference_date: referenceDate } : {}),
		},
	};
}

/** A number of records per referenced record as written in a project: `1..3`, or `1` where both ends agree. */
export function recordRangeText(records: { min: number; max: number }): string {
	return records.min === records.max ? String(records.min) : `${records.min}..${records.max}`;
}

/**
 * What a plan table will generate, as one line for the run log:
 * `shop.core.kunden: 2000 records`.
 */
export function planTableSummary(table: PlanTable): string {
	// A leading lookup list carries `records: 0` in the plan (the runner
	// ignores it, the list length decides) — printing that zero would claim
	// the table generates nothing.
	const records = table.driving_lookup
		? `one record per row of lookup list "${table.driving_lookup}"`
		: typeof table.records === 'number'
			? `${table.records} records`
			: `${recordRangeText(table.records)} per ${table.driving_fk?.table ?? '?'}`;
	// What foreign keys of other tables add on top, each named with who asks for it.
	// A step of a chain that takes its records from the ones a parent gets anyway adds none.
	const additional = table.additional_records
		.filter((group) => !group.claim)
		.map((group) => `, plus ${group.count} for ${group.chain !== undefined ? `chain "${group.chain}"` : `${group.table}.${group.column}`}`)
		.join('');
	return `${table.label}: ${records}${additional}`;
}

/**
 * Multiplies the fixed record counts of a plan — a tenth of the data for a
 * quick check, ten times as much for a load test. Counts per referenced record
 * ("1..3 per customer") stay as they are: they scale with the tables they hang
 * on. A table that had records keeps at least one. The records a foreign key
 * adds to the table it points at are a fixed number, too, and scale with it.
 */
export function scalePlan(plan: Plan, factor: number): Plan {
	const scaled = (count: number) => Math.max(1, Math.round(count * factor));
	return {
		...plan,
		tables: plan.tables.map((table) => ({
			...table,
			...(typeof table.records === 'number' && !table.driving_lookup && table.records > 0 ? { records: scaled(table.records) } : {}),
			additional_records: table.additional_records.map((group) => ({ ...group, count: scaled(group.count) })),
			columns: table.columns.map((column) =>
				column.fk_additional_records > 0 ? { ...column, fk_additional_records: scaled(column.fk_additional_records) } : column,
			),
		})),
	};
}
