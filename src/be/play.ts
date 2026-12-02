import { callBe } from './client.js';
import { createTtlCache } from '../lib/ttlCache.js';
import type { Connection, NightLosses, Wounds } from './temporaryState.js';

export type PoolKind = 'ordinary' | 'rating_only' | 'accumulates';

export interface PlayPool {
	block_slug: string;
	name: string;
	label: string;
	permanent: number;
	temporary: number;
	kind: PoolKind;
	max: number | null;
	permanent_spend: boolean;
}

export interface PlaySpendRow {
	name: string;
	label: string;
	held: number;
	spent: number;
	left: number;
}

export interface PlaySpendGroup {
	block_slug: string;
	title: string;
	kind: 'trait' | 'ability';
	rows: PlaySpendRow[];
}

/**
 * What a character can do at the table, as the chronicle's site works it out: the one answer behind `/status`,
 * `/spend`, `/regain`, `/lose` and `/putback`.
 */
export interface PlayState {
	character: { id: number; name: string; is_npc: boolean };
	pools: PlayPool[];
	spend: PlaySpendGroup[];
	wounds: Wounds;
	health_levels: number | null;
	losses: NightLosses;
	xp: { unspent: number; waiting: number };
}

/**
 * Everything one read of a character's play state needs: who is asking, of which chronicle, about whom.
 */
export interface PlayContext {
	connection: Connection;
	secret: Buffer;
	discordUserId: string;
	characterId: number;
}

/**
 * How long a read is kept. A command box asks for its choices on every key, and a read is only ever a little stale: the
 * site refuses whatever the sheet cannot back.
 */
export const PLAY_MEMO_MS = 15_000;

function memoKey(ctx: PlayContext): string {
	return `${ctx.connection.be_connection_id}:${ctx.discordUserId}:${ctx.characterId}`;
}

/**
 * Reads play states through a short memo, one entry for each chronicle connection, Discord user and character. A read
 * that fails is never kept.
 */
export function createPlayStore(fetchState: (ctx: PlayContext) => Promise<PlayState>, ttlMs: number) {
	const cache = createTtlCache<PlayState>(ttlMs);
	return {
		async load(ctx: PlayContext, now: number = Date.now(), options: { fresh?: boolean } = {}): Promise<PlayState> {
			if (!options.fresh) {
				const kept = cache.get(memoKey(ctx), now);
				if (kept !== undefined) {
					return kept;
				}
			}
			const state = await fetchState(ctx);
			cache.set(memoKey(ctx), state, now);
			return state;
		},
		forget(ctx: PlayContext): void {
			cache.delete(memoKey(ctx));
		},
	};
}

/**
 * One call for a character's play state, signed as the Discord user asking.
 */
export async function fetchPlayState(ctx: PlayContext): Promise<PlayState> {
	return callBe<PlayState>(ctx.connection.rest_root, {
		method: 'GET',
		route: `/be/v1/${ctx.connection.game_slug}/characters/${ctx.characterId}/play`,
		signedAs: { connectionId: String(ctx.connection.be_connection_id), secret: ctx.secret, discordUserId: ctx.discordUserId },
	});
}

const store = createPlayStore(fetchPlayState, PLAY_MEMO_MS);

/**
 * A character's play state, kept for a few seconds so a run of autocompletes makes one call.
 */
export function loadPlayState(ctx: PlayContext, options: { fresh?: boolean } = {}): Promise<PlayState> {
	return store.load(ctx, Date.now(), options);
}

/**
 * Drops what is kept for a character, after something this bot wrote changed it.
 */
export function forgetPlayState(ctx: PlayContext): void {
	store.forget(ctx);
}

/**
 * Puts back the latest point of a Trait or level of an Ability spent tonight.
 */
export async function undoNightLoss(
	ctx: PlayContext,
	kind: 'trait' | 'ability',
	blockSlug: string,
	name: string
): Promise<NightLosses> {
	return callBe<NightLosses>(ctx.connection.rest_root, {
		method: 'POST',
		route: `/be/v1/${ctx.connection.game_slug}/characters/${ctx.characterId}/night-losses/undo`,
		body: { kind, block_slug: blockSlug, name },
		signedAs: { connectionId: String(ctx.connection.be_connection_id), secret: ctx.secret, discordUserId: ctx.discordUserId },
	});
}

export type PermanentSpendResult =
	| { applied: true; waiting: false; permanent: number; temporary: number }
	| { applied: false; waiting: true; change_id: number };

/**
 * Spends one permanent point of a pool the books spend that way: now, or waiting for a Storyteller.
 */
export async function spendPermanentPoint(
	ctx: PlayContext,
	blockSlug: string,
	poolName: string,
	reason: string
): Promise<PermanentSpendResult> {
	return callBe<PermanentSpendResult>(ctx.connection.rest_root, {
		method: 'POST',
		route: `/be/v1/${ctx.connection.game_slug}/characters/${ctx.characterId}/permanent/pool`,
		body: { block_slug: blockSlug, pool_name: poolName, reason },
		signedAs: { connectionId: String(ctx.connection.be_connection_id), secret: ctx.secret, discordUserId: ctx.discordUserId },
	});
}
