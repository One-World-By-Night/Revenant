import { ChannelType, type Client, type TextChannel } from 'discord.js';
import type { Pool } from 'pg';
import type { Config } from '../config.js';
import type { Logger } from '../log.js';
import { decrypt } from '../crypto/secretBox.js';
import { fetchNotices, ackNotices } from '../be/notices.js';
import { fetchApprovedLinksForRouting } from '../be/rooms.js';
import { resolveDestination } from './route.js';
import { formatNotice } from '../render/notices.js';
import { resolveLocale, t, type Locale } from '../i18n/index.js';
import type { Connection } from '../be/temporaryState.js';

const DEFAULT_POLL_SECONDS = 30;

export interface ConnectionRow {
	guild_id: string;
	be_connection_id: number;
	secret_enc: Buffer;
	rest_root: string;
	game_slug: string;
	game_name: string;
	connected_by: string;
}

async function deliver(client: Client, channelId: string, text: string): Promise<boolean> {
	const channel = await client.channels.fetch(channelId).catch(() => null);
	if (!channel?.isTextBased() || channel.type !== ChannelType.GuildText) {
		return false;
	}
	await (channel as TextChannel).send(text);
	return true;
}

async function deliverDm(client: Client, discordUserId: string, text: string): Promise<boolean> {
	const user = await client.users.fetch(discordUserId).catch(() => null);
	if (!user) {
		return false;
	}
	await user.send(text).catch(() => undefined);
	return true;
}

/**
 * Records one notice as posted for a guild, before it is sent. True when this call recorded it; false when it was
 * recorded already, so it is never posted a second time.
 */
export async function claimNotice(pool: Pool, guildId: string, noticeId: number): Promise<boolean> {
	const { rowCount } = await pool.query(
		'INSERT INTO delivered_notices (guild_id, notice_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
		[guildId, noticeId]
	);
	return rowCount === 1;
}

/**
 * Records that a guild is being told its staff notices have nowhere to go, at most once a week. True when this call
 * recorded it; false when the guild was told within the last week.
 */
export async function claimStaffWarning(pool: Pool, guildId: string): Promise<boolean> {
	const { rowCount } = await pool.query(
		`INSERT INTO guild_settings (guild_id, staff_notice_warned_at) VALUES ($1, now())
		 ON CONFLICT (guild_id) DO UPDATE SET staff_notice_warned_at = now()
		 WHERE guild_settings.staff_notice_warned_at IS NULL
		    OR guild_settings.staff_notice_warned_at < now() - interval '7 days'`,
		[guildId]
	);
	return rowCount === 1;
}

/**
 * Logs a staff notice that could not be posted and, at most once a week per guild, sends a direct message to whoever
 * connected the chronicle saying why: no staff channel is set, or the one set cannot be posted in.
 */
async function warnStaffNoticeDropped(
	client: Client,
	pool: Pool,
	logger: Logger,
	row: ConnectionRow,
	locale: Locale,
	reason: 'missing' | 'unreachable',
	noticeId: number
): Promise<void> {
	logger.warn({ guildId: row.guild_id, noticeId, reason }, 'staff notice dropped: no staff channel to post it in');
	if (!(await claimStaffWarning(pool, row.guild_id))) {
		return;
	}
	const key = reason === 'missing' ? 'notice.staffChannelMissing' : 'notice.staffChannelUnreachable';
	await deliverDm(client, row.connected_by, t(locale, key, { gameName: row.game_name }));
}

/**
 * Guilds with a poll still running.
 */
const inFlight = new Set<string>();

/**
 * Reads one guild's undelivered notices, posts each one not posted before, and acknowledges them all.
 */
export async function pollGuild(client: Client, pool: Pool, config: Config, logger: Logger, row: ConnectionRow): Promise<void> {
	const secret = decrypt(row.secret_enc, config.secretKey);
	const connection: Connection = { be_connection_id: row.be_connection_id, rest_root: row.rest_root, game_slug: row.game_slug };

	const notices = await fetchNotices(connection, secret);
	if (notices.length === 0) {
		return;
	}

	const links = await fetchApprovedLinksForRouting(connection, secret);
	const { rows: settingsRows } = await pool.query<{ staff_channel_id: string | null; locale: string | null }>(
		'SELECT staff_channel_id, locale FROM guild_settings WHERE guild_id = $1',
		[row.guild_id]
	);
	const staffChannelId = settingsRows[0]?.staff_channel_id ?? null;
	const locale = resolveLocale(settingsRows[0]?.locale ?? undefined);

	const delivered: number[] = [];
	for (const notice of notices) {
		delivered.push(notice.id);
		if (!(await claimNotice(pool, row.guild_id, notice.id))) {
			continue;
		}
		const destination = resolveDestination(notice, links);
		const text = formatNotice(locale, notice);
		try {
			if (destination.kind === 'room') {
				await deliver(client, destination.channelId, text);
			} else if (destination.kind === 'dm') {
				await deliverDm(client, destination.discordUserId, text);
			} else if (destination.kind === 'staff') {
				const posted = staffChannelId ? await deliver(client, staffChannelId, text) : false;
				if (!posted) {
					await warnStaffNoticeDropped(client, pool, logger, row, locale, staffChannelId ? 'unreachable' : 'missing', notice.id);
				}
			}
		} catch (error) {
			logger.warn(
				{ guildId: row.guild_id, noticeId: notice.id, error: error instanceof Error ? error.message : String(error) },
				'failed to deliver a notice'
			);
		}
	}

	await ackNotices(connection, secret, delivered);
}

/**
 * Starts the recurring poll: every chronicle's own undelivered notices, read and delivered on the
 * interval `EVENT_POLL_SECONDS` names (30s when unset).
 */
export function startNoticePoller(client: Client, pool: Pool, config: Config, logger: Logger): void {
	const intervalMs = (config.eventPollSeconds ?? DEFAULT_POLL_SECONDS) * 1000;

	setInterval(() => {
		pool
			.query<ConnectionRow>(
				'SELECT guild_id, be_connection_id, secret_enc, rest_root, game_slug, game_name, connected_by FROM connections'
			)
			.then(async ({ rows }) => {
				for (const row of rows) {
					if (inFlight.has(row.guild_id)) {
						continue;
					}
					inFlight.add(row.guild_id);
					try {
						await pollGuild(client, pool, config, logger, row);
					} catch (error) {
						logger.warn(
							{ guildId: row.guild_id, error: error instanceof Error ? error.message : String(error) },
							'notice poll failed for this guild'
						);
					} finally {
						inFlight.delete(row.guild_id);
					}
				}
			})
			.catch((error: unknown) => {
				logger.warn({ error: error instanceof Error ? error.message : String(error) }, 'notice poll failed');
			});
	}, intervalMs);
}
