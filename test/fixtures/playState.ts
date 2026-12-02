import type { PlayState } from '../../src/be/play.js';

/**
 * A Vampire at the table: Blood spent down to 6, Willpower that spends permanently, Morality with no temporary
 * points, two Abilities (one with levels spent), and a Physical Trait lost twice.
 */
export function vampireState(overrides: Partial<PlayState> = {}): PlayState {
	return {
		character: { id: 41, name: 'Isolde Marchetti', is_npc: false },
		pools: [
			{
				block_slug: 'vampire-resources',
				name: 'Blood',
				label: 'Blood',
				permanent: 10,
				temporary: 6,
				kind: 'ordinary',
				max: null,
				permanent_spend: false,
			},
			{
				block_slug: 'vampire-resources',
				name: 'Willpower',
				label: 'Willpower',
				permanent: 5,
				temporary: 5,
				kind: 'ordinary',
				max: null,
				permanent_spend: true,
			},
			{
				block_slug: 'vampire-resources',
				name: 'Morality',
				label: 'Morality',
				permanent: 7,
				temporary: 7,
				kind: 'rating_only',
				max: null,
				permanent_spend: false,
			},
		],
		spend: [
			{
				block_slug: 'vampire-abilities',
				title: 'Abilities',
				kind: 'ability',
				rows: [
					{ name: 'Brawl', label: 'Brawl', held: 3, spent: 2, left: 1 },
					{ name: 'Occult', label: 'Occult', held: 2, spent: 0, left: 2 },
				],
			},
			{
				block_slug: 'met-physical-traits',
				title: 'Physical Traits',
				kind: 'trait',
				rows: [
					{ name: 'Agile', label: 'Agile', held: 1, spent: 0, left: 1 },
					{ name: 'Athletic', label: 'Athletic', held: 2, spent: 2, left: 0 },
				],
			},
		],
		wounds: { bashing: 1, lethal: 2, aggravated: 0 },
		health_levels: 9,
		losses: {
			lost_traits: [
				{ block_slug: 'met-physical-traits', name: 'Athletic' },
				{ block_slug: 'met-physical-traits', name: 'Athletic' },
			],
			expended_abilities: [{ block_slug: 'vampire-abilities', name: 'Brawl', levels: 2 }],
		},
		xp: { unspent: 12, waiting: 1 },
		...overrides,
	};
}

export function mageParadoxState(): PlayState {
	return vampireState({
		character: { id: 52, name: 'Corwin Ashe', is_npc: false },
		pools: [
			{
				block_slug: 'mage-resources',
				name: 'Paradox',
				label: 'Paradox',
				permanent: 0,
				temporary: 3,
				kind: 'accumulates',
				max: 20,
				permanent_spend: false,
			},
		],
		spend: [],
		health_levels: null,
		losses: { lost_traits: [], expended_abilities: [] },
		xp: { unspent: 0, waiting: 0 },
	});
}
