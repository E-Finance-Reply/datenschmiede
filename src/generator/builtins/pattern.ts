import { GeneratorBase } from '../base';

/**
 * Built-in generator: random text of a fixed shape — a mask in which `#` is a
 * digit, `?` an upper-case letter and `*` either of them, everything else
 * stands as written: `??-####` gives `KX-4821`, `INV-*****` gives `INV-7Q0ZM`.
 * A backslash takes the meaning from the character after it (`\#` is a `#`).
 *
 * Deliberately not regular expressions: their braces would collide with
 * `{column}` placeholders, and a mask says what an identifier looks like more
 * directly. Python counterpart: gen_pattern in python/generate.py.
 */
export const patternGenerator = new GeneratorBase({
	id: 'pattern',
	name: 'Pattern',
	description:
		'Random text of a fixed shape: in the mask "#" is a digit, "?" an upper-case letter, "*" either of them — "??-####" gives e.g. KX-4821.',
	displayTemplate: '{mask}',
	parameters: [
		{
			name: 'mask',
			type: 'string',
			description: 'The shape: # digit, ? letter, * letter or digit, \\ before a character writes it as it is.',
			required: true,
			placeholder: '??-####',
		},
	],
});
