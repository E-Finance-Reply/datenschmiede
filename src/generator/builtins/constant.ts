import { GeneratorBase } from '../base';

/**
 * Built-in generator: the same value in every record — a client number, a
 * currency, a status every record starts with. Written as the column's data
 * type: `42` in an integer column is the number, `true` in a boolean column
 * the truth value. Python counterpart: gen_constant in python/generate.py.
 */
export const constantGenerator = new GeneratorBase({
	id: 'constant',
	name: 'Constant',
	description: 'The same value in every record, written as the data type of the column.',
	displayTemplate: '{value}',
	parameters: [{ name: 'value', type: 'string', description: 'The value.', required: true, placeholder: 'EUR' }],
});
