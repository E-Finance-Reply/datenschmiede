import { GeneratorBase } from '../base';

/**
 * Built-in generator: uniformly distributed integers in [min, max] (both ends
 * inclusive). Python counterpart: `rng.integers` in python/generate.py.
 */
export const randomIntGenerator = new GeneratorBase({
	id: 'random-int',
	name: 'Random Int',
	description: 'Uniformly distributed integers between min and max (both inclusive).',
	displayTemplate: '{min} … {max}',
	parameters: [
		{ name: 'min', type: 'integer', description: 'Smallest possible value.', required: true, placeholder: '1' },
		{ name: 'max', type: 'integer', description: 'Largest possible value.', required: true, placeholder: '100' },
	],
	orderedPairs: [['min', 'max']],
});
