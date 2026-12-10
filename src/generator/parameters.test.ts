import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GeneratorBase, fileGeneratorsByName, generatorsById } from './base';
import { BUILTIN_GENERATORS } from './builtins';
import { CustomGenerator } from './custom';
import { createEmptyGeneratorFile } from './model';
import { cellsToFile, fileToCells } from './notebookCells';
import {
	checkParameterDefinitions,
	findParameterLineInfo,
	orderedPairsOf,
	parameterBlockLines,
	parametersBodyFromList,
	parametersFromBody,
	toParameters,
} from './parameters';
import { parseGeneratorText, serializeGenerator } from './toml';
import { GeneratorContext, GeneratorParameter } from './types';
import { FileGenerator } from '../filegen/generator';
import { createEmptyFileGeneratorFile } from '../filegen/model';
import { cellsToFileGen, fileGenToCells } from '../filegen/notebookCells';
import { parseFileGeneratorText, serializeFileGenerator } from '../filegen/toml';
import { parseToml } from '../tomlUtil';

/** A definition that uses every field there is, and one that uses none of the optional ones. */
const EVERYTHING: GeneratorParameter[] = [
	{ name: 'min', type: 'integer', description: 'Lower "bound".', required: true, placeholder: '1', atMost: 'max' },
	{ name: 'max', type: 'integer', description: '' },
	{ name: 'unit', type: 'string', description: 'Unit of the value.', choices: ['kg', 'g'] },
	{ name: 'source', type: 'table', description: '' },
];

test('a definition survives the blocks of a file with every field it has', () => {
	const text = parameterBlockLines(EVERYTHING).join('\n');
	assert.deepEqual(toParameters(parseToml(text).parameters), EVERYTHING);
});

test('the optional fields of a block are written only where they are set', () => {
	assert.deepEqual(parameterBlockLines([{ name: 'max', type: 'integer', description: '' }]), [
		'',
		'[[parameters]]',
		'name = "max"',
		'type = "integer"',
		'description = ""',
	]);
});

test('a definition survives the parameters() cell with every field it has', () => {
	assert.deepEqual(parametersFromBody(parametersBodyFromList(EVERYTHING)), EVERYTHING);
});

test('a cell that returns no literal list of dicts gives no definitions', () => {
	assert.equal(parametersFromBody('return build()'), null);
	assert.equal(parametersFromBody('return ["min"]'), null);
});

test('a dict without a type is a string parameter, and fields of the wrong kind are left out', () => {
	assert.deepEqual(parametersFromBody('return [{"name": "x", "required": "yes", "placeholder": 5, "at_most": " "}]'), [
		{ name: 'x', type: 'string', description: '' },
	]);
});

test('the pairs to keep in order are read off at_most', () => {
	assert.deepEqual(orderedPairsOf(EVERYTHING), [['min', 'max']]);
	assert.deepEqual(orderedPairsOf([{ name: ' ', type: 'integer', description: '', atMost: 'max' }]), []);
});

test('every built-in generator states its pairs through at_most', () => {
	for (const generator of BUILTIN_GENERATORS) {
		assert.deepEqual(generator.orderedPairs, orderedPairsOf(generator.parameters), generator.id);
	}
	assert.deepEqual(BUILTIN_GENERATORS.find((generator) => generator.id === 'random-int')?.orderedPairs, [['min', 'max']]);
});

const DEFINITION_CASES: [name: string, parameters: GeneratorParameter[], expected: string[]][] = [
	['a complete list', EVERYTHING, []],
	['a parameter without a name', [{ name: ' ', type: 'string', description: '' }], ['0:unnamed:']],
	[
		'a name used twice',
		[
			{ name: 'a', type: 'string', description: '' },
			{ name: 'a', type: 'string', description: '' },
		],
		['1:duplicate:a'],
	],
	['an unknown data type', [{ name: 'a', type: 'money', description: '' }], ['0:type:money']],
	['at_most naming no parameter', [{ name: 'a', type: 'integer', description: '', atMost: 'b' }], ['0:at-most:b']],
	['at_most naming the parameter itself', [{ name: 'a', type: 'integer', description: '', atMost: 'a' }], ['0:at-most:a']],
];

for (const [name, parameters, expected] of DEFINITION_CASES) {
	test(`${name} reports ${JSON.stringify(expected)}`, () => {
		assert.deepEqual(
			checkParameterDefinitions(parameters).map((issue) => `${issue.index}:${issue.kind}:${issue.detail}`),
			expected,
		);
	});
}

test('the blocks of a file are found with the line of their name', () => {
	const text = ['name = "g"', '', '[[parameters]]', 'name = "min"', '', '[[parameters]]', 'type = "integer"', '', '[code]', 'name = "x"'].join('\n');
	assert.deepEqual(findParameterLineInfo(text), [
		{ parametersLine: 2, nameLine: 3 },
		{ parametersLine: 5, nameLine: null },
	]);
});

const CONTEXT: GeneratorContext = {
	ownColumnName: 'value',
	ownColumns: ['id', 'value'],
	fkTable: '',
	fkColumn: '',
	ownForeignKeys: {},
	tables: [{ label: 'shop.customers', columns: ['id'] }],
	lookups: [],
};

/** The kinds a generator reports for the given values. */
function problems(generator: GeneratorBase, params: Record<string, string>): string[] {
	return generator.validate({ id: generator.id, params }, CONTEXT).map((issue) => `${issue.kind}:${issue.paramName}`);
}

test('a custom generator checks its pairs like a built-in one', () => {
	const generator = new CustomGenerator({ ...createEmptyGeneratorFile('range'), parameters: EVERYTHING });
	assert.deepEqual(problems(generator, { min: '5', max: '3' }), ['gen-param-invalid:min']);
	assert.deepEqual(problems(generator, { min: '3', max: '5' }), []);
	// Only the run knows the value of another column.
	assert.deepEqual(problems(generator, { min: '{id}', max: '5' }), []);
});

test('a generator file keeps its display template, and writes none where there is none', () => {
	const file = { ...createEmptyGeneratorFile('range'), display: '{min} … {max}', parameters: EVERYTHING };
	const text = serializeGenerator(file);
	assert.ok(text.includes('display = "{min} … {max}"'));
	assert.equal(parseGeneratorText(text).display, '{min} … {max}');
	assert.ok(!serializeGenerator(createEmptyGeneratorFile('plain')).includes('display ='));
	assert.equal(parseGeneratorText(serializeGenerator(createEmptyGeneratorFile('plain'))).display, '');
});

test('the display template is what the table editor shows for a configuration', () => {
	const generator = new CustomGenerator({ ...createEmptyGeneratorFile('range'), display: '{min} … {max}', parameters: EVERYTHING });
	assert.equal(generator.displayString({ id: generator.id, params: { min: '1' } }, CONTEXT), 'range: 1 … ?');
	const plain = new CustomGenerator({ ...createEmptyGeneratorFile('range'), parameters: EVERYTHING });
	assert.equal(plain.displayString({ id: plain.id, params: { min: '1' } }, CONTEXT), 'range (min: 1)');
});

test('the notebook of a generator carries the display template and the definitions through its cells', () => {
	const file = { ...createEmptyGeneratorFile('range'), display: '{min} … {max}', parameters: EVERYTHING };
	const cells = fileToCells(file);
	const settings = cells.find((cell) => cell.role === 'settings');
	assert.equal(settings?.value, 'display = "{min} … {max}"');
	const back = cellsToFile(cells, file);
	assert.equal(back.display, '{min} … {max}');
	assert.deepEqual(back.parameters, EVERYTHING);

	// Edited in the notebook: the template changes, a parameter gains a placeholder.
	const edited = cells.map((cell) =>
		cell.role === 'settings'
			? { ...cell, value: 'display = "from {min}"' }
			: cell.role === 'parameters'
				? { ...cell, value: cell.value.replace('"type": "table"', '"type": "table", "placeholder": "shop.customers"') }
				: cell,
	);
	const changed = cellsToFile(edited, file);
	assert.equal(changed.display, 'from {min}');
	assert.equal(changed.parameters[3].placeholder, 'shop.customers');
});

test('a file generator keeps its definitions in the file and through the cells of its notebook', () => {
	const file = { ...createEmptyFileGeneratorFile('report'), parameters: EVERYTHING };
	const text = serializeFileGenerator(file);
	assert.deepEqual(parseFileGeneratorText(text).parameters, EVERYTHING);
	// The blocks stand between the settings and the code.
	assert.ok(text.indexOf('[[parameters]]') > text.indexOf('structure = '));
	assert.ok(text.indexOf('[[parameters]]') < text.indexOf('[code]'));

	const cells = fileGenToCells(file);
	assert.deepEqual(
		cells.filter((cell) => cell.kind === 'code').map((cell) => cell.role),
		['settings', 'parameters', 'scratch', 'write'],
	);
	assert.deepEqual(cellsToFileGen(cells, file).parameters, EVERYTHING);
	const edited = cells.map((cell) => (cell.role === 'parameters' ? { ...cell, value: cell.value.replace('"type": "table"', '"type": "lookup"') } : cell));
	assert.equal(cellsToFileGen(edited, file).parameters[3].type, 'lookup');
});

test('a file generator without parameters is written as before', () => {
	const text = serializeFileGenerator(createEmptyFileGeneratorFile('report'));
	assert.ok(!text.includes('[[parameters]]'));
	assert.deepEqual(parseFileGeneratorText(text).parameters, []);
});

test('a file generator answers for its values like every generator, without placeholders', () => {
	const generator = new FileGenerator({
		...createEmptyFileGeneratorFile('report'),
		parameters: [...EVERYTHING, { name: 'title', type: 'string', description: '' }, { name: 'key', type: 'own_column', description: '' }],
	});
	assert.equal(generator.id, 'filegen:report');
	assert.deepEqual(problems(generator, {}), ['gen-param-missing:min']);
	assert.deepEqual(problems(generator, { min: '5', max: '3' }), ['gen-param-invalid:min']);
	assert.deepEqual(problems(generator, { min: '1', source: 'shop.gone' }), ['gen-table-not-found:source']);
	assert.deepEqual(problems(generator, { min: '1', key: 'gone' }), ['gen-own-column-not-found:key']);
	// The values hold for the whole file: braces are text, not a column.
	assert.deepEqual(problems(generator, { min: '1', title: 'Report {gone}' }), []);
	const config = { id: generator.id, params: { min: '1', title: '{id}', source: 'shop.customers', key: 'id' } };
	assert.deepEqual(generator.requiredRefs(config, CONTEXT), { tables: ['shop.customers'], columns: [], ownColumns: ['id'], lookups: [] });
	assert.deepEqual(
		generator.referenceSlots(config, CONTEXT).map((slot) => `${slot.kind}:${slot.param}`),
		['table:source', 'ownColumn:key'],
	);
});

test('a column can select no file generator, and a table finds its own by name', () => {
	const generators = [...BUILTIN_GENERATORS, new FileGenerator(createEmptyFileGeneratorFile('report'))];
	assert.equal(generatorsById(generators).has('filegen:report'), false);
	assert.equal(generatorsById(generators).size, BUILTIN_GENERATORS.length);
	assert.deepEqual([...fileGeneratorsByName(generators).keys()], ['report']);
});
