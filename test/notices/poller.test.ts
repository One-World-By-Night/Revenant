import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChannelType, type Client } from 'discord.js';
import type { Pool } from 'pg';
import type { Config } from '../../src/config.js';
import type { Logger } from '../../src/log.js';
import type { BotNotice } from '../../src/be/notices.js';

vi.mock('../../src/be/notices.js', () => ({ fetchNotices: vi.fn(), ackNotices: vi.fn() }));
vi.mock('../../src/be/rooms.js', () => ({ fetchApprovedLinksForRouting: vi.fn() }));
vi.mock('../../src/crypto/secretBox.js', () => ({ decrypt: vi.fn(() => Buffer.alloc(32, 1)) }));

const { fetchNotices, ackNotices } = await import('../../src/be/notices.js');
const { fetchApprovedLinksForRouting } = await import('../../src/be/rooms.js');
const { pollGuild, startNoticePoller } = await import('../../src/notices/poller.js');

const fetchNoticesMock = vi.mocked(fetchNotices);
const ackNoticesMock = vi.mocked(ackNotices);
const linksMock = vi.mocked(fetchApprovedLinksForRouting);

const config = { secretKey: Buffer.alloc(32, 2), eventPollSeconds: 30 } as unknown as Config;
const logger = { warn: vi.fn(), info: vi.fn() } as unknown as Logger;
const CONNECTED_BY = '300000000000000001';
const STAFF_CHANNEL = '400000000000000001';

function row(guildId: string) {
	return {
		guild_id: guildId,
		be_connection_id: 1,
		secret_enc: Buffer.alloc(8),
		rest_root: 'https://example.test/wp-json/',
		game_slug: 'kony',
		game_name: 'Kingdom of Night',
		connected_by: CONNECTED_BY,
	};
}

function notice(id: number, wpUserId: number | null = 77): BotNotice {
	return {
		id,
		wp_user_id: wpUserId,
		kind: 'change_decided',
		payload: { character_name: 'Test Character', label: 'experience', status: 'approved' },
		created_at: '2026-10-19 18:12:59',
	};
}

/**
 * A pool that answers the poller's own queries from memory: the claim insert, the guild settings read, the weekly
 * staff warning claim, and the connections list.
 */
function fakePool(connections: ReturnType<typeof row>[] = [], staffChannelId: string | null = null) {
	const claimed = new Set<string>();
	const warned = new Set<string>();
	const query = vi.fn(async (sql: string, params: unknown[] = []) => {
		if (sql.includes('INSERT INTO guild_settings')) {
			const guildId = String(params[0]);
			if (warned.has(guildId)) {
				return { rowCount: 0, rows: [] };
			}
			warned.add(guildId);
			return { rowCount: 1, rows: [] };
		}
		if (sql.startsWith('INSERT INTO delivered_notices')) {
			const key = `${String(params[0])}:${String(params[1])}`;
			if (claimed.has(key)) {
				return { rowCount: 0, rows: [] };
			}
			claimed.add(key);
			return { rowCount: 1, rows: [] };
		}
		if (sql.startsWith('SELECT staff_channel_id')) {
			return staffChannelId
				? { rowCount: 1, rows: [{ staff_channel_id: staffChannelId, locale: null }] }
				: { rowCount: 0, rows: [] };
		}
		if (sql.startsWith('SELECT guild_id, be_connection_id')) {
			return { rowCount: connections.length, rows: connections };
		}
		throw new Error(`unexpected query: ${sql}`);
	});
	return { pool: { query } as unknown as Pool, claimed, warned };
}

/**
 * A Discord client whose users accept a direct message and whose channels are either all missing or all ordinary text
 * channels that accept a post.
 */
function fakeClient(channelsExist = false) {
	const dmSend = vi.fn(async () => undefined);
	const channelSend = vi.fn(async () => undefined);
	const usersFetch = vi.fn(async () => ({ send: dmSend }));
	const client = {
		users: { fetch: usersFetch },
		channels: {
			fetch: vi.fn(async () => (channelsExist ? { isTextBased: () => true, type: ChannelType.GuildText, send: channelSend } : null)),
		},
	} as unknown as Client;
	return { client, dmSend, channelSend, usersFetch };
}

beforeEach(() => {
	fetchNoticesMock.mockReset();
	ackNoticesMock.mockReset();
	linksMock.mockReset();
	linksMock.mockResolvedValue([{ wp_user_id: 77, discord_user_id: '750141541762334811', room_channel_id: null }]);
	ackNoticesMock.mockResolvedValue(undefined);
});

describe('pollGuild', () => {
	it('posts a notice once however many polls return it, and acknowledges it every time', async () => {
		const { pool } = fakePool();
		const { client, dmSend } = fakeClient();
		fetchNoticesMock.mockResolvedValue([notice(2)]);

		for (let poll = 0; poll < 5; poll++) {
			await pollGuild(client, pool, config, logger, row('111111111111111111'));
		}

		expect(dmSend).toHaveBeenCalledTimes(1);
		expect(dmSend).toHaveBeenCalledWith(expect.stringContaining('Test Character'));
		expect(ackNoticesMock).toHaveBeenCalledTimes(5);
		for (const call of ackNoticesMock.mock.calls) {
			expect(call[2]).toEqual([2]);
		}
	});

	it('posts a new notice that arrives beside one already posted', async () => {
		const { pool } = fakePool();
		const { client, dmSend } = fakeClient();
		fetchNoticesMock.mockResolvedValueOnce([notice(2)]).mockResolvedValueOnce([notice(2), notice(9)]);

		await pollGuild(client, pool, config, logger, row('111111111111111111'));
		await pollGuild(client, pool, config, logger, row('111111111111111111'));

		expect(dmSend).toHaveBeenCalledTimes(2);
		expect(ackNoticesMock.mock.calls[1]?.[2]).toEqual([2, 9]);
	});

	it('keeps each guild to its own notices', async () => {
		const { pool, claimed } = fakePool();
		const { client, dmSend } = fakeClient();
		fetchNoticesMock.mockResolvedValue([notice(1)]);

		await pollGuild(client, pool, config, logger, row('111111111111111111'));
		await pollGuild(client, pool, config, logger, row('222222222222222222'));

		expect(dmSend).toHaveBeenCalledTimes(2);
		expect([...claimed].sort()).toEqual(['111111111111111111:1', '222222222222222222:1']);
	});
});

describe('pollGuild with a staff notice', () => {
	const warnMock = vi.mocked(logger.warn);

	beforeEach(() => {
		warnMock.mockClear();
	});

	it('tells whoever connected the chronicle when there is no staff channel, and still acknowledges the notice', async () => {
		const { pool } = fakePool();
		const { client, dmSend, usersFetch, channelSend } = fakeClient(true);
		fetchNoticesMock.mockResolvedValue([notice(5, null)]);

		await pollGuild(client, pool, config, logger, row('111111111111111111'));

		expect(channelSend).not.toHaveBeenCalled();
		expect(usersFetch).toHaveBeenCalledWith(CONNECTED_BY);
		expect(dmSend).toHaveBeenCalledTimes(1);
		expect(dmSend).toHaveBeenCalledWith(expect.stringContaining('no staff channel set'));
		expect(dmSend).toHaveBeenCalledWith(expect.stringContaining('Kingdom of Night'));
		expect(warnMock).toHaveBeenCalledWith(expect.objectContaining({ noticeId: 5, reason: 'missing' }), expect.any(String));
		expect(ackNoticesMock.mock.calls[0]?.[2]).toEqual([5]);
	});

	it('tells them at most once however many staff notices are dropped, but logs every one', async () => {
		const { pool } = fakePool();
		const { client, dmSend } = fakeClient();
		fetchNoticesMock.mockResolvedValueOnce([notice(5, null), notice(6, null)]).mockResolvedValueOnce([notice(7, null)]);

		await pollGuild(client, pool, config, logger, row('111111111111111111'));
		await pollGuild(client, pool, config, logger, row('111111111111111111'));

		expect(dmSend).toHaveBeenCalledTimes(1);
		expect(warnMock).toHaveBeenCalledTimes(3);
	});

	it('says the staff channel cannot be posted in when one is set but unreachable', async () => {
		const { pool } = fakePool([], STAFF_CHANNEL);
		const { client, dmSend } = fakeClient(false);
		fetchNoticesMock.mockResolvedValue([notice(5, null)]);

		await pollGuild(client, pool, config, logger, row('111111111111111111'));

		expect(dmSend).toHaveBeenCalledWith(expect.stringContaining("can't post in the staff channel"));
		expect(warnMock).toHaveBeenCalledWith(expect.objectContaining({ reason: 'unreachable' }), expect.any(String));
	});

	it('posts to the staff channel and warns nobody when it works', async () => {
		const { pool, warned } = fakePool([], STAFF_CHANNEL);
		const { client, dmSend, channelSend } = fakeClient(true);
		fetchNoticesMock.mockResolvedValue([notice(5, null)]);

		await pollGuild(client, pool, config, logger, row('111111111111111111'));

		expect(channelSend).toHaveBeenCalledTimes(1);
		expect(dmSend).not.toHaveBeenCalled();
		expect(warned.size).toBe(0);
		expect(warnMock).not.toHaveBeenCalled();
	});

	it('does not warn about a player notice, which never goes to the staff channel', async () => {
		const { pool, warned } = fakePool();
		const { client, dmSend } = fakeClient();
		fetchNoticesMock.mockResolvedValue([notice(5, 77)]);

		await pollGuild(client, pool, config, logger, row('111111111111111111'));

		expect(dmSend).toHaveBeenCalledTimes(1);
		expect(dmSend).toHaveBeenCalledWith(expect.stringContaining('Test Character'));
		expect(warned.size).toBe(0);
	});

	it('keeps each guild to its own warning', async () => {
		const { pool, warned } = fakePool();
		const { client, dmSend } = fakeClient();
		fetchNoticesMock.mockResolvedValue([notice(5, null)]);

		await pollGuild(client, pool, config, logger, row('111111111111111111'));
		await pollGuild(client, pool, config, logger, row('222222222222222222'));

		expect(dmSend).toHaveBeenCalledTimes(2);
		expect([...warned].sort()).toEqual(['111111111111111111', '222222222222222222']);
	});
});

describe('startNoticePoller', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.clearAllTimers();
		vi.useRealTimers();
	});

	it('never starts a guild poll while its last one is still running', async () => {
		const { pool } = fakePool([row('111111111111111111')]);
		const { client } = fakeClient();
		let release: (value: BotNotice[]) => void = () => undefined;
		fetchNoticesMock.mockImplementation(
			() =>
				new Promise<BotNotice[]>((resolve) => {
					release = resolve;
				})
		);

		startNoticePoller(client, pool, config, logger);
		await vi.advanceTimersByTimeAsync(30_000);
		await vi.advanceTimersByTimeAsync(30_000);
		await vi.advanceTimersByTimeAsync(30_000);

		expect(fetchNoticesMock).toHaveBeenCalledTimes(1);

		release([]);
		await vi.advanceTimersByTimeAsync(30_000);

		expect(fetchNoticesMock).toHaveBeenCalledTimes(2);
	});
});
