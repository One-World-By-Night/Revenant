import { describe, it, expect } from 'vitest';
import {
	findSpendItem,
	itemValue,
	leftAfter,
	parseItemValue,
	permanentPools,
	playablePools,
	poolChoices,
	putBackChoices,
	spendChoices,
} from '../../src/lib/playChoices.js';
import { mageParadoxState, vampireState } from '../fixtures/playState.js';

describe('spendChoices', () => {
	it('lists what has points left, with its section, in the sheet order', () => {
		expect(spendChoices(vampireState(), '').map((choice) => choice.name)).toEqual([
			'Brawl, 1 of 3 left (Abilities)',
			'Occult, 2 of 2 left (Abilities)',
			'Agile, 1 of 1 left (Physical Traits)',
		]);
	});

	it('leaves out an entry with nothing left', () => {
		expect(spendChoices(vampireState(), '').some((choice) => choice.name.startsWith('Athletic'))).toBe(false);
	});

	it('narrows to what the typed words appear in, whatever the case', () => {
		expect(spendChoices(vampireState(), 'OCC').map((choice) => choice.name)).toEqual(['Occult, 2 of 2 left (Abilities)']);
		expect(spendChoices(vampireState(), 'physical').map((choice) => choice.name)).toEqual(['Agile, 1 of 1 left (Physical Traits)']);
	});

	it('answers Discord with no more than 25 choices and names of 100 characters at most', () => {
		const state = vampireState({
			spend: [
				{
					block_slug: 'vampire-abilities',
					title: 'Abilities',
					kind: 'ability',
					rows: Array.from({ length: 40 }, (_, index) => ({
						name: `Ability ${index} ${'x'.repeat(120)}`,
						label: `Ability ${index} ${'x'.repeat(120)}`,
						held: 2,
						spent: 0,
						left: 2,
					})),
				},
			],
		});
		const choices = spendChoices(state, '');
		expect(choices).toHaveLength(25);
		expect(choices.every((choice) => choice.name.length <= 100)).toBe(true);
	});

	it('names an entry by its label in the site\'s language', () => {
		const state = vampireState({
			spend: [
				{
					block_slug: 'vampire-abilities',
					title: 'Habilidades',
					kind: 'ability',
					rows: [{ name: 'Occult', label: 'Ocultismo', held: 2, spent: 0, left: 2 }],
				},
			],
		});
		expect(spendChoices(state, 'ocult')[0]?.name).toBe('Ocultismo, 2 of 2 left (Habilidades)');
	});
});

describe('putBackChoices', () => {
	it('lists what has been spent tonight', () => {
		expect(putBackChoices(vampireState(), '').map((choice) => choice.name)).toEqual([
			'Brawl, 2 spent (Abilities)',
			'Athletic, 2 spent (Physical Traits)',
		]);
	});

	it('is empty when nothing is spent', () => {
		expect(putBackChoices(mageParadoxState(), '')).toEqual([]);
	});
});

describe('an entry\'s option value', () => {
	it('round-trips the kind, the section and a name that holds colons and bars', () => {
		const value = itemValue('trait', 'met-physical-traits', 'Lore: Black Hand | the Second');
		expect(parseItemValue(value)).toEqual({ kind: 'trait', blockSlug: 'met-physical-traits', name: 'Lore: Black Hand | the Second' });
	});

	it('refuses a value that is not one', () => {
		expect(parseItemValue('nonsense')).toBeNull();
		expect(parseItemValue('wizard|vampire-abilities|Brawl')).toBeNull();
	});

	it('finds the entry a value names, or none', () => {
		const state = vampireState();
		const found = findSpendItem(state, itemValue('ability', 'vampire-abilities', 'Brawl'));
		expect(found).toMatchObject({ name: 'Brawl', kind: 'ability', blockSlug: 'vampire-abilities', held: 3, spent: 2, left: 1 });
		expect(findSpendItem(state, itemValue('ability', 'vampire-abilities', 'Nothing'))).toBeNull();
		expect(findSpendItem(state, 'nonsense')).toBeNull();
	});

	it('finds an entry by its name typed out instead of picked, when only one has it', () => {
		expect(findSpendItem(vampireState(), 'occult')?.name).toBe('Occult');
		expect(findSpendItem(vampireState(), 'Ocultismo')).toBeNull();
	});

	it('finds an entry by its label in the site\'s language typed out', () => {
		const state = vampireState();
		state.spend[0]!.rows[1] = { name: 'Occult', label: 'Ocultismo', held: 2, spent: 0, left: 2 };
		expect(findSpendItem(state, 'ocultismo')?.name).toBe('Occult');
	});

	it('does not guess when typed text names two entries', () => {
		const state = vampireState();
		state.spend[1]!.rows[0] = { name: 'Brawl', label: 'Brawl', held: 1, spent: 0, left: 1 };
		expect(findSpendItem(state, 'brawl')).toBeNull();
	});

	it('finds a name typed in another case', () => {
		expect(findSpendItem(vampireState(), itemValue('ability', 'vampire-abilities', 'brawl'))?.name).toBe('Brawl');
	});
});

describe('leftAfter', () => {
	it('counts a Trait lost again against what it holds', () => {
		const item = findSpendItem(vampireState(), itemValue('trait', 'met-physical-traits', 'Agile'))!;
		const losses = {
			lost_traits: [{ block_slug: 'met-physical-traits', name: 'Agile' }],
			expended_abilities: [],
		};
		expect(leftAfter(item, losses)).toEqual({ held: 1, left: 0 });
	});

	it('counts an Ability by its levels', () => {
		const item = findSpendItem(vampireState(), itemValue('ability', 'vampire-abilities', 'Brawl'))!;
		const losses = {
			lost_traits: [],
			expended_abilities: [{ block_slug: 'vampire-abilities', name: 'Brawl', levels: 1 }],
		};
		expect(leftAfter(item, losses)).toEqual({ held: 3, left: 2 });
	});

	it('never goes below nothing left', () => {
		const item = findSpendItem(vampireState(), itemValue('trait', 'met-physical-traits', 'Agile'))!;
		const losses = {
			lost_traits: [
				{ block_slug: 'met-physical-traits', name: 'Agile' },
				{ block_slug: 'met-physical-traits', name: 'agile' },
			],
			expended_abilities: [],
		};
		expect(leftAfter(item, losses).left).toBe(0);
	});
});

describe('playablePools', () => {
	it('leaves out a pool that has no temporary points', () => {
		expect(playablePools(vampireState()).map((pool) => pool.poolName)).toEqual(['Blood', 'Willpower']);
	});

	it('keeps a pool that builds up, and says so', () => {
		const pools = playablePools(mageParadoxState());
		expect(pools).toHaveLength(1);
		expect(pools[0]).toMatchObject({ poolName: 'Paradox', kind: 'accumulates', max: 20, temporary: 3 });
	});
});

describe('permanentPools', () => {
	it('lists only a pool its books spend permanently, with a rating to give up', () => {
		expect(permanentPools(vampireState()).map((pool) => pool.poolName)).toEqual(['Willpower']);
		const empty = vampireState();
		empty.pools[1] = { ...empty.pools[1]!, permanent: 0, temporary: 0 };
		expect(permanentPools(empty)).toEqual([]);
	});
});

describe('poolChoices', () => {
	it('shows an ordinary pool as its temporary over its permanent rating', () => {
		expect(poolChoices(playablePools(vampireState()), '').map((choice) => choice.name)).toEqual(['Blood (6 of 10)', 'Willpower (5 of 5)']);
	});

	it('shows a pool that builds up as a count', () => {
		expect(poolChoices(playablePools(mageParadoxState()), '').map((choice) => choice.name)).toEqual(['Paradox (3, builds up)']);
	});

	it('carries the section and the pool in the value, as the old list did', () => {
		expect(poolChoices(playablePools(vampireState()), 'blo')[0]?.value).toBe('vampire-resources:Blood');
	});

	it('narrows to what was typed', () => {
		expect(poolChoices(playablePools(vampireState()), 'will').map((choice) => choice.value)).toEqual(['vampire-resources:Willpower']);
	});
});
