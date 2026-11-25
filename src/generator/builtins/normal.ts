import { GeneratorBase } from '../base';
import { GeneratorConfig, GeneratorContext, GeneratorIssue, hasParamTemplate } from '../types';

/**
 * Built-in generator: normally distributed numbers around `mean` — most values
 * close to it, few far away, the way measured quantities (a basket value, a
 * weight, a duration) usually spread. With `min`/`max` no value lies outside:
 * a value that would is drawn again rather than set onto the bound, where
 * values would otherwise pile up. Python counterpart: gen_normal in
 * python/generate.py.
 */
class NormalGenerator extends GeneratorBase {
	constructor() {
		super({
			id: 'normal',
			name: 'Normal Distribution',
			description:
				'Normally distributed numbers around a mean: most values close to it, few far away. Optionally limited to a range, without piling values up on its bounds.',
			displayTemplate: 'μ {mean}, σ {stddev}',
			parameters: [
				{ name: 'mean', type: 'float', description: 'The value in the middle.', required: true, placeholder: '100' },
				{
					name: 'stddev',
					type: 'float',
					description: 'Standard deviation: about two thirds of the values lie within mean ± this distance.',
					required: true,
					placeholder: '15',
				},
				{ name: 'min', type: 'float', description: 'Smallest value allowed (optional).' },
				{ name: 'max', type: 'float', description: 'Largest value allowed (optional).' },
				{
					name: 'decimals',
					type: 'integer',
					description: 'Decimal places to round to (default 2; whole numbers for an integer column).',
					placeholder: '2',
				},
			],
			orderedPairs: [['min', 'max']],
		});
	}

	public override validate(config: GeneratorConfig, ctx: GeneratorContext): GeneratorIssue[] {
		const issues = super.validate(config, ctx);
		const stddev = (config.params.stddev ?? '').trim();
		if (issues.length === 0 && stddev !== '' && !hasParamTemplate(stddev) && Number(stddev.replace(',', '.')) < 0) {
			issues.push({ kind: 'gen-param-invalid', paramName: 'stddev', detail: stddev });
		}
		return issues;
	}
}

export const normalGenerator = new NormalGenerator();
