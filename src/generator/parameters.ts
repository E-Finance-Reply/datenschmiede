/**
 * The definition of parameters — one form for everything that has them: the
 * built-in generators (src/generator/builtins/), custom generators (`.tdgen`)
 * and custom file generators (`.filegen`).
 *
 * A parameter is defined once, by the fields of GeneratorParameter (see
 * generator/types.ts), and that definition travels in three spellings that
 * this file keeps in step:
 *
 *   - a dict of the `parameters()` cell of a notebook (what an author writes),
 *   - a `[[parameters]]` block of the `.tdgen`/`.filegen` file (what is
 *     derived from it on save, and what editors, validation and plan read),
 *   - a GeneratorParameter object (what the built-in generators declare
 *     directly).
 *
 * What a parameter *value* has to look like, what it references and how a
 * configuration is displayed follows from the definition alone — see
 * GeneratorBase in generator/base.ts, which every kind of generator shares.
 *
 * Deliberately free of any vscode dependency.
 */

import { parseReturnLiteral } from './pyliteral';
import { GeneratorParameter, PARAMETER_TYPES } from './types';
import { subTable, toStr, tomlString } from '../tomlUtil';

/**
 * What a dict of the `parameters()` cell may hold — one sentence, shown above
 * that cell in every notebook that has it.
 */
export const PARAMETER_FIELDS_DOC = {
	de: 'Je Parameter `name` und `type` (Spaltentypen plus `lookup`/`table`/`column`/`own_column`), optional `description`, `choices` (Auswahlliste), `required`, `placeholder` (Beispieltext im Feld) und `at_most` (Name eines Parameters, den dieser nicht übersteigen darf — `min` mit `"at_most": "max"`).',
	en: 'Per parameter `name` and `type` (column types plus `lookup`/`table`/`column`/`own_column`), optionally `description`, `choices` (a pick list), `required`, `placeholder` (example text in the field) and `at_most` (name of a parameter this one must not exceed — `min` with `"at_most": "max"`).',
} as const;

/** `true` when the parameter type is one of the known ones (see PARAMETER_TYPES). */
export function isKnownParameterType(type: string): boolean {
	return (PARAMETER_TYPES as readonly string[]).includes(type);
}

/**
 * The fields of a definition beyond name, type and description, read from a
 * record whose keys are spelled the same in a `parameters()` dict and in a
 * `[[parameters]]` block: `choices`, `required`, `placeholder`, `at_most`.
 */
function readOptionalFields(record: { [key: string]: unknown }, parameter: GeneratorParameter): void {
	if (Array.isArray(record.choices)) {
		const choices = record.choices.filter((c): c is string => typeof c === 'string');
		if (choices.length > 0) {
			parameter.choices = choices;
		}
	}
	if (record.required === true) {
		parameter.required = true;
	}
	if (typeof record.placeholder === 'string' && record.placeholder !== '') {
		parameter.placeholder = record.placeholder;
	}
	if (typeof record.at_most === 'string' && record.at_most.trim() !== '') {
		parameter.atMost = record.at_most.trim();
	}
}

/** Reads one `[[parameters]]` block; unknown or missing values fall back to defaults. */
export function toParameter(raw: unknown): GeneratorParameter {
	const p = subTable(raw);
	const type = toStr(p.type);
	const parameter: GeneratorParameter = {
		name: toStr(p.name),
		// Unknown types are preserved (rather than silently replaced) — the
		// webview displays them and validation reports them.
		type: type || 'string',
		description: toStr(p.description),
	};
	readOptionalFields(p, parameter);
	return parameter;
}

/** Reads the `[[parameters]]` blocks of a parsed `.tdgen`/`.filegen` file. */
export function toParameters(raw: unknown): GeneratorParameter[] {
	return Array.isArray(raw) ? raw.map((entry) => toParameter(entry)) : [];
}

/**
 * The `[[parameters]]` blocks as TOML lines, each preceded by a blank line —
 * a lean, fixed format like the rest of the files.
 */
export function parameterBlockLines(parameters: GeneratorParameter[]): string[] {
	const lines: string[] = [];
	for (const parameter of parameters) {
		lines.push('');
		lines.push('[[parameters]]');
		lines.push(`name = ${tomlString(parameter.name)}`);
		lines.push(`type = ${tomlString(parameter.type || 'string')}`);
		lines.push(`description = ${tomlString(parameter.description)}`);
		if (parameter.choices && parameter.choices.length > 0) {
			lines.push(`choices = [${parameter.choices.map((c) => tomlString(c)).join(', ')}]`);
		}
		if (parameter.required) {
			lines.push('required = true');
		}
		if (parameter.placeholder) {
			lines.push(`placeholder = ${tomlString(parameter.placeholder)}`);
		}
		if (parameter.atMost) {
			lines.push(`at_most = ${tomlString(parameter.atMost)}`);
		}
	}
	return lines;
}

/** Formats a JS string as a Python string literal (JSON escapes are Python-compatible). */
function pyString(value: string): string {
	return JSON.stringify(value ?? '');
}

/** Builds the canonical parameters() body from the declarative `[[parameters]]` blocks. */
export function parametersBodyFromList(parameters: GeneratorParameter[]): string {
	if (parameters.length === 0) {
		return [
			'# One dict per parameter: name, type (a column type or lookup / table / column / own_column),',
			'# optional description, choices, required, placeholder, at_most.',
			'# Example:',
			'#   return [',
			'#       {"name": "prefix", "type": "string", "required": True, "placeholder": "K-"},',
			'#       {"name": "digits", "type": "string", "choices": ["4", "6", "8"]},',
			'#       {"name": "min", "type": "integer", "at_most": "max"},',
			'#       {"name": "max", "type": "integer"},',
			'#   ]',
			'return []',
		].join('\n');
	}
	const lines: string[] = ['return ['];
	for (const parameter of parameters) {
		const parts = [`"name": ${pyString(parameter.name)}`, `"type": ${pyString(parameter.type)}`];
		if (parameter.description) {
			parts.push(`"description": ${pyString(parameter.description)}`);
		}
		if (parameter.choices && parameter.choices.length > 0) {
			parts.push(`"choices": [${parameter.choices.map((c) => pyString(c)).join(', ')}]`);
		}
		if (parameter.required) {
			parts.push('"required": True');
		}
		if (parameter.placeholder) {
			parts.push(`"placeholder": ${pyString(parameter.placeholder)}`);
		}
		if (parameter.atMost) {
			parts.push(`"at_most": ${pyString(parameter.atMost)}`);
		}
		lines.push(`    {${parts.join(', ')}},`);
	}
	lines.push(']');
	return lines.join('\n');
}

/**
 * Reads the parameter definitions from the parameters() body (literal
 * evaluation of the `return [...]`). `null` if the return value is not a
 * literal or not a list of dicts — the caller then keeps the previous list and
 * the background validation reports it.
 */
export function parametersFromBody(body: string): GeneratorParameter[] | null {
	const value = parseReturnLiteral(body);
	if (!Array.isArray(value)) {
		return null;
	}
	const result: GeneratorParameter[] = [];
	for (const entry of value) {
		if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
			return null;
		}
		const record = entry as { [key: string]: unknown };
		const parameter: GeneratorParameter = {
			name: typeof record.name === 'string' ? record.name : '',
			type: typeof record.type === 'string' && record.type ? record.type : (PARAMETER_TYPES[0] as string),
			description: typeof record.description === 'string' ? record.description : '',
		};
		readOptionalFields(record, parameter);
		result.push(parameter);
	}
	return result;
}

/**
 * The pairs of parameters of which the first must not be greater than the
 * second (`min` and `max`), as the definitions state them with `atMost`. A
 * pair is checked once both parameters hold a fixed value (see isOrderedPair
 * in generator/base.ts).
 */
export function orderedPairsOf(parameters: readonly GeneratorParameter[]): [string, string][] {
	const pairs: [string, string][] = [];
	for (const parameter of parameters) {
		const other = (parameter.atMost ?? '').trim();
		if (parameter.name.trim() && other) {
			pairs.push([parameter.name.trim(), other]);
		}
	}
	return pairs;
}

/** Line position of a `[[parameters]]` block in the raw text, for diagnostics (counterpart to findColumnLineInfo in table/toml.ts). */
export interface ParameterLineInfo {
	/** 0-based line of the `[[parameters]]` marker itself. */
	parametersLine: number;
	/** 0-based line of the `name` entry inside that block, if present. */
	nameLine: number | null;
}

/** Determines the line position of every `[[parameters]]` block, in document order. */
export function findParameterLineInfo(text: string): ParameterLineInfo[] {
	const lines = text.split('\n');
	const result: ParameterLineInfo[] = [];
	let current: ParameterLineInfo | null = null;

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (/^\s*\[\[parameters\]\]/.test(line)) {
			current = { parametersLine: i, nameLine: null };
			result.push(current);
			continue;
		}
		if (/^\s*\[/.test(line)) {
			// Next block (e.g. [code]) — the parameter section has ended.
			current = null;
			continue;
		}
		if (current && current.nameLine === null && /^\s*name\s*=/.test(line)) {
			current.nameLine = i;
		}
	}

	return result;
}

/** What can be wrong with a parameter definition — the caller turns the kinds into messages. */
export type ParameterDefinitionIssueKind =
	/** The parameter has no name. */
	| 'unnamed'
	/** Its name is used by an earlier parameter as well. */
	| 'duplicate'
	/** Its data type is none of PARAMETER_TYPES. */
	| 'type'
	/** `at_most` names a parameter that does not exist, or the parameter itself. */
	| 'at-most';

export interface ParameterDefinitionIssue {
	/** Position of the parameter in the list. */
	index: number;
	kind: ParameterDefinitionIssueKind;
	/** The rejected value: the duplicate name, the unknown type, the name `at_most` gives. */
	detail: string;
}

/**
 * Checks a list of parameter definitions, the same way for every file that
 * holds one: each parameter needs a name of its own and a known data type, and
 * `at_most` has to name another parameter of the list.
 */
export function checkParameterDefinitions(parameters: readonly GeneratorParameter[]): ParameterDefinitionIssue[] {
	const issues: ParameterDefinitionIssue[] = [];
	const names = parameters.map((parameter) => parameter.name.trim());
	const seen = new Set<string>();
	parameters.forEach((parameter, index) => {
		const name = names[index];
		if (!name) {
			issues.push({ index, kind: 'unnamed', detail: '' });
		} else if (seen.has(name)) {
			issues.push({ index, kind: 'duplicate', detail: name });
		}
		seen.add(name);
		if (!isKnownParameterType(parameter.type)) {
			issues.push({ index, kind: 'type', detail: parameter.type });
		}
		const other = (parameter.atMost ?? '').trim();
		if (other && (other === name || !names.includes(other))) {
			issues.push({ index, kind: 'at-most', detail: other });
		}
	});
	return issues;
}
