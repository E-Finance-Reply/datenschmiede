import { GeneratorBase, GeneratorSpec } from '../base';
import { GeneratorConfig, GeneratorContext, GeneratorIssue, hasParamTemplate } from '../types';
import { isRelativeMoment, parseDateTimeText, parseTimeText } from '../../dateText';

/** What a range generator draws: whole days, moments, or times of day. */
type RangeKind = 'date' | 'datetime' | 'time';

/**
 * `true` if a bound of a range can be read: a fixed date (with a time of day
 * only where the range is one of moments), a fixed time of day, or — for dates
 * and moments — `today`/`now` with an optional shift such as `today-90d`.
 */
function isRangeBound(value: string, kind: RangeKind): boolean {
	if (kind === 'time') {
		return parseTimeText(value) !== null;
	}
	if (isRelativeMoment(value)) {
		return true;
	}
	const fixed = parseDateTimeText(value);
	return fixed !== null && (kind === 'datetime' || fixed.endsWith('T00:00:00'));
}

/**
 * Built-in generators: uniformly distributed dates, moments or times of day
 * between `min` and `max` (both inclusive). There is one per data type rather
 * than one for all three, because a parameter's type decides which control
 * the parameter dialog shows — a date picker, a date-and-time picker or a time
 * picker.
 *
 * A bound of a date or moment may also be relative: `today`, `now`, or one of
 * them moved by days (d), weeks (w), months (m), years (y) or hours (h) —
 * `today-90d` to `today` is "the last ninety days". Relative means relative to
 * the project's reference date if it has one, otherwise to the day of the run.
 * Python counterpart: gen_date_range, gen_datetime_range and gen_time_range in
 * python/generate.py.
 */
class RangeGenerator extends GeneratorBase {
	constructor(
		private readonly kind: RangeKind,
		spec: GeneratorSpec,
	) {
		super({ ...spec, displayTemplate: '{min} … {max}' });
	}

	public override validate(config: GeneratorConfig, ctx: GeneratorContext): GeneratorIssue[] {
		const issues = super.validate(config, ctx);
		for (const name of ['min', 'max']) {
			const value = (config.params[name] ?? '').trim();
			// A `{column}` template is one value per record — only the run knows it.
			if (value !== '' && !hasParamTemplate(value) && !isRangeBound(value, this.kind)) {
				issues.push({ kind: 'gen-param-invalid', paramName: name, detail: value });
			}
		}
		return issues;
	}
}

const RELATIVE_HINT = ' Also "today" or "now", optionally shifted: "today-90d", "today+1y", "now-12h" (d, w, m, y, h).';

export const dateRangeGenerator = new RangeGenerator('date', {
	id: 'date-range',
	name: 'Date Range',
	description:
		'Uniformly distributed dates between min and max (both inclusive). A bound may be relative to today (or to the reference date of the project), e.g. "today-90d".',
	parameters: [
		{ name: 'min', type: 'date', description: `Earliest date.${RELATIVE_HINT}`, required: true, placeholder: 'today-1y', atMost: 'max' },
		{ name: 'max', type: 'date', description: `Latest date.${RELATIVE_HINT}`, required: true, placeholder: 'today' },
		{ name: 'business_days', type: 'boolean', description: 'Only Monday to Friday.' },
	],
});

export const datetimeRangeGenerator = new RangeGenerator('datetime', {
	id: 'datetime-range',
	name: 'Timestamp Range',
	description:
		'Uniformly distributed timestamps (to the second) between min and max. A bound may be relative to now (or to the reference date of the project), e.g. "now-12h".',
	parameters: [
		{ name: 'min', type: 'datetime', description: `Earliest moment.${RELATIVE_HINT}`, required: true, placeholder: 'now-30d', atMost: 'max' },
		{ name: 'max', type: 'datetime', description: `Latest moment.${RELATIVE_HINT}`, required: true, placeholder: 'now' },
	],
});

export const timeRangeGenerator = new RangeGenerator('time', {
	id: 'time-range',
	name: 'Time Range',
	description: 'Uniformly distributed times of day (to the second) between min and max, e.g. office hours from 08:00 to 17:00.',
	parameters: [
		{ name: 'min', type: 'time', description: 'Earliest time of day, e.g. "08:00".', required: true, placeholder: '08:00', atMost: 'max' },
		{ name: 'max', type: 'time', description: 'Latest time of day, e.g. "17:00".', required: true, placeholder: '17:00' },
	],
});
