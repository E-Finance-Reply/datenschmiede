import { GeneratorBase } from '../base';

/**
 * Built-in generator: uniformly distributed floating point numbers in
 * [min, max), rounded to `decimals` decimal places. Python counterpart:
 * `rng.uniform` in python/generate.py.
 */
export const randomFloatGenerator = new GeneratorBase({
	id: 'random-float',
	name: 'Random Float',
	description: 'Uniformly distributed floating point numbers between min and max, rounded to a number of decimals.',
	displayTemplate: '{min} … {max} ({decimals})',
	parameters: [
		{ name: 'min', type: 'float', description: 'Smallest possible value.', required: true, placeholder: '0' },
		{ name: 'max', type: 'float', description: 'Largest possible value.', required: true, placeholder: '1000' },
		{
			name: 'decimals',
			type: 'integer',
			description: 'Number of decimal places to round to.',
			placeholder: '2',
		},
	],
	orderedPairs: [['min', 'max']],
});
