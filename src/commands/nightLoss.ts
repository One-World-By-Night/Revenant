import { SlashCommandBuilder, MessageFlags, type ChatInputCommandInteraction, type AutocompleteInteraction } from 'discord.js';
import type { BotCommand, CommandContext } from './registry.js';
import { matchingCharacters } from './character.js';
import { fetchLinkedCharacters, loadConnection, playContext, resolveCharacterId, type LookupResponse } from './poolAdjust.js';
import { beErrorMessage } from './beErrors.js';
import { decrypt } from '../crypto/secretBox.js';
import { t, resolveLocale, type Locale } from '../i18n/index.js';
import { addNightLoss, type NightLosses } from '../be/temporaryState.js';
import { forgetPlayState, loadPlayState, undoNightLoss, type PlayState } from '../be/play.js';
import { findSpendItem, leftAfter, putBackChoices, spendChoices } from '../lib/playChoices.js';

/**
 * The most points `/lose` or `/putback` moves in one go; each point is its own call to the chronicle's site.
 */
const MAX_AMOUNT = 10;

export function formatLoseReply(locale: Locale, item: string, held: number, left: number): string {
	return t(locale, 'lose.result', { item, held, left });
}

export function formatPutBackReply(locale: Locale, item: string, held: number, left: number): string {
	return t(locale, 'putback.result', { item, held, left });
}

function anythingSpent(state: PlayState): boolean {
	return state.spend.some((group) => group.rows.some((row) => row.spent > 0));
}

/**
 * Builds `/lose` or `/putback`: the same item picker, character and reason, one spending a point of a Trait or a level
 * of an Ability and the other putting it back.
 */
function createNightLossCommand(options: {
	name: string;
	undo: boolean;
	description: string;
	descriptionPtBr: string;
	itemDescription: string;
	itemDescriptionPtBr: string;
	defaultReason: string;
}): BotCommand {
	const builder = new SlashCommandBuilder()
		.setName(options.name)
		.setDescription(options.description)
		.setDescriptionLocalizations({ 'pt-BR': options.descriptionPtBr })
		.addStringOption((option) =>
			option
				.setName('item')
				.setDescription(options.itemDescription)
				.setDescriptionLocalizations({ 'pt-BR': options.itemDescriptionPtBr })
				.setRequired(true)
				.setAutocomplete(true)
		)
		.addIntegerOption((option) =>
			option
				.setName('amount')
				.setDescription('How many points (default 1)')
				.setDescriptionLocalizations({ 'pt-BR': 'Quantos pontos (padrão 1)' })
				.setMinValue(1)
				.setMaxValue(MAX_AMOUNT)
		)
		.addStringOption((option) =>
			option
				.setName('character')
				.setDescription('The character (defaults to your active character)')
				.setDescriptionLocalizations({ 'pt-BR': 'O personagem (o padrão é seu personagem ativo)' })
				.setAutocomplete(true)
		);
	if (!options.undo) {
		builder.addStringOption((option) =>
			option
				.setName('reason')
				.setDescription('Why - shown on the chronicle site')
				.setDescriptionLocalizations({ 'pt-BR': 'Por quê - aparece no site da crônica' })
		);
	}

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

				if (focused.name === 'item') {
					const characterId = await resolveCharacterId(context, interaction, interaction.options.getString('character'));
					if (characterId === null) {
						await interaction.respond([]);
						return;
					}
					const state = await loadPlayState(playContext(connection, secret, interaction.user.id, characterId));
					await interaction.respond(
						options.undo ? putBackChoices(state, focused.value, locale) : spendChoices(state, focused.value, locale)
					);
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

			const itemOption = interaction.options.getString('item', true);
			const amount = interaction.options.getInteger('amount') ?? 1;
			const reason = options.undo ? options.defaultReason : (interaction.options.getString('reason') ?? options.defaultReason);

			await interaction.deferReply({ flags: MessageFlags.Ephemeral });
			const secret = decrypt(connection.secret_enc, context.config.secretKey);

			const characterId = await resolveCharacterId(context, interaction, interaction.options.getString('character'));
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
				await interaction.editReply(t(locale, 'lose.onlyOwnCharacter'));
				return;
			}
			const characterName = lookup.characters.find((character) => character.id === characterId)?.name ?? '';
			const ctx = playContext(connection, secret, interaction.user.id, characterId);

			let state: PlayState;
			try {
				state = await loadPlayState(ctx, { fresh: true });
			} catch (error) {
				context.logger.warn({ guildId, error: error instanceof Error ? error.message : String(error) }, `/${options.name} failed`);
				await interaction.editReply(beErrorMessage(locale, error));
				return;
			}

			const item = findSpendItem(state, itemOption);
			if (item === null) {
				if (state.spend.length === 0) {
					await interaction.editReply(t(locale, 'lose.none', { character: characterName }));
				} else if (options.undo && !anythingSpent(state)) {
					await interaction.editReply(t(locale, 'putback.none', { character: characterName }));
				} else {
					await interaction.editReply(t(locale, 'lose.notFound'));
				}
				return;
			}

			let losses: NightLosses | null = null;
			let done = 0;
			try {
				for (; done < amount; done += 1) {
					losses = options.undo
						? await undoNightLoss(ctx, item.kind, item.blockSlug, item.name)
						: await addNightLoss(
								connection,
								secret,
								interaction.user.id,
								characterId,
								item.kind,
								item.blockSlug,
								item.name,
								reason,
								item.kind === 'ability' ? 1 : undefined
							);
				}
			} catch (error) {
				context.logger.warn({ guildId, error: error instanceof Error ? error.message : String(error) }, `/${options.name} failed`);
				forgetPlayState(ctx);
				const message = beErrorMessage(locale, error);
				if (done === 0 || losses === null) {
					await interaction.editReply(message);
					return;
				}
				const { held, left } = leftAfter(item, losses);
				await interaction.editReply(
					`${t(locale, options.undo ? 'putback.partial' : 'lose.partial', { done, wanted: amount, item: item.label, reason: message })}\n${
						options.undo ? formatPutBackReply(locale, item.label, held, left) : formatLoseReply(locale, item.label, held, left)
					}`
				);
				return;
			}

			forgetPlayState(ctx);
			const { held, left } = leftAfter(item, losses as NightLosses);
			await interaction.editReply(
				options.undo ? formatPutBackReply(locale, item.label, held, left) : formatLoseReply(locale, item.label, held, left)
			);
		},
	};
}

export const loseCommand = createNightLossCommand({
	name: 'lose',
	undo: false,
	description: 'Spend a point of a Trait or a level of an Ability tonight',
	descriptionPtBr: 'Gasta um ponto de um Traço ou um nível de uma Habilidade esta noite',
	itemDescription: 'Which Trait or Ability',
	itemDescriptionPtBr: 'Qual Traço ou Habilidade',
	defaultReason: 'Spent in play',
});

export const putBackCommand = createNightLossCommand({
	name: 'putback',
	undo: true,
	description: 'Put back a point of a Trait or a level of an Ability spent tonight',
	descriptionPtBr: 'Devolve um ponto de um Traço ou um nível de uma Habilidade gasto esta noite',
	itemDescription: 'Which Trait or Ability',
	itemDescriptionPtBr: 'Qual Traço ou Habilidade',
	defaultReason: 'Put back in play',
});
