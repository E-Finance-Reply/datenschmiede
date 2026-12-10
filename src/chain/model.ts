/**
 * Data model of a `.tdchain` link chain.
 *
 * A chain describes a sequence of records that belong together across several
 * tables — "an account that is private → a transfer above 10,000 → an account
 * abroad". It is a file of its own, defined once and referenced by name from
 * every project that wants such records created (see ProjectChain in
 * project/model.ts): the chain says WHAT belongs together, the project how
 * often it is created.
 *
 * As with table/model.ts this is the "truth" the chain editor works with; the
 * extension host builds it from the document's TOML text (see chain/toml.ts)
 * and serializes it back to TOML after every change.
 */

import { FkCondition } from '../table/model';

/**
 * The foreign key that joins a step of a chain to the step before it. It
 * belongs to one of the two tables and points at the other — which of them
 * carries it decides the direction: the record of the carrying table points at
 * the record of the other step.
 */
export interface ChainLink {
	/** Logical identity (`schema.name`) of the table that carries the foreign key column. */
	table: string;
	/** Name of the foreign key column in that table. */
	column: string;
}

/**
 * One step of a chain: a record of `table` that meets `conditions`, joined to
 * the record of the step before by `link`.
 */
export interface ChainStep {
	/** Logical identity (`schema.name`) of the table the step's record belongs to. */
	table: string;
	/** How the step is joined to the one before; absent on the first step. */
	link?: ChainLink;
	/** What the step's record has to meet — written and read like the conditions of a foreign key (see FkCondition). */
	conditions: FkCondition[];
}

/**
 * A complete `.tdchain` chain of linked records. A run creates one record per
 * step for every chain a project asks for, each meeting the conditions of its
 * step and joined to exactly the records of the steps next to it (see
 * buildChainGroups in project/chains.ts and Runner.link_records in
 * python/generate.py).
 */
export interface Chain {
	/** What projects refer to the chain by; where it is empty the file name stands in (see chainNameOf). */
	name: string;
	/** Markdown text shown in the editor and in the tooltip of the sidebar. */
	description: string;
	steps: ChainStep[];
}

/** A blank step (used by the chain editor's "add step"). */
export function createChainStep(table = ''): ChainStep {
	return { table, conditions: [] };
}

/**
 * A blank chain, used when a new `.tdchain` file is created. It starts with
 * its first step: there is no chain without one.
 */
export function createEmptyChain(name = ''): Chain {
	return { name, description: '', steps: [createChainStep()] };
}

/** The name a chain file has while the chain in it carries none: the file name without its extension. */
export function chainFileName(relativePath: string): string {
	return relativePath.replace(/^.*[\\/]/, '').replace(/\.tdchain$/i, '');
}

/**
 * The name a chain is referenced by: its own, or the name of its file where it
 * has none — so that a file is usable as soon as it exists, like a lookup list.
 */
export function chainNameOf(chain: Pick<Chain, 'name'>, relativePath: string): string {
	return (chain.name ?? '').trim() || chainFileName(relativePath);
}
