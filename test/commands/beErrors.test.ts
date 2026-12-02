import { describe, it, expect } from 'vitest';
import { BeApiError } from '../../src/be/client.js';
import { beErrorMessage } from '../../src/commands/beErrors.js';
import { t } from '../../src/i18n/index.js';

describe('beErrorMessage', () => {
	it('shows the site\'s own message when it refused a call', () => {
		const error = new BeApiError('route_error', 409, 'nothing_left', 'There is not enough of Agile left to spend tonight.');
		expect(beErrorMessage('en-US', error)).toBe('There is not enough of Agile left to spend tonight.');
	});

	it('shows the site\'s message for a pool with no temporary points, not "didn\'t answer"', () => {
		const error = new BeApiError('route_error', 400, 'rating_only', 'Morality has no temporary points.');
		expect(beErrorMessage('en-US', error)).toBe('Morality has no temporary points.');
	});

	it('says a refusal with no message was refused', () => {
		const error = new BeApiError('route_error', 400, null, null);
		expect(beErrorMessage('en-US', error)).toBe(t('en-US', 'shared.refused'));
	});

	it('says the site needs updating when it has no such route', () => {
		const error = new BeApiError('route_error', 404, 'rest_no_route', 'No route was found matching the URL and request method.');
		expect(beErrorMessage('en-US', error)).toBe(t('en-US', 'shared.needsUpdate'));
	});

	it('keeps a missing character as the site\'s own message', () => {
		const error = new BeApiError('route_error', 404, 'character_not_found', 'Character not found in this game.');
		expect(beErrorMessage('en-US', error)).toBe('Character not found in this game.');
	});

	it('says the site did not answer for a network failure or a server error', () => {
		expect(beErrorMessage('en-US', new BeApiError('unreachable', null, null, null))).toBe(t('en-US', 'shared.unreachable'));
		expect(beErrorMessage('en-US', new BeApiError('unreachable', 502, null, null))).toBe(t('en-US', 'shared.unreachable'));
		expect(beErrorMessage('en-US', new Error('socket hang up'))).toBe(t('en-US', 'shared.unreachable'));
	});

	it('keeps the messages for an unlinked user, a ended connection and the bot\'s own defect', () => {
		expect(beErrorMessage('en-US', new BeApiError('user_not_linked', 403, 'bot_user_not_linked', null))).toBe(t('en-US', 'shared.userNotLinked'));
		expect(beErrorMessage('en-US', new BeApiError('auth_failed', 401, 'bot_auth_failed', null))).toBe(t('en-US', 'shared.connectionEndedFromSite'));
		expect(beErrorMessage('en-US', new BeApiError('bot_defect', 403, 'bot_route_not_allowed', null))).toBe(t('en-US', 'shared.botDefect'));
	});

	it('answers in Portuguese when asked, for the bot\'s own wording', () => {
		const error = new BeApiError('unreachable', null, null, null);
		expect(beErrorMessage('pt-BR', error)).toBe(t('pt-BR', 'shared.unreachable'));
		expect(t('pt-BR', 'shared.unreachable')).not.toBe(t('en-US', 'shared.unreachable'));
	});
});
