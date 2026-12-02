import { describe, it, expect } from 'vitest';
import { formatLoseReply, formatPutBackReply, loseCommand, putBackCommand } from '../../src/commands/nightLoss.js';

describe('formatLoseReply', () => {
	it('names what was spent and how much of it is left tonight', () => {
		expect(formatLoseReply('en-US', 'Occult', 3, 2)).toBe('Spent **Occult**. 2 of 3 left tonight.');
	});

	it('says so when none is left', () => {
		expect(formatLoseReply('en-US', 'Agile', 1, 0)).toBe('Spent **Agile**. 0 of 1 left tonight.');
	});

	it('renders in Portuguese when asked', () => {
		expect(formatLoseReply('pt-BR', 'Ocultismo', 3, 2)).toBe('Gastou **Ocultismo**. Restam 2 de 3 esta noite.');
	});
});

describe('formatPutBackReply', () => {
	it('names what was put back and how much of it is left tonight', () => {
		expect(formatPutBackReply('en-US', 'Occult', 3, 3)).toBe('Put back **Occult**. 3 of 3 left tonight.');
	});

	it('renders in Portuguese when asked', () => {
		expect(formatPutBackReply('pt-BR', 'Ocultismo', 3, 3)).toBe('Devolveu **Ocultismo**. Restam 3 de 3 esta noite.');
	});
});

describe('the commands', () => {
	it('are /lose and /putback, each with an item to pick from the sheet', () => {
		const lose = loseCommand.data.toJSON();
		const putback = putBackCommand.data.toJSON();
		expect(lose.name).toBe('lose');
		expect(putback.name).toBe('putback');
		for (const json of [lose, putback]) {
			const item = json.options?.find((option) => option.name === 'item');
			expect(item).toMatchObject({ required: true, autocomplete: true });
			expect(json.options?.map((option) => option.name)).toContain('character');
			expect(json.description_localizations?.['pt-BR']).toBeTruthy();
		}
	});

	it('asks for a reason only when spending, since putting one back records none', () => {
		expect(loseCommand.data.toJSON().options?.map((option) => option.name)).toContain('reason');
		expect(putBackCommand.data.toJSON().options?.map((option) => option.name)).not.toContain('reason');
	});

	it('lets /lose take a few points at once', () => {
		const amount = loseCommand.data.toJSON().options?.find((option) => option.name === 'amount');
		expect(amount).toMatchObject({ min_value: 1, max_value: 10 });
	});
});
