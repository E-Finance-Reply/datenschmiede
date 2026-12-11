import {
	Column,
	FK_CONDITION_CONNECTORS,
	FK_CONDITION_OPERATORS,
	FkCondition,
	OUTPUT_FORMATS,
	RelationKey,
	StructureNode,
	Table,
	fkConditionNeedsValue,
	logicalTableName,
	fkDeferredOf,
	outgoingFkColumn,
	parseNullPercent,
	parseRelationShare,
	relationCreatesMissing,
	relationLabel,
	relationsOf,
	writtenColumnNames,
} from './model';
import { customFormatName, isCustomFormat } from '../filegen/model';
import { GeneratorBase, fileGeneratorsByName, generatorsById } from '../generator/base';
import {
	GeneratorContext,
	GeneratorIssueKind,
	KnownLookupRef,
	KnownTableRef,
	ownForeignKeysOf,
	referenceContext,
	splitList,
} from '../generator/types';

/**
 * Semantic checks for a table definition, independent of whether the TOML is
 * syntactically valid (table/toml.ts/parseTableText already covers that).
 *
 * Deliberately free of any vscode dependency (easy to test); the caller
 * (src/diagnostics.ts) translates the messages for the Problems view via
 * vscode.l10n, while the webview surfaces the same rules inline on the field
 * (see media/table.js).
 *
 * Besides the FK checks (errors), the generator checks (warnings) run here:
 * every generator validates its own configuration (GeneratorBase.validate) —
 * including references to tables, columns, lookup lists and generators that
 * were renamed or deleted after being configured.
 */
export type IssueKind =
	| 'fk-missing-table'
	| 'fk-table-not-found'
	/** A foreign key to the table itself that names its own column as the key. */
	| 'fk-self-column'
	/** The maximum depth of a hierarchy is no whole number from 1. */
	| 'fk-max-depth-invalid'
	| 'fk-missing-column'
	| 'fk-column-not-found'
	| RelationIssueKind
	/** A reference to the table itself that is marked as filled in afterwards: there is nothing to wait for (a warning). */
	| 'fk-deferred-self'
	| 'gen-missing'
	| 'gen-not-found'
	| 'gen-fk-only'
	| 'gen-fk-mismatch'
	| 'null-invalid'
	| 'null-on-pk'
	| 'null-on-driving-fk'
	| OutputIssueKind
	| GeneratorIssueKind;

/**
 * Problems of the relationships of a table (see Relation in table/model.ts) —
 * they belong to a `[[relations]]` block rather than to a single column, and
 * are marked with `columnIndex === RELATION_ISSUE_INDEX`. `columnName` then
 * holds the foreign key column the relationship's entry is about.
 */
export type RelationIssueKind =
	/** The share of the table's records a relationship gets is no number from 0 on. */
	| 'relation-share-invalid'
	/** …or it is left out although other relationships of the table have one. */
	| 'relation-share-missing'
	/** …or the shares of all relationships add up to nothing. */
	| 'relation-share-zero'
	/** …or a foreign key decides the records of this table, so nothing reads the shares (a warning). */
	| 'relation-share-unused'
	/** An entry of a relationship without a foreign key column, or with one this table does not have. */
	| 'relation-key-column-missing'
	| 'relation-key-column-not-found'
	/** A second entry of a relationship for the same foreign key column: only the first counts. */
	| 'relation-key-duplicate'
	/** A condition of a foreign key without a column, or with one the referenced table does not have. */
	| 'fk-condition-column-missing'
	| 'fk-condition-column-not-found'
	/** A condition of a foreign key to the table itself that looks at the foreign key column. */
	| 'fk-condition-self-column'
	/** A condition with a comparison no run knows (only possible in a hand-edited file). */
	| 'fk-condition-operator-invalid'
	/** A condition joined with the one before it by something other than `and` or `or` (a hand-edited file as well). */
	| 'fk-condition-connector-invalid'
	/** An ordering or a list without anything to compare with. */
	| 'fk-condition-value-missing'
	/** Missing records are to be created for a reference to the table itself, whose records are the very ones that point. */
	| 'fk-create-missing-self'
	/** …or in a table led by a lookup list, which gets exactly one record per list row. */
	| 'fk-create-missing-lookup-led';

/** `Issue.columnIndex` of a problem that concerns a relationship of the table, not a column. */
export const RELATION_ISSUE_INDEX = -2;

/**
 * Problems of the JSON/XML target structure — they belong to the `[output]`
 * block rather than to a single column, and are marked with
 * `columnIndex === OUTPUT_ISSUE_INDEX`.
 */
export type OutputIssueKind =
	| 'output-node-unnamed'
	| 'output-mapping-missing'
	| 'output-mapping-column-not-found'
	/** A `children` node without a table, with a table that is not there, or with a link that is no foreign key to the enclosing table. */
	| 'output-children-table-missing'
	| 'output-children-table-not-found'
	| 'output-children-via-invalid'
	| 'output-field-width'
	| 'output-field-column-missing'
	| 'output-field-column-not-found'
	| 'output-filegen-not-found'
	| 'output-format-unknown'
	| 'output-parquet-scale'
	| 'driving-lookup-not-found';

/** `Issue.columnIndex` of a problem that concerns the output configuration, not a column. */
export const OUTPUT_ISSUE_INDEX = -1;

/** A single problem found on one column of a table definition (or on its output configuration). */
export interface Issue {
	/** Index of the affected column, {@link OUTPUT_ISSUE_INDEX} for output problems or {@link RELATION_ISSUE_INDEX} for those of a relationship. */
	columnIndex: number;
	columnName: string;
	/** Position of the affected relationship among `Table.relations` (relation checks only). */
	relationIndex?: number;
	/** How a message names that relationship: its name, or its position from 1 (see relationLabel). */
	relationName?: string;
	/** Position of the affected entry among the relationship's `keys`; absent for a problem of the relationship itself. */
	keyIndex?: number;
	kind: IssueKind;
	/** Extra detail for the message, e.g. the (unresolved) `fk_table`/`fk_column` value. */
	detail?: string;
	/** Name of the affected generator parameter (generator checks only). */
	paramName?: string;
	/** Dotted path of the affected structure node (output checks only). */
	nodePath?: string;
	/** `true` for generator checks — they appear as a warning rather than an error in the Problems view. */
	warning?: boolean;
}

/**
 * The maximum depth set for a foreign key to the table itself, as typed —
 * empty for none. It is kept with the foreign key generator (as
 * `max_depth`), where the run reads it (see Runner.self_reference in
 * python/generate.py); it is not one of that generator's declared parameters,
 * because it means something for a hierarchy only.
 */
export function selfReferenceDepth(column: Column): string {
	const generator = column.generator;
	return generator && (generator.id === 'foreign-key' || generator.id.trim() === '') ? (generator.params.max_depth ?? '').trim() : '';
}

/**
 * Searches for a cycle that starts at `start` and leads back to `start` along
 * the directed edges. Returns the path including start and end node
 * (`[start, …, start]`), or `null`. Nodes already searched without success are
 * remembered so the search stays linear.
 */
function findCycleFrom(start: string, edges: Map<string, string[]>): string[] | null {
	const dead = new Set<string>();

	function dfs(node: string, path: string[]): string[] | null {
		for (const target of edges.get(node) ?? []) {
			if (target === start) {
				return [...path, node, start];
			}
			if (dead.has(target) || path.includes(target) || target === node) {
				continue;
			}
			const found = dfs(target, [...path, node]);
			if (found) {
				return found;
			}
		}
		dead.add(node);
		return null;
	}

	return dfs(start, []);
}

/**
 * Cycle between tables via their FK/generator references (for the edges see
 * buildTableRefEdges in table/repository.ts): if the own table is part of a
 * cycle (A → B → A), no generation order can be resolved — the caller reports
 * this as a warning in the Problems view.
 */
export function findTableCycle(ownLabel: string, edges: Map<string, string[]>): string[] | null {
	if (!ownLabel) {
		return null;
	}
	return findCycleFrom(ownLabel, edges);
}

/**
 * Cycle between the columns of *one* table via their generator dependencies
 * (e.g. two combine templates referencing each other) — here, too, no
 * generation order can be resolved.
 */
export function findColumnCycle(table: Table, generators: GeneratorBase[]): string[] | null {
	const ownColumns = table.columns.map((c) => c.name.trim()).filter((c) => c.length > 0);
	const byId = generatorsById(generators);
	const edges = new Map<string, string[]>();
	for (const column of table.columns) {
		const name = column.name.trim();
		if (!name || !column.generator?.id.trim()) {
			continue;
		}
		const generator = byId.get(column.generator.id);
		if (!generator) {
			continue;
		}
		const refs = generator.requiredRefs(column.generator, referenceContext(column, ownColumns, ownForeignKeysOf(table.columns)));
		if (refs.ownColumns.length > 0) {
			edges.set(name, refs.ownColumns);
		}
	}
	for (const name of edges.keys()) {
		const cycle = findCycleFrom(name, edges);
		if (cycle) {
			return cycle;
		}
	}
	return null;
}

/**
 * Runs all content checks for one table definition.
 *
 * @param knownTables All `.td` tables currently found in the workspace. Used to detect
 * stale FK references, e.g. when the referenced file has since been deleted or the
 * column there was renamed or removed.
 * @param generators All available generators (built-in plus custom ones from `.tdgen`
 * files), used to cross-check generator configurations.
 * @param lookups All `.lkp` lookup lists of the workspace (for the lookup generator).
 */
export function validateTable(
	table: Table,
	knownTables: KnownTableRef[] = [],
	generators: GeneratorBase[] = [],
	lookups: KnownLookupRef[] = [],
	knownFileGenerators: string[] = [],
): Issue[] {
	const issues: Issue[] = [];
	// This table's own logical identity, used to detect a self-reference (empty
	// while the table has no name yet -> fk_table cannot equal it either, so the
	// comparison below only kicks in once a name exists).
	const ownLabel = logicalTableName(table);
	const ownColumns = table.columns.map((c) => c.name.trim()).filter((c) => c.length > 0);
	const ownForeignKeys = ownForeignKeysOf(table.columns);
	const byId = generatorsById(generators);
	// The foreign key whose parent decides this table's rows (none while a
	// lookup list leads the table) — every record exists because of it.
	const drivingFk = table.drivingLookup.trim() ? undefined : outgoingFkColumn(table, ownLabel);

	table.columns.forEach((column, columnIndex) => {
		issues.push(...validateNullShare(column, columnIndex, column === drivingFk));

		if (column.fk) {
			const fkTable = column.fkTable.trim();
			// A reference to the table itself (a hierarchy) is checked against
			// the columns as they are here, not as some list of the workspace
			// last saw them.
			const toItself = ownLabel !== '' && fkTable === ownLabel;
			const referencedTable = toItself ? { label: ownLabel, columns: ownColumns } : fkTable ? knownTables.find((t) => t.label === fkTable) : undefined;
			if (!fkTable) {
				issues.push({ columnIndex, columnName: column.name, kind: 'fk-missing-table' });
			} else if (!referencedTable) {
				issues.push({ columnIndex, columnName: column.name, kind: 'fk-table-not-found', detail: fkTable });
			}

			const fkColumn = column.fkColumn.trim();
			if (!fkColumn) {
				issues.push({ columnIndex, columnName: column.name, kind: 'fk-missing-column' });
			} else if (toItself && fkColumn === column.name.trim()) {
				// A record cannot be found by the very value that is to say where to look.
				issues.push({ columnIndex, columnName: column.name, kind: 'fk-self-column' });
			} else if (referencedTable && !referencedTable.columns.includes(fkColumn)) {
				// Only checked when the referenced table itself was found — otherwise this
				// would merely follow from fk-table-not-found and duplicate the message.
				issues.push({ columnIndex, columnName: column.name, kind: 'fk-column-not-found', detail: fkColumn });
			}

			if (toItself && fkDeferredOf(column)) {
				// A hierarchy reads the keys of its own table, which are there when it is generated.
				issues.push({ columnIndex, columnName: column.name, kind: 'fk-deferred-self', warning: true });
			}
		}

		const maxDepth = selfReferenceDepth(column);
		if (column.fk && maxDepth !== '' && !/^[1-9]\d*$/.test(maxDepth)) {
			issues.push({ columnIndex, columnName: column.name, kind: 'fk-max-depth-invalid', detail: maxDepth });
		}

		if (!column.generator || !column.generator.id.trim()) {
			// Every column is expected to have a generator selected and
			// configured. FK columns are exempt — they implicitly always use
			// the foreign key generator.
			if (!column.fk) {
				issues.push({ columnIndex, columnName: column.name, kind: 'gen-missing', warning: true });
			}
			return;
		}

		const generator = byId.get(column.generator.id);
		if (!generator) {
			// The configured (usually custom) generator no longer exists — its
			// file was deleted or its name changed.
			issues.push({
				columnIndex,
				columnName: column.name,
				kind: 'gen-not-found',
				detail: column.generator.id,
				warning: true,
			});
			return;
		}

		if (generator.id === 'foreign-key' && !column.fk) {
			issues.push({ columnIndex, columnName: column.name, kind: 'gen-fk-only', warning: true });
			return;
		}

		if (column.fk && generator.id !== 'foreign-key') {
			// No longer reachable through the UI (the generator picker is locked
			// for FK columns) — this can only come from hand-edited TOML.
			issues.push({ columnIndex, columnName: column.name, kind: 'gen-fk-mismatch', warning: true });
			return;
		}

		const ctx: GeneratorContext = {
			ownColumnName: column.name.trim(),
			ownColumns,
			fkTable: column.fkTable,
			fkColumn: column.fkColumn,
			fkDeferred: fkDeferredOf(column),
			ownForeignKeys,
			tables: knownTables,
			lookups,
		};
		for (const issue of generator.validate(column.generator, ctx)) {
			issues.push({
				columnIndex,
				columnName: column.name,
				kind: issue.kind,
				detail: issue.detail,
				paramName: issue.paramName,
				warning: true,
			});
		}
	});

	issues.push(...validateRelations(table, knownTables, ownLabel, ownColumns, drivingFk));

	const drivingLookup = table.drivingLookup.trim();
	if (drivingLookup && lookups.length > 0 && !lookups.some((l) => l.name === drivingLookup)) {
		// The leading list decides this table's record count — a stale reference
		// would make the whole run fail, so it is reported like a broken FK.
		issues.push({
			columnIndex: OUTPUT_ISSUE_INDEX,
			columnName: '',
			kind: 'driving-lookup-not-found',
			detail: drivingLookup,
		});
	}

	issues.push(...validateOutputStructure(table, knownFileGenerators, knownTables, generators, lookups));

	return issues;
}

/**
 * Checks the relationships of a table (see Relation in table/model.ts): the
 * shares of the table's records they get, and for every entry that it names a
 * foreign key column of this table — once —, its conditions and whether the
 * records that are missing can be created.
 *
 * @param drivingFk The foreign key that decides the table's rows, if there is one (see validateTable).
 */
function validateRelations(table: Table, knownTables: KnownTableRef[], ownLabel: string, ownColumns: string[], drivingFk: Column | undefined): Issue[] {
	const issues: Issue[] = [];
	const relations = relationsOf(table);
	// The shares say something only where there is more than one relationship
	// to share the records — and are read only once one of them has one (see
	// relationFractions in table/model.ts).
	const shares = relations.map((relation) => (relation.share ?? '').trim());
	const shared = relations.length > 1 && shares.some((share) => share !== '');
	relations.forEach((relation, relationIndex) => {
		const own = { columnIndex: RELATION_ISSUE_INDEX, columnName: '', relationIndex, relationName: relationLabel(relation, relationIndex) } as const;

		const share = shares[relationIndex];
		if (shared && drivingFk) {
			// Nothing reads it: every relationship gets records for the records
			// that foreign key can point at in it, as many each as the project says.
			if (share !== '') {
				issues.push({ ...own, kind: 'relation-share-unused', detail: share, warning: true });
			}
		} else if (shared && share === '') {
			issues.push({ ...own, kind: 'relation-share-missing' });
		} else if (shared && parseRelationShare(share) === null) {
			issues.push({ ...own, kind: 'relation-share-invalid', detail: share });
		} else if (shared && relationIndex === 0 && shares.every((other) => parseRelationShare(other) === 0)) {
			// Said once, for the table: no relationship would get a record.
			issues.push({ ...own, kind: 'relation-share-zero' });
		}

		const seen = new Set<string>();
		(relation.keys ?? []).forEach((key, keyIndex) => {
			const name = (key.column ?? '').trim();
			const base = { ...own, columnName: name, keyIndex } as const;
			if (!name) {
				issues.push({ ...base, kind: 'relation-key-column-missing' });
				return;
			}
			if (seen.has(name)) {
				issues.push({ ...base, kind: 'relation-key-duplicate' });
				return;
			}
			seen.add(name);
			const column = table.columns.find((candidate) => candidate.fk && candidate.name.trim() === name);
			if (!column) {
				// A column that is gone, or one that is no foreign key (any more):
				// the conditions name columns of a table nobody can tell.
				issues.push({ ...base, kind: 'relation-key-column-not-found' });
				return;
			}
			const fkTable = column.fkTable.trim();
			// A reference to the table itself (a hierarchy) is checked against the
			// columns as they are here, not as some list of the workspace last saw them.
			const toItself = ownLabel !== '' && fkTable === ownLabel;
			const referencedTable = toItself ? { label: ownLabel, columns: ownColumns } : fkTable ? knownTables.find((t) => t.label === fkTable) : undefined;
			issues.push(...validateFkConditions(key, name, base, referencedTable ? referencedTable.columns : null, toItself));
			issues.push(...validateCreateMissing(key, base, toItself, toItself ? table.drivingLookup : (referencedTable as KnownTableRef | undefined)?.drivingLookup));
		});
	});
	return issues;
}

/** What every issue of one entry of a relationship has in common (see validateRelations). */
type RelationKeyIssueBase = Pick<Issue, 'columnIndex' | 'columnName' | 'relationIndex' | 'relationName' | 'keyIndex'>;

/**
 * Checks the conditions a relationship has for one foreign key: each needs a
 * column the referenced table has, a comparison a run knows and — for an
 * ordering or a list — something to compare with. Whether a value fits the
 * data the column holds (a number, a date) only the run can tell, which then
 * stops with a message.
 *
 * @param fkColumnName Name of the foreign key column the conditions belong to.
 * @param referencedColumns Columns of the referenced table, or `null` where it
 * was not found — that is reported already, and nothing can be said about its columns.
 * @param toItself The foreign key points at the table it belongs to (a hierarchy).
 */
function validateFkConditions(
	key: RelationKey,
	fkColumnName: string,
	base: RelationKeyIssueBase,
	referencedColumns: string[] | null,
	toItself: boolean,
): Issue[] {
	const issues: Issue[] = [];
	const conditions: FkCondition[] = Array.isArray(key.conditions) ? key.conditions : [];
	conditions.forEach((condition, index) => {
		const name = condition.column.trim();
		if (!name) {
			issues.push({ ...base, kind: 'fk-condition-column-missing' });
		} else if (toItself && name === fkColumnName) {
			// Whether a record can be pointed at would depend on what it points at itself.
			issues.push({ ...base, kind: 'fk-condition-self-column' });
		} else if (referencedColumns && !referencedColumns.includes(name)) {
			issues.push({ ...base, kind: 'fk-condition-column-not-found', detail: name });
		}

		const operator = condition.operator.trim();
		if (!(FK_CONDITION_OPERATORS as readonly string[]).includes(operator)) {
			issues.push({ ...base, kind: 'fk-condition-operator-invalid', detail: operator });
		} else if (fkConditionNeedsValue(operator) && (operator === 'in' ? splitList(condition.value).length === 0 : condition.value.trim() === '')) {
			issues.push({ ...base, kind: 'fk-condition-value-missing', detail: name || '?' });
		}

		const connector = (condition.connector ?? '').trim().toLowerCase();
		if (index > 0 && connector !== '' && !(FK_CONDITION_CONNECTORS as readonly string[]).includes(connector)) {
			issues.push({ ...base, kind: 'fk-condition-connector-invalid', detail: (condition.connector ?? '').trim() });
		}
	});
	return issues;
}

/**
 * Checks an entry of a relationship that asks for the missing records to be
 * created (see RelationKey.createMissing): the referenced table has to be one
 * that can take more records — not the table itself, whose records are the
 * very ones that point, and not one led by a lookup list, which gets exactly
 * one record per list row.
 */
function validateCreateMissing(key: RelationKey, base: RelationKeyIssueBase, toItself: boolean, referencedDrivingLookup: string | undefined): Issue[] {
	if (!relationCreatesMissing(key)) {
		return [];
	}
	if (toItself) {
		return [{ ...base, kind: 'fk-create-missing-self' }];
	}
	const list = (referencedDrivingLookup ?? '').trim();
	return list ? [{ ...base, kind: 'fk-create-missing-lookup-led', detail: list }] : [];
}

/**
 * Checks a column's share of empty values: it has to be a number from 0 to 100,
 * and two kinds of column cannot have gaps at all — a primary key, and the
 * foreign key that decides the table's rows. A run ignores the share there, so
 * what is configured would silently not happen.
 */
function validateNullShare(column: Column, columnIndex: number, isDrivingFk: boolean): Issue[] {
	const raw = (column.nullPercent ?? '').trim();
	if (raw === '') {
		return [];
	}
	const percent = parseNullPercent(raw);
	const base = { columnIndex, columnName: column.name } as const;
	if (percent === null) {
		return [{ ...base, kind: 'null-invalid', detail: raw }];
	}
	if (percent === 0) {
		return [];
	}
	if (column.pk) {
		return [{ ...base, kind: 'null-on-pk' }];
	}
	if (isDrivingFk) {
		return [{ ...base, kind: 'null-on-driving-fk' }];
	}
	return [];
}

/**
 * Checks the JSON/XML target structure of a table (schema + mapping tabs): every
 * node needs a name, and every leaf mapped to a column needs one that actually
 * exists — a column renamed or removed after the mapping was set up would
 * otherwise silently write empty values.
 *
 * Only runs for the file type actually selected; a structure left over from a
 * different file type is not written and therefore not reported.
 *
 * Also what a set operation (`.tdset`) checks its output settings with: it
 * hands over its result columns as a table (see setAsTable in setop/model.ts).
 */
export function validateOutputStructure(
	table: Table,
	knownFileGenerators: string[] = [],
	knownTables: KnownTableRef[] = [],
	generators: GeneratorBase[] = [],
	lookups: KnownLookupRef[] = [],
): Issue[] {
	const rawFormat = (table.output.format || 'csv').trim();
	const format = rawFormat.toLowerCase();
	const ownColumns = new Set(table.columns.map((c) => c.name.trim()).filter((c) => c.length > 0));
	const ownLabel = logicalTableName(table);
	const ownForeignKeys = ownForeignKeysOf(table.columns);

	if (isCustomFormat(rawFormat)) {
		// A custom file generator writes the file itself; what is checked here
		// is that it still exists, and the values the table sets for its
		// parameters. `knownFileGenerators` empty means the caller does not
		// know them — then nothing is reported rather than everything being
		// flagged as missing.
		const name = customFormatName(rawFormat);
		if (knownFileGenerators.length > 0 && !knownFileGenerators.includes(name)) {
			return [
				{
					columnIndex: OUTPUT_ISSUE_INDEX,
					columnName: '',
					kind: 'output-filegen-not-found',
					detail: name,
					warning: true,
				},
			];
		}
		const generator = fileGeneratorsByName(generators).get(name);
		if (!generator) {
			return [];
		}
		// The same checks a column generator runs on its values (see
		// GeneratorBase.validate). A column of this table is one of those the
		// file is written from — a hidden one never reaches the file generator.
		const ctx: GeneratorContext = {
			ownColumnName: '',
			ownColumns: writtenColumnNames(table),
			fkTable: '',
			fkColumn: '',
			ownForeignKeys,
			tables: knownTables,
			lookups,
		};
		return generator.validate({ id: generator.id, params: table.output.params ?? {} }, ctx).map((issue) => ({
			columnIndex: OUTPUT_ISSUE_INDEX,
			columnName: '',
			kind: issue.kind,
			detail: issue.detail,
			paramName: issue.paramName,
			warning: true,
		}));
	}

	if (format === 'fixed') {
		return validateFixedLayout(table, ownColumns);
	}

	let nodes: StructureNode[];
	if (format === 'json') {
		nodes = table.output.json.nodes;
	} else if (format === 'xml') {
		nodes = table.output.xml.nodes;
	} else if (format === 'parquet') {
		// The scale of exact decimals is typed in: it has to be a small whole number.
		const scale = (table.output.parquet?.decimalScale ?? '').trim();
		return scale === '' || (/^\d+$/.test(scale) && Number(scale) <= 38)
			? []
			: [{ columnIndex: OUTPUT_ISSUE_INDEX, columnName: '', kind: 'output-parquet-scale', detail: scale }];
	} else if ((OUTPUT_FORMATS as readonly string[]).includes(format)) {
		return [];
	} else {
		// A file type nobody knows (a typo in a hand-edited file, or a file from
		// a newer version): the run refuses it rather than writing something else.
		return [{ columnIndex: OUTPUT_ISSUE_INDEX, columnName: '', kind: 'output-format-unknown', detail: rawFormat }];
	}

	const issues: Issue[] = [];
	/**
	 * Checks the nodes of one level against the table their leaves read from:
	 * the table itself, or — below a `children` node — the table nested there.
	 * `columns` is `null` where that table is not known, and nothing can be
	 * said about its columns.
	 */
	const check = (level: StructureNode[], parentPath: string[], label: string, columns: Set<string> | null): void => {
		for (const node of level) {
			const path = [...parentPath, node.name];
			const base = { columnIndex: OUTPUT_ISSUE_INDEX, columnName: '', nodePath: path.join('.'), warning: true } as const;
			if (!node.name.trim()) {
				issues.push({ ...base, kind: 'output-node-unnamed' });
			}
			if (node.kind === 'children') {
				const nested = (node.table ?? '').trim();
				const via = (node.via ?? '').trim();
				const known = nested === ownLabel && ownLabel !== '' ? { label: ownLabel, columns: [...ownColumns], foreignKeys: ownForeignKeys } : knownTables.find((item) => item.label === nested);
				if (!nested) {
					issues.push({ ...base, kind: 'output-children-table-missing' });
				} else if (!known) {
					issues.push({ ...base, kind: 'output-children-table-not-found', detail: nested });
				} else if (known.foreignKeys && known.foreignKeys[via] !== label) {
					// The records belong to the one they point at: without a
					// foreign key to the table of this level there is no telling
					// which record gets which.
					issues.push({ ...base, kind: 'output-children-via-invalid', detail: via ? `${nested}.${via}` : nested });
				}
				check(node.children, path, nested, known ? new Set(known.columns) : null);
				continue;
			}
			if (node.kind === 'object' || node.kind === 'array') {
				check(node.children, path, label, columns);
				continue;
			}
			if (node.sourceKind !== 'column') {
				continue;
			}
			const source = node.source.trim();
			if (!source) {
				issues.push({ ...base, kind: 'output-mapping-missing' });
			} else if (columns && !columns.has(source)) {
				issues.push({ ...base, kind: 'output-mapping-column-not-found', detail: source });
			}
		}
	};
	check(nodes, [], ownLabel, ownColumns);
	return issues;
}

/**
 * Checks the fixed-length layout: every field needs a positive width (a
 * zero-width field writes nothing and only confuses the offsets) and a column
 * that still exists — a renamed column would otherwise leave a silently blank,
 * still correctly padded field.
 */
function validateFixedLayout(table: Table, ownColumns: Set<string>): Issue[] {
	const issues: Issue[] = [];
	table.output.fixed.fields.forEach((field, index) => {
		// The field is identified by its position: several fields may point at
		// the same column, and an unnamed one has nothing else to go by.
		const label = field.column.trim() || String(index + 1);
		const base = { columnIndex: OUTPUT_ISSUE_INDEX, columnName: '', nodePath: label, warning: true } as const;
		if (!Number.isFinite(field.width) || field.width <= 0) {
			issues.push({ ...base, kind: 'output-field-width', detail: String(field.width) });
		}
		const column = field.column.trim();
		if (!column) {
			issues.push({ ...base, kind: 'output-field-column-missing' });
		} else if (!ownColumns.has(column)) {
			issues.push({ ...base, kind: 'output-field-column-not-found', detail: column });
		}
	});
	return issues;
}
