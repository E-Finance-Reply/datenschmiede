import { GeneratorBase } from '../base';

/**
 * Built-in generator: a date at a random distance from another date column of
 * the same record — a delivery date one to five days after the order date, a
 * due date exactly thirty days after the invoice date, a birth date years
 * before the date of joining (a negative distance). A record whose base date
 * is empty gets no date either.
 *
 * The base is an `own_column` parameter and not a `{column}` template: a
 * template would send the column through the grouping by parameter value, one
 * generator call per distinct date (see Runner.generate_column in
 * python/generate.py). To put a date after one of ANOTHER table, bring that
 * date into the record first with the "Related Value" generator (hidden, if it
 * should not be written). Python counterpart: gen_date_offset.
 */
export const dateOffsetGenerator = new GeneratorBase({
	id: 'date-offset',
	name: 'Date Offset',
	description:
		'A date at a random distance from another date column of the same record, e.g. a delivery date one to five days after the order date.',
	displayTemplate: '{base} + {min} … {max} {unit}',
	parameters: [
		{ name: 'base', type: 'own_column', description: 'Date or timestamp column of this table to count from.', required: true },
		{
			name: 'min',
			type: 'integer',
			description: 'Smallest distance; negative for "before".',
			required: true,
			placeholder: '1',
		},
		{ name: 'max', type: 'integer', description: 'Largest distance.', required: true, placeholder: '5' },
		{
			name: 'unit',
			type: 'string',
			description: 'Unit of the distance (default: days).',
			choices: ['days', 'hours', 'minutes'],
		},
	],
	orderedPairs: [['min', 'max']],
});
