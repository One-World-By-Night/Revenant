import { describe, it, expect } from 'vitest';
import { buildStatusEmbed } from '../../src/render/status.js';
import { mageParadoxState, vampireState } from '../fixtures/playState.js';

function field(embed: ReturnType<typeof buildStatusEmbed>, name: string): string | undefined {
	return embed.fields?.find((f) => f.name === name)?.value;
}

const NOTHING = { lost_traits: [], expended_abilities: [] };

describe('buildStatusEmbed', () => {
	it('titles the embed with the character', () => {
		expect(buildStatusEmbed('en-US', vampireState()).title).toBe('Isolde Marchetti');
	});

	it('lists each pool the way it behaves', () => {
		const pools = field(buildStatusEmbed('en-US', vampireState()), 'Pools');
		expect(pools).toBe('Blood: 6 of 10\nWillpower: 5 of 5\nMorality: 7');
	});

	it('shows a pool that builds up as a count', () => {
		expect(field(buildStatusEmbed('en-US', mageParadoxState()), 'Pools')).toBe('Paradox: 3 (builds up)');
	});

	it('shows no pools when the character holds none', () => {
		expect(field(buildStatusEmbed('en-US', vampireState({ pools: [] })), 'Pools')).toBe('No pools');
	});

	it('names a pool by its label in the site\'s language', () => {
		const state = vampireState();
		state.pools[0] = { ...state.pools[0]!, label: 'Sangue' };
		expect(field(buildStatusEmbed('en-US', state), 'Pools')?.split('\n')[0]).toBe('Sangue: 6 of 10');
	});

	it('lists every wound type by its own amount and how much of the health track is gone', () => {
		expect(field(buildStatusEmbed('en-US', vampireState()), 'Wounds')).toBe(
			'**Bashing:** 1\n**Lethal:** 2\n**Aggravated:** 0\n3 of 9 health levels taken'
		);
	});

	it('leaves the health line out when the creature type has no track', () => {
		expect(field(buildStatusEmbed('en-US', mageParadoxState()), 'Wounds')).toBe('**Bashing:** 1\n**Lethal:** 2\n**Aggravated:** 0');
	});

	it('lists what has been spent tonight with what is left of it, a Trait lost twice counted once', () => {
		expect(field(buildStatusEmbed('en-US', vampireState()), "Tonight's losses")).toBe('Brawl: 1 of 3 left\nAthletic: 0 of 2 left');
	});

	it('shows "no losses yet tonight" when nothing has been spent', () => {
		const state = vampireState({ losses: NOTHING });
		for (const group of state.spend) {
			for (const row of group.rows) {
				row.spent = 0;
				row.left = row.held;
			}
		}
		expect(field(buildStatusEmbed('en-US', state), "Tonight's losses")).toBe('No losses yet tonight');
	});

	it('still lists a loss on a list the catalog does not mark for spending', () => {
		const state = vampireState({
			spend: [],
			losses: {
				lost_traits: [{ block_slug: 'vampire-abilities', name: 'Brawl' }],
				expended_abilities: [{ block_slug: 'vampire-abilities', name: 'Occult', levels: 2 }],
			},
		});
		expect(field(buildStatusEmbed('en-US', state), "Tonight's losses")).toBe('Brawl (lost)\nOccult (2 expended)');
	});

	it('shows XP to spend and changes waiting for a Storyteller', () => {
		expect(field(buildStatusEmbed('en-US', vampireState()), 'XP')).toBe('12 to spend\n1 waiting for a Storyteller');
	});

	it('leaves the XP field out when there is nothing to say', () => {
		expect(field(buildStatusEmbed('en-US', mageParadoxState()), 'XP')).toBeUndefined();
	});

	it('renders in Portuguese when asked', () => {
		const embed = buildStatusEmbed('pt-BR', vampireState());
		expect(embed.fields?.map((f) => f.name)).toEqual(['Reservas', 'Feridas', 'Perdas desta noite', 'XP']);
	});
});
