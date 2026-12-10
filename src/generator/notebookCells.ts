/**
 * Mapping between the `.tdgen` model (generator/model.ts) and the cells of the
 * generator notebook — deliberately vscode-free (easy to test); the thin
 * conversion into actual vscode.NotebookCellData happens in
 * generator/notebook.ts.
 *
 * Notebook layout (the first four cells are the same as in the file generator
 * notebook, see filegen/notebookCells.ts):
 *   1. markdown cell: `# <name>` + description
 *   2. settings cell (Python): `display`, the display template, as a plain
 *      assignment, read back on save
 *   3. parameters() cell (Python): returns the parameter definitions as a
 *      literal list of dicts — on save the serializer derives the
 *      `[[parameters]]` blocks from it (see generator/parameters.ts); the code
 *      itself is stored verbatim in `[code] parameters`
 *   4. scratch cell (Python): test values (`params = {...}`, `n = 10`) and free
 *      experiments — persisted in `[code] scratch`
 *   5. the four method cells (generate/parse_params/display_value/validate),
 *      each as a complete function (signature + body)
 *
 * Cell roles live in the cell metadata, not in the position — reordering is
 * therefore harmless; unknown extra cells are appended to the scratch cell on
 * save instead of being lost.
 */

import { DISPLAY_VALUE_SIGNATURE, GENERATE_SIGNATURE, GeneratorFile, PARSE_PARAMS_SIGNATURE, VALIDATE_SIGNATURE } from './model';
import { PARAMETER_FIELDS_DOC, parametersBodyFromList, parametersFromBody } from './parameters';
import { GeneratorParameter } from './types';
import {
	PARAMETERS_SIGNATURE,
	extraCellText,
	extractMethodBody,
	headerCellText,
	indentBody,
	readHeaderCell,
	readSettingLines,
	scratchWithExtras,
	settingLine,
} from '../notebookCells';

/** What a notebook cell means to the serializer; stored in the cell metadata. */
export type CellRole =
	| 'header'
	| 'doc'
	| 'settings'
	| 'parameters'
	| 'scratch'
	| 'generate'
	| 'parse_params'
	| 'display_value'
	| 'validate'
	| 'extra';

/** A vscode-free description of one notebook cell. */
export interface CellSpec {
	kind: 'markdown' | 'code';
	language: string;
	value: string;
	role: CellRole;
}

/**
 * Short descriptions rendered as markdown cells in front of the respective code
 * cells (role `doc`). They are generated when the file is opened and ignored on
 * save (not persisted) — edits to them deliberately do not reach the file.
 */
const CELL_DOCS: Record<string, { en: string; de: string }> = {
	settings: {
		de: '*__Einstellungen.__ `display` ist die Anzeigevorlage: der Text, mit dem der Table Editor eine Konfiguration in der Zeile der Spalte zeigt — `{parameter}` steht für den Wert dieses Parameters, etwa `"{min} … {max}"`. Leer zeigt er `name (parameter: wert, …)`.*',
		en: '*__Settings.__ `display` is the display template: the text the table editor shows for a configuration in the column’s row — `{parameter}` stands for that parameter’s value, e.g. `"{min} … {max}"`. Left empty, it shows `name (parameter: value, …)`.*',
	},
	parameters: {
		de: `*__parameters() — Pflicht.__ Definiert die Parameter dieses Generators als Literal-Liste von dicts. ${PARAMETER_FIELDS_DOC.de} Beim Speichern wird daraus die Parameterliste der Datei abgeleitet; die Werte je Spalte setzt später der Table Editor.*`,
		en: `*__parameters() — required.__ Defines this generator’s parameters as a literal list of dicts. ${PARAMETER_FIELDS_DOC.en} Saving derives the file’s parameter list from it; the per-column values are set later in the table editor.*`,
	},
	scratch: {
		de: '*__Testwerte.__ Diese freie Zelle setzt `params` und `n` für die Testläufe der Methoden-Zellen unten — anpassen und ausführen. Der Generator-Lauf ignoriert sie; zusätzliche eigene Zellen wandern beim Speichern hierher.*',
		en: '*__Test values.__ This free cell sets `params` and `n` for test-running the method cells below — adjust and execute. The generation run ignores it; additional custom cells are moved here on save.*',
	},
	generate: {
		de: '*__generate — Pflicht.__ Erzeugt die Spaltenwerte: eine pandas Series der Länge `n` zurückgeben. Verfügbar: `ctx.rng`, `ctx.pd`/`ctx.np`, `ctx.faker(locale)`, `ctx.column("spalte")`, `ctx.related("fk", "spalte")`, `ctx.table(...)`, `ctx.lookup(...)`/`ctx.lookup_value(...)`, `ctx.log(...)`. Ausführen ruft die Methode mit den Testwerten auf.*',
		en: '*__generate — required.__ Produces the column values: return a pandas Series of length `n`. Available: `ctx.rng`, `ctx.pd`/`ctx.np`, `ctx.faker(locale)`, `ctx.column("name")`, `ctx.related("fk", "column")`, `ctx.table(...)`, `ctx.lookup(...)`/`ctx.lookup_value(...)`, `ctx.log(...)`. Executing calls the method with the test values.*',
	},
	parse_params: {
		de: '*__parse_params — optional.__ Wandelt die rohen String-Parameterwerte in typisierte Werte um, bevor `generate` läuft.*',
		en: '*__parse_params — optional.__ Converts the raw string parameter values into typed values before `generate` runs.*',
	},
	display_value: {
		de: '*__display_value — optional.__ Kompakte einzeilige Zusammenfassung einer Konfiguration für Lauf-Protokoll und Vorschau.*',
		en: '*__display_value — optional.__ Compact one-line summary of a configuration for the run log and preview.*',
	},
	validate: {
		de: '*__validate — optional.__ Liefert Warnungs-Texte zu den (rohen) Parameterwerten — sie erscheinen an den konfigurierten Spalten in der Problems-Ansicht.*',
		en: '*__validate — optional.__ Returns warning texts for the (raw) parameter values — they appear at the configured columns in the Problems view.*',
	},
};

/** The settings cell as Python assignments. */
function settingsCellText(file: GeneratorFile): string {
	return settingLine('display', file.display);
}

/** Fixed first line of each method cell, keyed by cell role. */
const METHOD_SIGNATURES: Record<string, string> = {
	parameters: PARAMETERS_SIGNATURE,
	generate: GENERATE_SIGNATURE,
	parse_params: PARSE_PARAMS_SIGNATURE,
	display_value: DISPLAY_VALUE_SIGNATURE,
	validate: VALIDATE_SIGNATURE,
};

/** Where the body of each method cell lives in `GeneratorFile.code`. */
const METHOD_CODE_KEYS = {
	generate: 'generate',
	parse_params: 'parseParams',
	display_value: 'displayValue',
	validate: 'validate',
} as const;

/** Builds the complete function cell (signature + indented body). */
function methodCellText(role: string, body: string): string {
	return `${METHOD_SIGNATURES[role]}\n${indentBody(body)}`;
}

/** Formats a JS string as a Python string literal (JSON escapes are Python-compatible). */
function pyString(value: string): string {
	return JSON.stringify(value ?? '');
}

/** Default content of the scratch cell: test values for every declared parameter. */
function defaultScratch(parameters: GeneratorParameter[]): string {
	const entries = parameters
		.filter((p) => p.name.trim())
		.map((p) => `    ${pyString(p.name.trim())}: ${pyString(p.choices?.[0] ?? '')},`);
	return [
		'# Testwerte für die Zellen unten — anpassen und ausführen (params/n gelten für die Methoden-Zellen).',
		entries.length > 0 ? `params = {\n${entries.join('\n')}\n}` : 'params = {}',
		'n = 10',
	].join('\n');
}

/** Builds the notebook cells from the file model (`locale` picks the language of the description cells). */
export function fileToCells(file: GeneratorFile, locale: 'de' | 'en' = 'en'): CellSpec[] {
	const cells: CellSpec[] = [];
	// <small> renders the description cells smaller than regular markdown text
	// (the tag is part of the notebook renderer's allowed HTML subset; removing
	// it just leaves the text at normal size).
	const doc = (key: string) =>
		cells.push({ kind: 'markdown', language: 'markdown', value: `<small>${CELL_DOCS[key][locale]}</small>`, role: 'doc' });

	cells.push({ kind: 'markdown', language: 'markdown', value: headerCellText(file.name, file.description), role: 'header' });

	doc('settings');
	cells.push({ kind: 'code', language: 'python', value: settingsCellText(file), role: 'settings' });

	doc('parameters');
	const parametersBody = file.code.parameters.trim()
		? file.code.parameters
		: parametersBodyFromList(file.parameters);
	cells.push({ kind: 'code', language: 'python', value: methodCellText('parameters', parametersBody), role: 'parameters' });

	doc('scratch');
	const scratch = file.code.scratch.trim() ? file.code.scratch : defaultScratch(file.parameters);
	cells.push({ kind: 'code', language: 'python', value: scratch, role: 'scratch' });

	for (const role of ['generate', 'parse_params', 'display_value', 'validate'] as const) {
		doc(role);
		cells.push({ kind: 'code', language: 'python', value: methodCellText(role, file.code[METHOD_CODE_KEYS[role]]), role });
	}

	return cells;
}

/**
 * Reads the file model back from the notebook cells. `previous` supplies
 * fallback values (the name when there is no markdown heading, the parameter
 * list when the parameters() body does not evaluate to a literal). Unknown
 * extra cells are appended to the scratch cell so nothing is lost.
 */
export function cellsToFile(cells: CellSpec[], previous: GeneratorFile): GeneratorFile {
	const file: GeneratorFile = {
		name: previous.name,
		description: previous.description,
		display: previous.display ?? '',
		parameters: previous.parameters,
		code: { ...previous.code },
	};

	const extras: string[] = [];
	let scratch = '';
	let sawScratch = false;

	for (const cell of cells) {
		switch (cell.role) {
			case 'doc':
				// Description cells are generated on open and not persisted
				// (edits to them deliberately do not reach the file).
				break;
			case 'header': {
				const header = readHeaderCell(cell.value);
				file.name = header.name ?? file.name;
				file.description = header.description;
				break;
			}
			case 'settings':
				// A line that is no string assignment keeps the previous template.
				file.display = readSettingLines(cell.value, ['display']).get('display') ?? file.display;
				break;
			case 'parameters': {
				file.code.parameters = extractMethodBody('parameters', cell.value);
				const parsed = parametersFromBody(file.code.parameters);
				if (parsed !== null) {
					file.parameters = parsed;
				}
				break;
			}
			case 'scratch':
				scratch = cell.value.replace(/\s+$/, '');
				sawScratch = true;
				break;
			case 'generate':
			case 'parse_params':
			case 'display_value':
			case 'validate':
				file.code[METHOD_CODE_KEYS[cell.role]] = extractMethodBody(cell.role, cell.value);
				break;
			default:
				if (cell.value.trim()) {
					extras.push(extraCellText(cell.kind, cell.value));
				}
				break;
		}
	}

	// If the scratch cell was deleted, its previous content is preserved (as
	// with the method cells: deleting does not take effect permanently).
	file.code.scratch = scratchWithExtras(sawScratch ? scratch : previous.code.scratch, extras);

	return file;
}
