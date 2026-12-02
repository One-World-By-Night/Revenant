import { describe, it, expect } from 'vitest';
import { createPlayStore, type PlayContext } from '../../src/be/play.js';
import { vampireState } from '../fixtures/playState.js';

const ctx: PlayContext = {
	connection: { be_connection_id: 7, rest_root: 'https://example.test/wp-json', game_slug: 'thread' },
	secret: Buffer.alloc(32),
	discordUserId: '77',
	characterId: 41,
};

function counting() {
	let calls = 0;
	return {
		fetch: async () => {
			calls += 1;
			return vampireState();
		},
		calls: () => calls,
	};
}

describe('createPlayStore', () => {
	it('reads the state once for calls inside the memo window', async () => {
		const source = counting();
		const store = createPlayStore(source.fetch, 15_000);

		await store.load(ctx, 0);
		await store.load(ctx, 14_999);

		expect(source.calls()).toBe(1);
	});

	it('reads it again once the window has passed', async () => {
		const source = counting();
		const store = createPlayStore(source.fetch, 15_000);

		await store.load(ctx, 0);
		await store.load(ctx, 15_000);

		expect(source.calls()).toBe(2);
	});

	it('reads it again after a write drops it', async () => {
		const source = counting();
		const store = createPlayStore(source.fetch, 15_000);

		await store.load(ctx, 0);
		store.forget(ctx);
		await store.load(ctx, 1_000);

		expect(source.calls()).toBe(2);
	});

	it('keeps one entry for each user and character', async () => {
		const source = counting();
		const store = createPlayStore(source.fetch, 15_000);

		await store.load(ctx, 0);
		await store.load({ ...ctx, characterId: 42 }, 0);
		await store.load({ ...ctx, discordUserId: '88' }, 0);
		store.forget({ ...ctx, characterId: 42 });
		await store.load(ctx, 1);

		expect(source.calls()).toBe(3);
	});

	it('never remembers a read that failed', async () => {
		let calls = 0;
		const store = createPlayStore(async () => {
			calls += 1;
			if (calls === 1) {
				throw new Error('down');
			}
			return vampireState();
		}, 15_000);

		await expect(store.load(ctx, 0)).rejects.toThrow('down');
		await expect(store.load(ctx, 1)).resolves.toMatchObject({ character: { id: 41 } });
		expect(calls).toBe(2);
	});

	it('skips the memo when asked for a fresh read', async () => {
		const source = counting();
		const store = createPlayStore(source.fetch, 15_000);

		await store.load(ctx, 0);
		await store.load(ctx, 1, { fresh: true });

		expect(source.calls()).toBe(2);
	});
});
