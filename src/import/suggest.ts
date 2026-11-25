/**
 * Suggestions an import derives from the NAME of a column: a column called
 * `vorname` should hold first names, not random letters. Names are all a
 * schema says about what a text column means, and a name is never data — which
 * is why this works for every source, including the ones that read no values
 * at all.
 *
 * Deliberately narrow: a rule only fires where the name leaves little doubt.
 * `name` alone is a person in one table and a product in the next, `land` is a
 * country here and a country code there — such columns keep the default of
 * their type, and the user decides.
 *
 * Free of any vscode dependency.
 */

import type { GeneratorConfig } from '../generator/types';

/** What a name suggests: a more precise column type, a generator, or both. */
export interface NameSuggestion {
	type?: string;
	generator?: GeneratorConfig;
}

/**
 * Faker providers by the words of a column name. A rule matches if the name,
 * split into its words, contains every word of one of its alternatives next to
 * each other — `kunde_vorname` is a first name, `vornamenliste` is not.
 */
const FAKER_BY_NAME: [provider: string, alternatives: string[]][] = [
	['first_name', ['first name', 'firstname', 'given name', 'vorname', 'forename']],
	['last_name', ['last name', 'lastname', 'surname', 'family name', 'nachname', 'familienname']],
	['name', ['full name', 'fullname', 'contact name', 'ansprechpartner', 'kontaktperson']],
	['street_address', ['street', 'street address', 'strasse', 'straße', 'address line', 'anschrift']],
	['postcode', ['zip', 'zip code', 'zipcode', 'postcode', 'postal code', 'plz', 'postleitzahl']],
	['city', ['city', 'town', 'stadt', 'ort', 'wohnort']],
	['phone_number', ['phone', 'phone number', 'telephone', 'telefon', 'telefonnummer', 'mobile', 'mobil', 'handy', 'fax']],
	['iban', ['iban']],
	['company', ['company', 'company name', 'firma', 'firmenname', 'unternehmen']],
	['url', ['url', 'website', 'homepage', 'webseite']],
	['user_name', ['username', 'user name', 'login', 'benutzername']],
	['job', ['job title', 'jobtitle', 'beruf', 'berufsbezeichnung']],
];

/** Column types whose values are text — the only ones a faker provider for text fits. */
const TEXT_TYPES = new Set(['string', 'text']);

/**
 * The words of a column name, lower case: split at `_`, `-`, spaces, dots and
 * at the humps of camel case (`firstName`, `PLZOrt` stays one word — a run of
 * capitals is an abbreviation).
 */
export function nameWords(name: string): string[] {
	return name
		.replace(/([a-zäöüß0-9])([A-ZÄÖÜ])/g, '$1 $2')
		.toLowerCase()
		.split(/[^a-zäöüß0-9]+/)
		.filter((word) => word !== '');
}

function containsWords(words: string[], alternative: string): boolean {
	const wanted = alternative.split(' ');
	for (let start = 0; start + wanted.length <= words.length; start++) {
		if (wanted.every((word, offset) => words[start + offset] === word)) {
			return true;
		}
	}
	return false;
}

/**
 * What the name of a column suggests for a column of the given type, or
 * `undefined` for nothing.
 */
export function suggestByName(name: string, type: string): NameSuggestion | undefined {
	const words = nameWords(name);
	if (words.length === 0) {
		return undefined;
	}
	if (TEXT_TYPES.has(type) || type === 'email') {
		if (words.includes('email') || containsWords(words, 'e mail') || words.includes('mail')) {
			// The type has a default generator that writes addresses; no package needed.
			return type === 'email' ? undefined : { type: 'email' };
		}
	}
	if (TEXT_TYPES.has(type)) {
		if (words.includes('uuid') || words.includes('guid')) {
			return { type: 'uuid' };
		}
		for (const [provider, alternatives] of FAKER_BY_NAME) {
			if (alternatives.some((alternative) => containsWords(words, alternative))) {
				return { generator: { id: 'faker', params: { provider } } };
			}
		}
	}
	if (type === 'date' && ['date of birth', 'birth date', 'birthdate', 'birthday', 'dob', 'geburtsdatum', 'geburtstag'].some((alternative) => containsWords(words, alternative))) {
		return { generator: { id: 'faker', params: { provider: 'date_of_birth' } } };
	}
	return undefined;
}

/**
 * Applies what the name suggests to a column that has no generator of its own
 * yet (a source that knows better — a sequence it saw, a value list — has set
 * one, and keeps it).
 */
export function applyNameSuggestion<T extends { name: string; type: string; generator?: GeneratorConfig }>(column: T): T {
	if (column.generator) {
		return column;
	}
	const suggestion = suggestByName(column.name, column.type);
	if (suggestion?.type) {
		column.type = suggestion.type;
	}
	if (suggestion?.generator) {
		column.generator = suggestion.generator;
	}
	return column;
}
