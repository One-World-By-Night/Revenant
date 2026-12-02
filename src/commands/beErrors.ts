import { BeApiError } from '../be/client.js';
import { t, type Locale } from '../i18n/index.js';

/**
 * The words for a call to the chronicle's site that failed: the site's own message when it answered and refused, and
 * the bot's own wording for a site that did not answer, a player who is not linked, a connection that ended, a site
 * too old to have the route and a request the bot should not have made.
 */
export function beErrorMessage(locale: Locale, error: unknown): string {
	if (!(error instanceof BeApiError)) {
		return t(locale, 'shared.unreachable');
	}
	switch (error.kind) {
		case 'user_not_linked':
			return t(locale, 'shared.userNotLinked');
		case 'auth_failed':
			return t(locale, 'shared.connectionEndedFromSite');
		case 'bot_defect':
			return t(locale, 'shared.botDefect');
		case 'unreachable':
			return t(locale, 'shared.unreachable');
		case 'route_error':
			if (error.httpStatus === 404 && error.beCode === 'rest_no_route') {
				return t(locale, 'shared.needsUpdate');
			}
			return error.beMessage ?? t(locale, 'shared.refused');
	}
}
