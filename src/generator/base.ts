/**
 * Base class of all generators (built-in and custom alike).
 *
 * Every generator is itself responsible for:
 * - reading/writing its part of the `.td` TOML (parseParams/encodeParams),
 * - its display text in the table editor (displayString),
 * - validating the current configuration (validate → warnings for the Problems
 *   view),
 * - the list of required tables/columns/lookup lists (requiredRefs →
 *   generation order and automatic table inclusion in the project).
 *
 * The default implementations work generically off the declarative parameter
 * list; individual generators only override what differs for them (see
 * src/generator/builtins/). Deliberately free of any vscode dependency.
 */

import { parseDateTimeText, parseTimeText } from '../dateText';
import { orderedPairsOf } from './parameters';
import {
	GeneratorConfig,
	GeneratorContext,
	GeneratorIssue,
	GeneratorParameter,
	ReferenceSlot,
	RequiredRefs,
	emptyRequiredRefs,
	fillDisplayTemplate,
	hasParamTemplate,
	isTemplatableParameterType,
	paramTemplateColumns,
} from './types';

/** Declarative description of a generator, from which the base class derives everything else. */
export interface GeneratorSpec {
	/** Stable identifier as written as `generator = "..."` in the `.td` TOML (`custom:<name>` for custom ones). */
	id: string;
	name: string;
	description: string;
	parameters: GeneratorParameter[];
	/**
	 * Display template with `{param}` placeholders (see fillDisplayTemplate);
	 * without a template a generic `Name (param: value, …)` is shown.
	 */
	displayTemplate?: string;
	/**
	 * What the generator produces: the values of a column (the default), or the
	 * file of a table (a file generator, see filegen/generator.ts). The values
	 * of a file generator's parameters hold for the whole file, so a `{…}` in
	 * one is plain text instead of a per-record reference to another column
	 * (see paramTemplateColumns) — and no column can select it (see
	 * generatorsById).
	 */
	scope?: GeneratorScope;
}

/** What a generator produces (see GeneratorSpec.scope). */
export type GeneratorScope = 'column' | 'file';

/**
 * `false` if two parameter values are both fixed, of the same kind, and the
 * first is greater than the second: two numbers (a decimal comma is fine), two
 * dates or two times. Anything it cannot compare — a `{column}` template, a
 * relative date such as `today-30d` next to a fixed one — passes: only the run
 * knows those values.
 */
export function isOrderedPair(first: string, second: string): boolean {
	const number = (text: string) => (/^-?\d+([.,]\d+)?$/.test(text.trim()) ? Number(text.trim().replace(',', '.')) : null);
	const a = number(first);
	const b = number(second);
	if (a !== null && b !== null) {
		return a <= b;
	}
	const dateA = parseDateTimeText(first);
	const dateB = parseDateTimeText(second);
	if (dateA !== null && dateB !== null) {
		return dateA <= dateB;
	}
	const timeA = parseTimeText(first);
	const timeB = parseTimeText(second);
	if (timeA !== null && timeB !== null) {
		return timeA <= timeB;
	}
	return true;
}

/** Default behaviour shared by every generator; subclasses override only what differs. */
export class GeneratorBase {
	public readonly id: string;
	public readonly name: string;
	public readonly description: string;
	public readonly parameters: GeneratorParameter[];
	public readonly displayTemplate: string | undefined;
	/**
	 * Pairs of parameters of which the first must not be greater than the
	 * second — `[['min', 'max']]`, read off the `atMost` of the parameters
	 * (see orderedPairsOf). Checked by validate once both hold a fixed value
	 * (see isOrderedPair); the webview applies the same rule without knowing
	 * the generator (see media/table.js).
	 */
	public readonly orderedPairs: [string, string][];
	/** What the generator produces (see GeneratorSpec.scope). */
	public readonly scope: GeneratorScope;
	/** Whether a `{column}` in a parameter value is a per-record reference (see GeneratorSpec.scope). */
	public readonly templates: boolean;

	constructor(spec: GeneratorSpec) {
		this.id = spec.id;
		this.name = spec.name;
		this.description = spec.description;
		this.parameters = spec.parameters;
		this.displayTemplate = spec.displayTemplate;
		this.orderedPairs = orderedPairsOf(spec.parameters);
		this.scope = spec.scope ?? 'column';
		this.templates = this.scope === 'column';
	}

	/**
	 * Reads this generator's parameter values from the raw `generator_params`
	 * object of a `[[columns]]` table. Default: take over every declared
	 * parameter as a string; unknown keys are preserved (e.g. after a parameter
	 * was renamed in a `.tdgen` file) so nothing is silently lost.
	 */
	public parseParams(raw: Record<string, unknown>): Record<string, string> {
		const params: Record<string, string> = {};
		for (const [key, value] of Object.entries(raw)) {
			if (typeof value === 'string') {
				params[key] = value;
			} else if (typeof value === 'number' || typeof value === 'boolean') {
				params[key] = String(value);
			}
		}
		return params;
	}

	/**
	 * Writes the parameter values for the `.td` TOML — the counterpart to
	 * parseParams. Default: only non-empty values, in the declared parameter
	 * order (stable, git-diff-friendly), with unknown keys appended.
	 */
	public encodeParams(params: Record<string, string>): Record<string, string> {
		const encoded: Record<string, string> = {};
		const declared = this.parameters.map((p) => p.name);
		for (const name of declared) {
			const value = (params[name] ?? '').trim();
			if (value !== '') {
				encoded[name] = params[name];
			}
		}
		for (const [key, value] of Object.entries(params)) {
			if (!declared.includes(key) && (value ?? '').trim() !== '') {
				encoded[key] = value;
			}
		}
		return encoded;
	}

	/** Display text for the table editor (instead of the bare generator name). */
	public displayString(config: GeneratorConfig, _ctx: GeneratorContext): string {
		if (this.displayTemplate) {
			return `${this.name}: ${fillDisplayTemplate(this.displayTemplate, config.params)}`;
		}
		const parts = this.parameters
			.map((p) => {
				const value = (config.params[p.name] ?? '').trim();
				return value ? `${p.name}: ${value}` : '';
			})
			.filter((part) => part !== '');
		return parts.length > 0 ? `${this.name} (${parts.join(', ')})` : this.name;
	}

	/**
	 * Validates the current configuration and returns warnings for the Problems
	 * view. Default: mandatory parameters must be set, numeric parameters must
	 * parse as numbers, and reference parameters (`table`/`column`/`lookup`)
	 * must point at something that still exists — including when the target was
	 * renamed or deleted after being configured.
	 */
	public validate(config: GeneratorConfig, ctx: GeneratorContext): GeneratorIssue[] {
		const issues: GeneratorIssue[] = [];
		for (const parameter of this.parameters) {
			const value = (config.params[parameter.name] ?? '').trim();
			if (value === '') {
				if (parameter.required) {
					issues.push({ kind: 'gen-param-missing', paramName: parameter.name });
				}
				continue;
			}
			issues.push(...this.validateParamValue(parameter, value, config, ctx));
		}
		if (issues.length === 0) {
			// Only once every value is fine on its own: "min is above max" on top
			// of "max is not a number" would be one message too many.
			for (const [first, second] of this.orderedPairs) {
				const a = (config.params[first] ?? '').trim();
				const b = (config.params[second] ?? '').trim();
				if (a !== '' && b !== '' && !hasParamTemplate(a) && !hasParamTemplate(b) && !isOrderedPair(a, b)) {
					issues.push({ kind: 'gen-param-invalid', paramName: first, detail: `${a} > ${b}` });
				}
			}
		}
		return issues;
	}

	/** Validates a single, non-empty parameter value (building block of validate). */
	protected validateParamValue(
		parameter: GeneratorParameter,
		value: string,
		config: GeneratorConfig,
		ctx: GeneratorContext,
	): GeneratorIssue[] {
		// A value with `{column}` placeholders is not one fixed value but one
		// per record (see paramTemplateColumns). Only the referenced columns can
		// be checked here — the data type applies to the resolved value, which
		// exists first during the run, so e.g. `{limit}` in an integer parameter
		// must not be reported as "not a number".
		if (this.templates && isTemplatableParameterType(parameter.type) && hasParamTemplate(value)) {
			return paramTemplateColumns(value)
				.filter((column) => column === ctx.ownColumnName || !ctx.ownColumns.includes(column))
				.map((column) => ({ kind: 'gen-own-column-not-found', paramName: parameter.name, detail: column }));
		}
		switch (parameter.type) {
			case 'integer':
				if (!/^-?\d+$/.test(value)) {
					return [{ kind: 'gen-param-invalid', paramName: parameter.name, detail: value }];
				}
				return [];
			case 'float':
			case 'decimal':
				if (!/^-?\d+([.,]\d+)?$/.test(value)) {
					return [{ kind: 'gen-param-invalid', paramName: parameter.name, detail: value }];
				}
				return [];
			case 'boolean':
				if (value !== 'true' && value !== 'false') {
					return [{ kind: 'gen-param-invalid', paramName: parameter.name, detail: value }];
				}
				return [];
			case 'table':
				if (!ctx.tables.some((t) => t.label === value)) {
					return [{ kind: 'gen-table-not-found', paramName: parameter.name, detail: value }];
				}
				return [];
			case 'column': {
				const target = this.boundReferenceValue(parameter, config, ctx);
				if (!target) {
					// Without a chosen table/list this would only be a follow-up message.
					return [];
				}
				if (target.kind === 'table') {
					const table = ctx.tables.find((t) => t.label === target.value);
					if (table && !table.columns.includes(value)) {
						return [{ kind: 'gen-column-not-found', paramName: parameter.name, detail: value }];
					}
					return [];
				}
				const lookup = ctx.lookups.find((l) => l.name === target.value);
				if (lookup && !lookup.columns.includes(value)) {
					return [{ kind: 'gen-lookup-column-not-found', paramName: parameter.name, detail: value }];
				}
				return [];
			}
			case 'lookup':
				if (!ctx.lookups.some((l) => l.name === value)) {
					return [{ kind: 'gen-lookup-not-found', paramName: parameter.name, detail: value }];
				}
				return [];
			case 'own_column':
				// A column of the own table: must exist and must not be the
				// generated column itself.
				if (value === ctx.ownColumnName || !ctx.ownColumns.includes(value)) {
					return [{ kind: 'gen-own-column-not-found', paramName: parameter.name, detail: value }];
				}
				return [];
			default:
				if (parameter.choices && parameter.choices.length > 0 && !parameter.choices.includes(value)) {
					return [{ kind: 'gen-param-invalid', paramName: parameter.name, detail: value }];
				}
				return [];
		}
	}

	/**
	 * References required by the current configuration. Default: every set
	 * `table` parameter requires its table, every `table`+`column` pair the
	 * specific column, every `lookup` parameter its lookup list, every
	 * `own_column` parameter the column of the own table, and every `{column}`
	 * placeholder in a free-text parameter the column it names — all of which
	 * are thereby guaranteed to be generated *before* this one.
	 */
	public requiredRefs(config: GeneratorConfig, ctx: GeneratorContext): RequiredRefs {
		const refs = emptyRequiredRefs();
		/** Own columns are collected from several parameters — each one only once. */
		const requireOwnColumn = (column: string) => {
			if (column !== ctx.ownColumnName && ctx.ownColumns.includes(column) && !refs.ownColumns.includes(column)) {
				refs.ownColumns.push(column);
			}
		};
		for (const slot of this.referenceSlots(config, ctx)) {
			switch (slot.kind) {
				case 'table':
					refs.tables.push(slot.value);
					break;
				case 'lookup':
					refs.lookups.push(slot.value);
					break;
				case 'column':
					refs.columns.push({ table: slot.owner, column: slot.value });
					break;
				case 'ownColumn':
				case 'placeholder':
					requireOwnColumn(slot.value);
					break;
				default:
					// A column of a lookup list: the list is required, not the column.
					break;
			}
		}
		return refs;
	}

	/**
	 * Every place of a configuration that names something else: a table, a
	 * lookup list, a column of either, a column of the own table — as a
	 * parameter value or as a `{column}` placeholder inside one. One entry per
	 * place, in parameter order.
	 *
	 * This is the one traversal of a generator's references: what a run
	 * requires (requiredRefs) and what a rename has to follow (see
	 * refs/sites.ts) are both read off it, so they cannot disagree.
	 */
	public referenceSlots(config: GeneratorConfig, ctx: GeneratorContext): ReferenceSlot[] {
		const slots: ReferenceSlot[] = [];
		for (const parameter of this.parameters) {
			const value = (config.params[parameter.name] ?? '').trim();
			if (value === '') {
				continue;
			}
			if (parameter.type === 'table') {
				slots.push({ param: parameter.name, kind: 'table', value });
			} else if (parameter.type === 'lookup') {
				slots.push({ param: parameter.name, kind: 'lookup', value });
			} else if (parameter.type === 'column') {
				const target = this.boundReferenceValue(parameter, config, ctx);
				if (target) {
					slots.push({ param: parameter.name, kind: target.kind === 'table' ? 'column' : 'lookupColumn', value, owner: target.value });
				}
			} else if (parameter.type === 'own_column') {
				slots.push({ param: parameter.name, kind: 'ownColumn', value });
			} else if (this.templates && isTemplatableParameterType(parameter.type)) {
				for (const column of paramTemplateColumns(value)) {
					slots.push({ param: parameter.name, kind: 'placeholder', value: column });
				}
			}
		}
		return slots;
	}

	/**
	 * Determines what a `column` parameter refers to: the value of the nearest
	 * preceding `table` or `lookup` parameter (mirroring the fk_table/fk_column
	 * pair) — or, after an `own_column` parameter naming a foreign key column
	 * of the own table, the table that foreign key points at. `null` while
	 * nothing has been selected there yet.
	 */
	protected boundReferenceValue(
		columnParameter: GeneratorParameter,
		config: GeneratorConfig,
		ctx?: GeneratorContext,
	): { kind: 'table' | 'lookup'; value: string } | null {
		const index = this.parameters.indexOf(columnParameter);
		for (let i = index - 1; i >= 0; i--) {
			const candidate = this.parameters[i];
			const value = (config.params[candidate.name] ?? '').trim();
			if (candidate.type === 'table' || candidate.type === 'lookup') {
				return value ? { kind: candidate.type, value } : null;
			}
			if (candidate.type === 'own_column') {
				const target = ctx?.ownForeignKeys[value];
				return target ? { kind: 'table', value: target } : null;
			}
		}
		return null;
	}
}

/**
 * The generators a column can select, keyed by their `id`, so resolving a
 * column's generator needs no search per column. File generators are left out:
 * a column naming one has no generator.
 */
export function generatorsById(generators: readonly GeneratorBase[]): Map<string, GeneratorBase> {
	return new Map(generators.filter((generator) => generator.scope === 'column').map((generator) => [generator.id, generator] as const));
}

/**
 * The file generators among the generators, keyed by their logical name — the
 * `<name>` of a table's `format = "custom:<name>"`. The first one of a name
 * wins, like in every other lookup by logical name.
 */
export function fileGeneratorsByName(generators: readonly GeneratorBase[]): Map<string, GeneratorBase> {
	const byName = new Map<string, GeneratorBase>();
	for (const generator of generators) {
		const name = generator.name.trim();
		if (generator.scope === 'file' && name && !byName.has(name)) {
			byName.set(name, generator);
		}
	}
	return byName;
}
