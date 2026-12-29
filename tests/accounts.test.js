'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createApp, device, plain } = require('./helpers/harness');

const first = 'first@example.test';
const second = 'second@example.test';
const pin = '1234-5678-9012';
const session = (username, extra = {}) => ({ username, password: 'test-password', region: 'europe', ...extra });

for (const [input, normalized, valid] of [
	[' USER@Example.test ', 'user@example.test', true],
	['a+b@example.test', 'a+b@example.test', true],
	['a@b', 'a@b', false], ['a b@example.test', 'a b@example.test', false],
	['a@@example.test', 'a@@example.test', false], ['', '', false], [null, '', false],
])
{
	test(`session identity normalization and validation: ${JSON.stringify(input)}`, () =>
	{
		const { app } = createApp();
		assert.equal(app.normalizeSessionEmail(input), normalized);
		assert.equal(app.isValidSessionEmail(input), valid);
	});
}

test('session storage rejects malformed containers and round-trips valid records', () =>
{
	const { app, settings } = createApp({ accountSessions: {} });
	assert.deepEqual(plain(app.getAccountSessions()), []);
	app.saveAccountSessions([session(first)]);
	assert.equal(settings.accountSessions.length, 1);
	assert.equal(app.getSessionByEmail(` ${first.toUpperCase()} `).username, first);
	assert.equal(app.getSessionByEmail(second), null);
	assert.equal(app.getSessionByEmail(''), null);
});

test('upserting a saved account preserves omitted credentials, tokens and valid gateway links', () =>
{
	const { app, settings } = createApp();
	const created = app.upsertAccountSession(session(first, { localToken: 'local-token' }));
	assert.ok(created.id);
	assert.ok(created.lastUsed > 0);
	created.bridgePins = [pin, 'invalid'];
	const updated = app.upsertAccountSession({ username: first.toUpperCase(), region: 'usa' });
	assert.equal(settings.accountSessions.length, 1);
	assert.equal(updated.id, created.id);
	assert.equal(updated.password, 'test-password');
	assert.equal(updated.localToken, 'local-token');
	assert.equal(updated.region, 'usa');
	assert.deepEqual(plain(updated.bridgePins), [pin]);
	assert.throws(() => app.upsertAccountSession({ username: 'invalid' }), /valid email/);
});

test('a local token can be saved without creating a cloud account', async () =>
{
	const { app, settings } = createApp();

	const result = await app.saveAccountSession({ region: 'usa', localToken: ' local-token ' });

	assert.equal(result.isLocalOnly, true);
	assert.equal(result.username, '');
	assert.equal(result.localToken, 'local-token');
	assert.equal(settings.localToken, 'local-token');
	assert.equal(settings.region, 'usa');
	assert.equal(settings.accountSessions, undefined);
	await assert.rejects(app.saveAccountSession({ username: first, localToken: 'local-token' }), /both a valid email address and password/);
});

test('PIN-scoped local connections coexist with cloud accounts and route only to their own bridge', async () =>
{
	const otherPin = '9876-5432-1098';
	const { app, settings } = createApp({ username: first, password: 'cloud-password', accountSessions: [session(first)] });
	app.validateLocalConnection = async () => false;
	app.startSync = async () => {};
	const firstLocal = await app.saveAccountSession({ connectionType: 'local', bridgePin: pin, localToken: ' first-token ' });
	await app.saveAccountSession({ connectionType: 'local', bridgePin: otherPin, localToken: 'second-token' });
	assert.equal(firstLocal.validated, false);
	assert.equal(firstLocal.settingsId, `__local_token__:${pin}`);
	assert.equal(settings.username, first);
	assert.equal(settings.password, 'cloud-password');
	assert.equal(settings.localToken, undefined);
	assert.equal(app.getAccountSessionsForSettings().length, 3);
	assert.equal(app.getAccountSessionDetails(firstLocal.settingsId).localToken, 'first-token');
	assert.deepEqual(plain(app.getCandidateCredentialsForLocalRouting('', pin)), [
		{ username: '', password: '', region: 'europe', localToken: 'first-token' },
	]);
	assert.deepEqual(plain(app.getCandidateCredentialsForLocalRouting('', otherPin)), [
		{ username: '', password: '', region: 'europe', localToken: 'second-token' },
	]);
	assert.deepEqual(plain(app.getCandidateCredentialsForLocalRouting('', '1111-2222-3333')), []);
	assert.equal('localToken' in app.getAccountSessionsForSettings()[1], false);
	await assert.rejects(app.saveAccountSession({ connectionType: 'local', bridgePin: pin, localToken: 'another' }), /already exists/);
	await assert.rejects(app.saveAccountSession({ connectionType: 'local', bridgePin: 'invalid', localToken: 'token' }), /bridge PIN/);
	await assert.rejects(app.saveAccountSession({ connectionType: 'local', bridgePin: pin }), /local token/);
});

test('editing validates before replacing a local token; deletion only clears that bridge', async () =>
{
	const otherPin = '9876-5432-1098';
	const { app, settings } = createApp({ localConnections: { [pin]: 'old-token', [otherPin]: 'other-token' } });
	app.localBearersByPin = { [pin]: 'old-token', [otherPin]: 'other-token' };
	const localClient = { localToken: 'old-token', authenticated: true };
	app.tahomaLocalsByPin = { [pin]: localClient };
	app.localAuthenticatedBridgePin = pin;
	app.localBearer = 'old-token';
	app.startSync = async () => {};
	app.stopSync = async () => {};
	app.validateLocalConnection = async () => { throw new Error('Rejected token'); };
	await assert.rejects(app.saveAccountSession({ connectionType: 'local', originalUsername: `__local_token__:${pin}`, bridgePin: pin, localToken: 'bad' }), /Rejected token/);
	assert.equal(settings.localConnections[pin], 'old-token');
	assert.equal(localClient.authenticated, true);
	app.validateLocalConnection = async () => true;
	const updated = await app.saveAccountSession({ connectionType: 'local', originalUsername: `__local_token__:${pin}`, bridgePin: pin, localToken: 'new-token' });
	assert.equal(updated.validated, true);
	assert.equal(settings.localConnections[pin], 'new-token');
	assert.equal(localClient.authenticated, false);
	assert.equal(app.localBearersByPin[otherPin], 'other-token');
	assert.equal((await app.deleteAccountSession(updated.settingsId)).removed, true);
	assert.deepEqual(plain(settings.localConnections), { [otherPin]: 'other-token' });
	assert.equal((await app.deleteAccountSession(updated.settingsId)).notFound, true);
});

test('editing a legacy local-only connection converts it to a PIN-scoped connection', async () =>
{
	const { app, settings } = createApp({ localToken: 'old-token', localTokenPin: pin });
	app.validateLocalConnection = async () => true;
	app.startSync = async () => {};
	const saved = await app.saveAccountSession({ connectionType: 'local', originalUsername: '__local_token__', bridgePin: pin, localToken: 'old-token' });
	assert.equal(saved.settingsId, `__local_token__:${pin}`);
	assert.equal(settings.localToken, undefined);
	assert.equal(settings.localTokenPin, undefined);
	assert.equal(settings.localConnections[pin], 'old-token');
	assert.equal(app.getAccountSessionsForSettings().length, 1);
});

test('replacing a legacy token invalidates its old local session during conversion', async () =>
{
	const { app, settings } = createApp({ localToken: 'old-token', localTokenPin: pin, localBearer: 'old-token' });
	const client = { authenticated: true, localToken: 'old-token' };
	app.localBearer = 'old-token';
	app.localAuthenticatedBridgePin = pin;
	app.localBearersByPin = { [pin]: 'old-token' };
	app.tahomaLocal = client;
	app.tahomaLocalsByPin = { [pin]: client };
	app.validateLocalConnection = async () => true;
	app.startSync = async () => {};
	await app.saveAccountSession({ connectionType: 'local', originalUsername: '__local_token__', bridgePin: pin, localToken: 'replacement' });
	assert.equal(client.authenticated, false);
	assert.equal(settings.localBearer, undefined);
	assert.equal(settings.localConnections[pin], 'replacement');
});

test('settings list and edit an existing token-only connection without exposing it in the list', async () =>
{
	const { app, settings } = createApp({ localToken: 'local-token', region: 'usa' });
	const list = app.getAccountSessionsForSettings();
	assert.equal(list.length, 1);
	assert.equal(list[0].isLocalOnly, true);
	assert.equal(list[0].username, '');
	assert.equal('localToken' in list[0], false);
	assert.equal(app.getAccountSessionDetails(list[0].settingsId).localToken, 'local-token');
	const result = await app.saveAccountSession({ originalUsername: list[0].settingsId, region: 'europe', localToken: 'new-token' });
	assert.equal(result.isLocalOnly, true);
	assert.equal(settings.localToken, 'new-token');
	assert.equal(settings.region, 'europe');
	await assert.rejects(app.saveAccountSession({ originalUsername: list[0].settingsId, username: first, password: 'password' }), /separate account/);
	assert.equal(app.getPairingSessions().length, 0);
});

test('token-only settings entry is not added for a cloud account with a local token', () =>
{
	const { app } = createApp({ username: first, password: 'password', localToken: 'local-token' });
	const list = app.getAccountSessionsForSettings();
	assert.equal(list.length, 1);
	assert.equal(list[0].username, first);
	assert.equal(list[0].isLocalOnly, undefined);
});

test('deleting a token-only connection clears its cached bearer and local authentication', async () =>
{
	const { app, settings } = createApp({
		localToken: 'local-token',
		localTokenPin: pin,
		localBearer: 'local-token',
		localBearersByPin: { [pin]: 'local-token', '9876-5432-1098': 'other-token' },
	});
	app.localBearer = 'local-token';
	app.localAuthenticatedBridgePin = pin;
	app.localBearersByPin = { ...settings.localBearersByPin };
	app.tahomaLocal = { localToken: 'local-token', authenticated: true };
	const otherClient = { localToken: 'other-token', authenticated: true };
	app.tahomaLocalsByPin = { [pin]: app.tahomaLocal, '9876-5432-1098': otherClient };
	let stopped = false;
	let restarted = false;
	app.stopSync = async (target) => { assert.equal(target, 'local'); stopped = true; };
	app.startSync = () => { restarted = true; };
	const id = app.getAccountSessionsForSettings()[0].settingsId;
	assert.equal((await app.deleteAccountSession(id)).removed, true);
	assert.ok(stopped && restarted);
	assert.equal(settings.localToken, undefined);
	assert.equal(settings.localTokenPin, undefined);
	assert.equal(settings.localBearer, undefined);
	assert.equal(app.localBearer, null);
	assert.equal(app.localAuthenticatedBridgePin, '');
	assert.deepEqual(plain(settings.localBearersByPin), { '9876-5432-1098': 'other-token' });
	assert.equal(app.tahomaLocal.authenticated, false);
	assert.equal(app.tahomaLocal.localToken, '');
	assert.equal(otherClient.authenticated, true);
	assert.equal((await app.deleteAccountSession(id)).notFound, true);
	assert.throws(() => app.getAccountSessionDetails(id), /not found/);
});

test('settings dropdown displays and opens a token-only connection', () =>
{
	const html = fs.readFileSync(path.resolve(__dirname, '..', 'settings', 'index.html'), 'utf8');
	const start = html.indexOf('var lastAccountsList = []');
	const end = html.indexOf("// a method named 'onHomeyReady'", start);
	assert.ok(start >= 0 && end > start);
	const options = [];
	const select = {
		value: '',
		set innerHTML(value) { options.length = 0; this.value = ''; },
		appendChild(option) { options.push(option); if (!this.value) this.value = option.value; },
	};
	const element = () => ({ value: '', disabled: false, classList: { add() {}, remove() {}, toggle() {} }, style: {} });
	let savedPayload;
	let pendingAlert;
	const context = {
		accountSelectEl: select,
		noAccountsHintEl: element(),
		accountPrimaryHintEl: element(),
		editAccountButton: element(),
		deleteAccountButton: element(),
		accountModalResponseEl: element(),
		accountModalTitleEl: element(),
		accountConnectionTypeEl: element(),
		accountBridgePinEl: element(),
		accountPasswordEl: element(),
		accountUsernameEl: element(),
		accountLocalTokenEl: element(),
		accountRegionEl: element(),
		accountSetPrimaryEl: element(),
		accountModalEl: element(),
		document: { createElement: () => ({}), getElementById: () => element(), querySelectorAll: () => [] },
		tr: (key, fallback) => fallback,
		__: (key) => key,
		Homey: {
			api: (method, endpoint, body, callback) =>
			{
				if (endpoint === '/ListAccountSessions/')
				{
					callback(null, [{ settingsId: '__local_token__', username: '', isLocalOnly: true }]);
				}
				else if (endpoint === '/GetAccountSession/')
				{
					assert.equal(body.username, '__local_token__');
					callback(null, { isLocalOnly: true, localToken: 'local-token', region: 'europe' });
				}
				else if (endpoint === '/SaveAccountSession/')
				{
					savedPayload = plain(body);
					callback(null, { isLocalOnly: true, settingsId: `__local_token__:${pin}`, validated: false });
				}
			},
			alert: (message) => { pendingAlert = message; },
		},
	};
	vm.runInNewContext(`${html.slice(start, end)}\nloadAccountSessions(); openAccountModal('edit', accountSelectEl.value);`, context);
	assert.equal(options[0].textContent, 'Local token connection');
	assert.equal(select.value, '__local_token__');
	assert.equal(context.accountLocalTokenEl.value, 'local-token');
	assert.equal(context.accountUsernameEl.disabled, true);
	assert.equal(context.accountPasswordEl.disabled, true);
	assert.equal(context.accountSetPrimaryEl.disabled, true);
	assert.equal(context.accountConnectionTypeEl.value, 'local');
	assert.equal(context.accountConnectionTypeEl.disabled, true);

	vm.runInNewContext("openAccountModal('add', ''); accountConnectionTypeEl.value = 'local'; accountBridgePinEl.value = '1234-5678-9012'; accountLocalTokenEl.value = 'new-token'; saveAccount();", context);
	assert.deepEqual(savedPayload, { connectionType: 'local', originalUsername: '', bridgePin: pin, localToken: 'new-token' });
	assert.match(pendingAlert, /checked when this bridge becomes available/);
});

for (const [name, answers, expectedForces, expectedAlerts] of [
	['accepted', [true], [false], 0],
	['cancelled', [false], [], 0],
	['confirmation error', [new Error('Dialog unavailable')], [], 1],
	['in-use accepted', [true, true], [false, true], 0],
	['in-use cancelled', [true, false], [false], 0],
	['in-use confirmation error', [true, new Error('Dialog unavailable')], [false], 1],
])
{
	test(`settings bin uses Homey confirmation: ${name}`, () =>
	{
		const html = fs.readFileSync(path.resolve(__dirname, '..', 'settings', 'index.html'), 'utf8');
		const functionsStart = html.indexOf('var lastAccountsList = []');
		const functionsEnd = html.indexOf("// a method named 'onHomeyReady'", functionsStart);
		const handlerStart = html.indexOf("deleteAccountButton.addEventListener('click'");
		const handlerEnd = html.indexOf('accountModalCloseEl.addEventListener', handlerStart);
		assert.ok(functionsStart >= 0 && functionsEnd > functionsStart && handlerStart >= 0 && handlerEnd > handlerStart);
		let click;
		const confirmations = [];
		const forces = [];
		const alerts = [];
		const context = {
			accountSelectEl: { value: first },
			deleteAccountButton: { addEventListener: (event, handler) => { click = handler; } },
			response: { style: {} },
			tr: (key, fallback) => fallback,
			__: (key) => key,
			Homey: {
				confirm: (message, options, callback) => { confirmations.push({ message, callback }); },
				alert: (error) => alerts.push(error),
				api: (method, endpoint, body, callback) =>
				{
					assert.equal(endpoint, '/DeleteAccountSession/');
					assert.equal(body.username, first);
					forces.push(body.force);
					callback(null, answers.length > 1 && !body.force
						? { inUse: true, usage: { devices: [{ name: 'Blind' }] } }
						: { removed: true });
				},
			},
		};
		vm.runInNewContext(`${html.slice(functionsStart, functionsEnd)}
			loadAccountSessions = function() {};
			lastAccountsList = [{ username: '${first}' }];
			${html.slice(handlerStart, handlerEnd)}`, context);
		click();
		assert.equal(confirmations.length, 1);
		assert.equal(forces.length, 0);
		for (const [index, answer] of answers.entries())
		{
			assert.ok(confirmations[index]);
			if (index === 1)
			{
				assert.match(confirmations[index].message, /Blind/);
			}
			confirmations[index].callback(answer instanceof Error ? answer : null, answer === true);
		}
		assert.deepEqual(forces, expectedForces);
		assert.equal(alerts.length, expectedAlerts);
		if (expectedAlerts)
		{
			assert.equal(alerts[0], answers[answers.length - 1]);
		}
	});
}

test('legacy migration is idempotent and list endpoints never expose saved secrets', () =>
{
	const { app } = createApp({ username: first, password: 'test-password' });
	app.migrateLegacyCredentialsToSessions();
	app.migrateLegacyCredentialsToSessions();
	assert.equal(app.getAccountSessions().length, 1);
	for (const entry of [...app.getPairingSessions(), ...app.getAccountSessionsForSettings()])
	{
		assert.equal(entry.username, first);
		assert.equal('password' in entry, false);
		assert.equal('localToken' in entry, false);
	}
	assert.equal(app.getAccountSessionsForSettings()[0].isPrimary, true);
	assert.equal(app.getAccountSessionDetails(first).password, 'test-password');
	assert.equal(app.getAccountSessionDetails(second).password, '');
	assert.equal(app.getAccountSessionDetails(second).isPrimary, false);
});

test('credential recovery chooses the newest usable account without overwriting an existing login', () =>
{
	const { app, settings } = createApp({
		accountSessions: [session(first, { lastUsed: 1 }), session(second, { lastUsed: 2 }), session('invalid', { lastUsed: 3 })],
	});
	assert.equal(app.ensureCredentialsFromSessions(), true);
	assert.equal(settings.username, second);
	assert.equal(settings.region, 'europe');
	assert.equal(app.ensureCredentialsFromSessions(), false);
	assert.equal(createApp().app.ensureCredentialsFromSessions(), false);
});

test('gateway links are validated, de-duplicated and learned from cloud device URLs', () =>
{
	const { app } = createApp({ accountSessions: [session(first)] });
	assert.equal(app.linkSessionToBridgePin(first, 'invalid'), false);
	assert.equal(app.linkSessionToBridgePin(second, pin), false);
	assert.equal(app.linkSessionToBridgePin(first, pin), true);
	assert.equal(app.linkSessionToBridgePin(first, pin), false);
	assert.equal(app.doesSessionMatchBridgePin(app.getSessionByEmail(first), pin), true);
	assert.equal(app.doesSessionMatchBridgePin(null, pin), false);
	assert.equal(app.linkSessionToBridgePinsFromDevices(first, [
		{ deviceURL: `io://${pin}/1` }, { deviceURL: 'rts://9876-5432-1098/2' }, null,
	]), 1);
	assert.deepEqual(plain(app.getSessionByEmail(first).bridgePins), [pin, '9876-5432-1098']);
	assert.equal(app.linkSessionToBridgePinsFromDevices(first, null), 0);
});

test('local credential candidates prioritize the owner and never cross a learned gateway boundary', () =>
{
	const { app } = createApp({
		username: first,
		password: 'test-password',
		accountSessions: [session(first, { bridgePins: ['9876-5432-1098'] }), session(second, { bridgePins: [pin], region: 'usa' })],
	});
	assert.deepEqual(plain(app.getCandidateCredentialsForLocalRouting(second)).map((item) => item.username), [second, first]);
	assert.deepEqual(plain(app.getCandidateCredentialsForLocalRouting(first, pin)).map((item) => item.username), [second]);
	assert.deepEqual(plain(app.getCandidateCredentialsForLocalRouting('', '1111-2222-3333')), []);
	assert.equal(app.getLocalAttemptKey(pin, ` ${first.toUpperCase()} `, 'usa'), `${pin}|${first}|usa`);
	assert.equal(app.getLocalAttemptKey('bad', first), '');
});

test('session usage detects paired devices and prevents accidental deletion', () =>
{
	const { app, runtimeDrivers } = createApp({ accountSessions: [session(first)] });
	runtimeDrivers.blinds = { getDevices: () => [device({ id: 'one', deviceURL: `io://${pin}/1` }, { sessionUsername: first.toUpperCase() })] };
	const usage = app.getSessionUsage(first);
	assert.equal(usage.inUse, true);
	assert.equal(usage.deviceCount, 1);
	assert.equal(usage.devices[0].driverId, 'blinds');
	assert.equal(app.removeAccountSession(first).inUse, true);
	assert.equal(app.getAccountSessions().length, 1);
	assert.equal(app.removeAccountSession(first, { force: true }).removed, true);
	assert.equal(app.removeAccountSession(first).notFound, true);
	assert.equal(app.getSessionUsage('invalid').inUse, false);
	assert.throws(() => app.removeAccountSession('invalid'), /valid email/);
});

test('unused secondary account cleanup does not clear the primary credentials', async () =>
{
	const { app, settings, runtimeDrivers } = createApp({
		username: first, password: 'test-password', accountSessions: [session(first), session(second)],
	});
	runtimeDrivers.blinds = { getDevices: () => [device({ id: 'one' }, { sessionUsername: first })] };
	assert.equal((await app.autoRemoveUnusedSession(first)).reason, 'still_used_by_devices');
	assert.equal((await app.autoRemoveUnusedSession(second)).autoRemoved, true);
	assert.equal(settings.username, first);
	assert.equal((await app.autoRemoveUnusedSession('invalid')).reason, 'invalid_username');
});

test('deleting the primary account promotes the newest usable remaining account', async () =>
{
	const { app, settings } = createApp({
		username: first,
password: 'test-password',
		accountSessions: [session(first), session(second, { lastUsed: 10 }), session('old@example.test', { lastUsed: 1 })],
	});
	const logins = [];
	app.newLogin_2 = async (username, password, region) =>
	{
		logins.push(username);
		settings.username = username;
		settings.password = password;
		settings.region = region;
		return true;
	};
	assert.equal((await app.deleteAccountSession(first, true)).removed, true);
	assert.deepEqual(logins, [second]);
	assert.equal(settings.username, second);
});

test('deleting the last primary logs out its client and clears the active session', async () =>
{
	const { app, settings } = createApp({ username: first, password: 'test-password', accountSessions: [session(first)] });
	let logouts = 0;
	const client = { authenticated: true, username: first, logout: async () => { logouts++; client.authenticated = false; } };
	app.tahomaCloud = client;
	app.tahomaCloudsBySession[first] = client;
	await app.deleteAccountSession(first, true);
	assert.equal(logouts, 1);
	assert.equal(app.isLoggedIn(), false);
	assert.equal(settings.username, undefined);
	assert.equal(settings.password, undefined);
});

test('primary promotion preserves replacement credentials when Somfy is temporarily unavailable', async () =>
{
	const { app, settings, logs } = createApp({
		username: first, password: 'test-password', accountSessions: [session(first), session(second)],
	});
	app.newLogin_2 = async () => { throw new Error('Temporary service outage'); };
	await app.deleteAccountSession(first, true);
	assert.equal(settings.username, second);
	assert.equal(settings.password, 'test-password');
	assert.equal(app.primaryCloudSessionUsername, second);
	assert.ok(logs.some(([source]) => source === 'deleteAccountSession promote next primary'));
});

test('a failed account rename preserves the original saved credentials', async () =>
{
	const { app } = createApp({ accountSessions: [session(first)] });
	app.ensureCloudSessionAuthenticated = async () => false;
	app.newLogin_2 = async () => false;
	await assert.rejects(app.saveAccountSession({ originalUsername: first, username: second, password: 'wrong-password' }), /Unable to authenticate/);
	assert.equal(app.getSessionByEmail(first).password, 'test-password');
	assert.equal(app.getSessionByEmail(second), null);
});

test('editing the current primary without originalUsername still updates its active credentials', async () =>
{
	const { app } = createApp({ username: first, password: 'old-password', accountSessions: [session(first)] });
	const logins = [];
	app.newLogin_2 = async (...args) => { logins.push(args); return true; };
	app.ensureCloudSessionAuthenticated = async () => { throw new Error('Should use primary login'); };
	await app.saveAccountSession({ username: first, password: 'new-password' });
	assert.equal(logins.length, 1);
	assert.equal(logins[0][1], 'new-password');
});

test('saving a secondary account authenticates it without switching the primary', async () =>
{
	const { app, settings } = createApp({ username: first, password: 'primary-password', accountSessions: [session(first)] });
	app.ensureCloudSessionAuthenticated = async () => true;
	const result = await app.saveAccountSession({ username: second, password: 'secondary-password', region: 'usa' });
	assert.equal(result.isPrimary, false);
	assert.equal(result.region, 'usa');
	assert.equal(settings.username, first);
	assert.equal(settings.password, 'primary-password');
	assert.equal(app.getSessionByEmail(second).password, 'secondary-password');
	await assert.rejects(app.saveAccountSession({ username: 'invalid', password: 'x' }), /valid email/);
	await assert.rejects(app.saveAccountSession({ username: second, password: '' }), /password/);
});

test('a forced cloud login clears persisted OAuth throttling and only attempts OAuth', async () =>
{
	const { app, settings } = createApp({ loginAttemptsOA: 3, loginTimeOA: Date.now() + 60000, oAuthBlockedUntil: (Date.now() / 1000) + 600 });
	app.homey.setTimeout = (callback) => { callback(); return null; };
	const logins = [];
	const client = {
		username: first,
		authenticated: false,
		logout: async () => {},
		login: async (...args) => { logins.push(args); client.authenticated = true; },
	};
	app.getCloudClientForSession = () => client;
	assert.equal(await app.ensureCloudSessionAuthenticated(first, 'test-password', 'europe', true, 'repair'), true);
	assert.equal(logins.length, 1);
	assert.equal(logins[0][3], true);
	assert.equal('loginAttemptsOA' in settings, false);
	assert.equal('loginTimeOA' in settings, false);
	assert.equal('oAuthBlockedUntil' in settings, false);
});

test('automatic cloud login preserves persisted OAuth throttling', async () =>
{
	const { app } = createApp({ username: first, password: 'test-password' });
	const client = { authenticated: false };
	app.tahomaCloud = client;
	app.stopSync = async () => {};
	app.startSync = async () => {};
	let authArgs;
	app.ensureCloudSessionAuthenticated = async (...args) =>
	{
		authArgs = args;
		return false;
	};

	await app.newLogin_2(first, 'test-password', 'europe');
	assert.equal(authArgs[3], false);
});

test('device cloud routing does not silently substitute the primary when the owner cannot authenticate', async () =>
{
	const { app } = createApp({ accountSessions: [session(second)] });
	const primary = { authenticated: true, username: first };
	const owner = { authenticated: false, username: second };
	app.tahomaCloud = primary;
	app.tahomaCloudsBySession[second] = owner;
	app.getDeviceSessionUsername = () => second;
	app.ensureCloudSessionAuthenticated = async () => false;
	assert.equal(await app.getCloudClientForDevice(`io://${pin}/1`), owner);
});

test('thermostat sibling state reads use the paired component account', async () =>
{
	const { app, runtimeDrivers } = createApp({ accountSessions: [session(first), session(second)] });
	const root = 'somfythermostat://gateway/thermostat';
	runtimeDrivers.thermostat = {
		getDevices: () => [device({ deviceURL: `${root}#1` }, { sessionUsername: second.toUpperCase() })],
	};
	const calls = [];
	app.tahomaCloud = {
		authenticated: true,
		username: first,
		getDeviceStates: async (url) => { calls.push(['primary', url]); return []; },
	};
	app.tahomaCloudsBySession[second] = {
		authenticated: true,
		username: second,
		getDeviceStates: async (url) => { calls.push(['owner', url]); return []; },
	};
	app.ensureLocalConnectionForDevice = async () => false;

	await app.getDeviceStates(`${root}#2`);
	await app.getDeviceStates(`${root}#3`);
	assert.deepEqual(calls, [['owner', `${root}#2`], ['owner', `${root}#3`]]);
	assert.equal(app.getDeviceSessionUsername(root), second);
	assert.equal(app.getDeviceSessionUsername(`${root}2#2`), '');
});

test('exact component account takes precedence over sibling accounts', async () =>
{
	const { app, runtimeDrivers, logs } = createApp();
	const root = 'somfythermostat://gateway/thermostat';
	runtimeDrivers.thermostat = {
		getDevices: () => [
			device({ deviceURL: `${root}#1` }, { sessionUsername: first }),
			device({ deviceURL: `${root}#2` }, { sessionUsername: second }),
		],
	};
	assert.equal(app.getDeviceSessionUsername(`${root}#2`), second);
	assert.equal(app.getDeviceSessionUsername(`${root}#1`), first);
	assert.throws(() => app.getDeviceSessionUsername(`${root}#3`), /multiple accounts/i);
	let called = false;
	app.tahomaCloud = { authenticated: true, getDeviceStates: async () => { called = true; } };
	await assert.rejects(app.getDeviceStates(`${root}#3`), /multiple accounts/i);
	assert.equal(called, false);
	assert.ok(logs.some(([source, message]) => source === 'getDeviceSessionUsername' && /multiple accounts/i.test(message)));
});

test('cloud client maps normalize identities and preserve the selected primary', () =>
{
	const { app } = createApp();
	const client = app.getCloudClientForSession(first.toUpperCase());
	assert.equal(app.getCloudClientForSession(first), client);
	app.setPrimaryCloudSession(first);
	assert.equal(app.tahomaCloud, client);
	assert.equal(app.primaryCloudSessionUsername, first);
	assert.equal(app.getCloudClientForSession(''), client);
	app.setPrimaryCloudSession('');
	assert.equal(app.tahomaCloud, client);
});

test('cloud polling sessions include legacy credentials only once and filter unusable accounts', () =>
{
	const { app } = createApp({
		username: first,
password: 'test-password',
		accountSessions: [session(second), session('invalid'), { username: 'empty@example.test' }],
	});
	assert.deepEqual(plain(app.getCloudPollingSessions()).map((item) => item.username), [first, second]);
	app.homey.settings.set('accountSessions', [session(first), session(second)]);
	assert.equal(app.getCloudPollingSessions().length, 2);
});
