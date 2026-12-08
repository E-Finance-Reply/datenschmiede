import { GeneratorBase } from '../base';
import { GeneratorConfig, GeneratorContext, GeneratorIssue, RequiredRefs, emptyRequiredRefs } from '../types';
import { fkConditionText } from '../../table/model';

/**
 * The default generator for resolving an FK column's foreign key relationship:
 * draws values from the referenced column of the referenced table (the column's
 * own fk_table/fk_column — hence no parameters of its own), among the records
 * that meet the column's conditions if it has any (fk_conditions) — of which a
 * run creates more in the referenced table where the column asks for that
 * (fk_additional_records). A table's *driving* FK column additionally
 * determines, together with the project's cardinality, how many records are
 * created per referenced record (see python/generate.py) — which a foreign key
 * that is filled in afterwards (fk_deferred) never is.
 *
 * It is assigned automatically when the FK checkbox is ticked and is selectable
 * on FK columns only (see media/table.js).
 */
class ForeignKeyGenerator extends GeneratorBase {
	constructor() {
		super({
			id: 'foreign-key',
			name: 'Foreign Key',
			description: 'Resolves the foreign key relationship: draws values from the referenced column of the referenced table.',
			parameters: [],
		});
	}

	public override displayString(_config: GeneratorConfig, ctx: GeneratorContext): string {
		const table = ctx.fkTable.trim();
		const column = ctx.fkColumn.trim();
		const conditions = (ctx.fkConditions ?? []).map(fkConditionText);
		// "+25": the records that meet the conditions and are created on top.
		const additional = conditions.length > 0 && (ctx.fkAdditionalRecords ?? '').trim() !== '' ? `; +${(ctx.fkAdditionalRecords ?? '').trim()}` : '';
		// A dashed arrow for a foreign key that is filled in afterwards (see Column.fkDeferred).
		const arrow = ctx.fkDeferred === true ? '⇢' : '→';
		return `FK ${arrow} ${table || '?'}.${column || '?'}${conditions.length > 0 ? ` (${conditions.join(', ')}${additional})` : ''}`;
	}

	public override validate(_config: GeneratorConfig, _ctx: GeneratorContext): GeneratorIssue[] {
		// The referenced table/column is already checked by the column's own FK
		// validation (table/validation.ts) — no duplicate message here.
		return [];
	}

	public override requiredRefs(_config: GeneratorConfig, ctx: GeneratorContext): RequiredRefs {
		const refs = emptyRequiredRefs();
		const table = ctx.fkTable.trim();
		if (table) {
			refs.tables.push(table);
			const column = ctx.fkColumn.trim();
			if (column) {
				refs.columns.push({ table, column });
			}
			// The columns its conditions look at are read from the same table.
			for (const condition of ctx.fkConditions ?? []) {
				const name = condition.column.trim();
				if (name && !refs.columns.some((ref) => ref.table === table && ref.column === name)) {
					refs.columns.push({ table, column: name });
				}
			}
		}
		return refs;
	}
}

export const foreignKeyGenerator = new ForeignKeyGenerator();
