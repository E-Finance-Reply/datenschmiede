import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { formatTableIssueMessage } from './diagnosticMessages';
import { bundleTranslator, formatMessage, l10n, useTranslator } from './l10n';

// The translator shared by the editor and the command line.

const english = () => useTranslator((message, ...args) => formatMessage(message, args));

test('placeholders are filled by position, and one without a value stays as written', () => {
	assert.equal(formatMessage('{0} of {1}, again {0}', ['a', 2]), 'a of 2, again a');
	assert.equal(formatMessage('{0} and {1}', ['a']), 'a and {1}');
	assert.equal(formatMessage('{name} and {}', ['a']), '{name} and {}');
	// Without arguments the text is not touched at all: "{0}" may be meant literally.
	assert.equal(formatMessage('use {0}', []), 'use {0}');
});

test('without a translator texts stay English', () => {
	english();
	assert.equal(l10n.t('Row {0} has no weight.', 3), 'Row 3 has no weight.');
});

test('a bundle translates what it knows and leaves the rest as written', () => {
	// Held in constants: a text written into the call would have to be in the German bundle (see the manifest check).
	const unknown = 'Unknown text {0}';
	const noText = 'broken';
	try {
		useTranslator(bundleTranslator({ 'Row {0} has no weight.': 'Zeile {0} hat kein Gewicht.', [noText]: 5 }));
		assert.equal(l10n.t('Row {0} has no weight.', 3), 'Zeile 3 hat kein Gewicht.');
		assert.equal(l10n.t(unknown, 'x'), 'Unknown text x');
		assert.equal(l10n.t(noText), 'broken');
	} finally {
		english();
	}
});

test('the messages of the checks come from the German bundle of the editor', () => {
	const bundle = JSON.parse(readFileSync('l10n/bundle.l10n.de.json', 'utf8')) as Record<string, unknown>;
	try {
		useTranslator(bundleTranslator(bundle));
		assert.equal(
			formatTableIssueMessage({ columnIndex: 0, columnName: 'land', kind: 'fk-missing-table' }),
			'Fremdschlüssel-Spalte „land“ hat keine referenzierte Tabelle ausgewählt.',
		);
	} finally {
		english();
	}
});
