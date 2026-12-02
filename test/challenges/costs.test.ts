import { describe, it, expect, vi, beforeEach } from 'vitest';
import { applyCosts, describeUnapplied, reverseCost, type CostTarget, type AppliedCost } from '../../src/challenges/costs.js';
import type { Outcome } from '../../src/challenges/engine.js';
import { BeApiError } from '../../src/be/client.js';
import type { PlayState } from '../../src/be/play.js';
import { addNightLoss, takeWound, type Connection } from '../../src/be/temporaryState.js';
import { vampireState } from '../fixtures/playState.js';

vi.mock('../../src/be/temporaryState.js', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/be/temporaryState.js')>()),
	addNightLoss: vi.fn(),
	takeWound: vi.fn(),
}));

const connection: Connection = { be_connection_id: 1, rest_root: 'https://example.test/wp-json/', game_slug: 'unused' };
const secret = Buffer.alloc(32);

function target(overrides: Partial<CostTarget> = {}): CostTarget {
	return {
		challenger: { characterId: 1, discordUserId: 'challenger-id' },
		defender: null,
		reason: 'Lost a Physical challenge against a Narrator',
		traitLocations: [{ trait: 'Brawl', blockSlug: 'vampire-abilities' }],
		abilityLocations: [{ trait: 'Occult', blockSlug: 'vampire-abilities' }],
		...overrides,
	};
}

describe('applyCosts against a side with no BE character', () => {
	it('records a lost Trait for the bot\'s own tracking, with no BE call attempted', async () => {
		const outcome: Outcome = { loser: 'defender', lostTraits: ['Brawl'], expendedAbilities: [] };
		const { applied } = await applyCosts(connection, secret, outcome, target());
		expect(applied).toEqual([{ side: 'defender', kind: 'trait_lost', payload: { trait: 'Brawl' }, noCharacter: true }]);
	});

	it('records an expended Ability the same way', async () => {
		const outcome: Outcome = { loser: 'defender', lostTraits: [], expendedAbilities: ['Occult'] };
		const { applied } = await applyCosts(connection, secret, outcome, target());
		expect(applied).toEqual([{ side: 'defender', kind: 'ability_expended', payload: { ability: 'Occult' }, noCharacter: true }]);
	});

	it('records a wound the same way and returns before any BE call', async () => {
		const outcome: Outcome = { loser: 'defender', lostTraits: [], expendedAbilities: [] };
		const { applied } = await applyCosts(connection, secret, outcome, target({ wound: { type: 'lethal', amount: 2, armor: 1 } }));
		expect(applied).toEqual([{ side: 'defender', kind: 'wound', payload: { type: 'lethal', amount: 2, armor: 1 }, noCharacter: true }]);
	});

	it('skips a losing side that has traits but no matching trait location, same as a real character', async () => {
		const outcome: Outcome = { loser: 'defender', lostTraits: ['Unknown Trait'], expendedAbilities: [] };
		const { applied } = await applyCosts(connection, secret, outcome, target());
		expect(applied).toEqual([]);
	});
});

describe('reverseCost against a side with no BE character', () => {
	it('does nothing - there was never a BE write to undo', async () => {
		const cost: AppliedCost = { side: 'defender', kind: 'trait_lost', payload: { trait: 'Brawl' }, noCharacter: true };
		await expect(reverseCost(connection, secret, cost, target(), 'Correcting a mistake')).resolves.toBeUndefined();
	});
});

const mockedAdd = vi.mocked(addNightLoss);
const mockedWound = vi.mocked(takeWound);

const LOSER = { characterId: 41, discordUserId: 'loser-id' };

function realTarget(overrides: Partial<CostTarget> = {}): CostTarget {
	return {
		challenger: null,
		defender: LOSER,
		reason: 'Lost a Physical challenge',
		traitLocations: [],
		abilityLocations: [],
		...overrides,
	};
}

const refused = (message: string) => new BeApiError('route_error', 409, 'nothing_left', message);
const reading = (state: PlayState) => async () => state;

describe('applyCosts for a side with a real character', () => {
	beforeEach(() => {
		mockedAdd.mockReset();
		mockedAdd.mockResolvedValue({ lost_traits: [], expended_abilities: [] });
		mockedWound.mockReset();
	});

	it('finds the section a claimed Trait lives in on the sheet, and charges it under its stored name', async () => {
		const outcome: Outcome = { loser: 'defender', lostTraits: ['agile'], expendedAbilities: [] };
		const { applied, unapplied } = await applyCosts(
			connection,
			secret,
			outcome,
			realTarget({ traitLocations: [{ trait: 'agile', blockSlug: '' }] }),
			reading(vampireState())
		);

		expect(mockedAdd).toHaveBeenCalledWith(connection, secret, 'loser-id', 41, 'trait', 'met-physical-traits', 'Agile', 'Lost a Physical challenge', undefined);
		expect(applied).toEqual([{ side: 'defender', kind: 'trait_lost', payload: { trait: 'Agile', blockSlug: 'met-physical-traits' } }]);
		expect(unapplied).toEqual([]);
	});

	it('charges an expended Ability one level, from the Ability sections', async () => {
		const outcome: Outcome = { loser: 'defender', lostTraits: [], expendedAbilities: ['Occult'] };
		const { applied } = await applyCosts(
			connection,
			secret,
			outcome,
			realTarget({ abilityLocations: [{ trait: 'Occult', blockSlug: '' }] }),
			reading(vampireState())
		);

		expect(mockedAdd).toHaveBeenCalledWith(connection, secret, 'loser-id', 41, 'ability', 'vampire-abilities', 'Occult', 'Lost a Physical challenge', 1);
		expect(applied[0]).toMatchObject({ kind: 'ability_expended', payload: { ability: 'Occult', blockSlug: 'vampire-abilities' } });
	});

	it('uses a section it was given without reading the sheet', async () => {
		const read = vi.fn();
		const outcome: Outcome = { loser: 'defender', lostTraits: ['Brawl'], expendedAbilities: [] };
		await applyCosts(connection, secret, outcome, realTarget({ traitLocations: [{ trait: 'Brawl', blockSlug: 'vampire-abilities' }] }), read);

		expect(read).not.toHaveBeenCalled();
		expect(mockedAdd).toHaveBeenCalledWith(connection, secret, 'loser-id', 41, 'trait', 'vampire-abilities', 'Brawl', 'Lost a Physical challenge', undefined);
	});

	it('does not charge a Trait that is not on the sheet, and says so', async () => {
		const outcome: Outcome = { loser: 'defender', lostTraits: ['Graceful'], expendedAbilities: [] };
		const { applied, unapplied } = await applyCosts(
			connection,
			secret,
			outcome,
			realTarget({ traitLocations: [{ trait: 'Graceful', blockSlug: '' }] }),
			reading(vampireState())
		);

		expect(mockedAdd).not.toHaveBeenCalled();
		expect(applied).toEqual([]);
		expect(unapplied).toEqual([{ side: 'defender', kind: 'trait_lost', name: 'Graceful', reason: 'not_held' }]);
	});

	it('does not charge a Trait with none left tonight, and says so', async () => {
		const outcome: Outcome = { loser: 'defender', lostTraits: ['Athletic'], expendedAbilities: [] };
		const { unapplied } = await applyCosts(
			connection,
			secret,
			outcome,
			realTarget({ traitLocations: [{ trait: 'Athletic', blockSlug: '' }] }),
			reading(vampireState())
		);

		expect(mockedAdd).not.toHaveBeenCalled();
		expect(unapplied).toEqual([{ side: 'defender', kind: 'trait_lost', name: 'Athletic', reason: 'none_left' }]);
	});

	it('counts a Trait named twice against what the sheet holds', async () => {
		const outcome: Outcome = { loser: 'defender', lostTraits: ['Agile', 'Agile'], expendedAbilities: [] };
		const { applied, unapplied } = await applyCosts(
			connection,
			secret,
			outcome,
			realTarget({ traitLocations: [{ trait: 'Agile', blockSlug: '' }] }),
			reading(vampireState())
		);

		expect(applied).toHaveLength(1);
		expect(unapplied).toEqual([{ side: 'defender', kind: 'trait_lost', name: 'Agile', reason: 'none_left' }]);
	});

	it('goes on charging the rest when the site refuses one cost', async () => {
		mockedAdd.mockRejectedValueOnce(refused('There is not enough of Agile left to spend tonight.'));
		const outcome: Outcome = { loser: 'defender', lostTraits: ['Agile'], expendedAbilities: ['Occult'] };
		const { applied, unapplied } = await applyCosts(
			connection,
			secret,
			outcome,
			realTarget({ traitLocations: [{ trait: 'Agile', blockSlug: '' }], abilityLocations: [{ trait: 'Occult', blockSlug: '' }] }),
			reading(vampireState())
		);

		expect(applied.map((cost) => cost.kind)).toEqual(['ability_expended']);
		expect(unapplied).toEqual([{ side: 'defender', kind: 'trait_lost', name: 'Agile', reason: 'refused' }]);
	});

	it('does not throw when the sheet cannot be read, and reports every cost for that side as refused', async () => {
		const outcome: Outcome = { loser: 'defender', lostTraits: ['Agile'], expendedAbilities: ['Occult'] };
		const { applied, unapplied } = await applyCosts(
			connection,
			secret,
			outcome,
			realTarget({ traitLocations: [{ trait: 'Agile', blockSlug: '' }], abilityLocations: [{ trait: 'Occult', blockSlug: '' }] }),
			async () => {
				throw new BeApiError('unreachable', 502, null, null);
			}
		);

		expect(applied).toEqual([]);
		expect(unapplied.map((cost) => cost.reason)).toEqual(['refused', 'refused']);
		expect(mockedAdd).not.toHaveBeenCalled();
	});

	it('reports a wound the site refused instead of throwing', async () => {
		mockedWound.mockRejectedValueOnce(new BeApiError('route_error', 403, 'ownership_denied', 'No.'));
		const outcome: Outcome = { loser: 'defender', lostTraits: [], expendedAbilities: [] };
		const { applied, unapplied } = await applyCosts(
			connection,
			secret,
			outcome,
			realTarget({ wound: { type: 'lethal', amount: 1, armor: 0 } }),
			reading(vampireState())
		);

		expect(applied).toEqual([]);
		expect(unapplied).toEqual([{ side: 'defender', kind: 'wound', name: 'lethal', reason: 'refused' }]);
	});

	it('charges both sides on a draw, each from its own sheet', async () => {
		const outcome: Outcome = { loser: 'both', lostTraits: ['Agile'], expendedAbilities: [] };
		const { applied } = await applyCosts(
			connection,
			secret,
			outcome,
			realTarget({ challenger: { characterId: 52, discordUserId: 'challenger-id' }, traitLocations: [{ trait: 'Agile', blockSlug: '' }] }),
			async (ctx) => vampireState({ character: { id: ctx.characterId, name: 'x', is_npc: false } })
		);

		expect(applied.map((cost) => cost.side)).toEqual(['challenger', 'defender']);
		expect(mockedAdd).toHaveBeenCalledTimes(2);
	});
});

describe('describeUnapplied', () => {
	it('is empty when everything was charged', () => {
		expect(describeUnapplied('en-US', [])).toBe('');
	});

	it('names each cost that was not charged, with why', () => {
		const line = describeUnapplied('en-US', [
			{ side: 'defender', kind: 'trait_lost', name: 'Graceful', reason: 'not_held' },
			{ side: 'defender', kind: 'ability_expended', name: 'Occult', reason: 'none_left' },
			{ side: 'defender', kind: 'trait_lost', name: 'Agile', reason: 'refused' },
			{ side: 'defender', kind: 'wound', name: 'lethal', reason: 'refused' },
		]);
		expect(line).toContain('Graceful (not on the sheet)');
		expect(line).toContain('Occult (none left tonight)');
		expect(line).toContain('Agile (the site refused it)');
		expect(line).toContain('lethal wound (the site refused it)');
		expect(line).toContain('Storyteller');
	});

	it('renders in Portuguese when asked', () => {
		const line = describeUnapplied('pt-BR', [{ side: 'defender', kind: 'trait_lost', name: 'Graceful', reason: 'not_held' }]);
		expect(line).toContain('Graceful (não está na ficha)');
	});
});
