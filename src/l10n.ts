/**
 * Translation for the code that runs with and without VS Code.
 *
 * The checks and the plan building are shared by the extension host and the
 * command line (src/cli). Their messages go through `l10n.t(...)`: inside
 * VS Code that is `vscode.l10n.t` (see useTranslator in extension.ts), on the
 * command line the German bundle read from disk, and in a test the English
 * text as written. The object is called `l10n` on purpose: the manifest check
 * finds every text by a call of `l10n.t` and asks for its German entry.
 */

/** One value for a `{0}` placeholder. */
export type TranslateArg = string | number | boolean;

/** Translates a message and fills in its positional placeholders — the shape of `vscode.l10n.t`. */
export type Translate = (message: string, ...args: TranslateArg[]) => string;

/** Replaces `{0}`, `{1}`, … by the arguments; a placeholder without an argument stays as written. */
export function formatMessage(message: string, args: TranslateArg[]): string {
	if (args.length === 0) {
		return message;
	}
	return message.replace(/\{(\d+)\}/g, (placeholder, index: string) => {
		const value = args[Number(index)];
		return value === undefined ? placeholder : String(value);
	});
}

let translate: Translate = (message, ...args) => formatMessage(message, args);

/** Replaces the translator; without a call, texts stay English. */
export function useTranslator(next: Translate): void {
	translate = next;
}

/** A translator that looks texts up in a bundle (`l10n/bundle.l10n.<lang>.json`) and falls back to the English text. */
export function bundleTranslator(bundle: Record<string, unknown>): Translate {
	return (message, ...args) => {
		const translated = bundle[message];
		return formatMessage(typeof translated === 'string' ? translated : message, args);
	};
}

export const l10n = {
	/** Translates a message; see {@link Translate}. */
	t(message: string, ...args: TranslateArg[]): string {
		return translate(message, ...args);
	},
};
