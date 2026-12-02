import type { DiscoveredPool } from '../be/temporaryState.js';

export type PoolSelection<T extends DiscoveredPool = DiscoveredPool> =
	| { kind: 'ok'; pool: T }
	| { kind: 'none' }
	| { kind: 'ambiguous'; pools: T[] }
	| { kind: 'notFound' };

/**
 * The autocomplete option value for one of a character's pools - carries the real block slug, never
 * just the pool's display name, since two blocks could in principle hold a same-named pool.
 */
export function poolOptionValue(pool: DiscoveredPool): string {
	return `${pool.blockSlug}:${pool.poolName}`;
}

function findByOptionValue<T extends DiscoveredPool>(pools: T[], value: string): T | undefined {
	const chosen = pools.find((pool) => poolOptionValue(pool) === value);
	if (chosen) {
		return chosen;
	}
	const typed = value.trim().toLowerCase();
	const named = pools.filter(
		(pool) => pool.poolName.toLowerCase() === typed || (pool as { label?: string }).label?.toLowerCase() === typed
	);
	return named.length === 1 ? named[0] : undefined;
}

/**
 * Up to 25 of a character's pools whose name contains the autocomplete query, case-insensitive.
 */
export function matchingPools(pools: DiscoveredPool[], query: string): DiscoveredPool[] {
	const lowered = query.toLowerCase();
	return pools.filter((pool) => pool.poolName.toLowerCase().includes(lowered)).slice(0, 25);
}

/**
 * Resolves which pool `/spend` or `/regain` should act on: the one named by `optionValue` when one
 * is given; otherwise the character's only pool when it holds exactly one; `none` when it holds
 * none at all; `ambiguous` when it holds several and none was named.
 */
export function resolvePoolSelection<T extends DiscoveredPool>(pools: T[], optionValue: string | null): PoolSelection<T> {
	if (optionValue !== null) {
		const pool = findByOptionValue(pools, optionValue);
		return pool ? { kind: 'ok', pool } : { kind: 'notFound' };
	}
	if (pools.length === 0) {
		return { kind: 'none' };
	}
	if (pools.length === 1) {
		return { kind: 'ok', pool: pools[0]! };
	}
	return { kind: 'ambiguous', pools };
}
