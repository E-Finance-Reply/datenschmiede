import { GeneratorBase } from '../base';
import { GeneratorConfig, GeneratorContext, GeneratorIssue } from '../types';

/**
 * Built-in generator: the value of a column of the record a foreign key points
 * at — the product's price on the order line, the customer's country on the
 * order. Not drawn but read: row for row exactly the referenced record's value
 * (a join over the foreign key), so it always fits the key next to it. A record
 * whose foreign key is empty gets no value.
 *
 * `fk` names a foreign key column of the own table; `column` then offers the
 * columns of the table that key points at (see boundReferenceValue). Across
 * several foreign keys in a row there is `ctx.related("a.b", …)` in a custom
 * generator. Python counterpart: gen_related in python/generate.py, which uses
 * the same join as `ctx.related`.
 */
class RelatedGenerator extends GeneratorBase {
	constructor() {
		super({
			id: 'related',
			name: 'Related Value',
			description:
				'The value of a column of the record a foreign key points at, row for row — e.g. the price of the product on an order line. Read, not drawn, so it always fits the key next to it.',
			displayTemplate: '{fk} → {column}',
			parameters: [
				{ name: 'fk', type: 'own_column', description: 'Foreign key column of this table that leads to the record.', required: true },
				{ name: 'column', type: 'column', description: 'Column of the referenced table whose value is taken over.', required: true },
			],
		});
	}

	public override validate(config: GeneratorConfig, ctx: GeneratorContext): GeneratorIssue[] {
		const issues = super.validate(config, ctx);
		const fk = (config.params.fk ?? '').trim();
		// The column exists (checked by the base class) but is no foreign key:
		// there is nothing to follow.
		if (issues.length === 0 && fk !== '' && !(fk in ctx.ownForeignKeys)) {
			issues.push({ kind: 'gen-param-invalid', paramName: 'fk', detail: fk });
		}
		return issues;
	}
}

export const relatedGenerator = new RelatedGenerator();
