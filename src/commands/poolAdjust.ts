import { SlashCommandBuilder, MessageFlags, type ChatInputCommandInteraction, type AutocompleteInteraction } from 'discord.js';
import type { BotCommand, CommandContext } from './registry.js';
import { activeCharacterId, matchingCharacters, type LinkedCharacter } from './character.js';
import { beErrorMessage } from './beErrors.js';
import { callBe } from '../be/client.js';
import { decrypt } from '../crypto/secretBox.js';
import { t, resolveLocale, type Locale } from '../i18n/index.js';
import { adjustPool, wasClamped, type PoolAdjustResult } from '../be/temporaryState.js';
import { forgetPlayState, loadPlayState, spendPermanentPoint, type PermanentSpendResult, type PlayContext, type PoolKind } from '../be/play.js';
import { resolvePoolSelection } from '../lib/poolSelection.js';
import { permanentPools, playablePools, poolChoices } from '../lib/playChoices.js';

export interface ConnectionRow {
	be_connection_id: number;
	secret_enc: Buffer;
	rest_root: string;
	game_slug: string;
}

export interface LookupResponse {
	characters: LinkedCharacter[];
}

/**
 * The reply for a successful spend or regain: the pool's new temporary rating over its permanent one, with a note when
 * BE's own clamp kept it from moving the full amount. A pool that builds up has no permanent rating to be held to, so
 * it reads as a count.
 */
export function formatPoolReply(
	locale: Locale,
	poolName: string,
	before: number,
	result: PoolAdjustResult,
	delta: number,
	kind: PoolKind = 'ordinary'
): string {
	if (kind === 'accumulates') {
		return t(locale, 'pool.buildResult', { pool: poolName, temporary: result.temporary });
	}
	const base = t(locale, 'pool.result', { pool: poolName, temporary: result.temporary, permanent: result.permanent });
	return wasClamped(before, delta, result.temporary) ? base + t(locale, 'pool.clampedNote', { pool: poolName }) : base;
}

/**
 * The reply for a permanent spend: the rating it came down to, or the change a Storyteller has to approve first.
 */
export function formatPermanentReply(locale: Locale, poolName: string, result: PermanentSpendResult): string {
	if (result.waiting) {
		return t(locale, 'pool.permanentWaiting', { pool: poolName, change: result.change_id });
	}
	return t(locale, 'pool.permanentDone', { pool: poolName, permanent: result.permanent });
}

export async function loadConnection(context: CommandContext, guildId: string): Promise<ConnectionRow | null> {
	const { rows } = await context.pool.query<ConnectionRow>(
		'SELECT be_connection_id, secret_enc, rest_root, game_slug FROM connections WHERE guild_id = $1',
		[guildId]
	);
	return rows[0] ?? null;
}

export async function fetchLinkedCharacters(connection: ConnectionRow, secret: Buffer, discordUserId: string): Promise<LookupResponse> {
	return callBe<LookupResponse>(connection.rest_root, {
		method: 'GET',
		route: `/be/v1/${connection.game_slug}/bot/links/${discordUserId}`,
		signedAs: { connectionId: String(connection.be_connection_id), secret },
	});
}

export async function resolveCharacterId(
	context: CommandContext,
	interaction: ChatInputCommandInteraction | AutocompleteInteraction,
	characterOption: string | null
): Promise<number | null> {
	if (characterOption !== null) {
		return Number(characterOption);
	}
	return activeCharacterId(context, interaction);
}

export function playContext(connection: ConnectionRow, secret: Buffer, discordUserId: string, characterId: number): PlayContext {
	return { connection, secret, discordUserId, characterId };
}

/**
 * Builds `/spend` or `/regain`: identical in every way except the sign the amount is applied with, the command's own
 * name and description, its default reason and whether it can spend a permanent point.
 */
export function createPoolAdjustCommand(options: {
	name: string;
	description: string;
	descriptionPtBr: string;
	sign: 1 | -1;
	defaultReason: string;
	allowPermanent?: boolean;
}): BotCommand {
	const builder = new SlashCommandBuilder()
		.setName(options.name)
		.setDescription(options.description)
		.setDescriptionLocalizations({ 'pt-BR': options.descriptionPtBr })
		.addStringOption((option) =>
			option
				.setName('pool')
				.setDescription('Which pool - leave out when your character holds only one')
				.setDescriptionLocalizations({ 'pt-BR': 'Qual reserva - deixe vazio se seu personagem só tem uma' })
				.setAutocomplete(true)
		)
		.addIntegerOption((option) =>
			option
				.setName('amount')
				.setDescription('How many points (default 1)')
				.setDescriptionLocalizations({ 'pt-BR': 'Quantos pontos (padrão 1)' })
				.setMinValue(1)
		);
	if (options.allowPermanent) {
		builder.addBooleanOption((option) =>
			option
				.setName('permanent')
				.setDescription('Spend a permanent point instead - for the pools the books spend that way, such as Willpower')
				.setDescriptionLocalizations({
					'pt-BR': 'Gasta um ponto permanente - para as reservas que os livros gastam assim, como Força de Vontade',
				})
		);
	}
	builder
		.addStringOption((option) =>
			option
				.setName('character')
				.setDescription('The character (defaults to your active character)')
				.setDescriptionLocalizations({ 'pt-BR': 'O personagem (o padrão é seu personagem ativo)' })
				.setAutocomplete(true)
		)
		.addStringOption((option) =>
			option
				.setName('reason')
				.setDescription('Why - shown on the chronicle site')
				.setDescriptionLocalizations({ 'pt-BR': 'Por quê - aparece no site da crônica' })
		);

	return {
		data: builder as SlashCommandBuilder,

		async autocomplete(interaction: AutocompleteInteraction, context: CommandContext): Promise<void> {
			if (!interaction.inGuild() || !interaction.guildId) {
				await interaction.respond([]);
				return;
			}
			const connection = await loadConnection(context, interaction.guildId);
			if (!connection) {
				await interaction.respond([]);
				return;
			}
			const secret = decrypt(connection.secret_enc, context.config.secretKey);
			const focused = interaction.options.getFocused(true);
			const locale = resolveLocale(interaction.locale);

			try {
				if (focused.name === 'character') {
					const lookup = await fetchLinkedCharacters(connection, secret, interaction.user.id);
					const matches = matchingCharacters(lookup.characters, focused.value);
					await interaction.respond(matches.map((character) => ({ name: character.name, value: String(character.id) })));
					return;
				}

				if (focused.name === 'pool') {
					const characterOption = interaction.options.getString('character');
					const characterId = await resolveCharacterId(context, interaction, characterOption);
					if (characterId === null) {
						await interaction.respond([]);
						return;
					}
					const state = await loadPlayState(playContext(connection, secret, interaction.user.id, characterId));
					const pools = options.allowPermanent && interaction.options.getBoolean('permanent') ? permanentPools(state) : playablePools(state);
					await interaction.respond(poolChoices(pools, focused.value, locale));
					return;
				}

				await interaction.respond([]);
			} catch {
				await interaction.respond([]);
			}
		},

		async execute(interaction: ChatInputCommandInteraction, context: CommandContext): Promise<void> {
			const locale = resolveLocale(interaction.locale);
			if (!interaction.inGuild() || !interaction.guildId) {
				return;
			}
			const guildId = interaction.guildId;

			const connection = await loadConnection(context, guildId);
			if (!connection) {
				await interaction.reply({ content: t(locale, 'disconnect.notConnected'), flags: MessageFlags.Ephemeral });
				return;
			}

			const characterOption = interaction.options.getString('character');
			const poolOption = interaction.options.getString('pool');
			const amount = interaction.options.getInteger('amount') ?? 1;
			const permanent = options.allowPermanent === true && interaction.options.getBoolean('permanent') === true;
			const reason = interaction.options.getString('reason') ?? (permanent ? 'Spent a permanent point in play' : options.defaultReason);

			await interaction.deferReply({ flags: MessageFlags.Ephemeral });
			const secret = decrypt(connection.secret_enc, context.config.secretKey);

			const characterId = await resolveCharacterId(context, interaction, characterOption);
			if (characterId === null) {
				await interaction.editReply(t(locale, 'sheet.noCharacter'));
				return;
			}

			let lookup: LookupResponse;
			try {
				lookup = await fetchLinkedCharacters(connection, secret, interaction.user.id);
			} catch {
				lookup = { characters: [] };
			}
			if (!lookup.characters.some((character) => character.id === characterId)) {
				await interaction.editReply(t(locale, 'pool.onlyOwnCharacter'));
				return;
			}
			const characterName = lookup.characters.find((character) => character.id === characterId)?.name ?? '';
			const ctx = playContext(connection, secret, interaction.user.id, characterId);

			if (permanent && amount > 1) {
				await interaction.editReply(t(locale, 'pool.permanentOne'));
				return;
			}

			let pools;
			try {
				const state = await loadPlayState(ctx, { fresh: true });
				pools = permanent ? permanentPools(state) : playablePools(state);
			} catch (error) {
				context.logger.warn({ guildId, error: error instanceof Error ? error.message : String(error) }, `/${options.name} failed`);
				await interaction.editReply(beErrorMessage(locale, error));
				return;
			}

			const selection = resolvePoolSelection(pools, poolOption);
			if (selection.kind === 'none') {
				await interaction.editReply(t(locale, permanent ? 'pool.permanentNone' : 'pool.none', { character: characterName }));
				return;
			}
			if (selection.kind === 'notFound') {
				await interaction.editReply(t(locale, 'pool.notFound'));
				return;
			}
			if (selection.kind === 'ambiguous') {
				await interaction.editReply(
					t(locale, 'pool.ambiguous', { character: characterName, pools: selection.pools.map((pool) => pool.label).join(', ') })
				);
				return;
			}

			const { pool } = selection;

			try {
				if (permanent) {
					const result = await spendPermanentPoint(ctx, pool.blockSlug, pool.poolName, reason);
					forgetPlayState(ctx);
					await interaction.editReply(formatPermanentReply(locale, pool.label, result));
					return;
				}
				const delta = options.sign * amount;
				const result = await adjustPool(connection, secret, interaction.user.id, characterId, pool.blockSlug, pool.poolName, delta, reason);
				forgetPlayState(ctx);
				await interaction.editReply(formatPoolReply(locale, pool.label, pool.temporary, result, delta, pool.kind));
			} catch (error) {
				context.logger.warn({ guildId, error: error instanceof Error ? error.message : String(error) }, `/${options.name} failed`);
				await interaction.editReply(beErrorMessage(locale, error));
			}
		},
	};
}
