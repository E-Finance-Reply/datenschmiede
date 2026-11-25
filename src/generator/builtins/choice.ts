import { GeneratorBase } from '../base';
import { GeneratorConfig, GeneratorContext, GeneratorIssue, hasParamTemplate, splitList } from '../types';

/**
 * Built-in generator: one of a few fixed values per record, written right into
 * the column — `new, paid, shipped` — optionally with a weight each. It is the
 * lookup list for the case that does not deserve a file of its own: one
 * column, a handful of values, used in one place. Several columns that have to
 * fit together (a country and its currency) need a lookup list, which draws
 * one row for all of them.
 *
 * Values and weights are two comma-separated texts rather than lists: a
 * generator's parameters are stored as strings (see GeneratorConfig). A comma
 * inside a value is written `\,`. Python counterpart: gen_choice in
 * python/generate.py.
 */
class ChoiceGenerator extends GeneratorBase {
	constructor() {
		super({
			id: 'choice',
			name: 'Choice',
			description:
				'One of a few fixed values per record, optionally weighted — for a handful of values that do not deserve a lookup list of their own.',
			displayTemplate: '{values}',
			parameters: [
				{
					name: 'values',
					type: 'string',
					description: 'The values, separated by commas (a comma inside a value is written "\\,").',
					required: true,
					placeholder: 'new, paid, shipped',
				},
				{
					name: 'weights',
					type: 'string',
					description: 'One weight per value, separated by commas; without weights every value is equally likely.',
					placeholder: '60, 30, 10',
				},
			],
		});
	}

	public override validate(config: GeneratorConfig, ctx: GeneratorContext): GeneratorIssue[] {
		const issues = super.validate(config, ctx);
		const values = (config.params.values ?? '').trim();
		const weights = (config.params.weights ?? '').trim();
		if (issues.length > 0 || hasParamTemplate(values) || hasParamTemplate(weights)) {
			return issues;
		}
		if (values !== '' && splitList(values).length === 0) {
			// Nothing but commas: there is no value to draw.
			issues.push({ kind: 'gen-param-invalid', paramName: 'values', detail: values });
		}
		if (weights !== '') {
			const list = splitList(weights);
			const numeric = list.every((weight) => /^\d+([.,]\d+)?$/.test(weight));
			// One weight per value, none negative, and not all of them zero.
			const usable = numeric && list.length === splitList(values).length && list.some((weight) => Number(weight.replace(',', '.')) > 0);
			if (!usable) {
				issues.push({ kind: 'gen-param-invalid', paramName: 'weights', detail: weights });
			}
		}
		return issues;
	}
}

export const choiceGenerator = new ChoiceGenerator();
