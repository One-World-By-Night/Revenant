import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { writeFileSync, readFileSync, rmSync } from 'node:fs';
import { discoverRestRoot } from '../../src/be/discover.js';
import { BeApiError } from '../../src/be/client.js';
import { fetchPlayState, spendPermanentPoint, undoNightLoss, type PlayContext } from '../../src/be/play.js';
import { addNightLoss, adjustPool } from '../../src/be/temporaryState.js';
import { beErrorMessage } from '../../src/commands/beErrors.js';
import { findSpendItem, itemValue, leftAfter, playablePools } from '../../src/lib/playChoices.js';

const WP_PATH = '/Users/greghacke/owbn/_sandboxes/_localwp';
const WP_CLI = '/opt/homebrew/Cellar/wp-cli/2.12.0/bin/wp';
const SITE = 'http://localhost:8910';
const SLUG = 'revenant-it-play';
const PLAYER = 'it-test-play-player';
const STRANGER = 'it-test-play-stranger';
const SETUP_SCRIPT = '/tmp/revenant-it-play-setup.php';
const TEARDOWN_SCRIPT = '/tmp/revenant-it-play-teardown.php';
const FIXTURE_FILE = '/tmp/revenant-it-play-fixture.json';

function wpEvalFile(scriptPath: string): void {
	execFileSync(WP_CLI, ['eval-file', scriptPath, '--path=.'], { cwd: WP_PATH });
}

interface Fixture {
	character_id: number;
	connection_id: number;
	secret: string;
}

/**
 * A real round trip against the local Beyond Elysium site for the play state and the routes `/lose`, `/putback` and a
 * permanent `/spend` call: the bot's signed calls, through the real allowlist and the site's own rules.
 */
describe("against the local Beyond Elysium site, a character's play state", () => {
	let ctx: PlayContext;
	let strangerCtx: PlayContext;

	beforeAll(async () => {
		writeFileSync(
			SETUP_SCRIPT,
			`<?php
$slug = '${SLUG}';
if ( \\BeyondElysium\\Models\\Game::find_by_slug( $slug ) ) {
	\\BeyondElysium\\Models\\Game::delete_with_content( $slug );
}
$game_id = (int) \\BeyondElysium\\Models\\Game::create( [ 'slug' => $slug, 'name' => 'Revenant Play Test' ] );
$connected = \\BeyondElysium\\Models\\Bot_Connection::connect( $game_id, 'it-play-guild', 'IT Play Guild', 1 );

foreach ( [ 'it-play-player', 'it-play-stranger' ] as $login ) {
	$existing = get_user_by( 'login', $login );
	if ( $existing ) {
		wp_delete_user( $existing->ID );
	}
}
$player_id = \\wp_insert_user( [ 'user_login' => 'it-play-player', 'user_pass' => wp_generate_password(), 'role' => 'subscriber' ] );
\\BeyondElysium\\Models\\Game_Member::set_role( $game_id, $player_id, 'player' );
$stranger_id = \\wp_insert_user( [ 'user_login' => 'it-play-stranger', 'user_pass' => wp_generate_password(), 'role' => 'subscriber' ] );
\\BeyondElysium\\Models\\Game_Member::set_role( $game_id, $stranger_id, 'player' );

$character_id = (int) \\BeyondElysium\\Models\\Character::create( [
	'name' => 'IT Play Vampire', 'stack_slug' => 'vampire', 'owner_type' => 'chronicle', 'owner_slug' => $slug,
	'wp_user_id' => $player_id,
] );
\\BeyondElysium\\Models\\Character::update_sheet_data( $character_id, [
	'vampire-resources'   => [
		'Blood'     => [ 'permanent' => 10, 'temporary' => 6 ],
		'Willpower' => [ 'permanent' => 5, 'temporary' => 5 ],
		'Morality'  => [ 'permanent' => 7, 'temporary' => 7 ],
	],
	'vampire-abilities'   => [ [ 'name' => 'Brawl', 'count' => 3 ], [ 'name' => 'Occult', 'count' => 2 ] ],
	'met-physical-traits' => [ [ 'name' => 'Agile', 'count' => 1 ], [ 'name' => 'Athletic', 'count' => 2 ] ],
] );

$stranger_character = (int) \\BeyondElysium\\Models\\Character::create( [
	'name' => 'IT Play Stranger', 'stack_slug' => 'vampire', 'owner_type' => 'chronicle', 'owner_slug' => $slug,
	'wp_user_id' => $stranger_id,
] );

$link = \\BeyondElysium\\Models\\Discord_Link::start_or_renew( $game_id, '${PLAYER}', 'it-play-player-discord' );
\\BeyondElysium\\Models\\Discord_Link::confirm( \\BeyondElysium\\Models\\Discord_Link::find( $link['link_id'] ), $player_id, [ $character_id ], true );
$other = \\BeyondElysium\\Models\\Discord_Link::start_or_renew( $game_id, '${STRANGER}', 'it-play-stranger-discord' );
\\BeyondElysium\\Models\\Discord_Link::confirm( \\BeyondElysium\\Models\\Discord_Link::find( $other['link_id'] ), $stranger_id, [ $stranger_character ], true );

file_put_contents( '${FIXTURE_FILE}', wp_json_encode( [
	'character_id' => $character_id,
	'connection_id' => $connected['id'],
	'secret' => $connected['secret'],
] ) );
`
		);
		wpEvalFile(SETUP_SCRIPT);
		const fixture = JSON.parse(readFileSync(FIXTURE_FILE, 'utf8')) as Fixture;
		const restRoot = await discoverRestRoot(SITE, { allowInsecureLocalhost: true });
		const connection = { be_connection_id: fixture.connection_id, rest_root: restRoot, game_slug: SLUG };
		const secret = Buffer.from(fixture.secret, 'base64url');
		ctx = { connection, secret, discordUserId: PLAYER, characterId: fixture.character_id };
		strangerCtx = { ...ctx, discordUserId: STRANGER };
	});

	afterAll(() => {
		writeFileSync(
			TEARDOWN_SCRIPT,
			`<?php
\\BeyondElysium\\Models\\Game::delete_with_content( '${SLUG}' );
foreach ( [ 'it-play-player', 'it-play-stranger' ] as $login ) {
	$existing = get_user_by( 'login', $login );
	if ( $existing ) {
		wp_delete_user( $existing->ID );
	}
}
`
		);
		wpEvalFile(TEARDOWN_SCRIPT);
		rmSync(SETUP_SCRIPT, { force: true });
		rmSync(TEARDOWN_SCRIPT, { force: true });
		rmSync(FIXTURE_FILE, { force: true });
	});

	it('reads the pools with their kind, the spend rows and the XP', async () => {
		const state = await fetchPlayState(ctx);

		expect(state.character.name).toBe('IT Play Vampire');
		expect(state.pools.map((pool) => [pool.name, pool.kind])).toEqual([
			['Blood', 'ordinary'],
			['Willpower', 'ordinary'],
			['Morality', 'rating_only'],
		]);
		expect(state.pools.find((pool) => pool.name === 'Willpower')?.permanent_spend).toBe(true);
		expect(playablePools(state).map((pool) => pool.poolName)).toEqual(['Blood', 'Willpower']);
		expect(state.spend.map((group) => [group.block_slug, group.kind])).toEqual([
			['vampire-abilities', 'ability'],
			['met-physical-traits', 'trait'],
		]);
		expect(state.health_levels).toBe(9);
		expect(state.xp).toEqual({ unspent: 0, waiting: 0 });
	});

	it('spends a level of an Ability and puts it back, the left count agreeing with the site', async () => {
		const before = await fetchPlayState(ctx);
		const brawl = findSpendItem(before, itemValue('ability', 'vampire-abilities', 'Brawl'))!;
		expect(brawl).toMatchObject({ held: 3, spent: 0, left: 3 });

		const spent = await addNightLoss(ctx.connection, ctx.secret, PLAYER, ctx.characterId, 'ability', 'vampire-abilities', 'Brawl', 'it spend', 1);
		expect(leftAfter(brawl, spent)).toEqual({ held: 3, left: 2 });
		const after = await fetchPlayState(ctx);
		expect(findSpendItem(after, itemValue('ability', 'vampire-abilities', 'Brawl'))).toMatchObject({ spent: 1, left: 2 });

		const undone = await undoNightLoss(ctx, 'ability', 'vampire-abilities', 'Brawl');
		expect(leftAfter(brawl, undone)).toEqual({ held: 3, left: 3 });
	});

	it('refuses a Trait spent past what it holds, with the site\'s own message', async () => {
		await addNightLoss(ctx.connection, ctx.secret, PLAYER, ctx.characterId, 'trait', 'met-physical-traits', 'Agile', 'it spend');
		const error = await addNightLoss(ctx.connection, ctx.secret, PLAYER, ctx.characterId, 'trait', 'met-physical-traits', 'Agile', 'it spend again').catch(
			(caught: unknown) => caught
		);

		expect(error).toBeInstanceOf(BeApiError);
		expect(error).toMatchObject({ kind: 'route_error', httpStatus: 409, beCode: 'nothing_left' });
		expect(beErrorMessage('en-US', error)).toContain('Agile');
		expect(beErrorMessage('en-US', error)).not.toContain("didn't answer");

		await undoNightLoss(ctx, 'trait', 'met-physical-traits', 'Agile');
	});

	it('refuses a put-back when nothing is spent', async () => {
		await expect(undoNightLoss(ctx, 'trait', 'met-physical-traits', 'Athletic')).rejects.toMatchObject({
			kind: 'route_error',
			httpStatus: 409,
			beCode: 'nothing_to_undo',
		});
	});

	it('refuses to spend a pool that has no temporary points, with the site\'s own message', async () => {
		const error = await adjustPool(ctx.connection, ctx.secret, PLAYER, ctx.characterId, 'vampire-resources', 'Morality', -1, 'it spend').catch(
			(caught: unknown) => caught
		);

		expect(error).toMatchObject({ kind: 'route_error', httpStatus: 400, beCode: 'rating_only' });
		expect(beErrorMessage('en-US', error)).toBe('Morality has no temporary points.');
	});

	it('spends a permanent point of a pool the books spend that way', async () => {
		const result = await spendPermanentPoint(ctx, 'vampire-resources', 'Willpower', 'it permanent spend');

		expect(result).toMatchObject({ applied: true, waiting: false, permanent: 4 });
		const after = await fetchPlayState(ctx);
		expect(after.pools.find((pool) => pool.name === 'Willpower')).toMatchObject({ permanent: 4, temporary: 4 });
	});

	it('refuses a permanent spend of a pool the books do not spend that way', async () => {
		await expect(spendPermanentPoint(ctx, 'vampire-resources', 'Blood', 'it permanent spend')).rejects.toMatchObject({
			kind: 'route_error',
			httpStatus: 400,
			beCode: 'not_spendable',
		});
	});

	it('refuses another player\'s character', async () => {
		await expect(fetchPlayState(strangerCtx)).rejects.toMatchObject({ kind: 'route_error', httpStatus: 403 });
	});
});
