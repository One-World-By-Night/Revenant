import type { APIEmbed, APIEmbedField } from 'discord.js';
import { t, type Locale } from '../i18n/index.js';
import type { PlayPool, PlayState } from '../be/play.js';
import type { WoundType } from '../be/temporaryState.js';
import { NEUTRAL_GREY } from './sheet.js';

const WOUND_TYPE_KEYS: Record<WoundType, string> = {
	bashing: 'status.woundBashing',
	lethal: 'status.woundLethal',
	aggravated: 'status.woundAggravated',
};

const fold = (name: string) => name.trim().toLowerCase();

function poolLine(locale: Locale, pool: PlayPool): string {
	if (pool.kind === 'rating_only') {
		return t(locale, 'status.poolRatingLine', { name: pool.label, permanent: pool.permanent });
	}
	if (pool.kind === 'accumulates') {
		return t(locale, 'status.poolBuildLine', { name: pool.label, temporary: pool.temporary });
	}
	return t(locale, 'status.poolLine', { name: pool.label, temporary: pool.temporary, permanent: pool.permanent });
}

function poolsLines(locale: Locale, pools: PlayPool[]): string[] {
	return pools.length === 0 ? [t(locale, 'status.noPools')] : pools.map((pool) => poolLine(locale, pool));
}

function woundsLines(locale: Locale, state: PlayState): string[] {
	const lines = (['bashing', 'lethal', 'aggravated'] as WoundType[]).map((type) =>
		t(locale, 'status.woundLine', { type: t(locale, WOUND_TYPE_KEYS[type]), amount: state.wounds[type] })
	);
	if (state.health_levels !== null) {
		const taken = state.wounds.bashing + state.wounds.lethal + state.wounds.aggravated;
		lines.push(t(locale, 'status.healthLine', { taken, levels: state.health_levels }));
	}
	return lines;
}

/**
 * What was spent tonight: each Trait or Ability with something spent, and what is left of it; then any loss on a
 * list the catalog does not mark for spending, as it was recorded.
 */
function lossesLines(locale: Locale, state: PlayState): string[] {
	const lines: string[] = [];
	const shown = new Set<string>();
	for (const group of state.spend) {
		for (const row of group.rows) {
			shown.add(`${group.kind}|${group.block_slug}|${fold(row.name)}`);
			if (row.spent > 0) {
				lines.push(t(locale, 'status.lossLeftLine', { name: row.label, left: row.left, held: row.held }));
			}
		}
	}
	for (const trait of state.losses.lost_traits) {
		if (!shown.has(`trait|${trait.block_slug}|${fold(trait.name)}`)) {
			lines.push(t(locale, 'status.lostTraitLine', { name: trait.name }));
		}
	}
	for (const ability of state.losses.expended_abilities) {
		if (!shown.has(`ability|${ability.block_slug}|${fold(ability.name)}`)) {
			lines.push(t(locale, 'status.expendedAbilityLine', { name: ability.name, levels: ability.levels }));
		}
	}
	return lines.length === 0 ? [t(locale, 'status.noLosses')] : lines;
}

function xpLines(locale: Locale, state: PlayState): string[] {
	const lines: string[] = [];
	if (state.xp.unspent > 0) {
		lines.push(t(locale, 'status.xpLine', { unspent: state.xp.unspent }));
	}
	if (state.xp.waiting > 0) {
		lines.push(t(locale, 'status.waitingLine', { waiting: state.xp.waiting }));
	}
	return lines;
}

/**
 * One embed holding a character's tonight's state: its pools as each behaves, its wounds against its health track,
 * what it has spent tonight, and the XP it can spend and the changes waiting on a Storyteller.
 */
export function buildStatusEmbed(locale: Locale, state: PlayState): APIEmbed {
	const fields: APIEmbedField[] = [
		{ name: t(locale, 'status.poolsField'), value: poolsLines(locale, state.pools).join('\n'), inline: false },
		{ name: t(locale, 'status.woundsField'), value: woundsLines(locale, state).join('\n'), inline: false },
		{ name: t(locale, 'status.lossesField'), value: lossesLines(locale, state).join('\n'), inline: false },
	];
	const xp = xpLines(locale, state);
	if (xp.length > 0) {
		fields.push({ name: t(locale, 'status.xpField'), value: xp.join('\n'), inline: false });
	}

	return {
		title: state.character.name,
		color: NEUTRAL_GREY,
		fields,
	};
}
