import { t, type Locale } from '../i18n/index.js';
import type { PlayPool, PlayState, PoolKind } from '../be/play.js';
import type { DiscoveredPool, NightLosses } from '../be/temporaryState.js';
import { poolOptionValue } from './poolSelection.js';

export interface Choice {
	name: string;
	value: string;
}

export type SpendKind = 'trait' | 'ability';

/**
 * One Trait or Ability a character holds and can spend from, with the section it sits in.
 */
export interface SpendItem {
	kind: SpendKind;
	blockSlug: string;
	name: string;
	label: string;
	section: string;
	held: number;
	spent: number;
	left: number;
}

/**
 * A pool a character holds, with how its temporary points behave.
 */
export interface PoolRef extends DiscoveredPool {
	label: string;
	kind: PoolKind;
	max: number | null;
	permanentSpend: boolean;
}

/**
 * Discord takes at most 25 choices, and a name or a value of at most 100 characters.
 */
const MAX_CHOICES = 25;
const MAX_LENGTH = 100;

const fold = (name: string) => name.trim().toLowerCase();

function clip(text: string): string {
	return text.length <= MAX_LENGTH ? text : `${text.slice(0, MAX_LENGTH - 1)}…`;
}

/**
 * The option value for one Trait or Ability: its kind, its section and its stored name.
 */
export function itemValue(kind: SpendKind, blockSlug: string, name: string): string {
	return `${kind}|${blockSlug}|${name}`;
}

export function parseItemValue(value: string): { kind: SpendKind; blockSlug: string; name: string } | null {
	const first = value.indexOf('|');
	const second = first < 0 ? -1 : value.indexOf('|', first + 1);
	if (first < 0 || second < 0) {
		return null;
	}
	const kind = value.slice(0, first);
	if (kind !== 'trait' && kind !== 'ability') {
		return null;
	}
	return { kind, blockSlug: value.slice(first + 1, second), name: value.slice(second + 1) };
}

function spendItems(state: PlayState): SpendItem[] {
	return state.spend.flatMap((group) =>
		group.rows.map((row) => ({
			kind: group.kind,
			blockSlug: group.block_slug,
			name: row.name,
			label: row.label,
			section: group.title,
			held: row.held,
			spent: row.spent,
			left: row.left,
		}))
	);
}

function matches(item: SpendItem, query: string): boolean {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	const haystack = `${item.label} ${item.name} ${item.section}`.toLowerCase();
	return words.every((word) => haystack.includes(word));
}

/**
 * What `/lose` offers: every Trait or Ability with points left tonight, in the sheet's order, narrowed by what was
 * typed.
 */
export function spendChoices(state: PlayState, query: string, locale: Locale = 'en-US'): Choice[] {
	return spendItems(state)
		.filter((item) => item.left > 0 && matches(item, query))
		.slice(0, MAX_CHOICES)
		.map((item) => ({
			name: clip(t(locale, 'choice.left', { label: item.label, left: item.left, held: item.held, section: item.section })),
			value: itemValue(item.kind, item.blockSlug, item.name).slice(0, MAX_LENGTH),
		}));
}

/**
 * What `/putback` offers: every Trait or Ability with something spent tonight.
 */
export function putBackChoices(state: PlayState, query: string, locale: Locale = 'en-US'): Choice[] {
	return spendItems(state)
		.filter((item) => item.spent > 0 && matches(item, query))
		.slice(0, MAX_CHOICES)
		.map((item) => ({
			name: clip(t(locale, 'choice.spent', { label: item.label, spent: item.spent, section: item.section })),
			value: itemValue(item.kind, item.blockSlug, item.name).slice(0, MAX_LENGTH),
		}));
}

/**
 * The Trait or Ability an option value names, matched without regard to case. A value Discord cut at its length limit
 * is matched by its start. Text typed in place of a choice finds the one entry whose name it spells out.
 */
export function findSpendItem(state: PlayState, value: string): SpendItem | null {
	const items = spendItems(state);
	const parsed = parseItemValue(value);
	if (parsed === null) {
		const typed = items.filter((item) => fold(item.name) === fold(value) || fold(item.label) === fold(value));
		return typed.length === 1 ? typed[0]! : null;
	}
	const exact = items.find((item) => item.kind === parsed.kind && item.blockSlug === parsed.blockSlug && fold(item.name) === fold(parsed.name));
	if (exact) {
		return exact;
	}
	if (value.length >= MAX_LENGTH) {
		return items.find((item) => itemValue(item.kind, item.blockSlug, item.name).startsWith(value)) ?? null;
	}
	return null;
}

/**
 * How much of one Trait or Ability is left tonight, from the losses the site answered with.
 */
export function leftAfter(item: SpendItem, losses: NightLosses): { held: number; left: number } {
	const wanted = fold(item.name);
	let spent = 0;
	if (item.kind === 'ability') {
		for (const loss of losses.expended_abilities) {
			if (loss.block_slug === item.blockSlug && fold(loss.name) === wanted) {
				spent += Math.max(1, Math.trunc(loss.levels) || 1);
			}
		}
	} else {
		spent = losses.lost_traits.filter((loss) => loss.block_slug === item.blockSlug && fold(loss.name) === wanted).length;
	}
	return { held: item.held, left: Math.max(0, item.held - spent) };
}

function toRef(pool: PlayPool): PoolRef {
	return {
		blockSlug: pool.block_slug,
		poolName: pool.name,
		label: pool.label,
		permanent: pool.permanent,
		temporary: pool.temporary,
		kind: pool.kind,
		max: pool.max,
		permanentSpend: pool.permanent_spend,
	};
}

/**
 * The pools `/spend` and `/regain` can move: every one but a pool with no temporary points.
 */
export function playablePools(state: PlayState): PoolRef[] {
	return state.pools.filter((pool) => pool.kind !== 'rating_only').map(toRef);
}

/**
 * The pools `/spend permanent:true` can lower: those the books spend permanently, with a rating left to give up.
 */
export function permanentPools(state: PlayState): PoolRef[] {
	return playablePools(state).filter((pool) => pool.permanentSpend && pool.permanent > 0);
}

/**
 * What a pool picker offers: each pool with how it stands, narrowed by what was typed.
 */
export function poolChoices(pools: PoolRef[], query: string, locale: Locale = 'en-US'): Choice[] {
	const lowered = query.toLowerCase();
	return pools
		.filter((pool) => `${pool.label} ${pool.poolName}`.toLowerCase().includes(lowered))
		.slice(0, MAX_CHOICES)
		.map((pool) => ({
			name: clip(
				pool.kind === 'accumulates'
					? t(locale, 'choice.poolBuild', { label: pool.label, temporary: pool.temporary })
					: t(locale, 'choice.pool', { label: pool.label, temporary: pool.temporary, permanent: pool.permanent })
			),
			value: poolOptionValue(pool).slice(0, MAX_LENGTH),
		}));
}
