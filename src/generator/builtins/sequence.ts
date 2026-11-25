import { GeneratorBase } from '../base';
import { GeneratorConfig, GeneratorContext } from '../types';

/**
 * Built-in generator: a running number — `start`, `start + step`, … — as a
 * plain number or set into a pattern, in which a run of `#` marks the digits:
 * `K-######` gives `K-000001`, `K-000002`, … (a number longer than its run is
 * written out in full, never cut).
 *
 * `restart_by` names a column of the same table: the numbering then starts
 * again for every distinct value there — with the foreign key to the order,
 * that is the position 1, 2, 3 … within each order.
 *
 * The digit marker is `#` and not a `{…}` form on purpose: braces in a
 * parameter value name a column (see paramTemplateColumns). So a pattern may
 * mix both — `{year}-####` numbers per year, without any further setting.
 * Python counterpart: gen_sequence in python/generate.py.
 */
class SequenceGenerator extends GeneratorBase {
	constructor() {
		super({
			id: 'sequence',
			name: 'Sequence',
			description:
				'A running number, optionally set into a pattern ("K-######" gives K-000001, K-000002, …) and optionally restarting for every value of another column (the position within an order).',
			parameters: [
				{ name: 'start', type: 'integer', description: 'First number (default 1).', placeholder: '1' },
				{ name: 'step', type: 'integer', description: 'Distance between two numbers (default 1).', placeholder: '1' },
				{
					name: 'pattern',
					type: 'string',
					description: 'Text the number is set into; a run of # marks its digits, padded with zeros: "K-######".',
					placeholder: 'K-######',
				},
				{
					name: 'restart_by',
					type: 'own_column',
					description: 'Column of this table: the numbering starts again for each of its values.',
				},
			],
		});
	}

	public override displayString(config: GeneratorConfig, _ctx: GeneratorContext): string {
		const value = (name: string) => (config.params[name] ?? '').trim();
		// The pattern is shown raw: it may hold `{column}` placeholders, which
		// must not be mistaken for parameter placeholders of a display template.
		const parts = [value('pattern') || `${value('start') || '1'}, ${Number(value('start') || '1') + Number(value('step') || '1')}, …`];
		if (value('restart_by')) {
			parts.push(`↻ ${value('restart_by')}`);
		}
		return `${this.name}: ${parts.join(' ')}`;
	}
}

export const sequenceGenerator = new SequenceGenerator();
