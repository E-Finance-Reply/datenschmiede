import * as path from 'path';
import { runCli } from './cli';

// Entry point of `dist/cli.js`. Nothing but the connection to the process:
// what a call does lives in cli.ts, where a test can reach it.

const interrupt = new AbortController();
// The first Ctrl+C stops the run and lets it clean up; the default behaviour
// would end this process and leave the runner and its temporary files behind.
process.once('SIGINT', () => interrupt.abort());
// A reader that has seen enough (`| head`) closes the pipe: that ends the
// output, and is no error to report.
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
	if (error.code === 'EPIPE') {
		process.exit(0);
	}
	throw error;
});

runCli(process.argv.slice(2), {
	// dist/cli.js lies one folder below the root of the extension.
	extensionRoot: path.resolve(__dirname, '..'),
	cwd: process.cwd(),
	env: process.env,
	platform: process.platform,
	locale: Intl.DateTimeFormat().resolvedOptions().locale,
	out: (line) => process.stdout.write(`${line}\n`),
	err: (line) => process.stderr.write(`${line}\n`),
	signal: interrupt.signal,
}).then(
	(code) => {
		// Not process.exit(): output still in the pipe would be cut off.
		process.exitCode = code;
	},
	(error: unknown) => {
		process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
		process.exitCode = 1;
	},
);
