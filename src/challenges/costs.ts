import type { Outcome, Side } from './engine.js';
import { loadPlayState, type PlayContext, type PlayState } from '../be/play.js';
import { t, type Locale } from '../i18n/index.js';
import {
	addNightLoss,
	clearNightLosses,
	fetchCharacterRaw,
	readNightLosses,
	takeWound,
	healWound,
	type Connection,
	type WoundType,
} from '../be/temporaryState.js';

export interface TraitLocation {
	trait: string;
	blockSlug: string;
}

export interface CharacterSide {
	characterId: number;
	discordUserId: string;
}

export interface WoundResult {
	type: WoundType;
	amount: number;
	armor: number;
}

export interface CostTarget {
	/** Null for a side with no BE character at all - a Narrator claiming a difficulty count in `/static`, say. */
	challenger: CharacterSide | null;
	defender: CharacterSide | null;
	reason: string;
	/** Where each possible bid Trait name lives on a sheet - resolved by the Discord layer at claim time. */
	traitLocations: TraitLocation[];
	/** Which of a side's used retest sources are Abilities, with the block they live on. */
	abilityLocations: TraitLocation[];
	wound?: WoundResult;
}

export interface AppliedCost {
	side: Side;
	kind: 'trait_lost' | 'ability_expended' | 'wound';
	payload: Record<string, unknown>;
	/** True when this side has no BE character - recorded for the bot's own tracking only, never sent to BE. */
	noCharacter?: boolean;
}

function locate(locations: TraitLocation[], name: string): TraitLocation | undefined {
	return locations.find((location) => location.trait === name);
}

function characterFor(target: CostTarget, side: Side): CharacterSide | null {
	return side === 'challenger' ? target.challenger : target.defender;
}

export interface UnappliedCost {
	side: Side;
	kind: AppliedCost['kind'];
	/** The Trait or Ability as it was claimed, or the wound's type. */
	name: string;
	/** Not on the sheet, nothing left of it tonight, or the site refused the call (or could not be read). */
	reason: 'not_held' | 'none_left' | 'refused';
}

export interface CostsResult {
	applied: AppliedCost[];
	unapplied: UnappliedCost[];
}

/**
 * Reads a character's play state; the default is a fresh read, since a settlement charges against what the sheet
 * holds now.
 */
export type PlayReader = (ctx: PlayContext) => Promise<PlayState>;

const freshPlayState: PlayReader = (ctx) => loadPlayState(ctx, { fresh: true });

const fold = (name: string) => name.trim().toLowerCase();

/**
 * The entries of a sheet's spend rows a claimed name matches, by stored name or label, in the sections of one kind.
 */
function holdings(state: PlayState, kind: 'trait' | 'ability', claimed: string) {
	const wanted = fold(claimed);
	return state.spend
		.filter((group) => group.kind === kind)
		.flatMap((group) =>
			group.rows.filter((row) => fold(row.name) === wanted || fold(row.label) === wanted).map((row) => ({ blockSlug: group.block_slug, row }))
		);
}

/**
 * Sends a settled challenge's own costs to BE: every lost Trait and expended Ability for the
 * loser (or both sides on a draw), and the loser's wound when the challenge was an attack - each
 * through the same routes a player typing `/lose`/`/wound` already uses, each reason naming this
 * challenge. A claimed name with no section given is found on the loser's sheet, and a cost the sheet
 * cannot back (not held, none left tonight) or the site refuses is reported in `unapplied`, never thrown, so the
 * challenge always settles. A side with no BE character (a Narrator claiming a difficulty count) gets every cost
 * recorded for the bot's own tracking instead, with no BE call at all.
 */
export async function applyCosts(
	connection: Connection,
	secret: Buffer,
	outcome: Outcome,
	target: CostTarget,
	readPlay: PlayReader = freshPlayState
): Promise<CostsResult> {
	const losers: Side[] = outcome.loser === 'both' ? ['challenger', 'defender'] : [outcome.loser];
	const applied: AppliedCost[] = [];
	const unapplied: UnappliedCost[] = [];

	for (const side of losers) {
		const character = characterFor(target, side);
		let sheet: PlayState | null | undefined;
		const sheetOf = async (): Promise<PlayState | null> => {
			if (sheet === undefined && character) {
				try {
					sheet = await readPlay({ connection, secret, discordUserId: character.discordUserId, characterId: character.characterId });
				} catch {
					sheet = null;
				}
			}
			return sheet ?? null;
		};

		const charge = async (kind: 'trait' | 'ability', claimed: string, location: TraitLocation): Promise<void> => {
			const costKind = kind === 'trait' ? 'trait_lost' : 'ability_expended';
			if (!character) {
				applied.push({ side, kind: costKind, payload: kind === 'trait' ? { trait: claimed } : { ability: claimed }, noCharacter: true });
				return;
			}
			let blockSlug = location.blockSlug;
			let storedName = claimed;
			let row: { left: number } | null = null;
			if (blockSlug === '') {
				const state = await sheetOf();
				if (state === null) {
					unapplied.push({ side, kind: costKind, name: claimed, reason: 'refused' });
					return;
				}
				const found = holdings(state, kind, claimed);
				if (found.length === 0) {
					unapplied.push({ side, kind: costKind, name: claimed, reason: 'not_held' });
					return;
				}
				const usable = found.find((entry) => entry.row.left > 0);
				if (!usable) {
					unapplied.push({ side, kind: costKind, name: claimed, reason: 'none_left' });
					return;
				}
				blockSlug = usable.blockSlug;
				storedName = usable.row.name;
				row = usable.row;
			}
			try {
				await addNightLoss(connection, secret, character.discordUserId, character.characterId, kind, blockSlug, storedName, target.reason, kind === 'ability' ? 1 : undefined);
			} catch {
				unapplied.push({ side, kind: costKind, name: claimed, reason: 'refused' });
				return;
			}
			if (row) {
				row.left -= 1;
			}
			applied.push({
				side,
				kind: costKind,
				payload: kind === 'trait' ? { trait: storedName, blockSlug } : { ability: storedName, blockSlug },
			});
		};

		for (const trait of outcome.lostTraits) {
			const location = locate(target.traitLocations, trait);
			if (location) {
				await charge('trait', trait, location);
			}
		}
		for (const source of outcome.expendedAbilities) {
			const location = locate(target.abilityLocations, source);
			if (location) {
				await charge('ability', source, location);
			}
		}
	}

	if (target.wound && outcome.loser !== 'both') {
		const character = characterFor(target, outcome.loser);
		const payload = { type: target.wound.type, amount: target.wound.amount, armor: target.wound.armor };
		if (!character) {
			applied.push({ side: outcome.loser, kind: 'wound', payload, noCharacter: true });
			return { applied, unapplied };
		}
		const reason = target.wound.armor > 0 ? `${target.wound.armor} to armor. ${target.reason}` : target.reason;
		try {
			await takeWound(connection, secret, character.discordUserId, character.characterId, target.wound.type, target.wound.amount, reason);
			applied.push({ side: outcome.loser, kind: 'wound', payload });
		} catch {
			unapplied.push({ side: outcome.loser, kind: 'wound', name: target.wound.type, reason: 'refused' });
		}
	}

	return { applied, unapplied };
}

/**
 * One line for the challenge's public message naming each cost that was not charged and why; empty when all were.
 */
export function describeUnapplied(locale: Locale, unapplied: UnappliedCost[]): string {
	if (unapplied.length === 0) {
		return '';
	}
	const REASON_KEY = { not_held: 'challenge.unapplied.notHeld', none_left: 'challenge.unapplied.noneLeft', refused: 'challenge.unapplied.refused' } as const;
	const items = unapplied.map((cost) =>
		t(locale, 'challenge.unapplied.item', {
			name: cost.kind === 'wound' ? t(locale, 'challenge.unapplied.woundName', { type: cost.name }) : cost.name,
			reason: t(locale, REASON_KEY[cost.reason]),
		})
	);
	return t(locale, 'challenge.costsNotApplied', { items: items.join(', ') });
}

/**
 * Reverses a single applied cost - a wound heals directly; a lost Trait or expended Ability has no
 * single-entry removal route on BE, so this reads the character's full night losses, clears them,
 * and re-adds back every entry except the one being reversed - never a bare clear, which would also
 * erase whatever else the character lost that same night from an unrelated challenge.
 */
export async function reverseCost(
	connection: Connection,
	secret: Buffer,
	cost: AppliedCost,
	target: CostTarget,
	correctionReason: string
): Promise<void> {
	const character = characterFor(target, cost.side);
	if (!character) {
		return;
	}

	if (cost.kind === 'wound') {
		const payload = cost.payload as { type: WoundType; amount: number };
		await healWound(connection, secret, character.discordUserId, character.characterId, payload.type, payload.amount);
		return;
	}

	const current = await fetchCharacterRaw(connection, secret, character.discordUserId, character.characterId);
	const losses = readNightLosses(current.sheet_data);
	await clearNightLosses(connection, secret, character.discordUserId, character.characterId, correctionReason);

	if (cost.kind === 'trait_lost') {
		const removedTrait = cost.payload as { trait: string; blockSlug: string };
		for (const lost of losses.lost_traits) {
			if (lost.name === removedTrait.trait && lost.block_slug === removedTrait.blockSlug) {
				continue;
			}
			await addNightLoss(connection, secret, character.discordUserId, character.characterId, 'trait', lost.block_slug, lost.name, correctionReason);
		}
		for (const expended of losses.expended_abilities) {
			await addNightLoss(
				connection,
				secret,
				character.discordUserId,
				character.characterId,
				'ability',
				expended.block_slug,
				expended.name,
				correctionReason,
				expended.levels
			);
		}
		return;
	}

	const removedAbility = cost.payload as { ability: string; blockSlug: string };
	for (const lost of losses.lost_traits) {
		await addNightLoss(connection, secret, character.discordUserId, character.characterId, 'trait', lost.block_slug, lost.name, correctionReason);
	}
	for (const expended of losses.expended_abilities) {
		if (expended.name === removedAbility.ability && expended.block_slug === removedAbility.blockSlug) {
			continue;
		}
		await addNightLoss(
			connection,
			secret,
			character.discordUserId,
			character.characterId,
			'ability',
			expended.block_slug,
			expended.name,
			correctionReason,
			expended.levels
		);
	}
}
