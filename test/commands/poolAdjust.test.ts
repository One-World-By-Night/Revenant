import { describe, it, expect } from 'vitest';
import { formatPoolReply, formatPermanentReply } from '../../src/commands/poolAdjust.js';

describe('formatPoolReply', () => {
	it('shows the new temporary rating over permanent', () => {
		expect(formatPoolReply('en-US', 'Blood', 10, { permanent: 10, temporary: 8 }, -2)).toBe('**Blood**: 8 of 10 temporary');
	});

	it('adds a clamped note when the pool moved by less than the requested delta', () => {
		const reply = formatPoolReply('en-US', 'Blood', 1, { permanent: 10, temporary: 0 }, -2);
		expect(reply).toContain('**Blood**: 0 of 10 temporary');
		expect(reply).toContain('clamped');
	});

	it('adds no clamped note when the pool moved by the full requested delta', () => {
		const reply = formatPoolReply('en-US', 'Blood', 10, { permanent: 10, temporary: 8 }, -2);
		expect(reply).not.toContain('clamped');
	});

	it('renders in Portuguese when asked', () => {
		const reply = formatPoolReply('pt-BR', 'Sangue', 10, { permanent: 10, temporary: 8 }, -2);
		expect(reply).toBe('**Sangue**: 8 de 10 temporário');
	});
});

describe('formatPoolReply for a pool that builds up', () => {
	it('gives the count and does not say it was spent or regained', () => {
		expect(formatPoolReply('en-US', 'Paradox', 3, { permanent: 0, temporary: 4 }, 1, 'accumulates')).toBe('**Paradox** is now 4.');
	});

	it('adds no clamped note, since the pool has no permanent rating to be held to', () => {
		expect(formatPoolReply('en-US', 'Paradox', 20, { permanent: 0, temporary: 20 }, 1, 'accumulates')).not.toContain('clamped');
	});

	it('renders in Portuguese when asked', () => {
		expect(formatPoolReply('pt-BR', 'Paradoxo', 3, { permanent: 0, temporary: 4 }, 1, 'accumulates')).toBe('**Paradoxo** agora está em 4.');
	});
});

describe('formatPermanentReply', () => {
	it('says a permanent point was spent and what the rating is now', () => {
		expect(formatPermanentReply('en-US', 'Willpower', { applied: true, waiting: false, permanent: 4, temporary: 4 })).toBe(
			'Spent a permanent point of **Willpower**. It is now 4.'
		);
	});

	it('says a spend is waiting for a Storyteller, with its change number', () => {
		expect(formatPermanentReply('en-US', 'Willpower', { applied: false, waiting: true, change_id: 123 })).toBe(
			'A permanent point of **Willpower** is waiting for a Storyteller (change 123).'
		);
	});

	it('renders in Portuguese when asked', () => {
		expect(formatPermanentReply('pt-BR', 'Força de Vontade', { applied: false, waiting: true, change_id: 7 })).toContain('Storyteller');
	});
});
