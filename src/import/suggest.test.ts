import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyNameSuggestion, nameWords, suggestByName } from './suggest';
import { findBuiltinGenerator } from '../generator/builtins';

const WORD_CASES: [name: string, expected: string[]][] = [
	['first_name', ['first', 'name']],
	['firstName', ['first', 'name']],
	['Kunden-Nr.', ['kunden', 'nr']],
	['PLZ', ['plz']],
	['straße', ['straße']],
	['e_mail', ['e', 'mail']],
	['shipTo.city', ['ship', 'to', 'city']],
	['', []],
];

for (const [name, expected] of WORD_CASES) {
	test(`nameWords(${JSON.stringify(name)})`, () => {
		assert.deepEqual(nameWords(name), expected);
	});
}

const FAKER_CASES: [name: string, type: string, provider: string | null][] = [
	['vorname', 'string', 'first_name'],
	['kunde_vorname', 'string', 'first_name'],
	['FirstName', 'string', 'first_name'],
	['last_name', 'string', 'last_name'],
	['Nachname', 'string', 'last_name'],
	['ansprechpartner', 'string', 'name'],
	['strasse', 'string', 'street_address'],
	['plz', 'string', 'postcode'],
	['postal_code', 'string', 'postcode'],
	['ort', 'string', 'city'],
	['liefer_stadt', 'string', 'city'],
	['telefon', 'string', 'phone_number'],
	['iban', 'string', 'iban'],
	['firma', 'string', 'company'],
	['homepage', 'text', 'url'],
	['benutzername', 'string', 'user_name'],
	// A name alone says too little.
	['name', 'string', null],
	['bezeichnung', 'string', null],
	['land', 'string', null],
	['status', 'string', null],
	// Part of a longer word is no match.
	['vornamenliste', 'string', null],
	['sortierung', 'string', null],
	// A text provider does not fit a number.
	['plz', 'integer', null],
	['telefon', 'integer', null],
];

for (const [name, type, provider] of FAKER_CASES) {
	test(`${type} column ${JSON.stringify(name)} suggests ${provider ?? 'nothing'}`, () => {
		const suggestion = suggestByName(name, type);
		assert.equal(suggestion?.generator?.params.provider ?? null, provider);
		if (provider) {
			assert.equal(suggestion?.generator?.id, 'faker');
		}
	});
}

test('every suggested generator exists among the built-in ones', () => {
	assert.ok(findBuiltinGenerator('faker'));
});

for (const name of ['email', 'e_mail', 'EMail', 'kontakt_mail']) {
	test(`string column ${JSON.stringify(name)} becomes an email column`, () => {
		assert.deepEqual(suggestByName(name, 'string'), { type: 'email' });
	});
}

test('an email column called email needs no suggestion', () => {
	assert.equal(suggestByName('email', 'email'), undefined);
});

test('a string column called kunden_uuid becomes a uuid column', () => {
	assert.deepEqual(suggestByName('kunden_uuid', 'string'), { type: 'uuid' });
});

test('a date of birth gets the matching provider, other dates none', () => {
	assert.equal(suggestByName('geburtsdatum', 'date')?.generator?.params.provider, 'date_of_birth');
	assert.equal(suggestByName('date_of_birth', 'date')?.generator?.params.provider, 'date_of_birth');
	assert.equal(suggestByName('bestelldatum', 'date'), undefined);
	assert.equal(suggestByName('geburtsdatum', 'string'), undefined);
});

test('applyNameSuggestion leaves a column with a generator alone', () => {
	const column = { name: 'vorname', type: 'string', generator: { id: 'constant', params: { value: 'x' } } };
	assert.deepEqual(applyNameSuggestion(column).generator, { id: 'constant', params: { value: 'x' } });
});

test('applyNameSuggestion sets type and generator', () => {
	assert.deepEqual(applyNameSuggestion({ name: 'email', type: 'string' }), { name: 'email', type: 'email' });
	assert.deepEqual(applyNameSuggestion({ name: 'ort', type: 'string' }), {
		name: 'ort',
		type: 'string',
		generator: { id: 'faker', params: { provider: 'city' } },
	});
});
