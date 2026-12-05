'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createTahoma, createApp, load, plain } = require('./helpers/harness');

const pin = '1234-5678-9012';
const username = 'test@example.test';

function create()
{
	const context = createTahoma(true);
	context.client.httpHelper.getHostName = (region) => (region === 'local' ? `gateway-${pin}.local` : `${pin}.local`);
	context.client.getLocalAPIVersion = async () => ({ version: 1 });
	return context;
}

test('a cached local token connects without cloud login and records gateway routing details', async () =>
{
	const { client } = create();
	client.login = async () => { throw new Error('Must not log in to cloud'); };
	assert.equal(await client.getLocalAuthCode(username, 'test-password', 'europe', pin, 8443, 'cached-token', 'test-homey'), 'cached-token');
	assert.equal(client.authenticated, true);
	assert.equal(client.devicePin, pin);
	assert.equal(client.homeyID, 'test-homey');
	assert.equal(client.httpHelper.headers.Authorization, 'Bearer cached-token');
	assert.equal(client.httpHelper.cookies, false);
	assert.deepEqual(client.httpHelper.baseURL, ['local', pin, 8443]);
	client.local_httpsAgent.destroy();
});

test('a supplied local token skips token generation and is validated before use', async () =>
{
	const { client } = create();
	client.login = async () => { throw new Error('Must not log in to cloud'); };
	assert.equal(await client.getLocalAuthCode('', '', 'europe', pin, 8443, null, 'test-homey', { token: 'supplied-token' }), 'supplied-token');
	assert.equal(client.httpHelper.headers.Authorization, 'Bearer supplied-token');
	assert.equal(client.localToken, 'supplied-token');
	assert.equal(client.httpHelper.calls[0][1], '/setup');
	client.local_httpsAgent.destroy();
});

test('a public version response cannot authenticate a rejected local token', async () =>
{
	const { client } = create();
	client.httpHelper.get = async () =>
	{
		throw Object.assign(new Error('Unauthorized'), { response: { status: 401 } });
	};
	assert.equal(await client.getLocalAuthCode('', '', 'europe', pin, 8443, null, 'test-homey', { token: 'bad-token' }), null);
	assert.equal(client.authenticated, false);
	assert.equal(client.lastLocalTokenError.statusCode, 401);
	client.local_httpsAgent.destroy();
});

test('saving a local-only token authenticates and discovers devices without cloud endpoints', async () =>
{
	const { app, homey, settings } = createApp();
	const Tahoma = load('lib\\Tahoma.js');
	const client = new Tahoma(homey, true);
	const calls = [];
	const bridge = { pin, port: 8443 };
	client.getLocalAPIVersion = async () => ({ protocolVersion: '1' });
	client.httpHelper.getHostName = () => `gateway-${pin}.local`;
	client.httpHelper.get = async (endpoint) =>
	{
		calls.push(endpoint);
		if (endpoint === '/setup')
		{
			return { devices: [{ deviceURL: `io://${pin}/1` }], gateways: [{ gatewayId: pin }] };
		}
		if (endpoint === '/setup/devices' || endpoint === '/setup/gateways')
		{
			return [];
		}
		throw Object.assign(new Error('Unauthorized'), { response: { status: 401 } });
	};
	app.homeyIP = '192.0.2.1';
	app.localBridgeInfo = bridge;
	app.tahomaLocal = client;
	app.tahomaLocalsByPin = { [pin]: client };
	app.startSync = () => {};
	app.ensureCloudSessionAuthenticated = async () => { throw new Error('Cloud login must not be attempted'); };

	const result = await app.saveAccountSession({ username: '', password: '', localToken: 'supplied-token' });

	assert.equal(result.isLocalOnly, true);
	assert.equal(settings.localToken, 'supplied-token');
	assert.equal(client.authenticated, true);
	assert.equal(client.supportedDevices[0].deviceURL, `io://${pin}/1`);
	assert.equal(calls.includes('/enduser/setups'), false);
	client.local_httpsAgent.destroy();
});

test('saving an invalid local token reports the gateway rejection and does not persist it', async () =>
{
	const { app, homey, settings } = createApp();
	const Tahoma = load('lib\\Tahoma.js');
	const client = new Tahoma(homey, true);
	client.getLocalAPIVersion = async () => ({ protocolVersion: '1' });
	client.httpHelper.getHostName = () => `gateway-${pin}.local`;
	client.httpHelper.get = async () =>
	{
		throw Object.assign(new Error('Unauthorized'), { response: { status: 401 } });
	};
	app.homeyIP = '192.0.2.1';
	app.localBridgeInfo = { pin, port: 8443 };
	app.tahomaLocal = client;
	app.tahomaLocalsByPin = { [pin]: client };
	app.startSync = () => {};

	await assert.rejects(app.saveAccountSession({ localToken: 'bad-token' }), /rejected the token \(HTTP 401\)/);
	assert.equal(settings.localToken, undefined);
	client.local_httpsAgent.destroy();
});

test('local-token reauthentication reuses the supplied token without cloud credentials', async () =>
{
	const { client } = create();
	client.username = '';
	client.password = '';
	client.localToken = 'saved-token';
	client.devicePin = pin;
	client.port = 8443;
	client.homeyID = 'test-homey';
	client.setAppLocalBearer = () => {};
	let received;
	client.getLocalAuthCode = async (...args) => { received = args; return 'saved-token'; };

	await client.reauthenticate('local-token-retry');

	assert.equal(received[0], '');
	assert.equal(received[1], '');
	assert.deepEqual(plain(received[7]), { token: 'saved-token' });
});

test('local DNS ENOTFOUND retries the alternate supported hostname', async () =>
{
	const { client } = create();
	let probes = 0;
	client.getLocalAPIVersion = async () =>
	{
		if (++probes === 1)
		{
			throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
		}
		return { version: 1 };
	};
	assert.equal(await client.getLocalAuthCode(username, 'test-password', 'europe', pin, 8443, 'token', 'test-homey'), 'token');
	assert.equal(probes, 2);
	assert.deepEqual(client.httpHelper.baseURL, ['local2', pin, 8443]);
	client.local_httpsAgent.destroy();
});

for (const status of [401, 403, 500])
{
	test(`local API HTTP ${status} is not falsely marked as a successful login`, async () =>
	{
		const { client } = create();
		client.authenticated = true;
		client.getLocalAPIVersion = async () =>
		{
			throw Object.assign(new Error(`HTTP ${status}`), { response: { status } });
		};
		assert.equal(await client.getLocalAuthCode(username, 'test-password', 'europe', pin, 8443, 'token', 'test-homey'), null);
		assert.equal(client.authenticated, false);
		assert.equal(client.lastLocalTokenError.statusCode, status);
		client.local_httpsAgent.destroy();
	});
}

test('local token creation removes only this Homey token and activates its replacement', async () =>
{
	const { client, homey, logs } = create();
	homey.app.infoLogEnabled = true;
	const calls = [];
	client.login = async (...args) => { calls.push(['login', ...args]); };
	client.httpHelper.get = async (endpoint) =>
	{
		calls.push(['get', endpoint]);
		if (endpoint.endsWith('/devmode'))
		{
			return [{ label: 'Homey token test-homey', uuid: 'old' }, { label: 'Other integration', uuid: 'other' }];
		}
		return { token: 'generated-token' };
	};
	client.httpHelper.delete = async (endpoint) => calls.push(['delete', endpoint]);
	client.httpHelper.post = async (endpoint, config, data) => calls.push(['post', endpoint, data]);
	assert.equal(await client.getLocalAuthCode(username, 'test-password', 'europe', pin, 8443, null, 'test-homey'), 'generated-token');
	assert.equal(client.localToken, '');
	assert.ok(calls.some(([method, endpoint]) => method === 'delete' && endpoint.endsWith('/old')));
	assert.equal(calls.some(([method, endpoint]) => method === 'delete' && endpoint.endsWith('/other')), false);
	const activation = calls.find(([method]) => method === 'post');
	assert.equal(activation[2].token, 'generated-token');
	assert.equal(activation[2].scope, 'devmode');
	assert.equal(JSON.stringify(logs).includes('generated-token'), false);
	client.local_httpsAgent.destroy();
});

test('local token management is cloud-only and requires authentication', async () =>
{
	const { client } = create();
	await assert.rejects(client.getLocalTokens(pin), /Not logged in/);
	await assert.rejects(client.deleteLocalToken(pin, 'old'), /Not logged in/);
	client.authenticated = true;
	await assert.rejects(client.getLocalTokens(pin), /local login/);
	await assert.rejects(client.deleteLocalToken(pin, 'old'), /local login/);
	client.localLogin = false;
	await client.getLocalTokens(pin);
	await client.deleteLocalToken(pin, 'old');
	assert.equal(client.httpHelper.calls[0][1], `/config/${pin}/local/tokens/devmode`);
	assert.equal(client.httpHelper.calls[1][1], `/config/${pin}/local/tokens/old`);
});

test('creating a shared local token activates it without deleting existing tokens', async () =>
{
	const { client } = createTahoma(false);
	client.authenticated = true;
	client.httpHelper.response = { token: 'new-secret' };
	const result = await client.generateLocalToken(pin, 'shared token');
	assert.deepEqual(plain(result), { token: 'new-secret' });
	assert.deepEqual(client.httpHelper.calls.map((call) => call[0]), ['get', 'post']);
	assert.equal(client.httpHelper.calls[0][1], `/config/${pin}/local/tokens/generate`);
	assert.equal(client.httpHelper.calls[1][1], `/config/${pin}/local/tokens`);
	assert.deepEqual(plain(client.httpHelper.calls[1][3]), { label: 'shared token', token: 'new-secret', scope: 'devmode' });
});

test('token creation requires cloud authentication and rejects an invalid generation response', async () =>
{
	const { client } = createTahoma(false);
	await assert.rejects(client.generateLocalToken(pin, 'shared token'), /cloud login/);
	client.authenticated = true;
	client.localLogin = true;
	await assert.rejects(client.generateLocalToken(pin, 'shared token'), /cloud login/);
	client.localLogin = false;
	client.httpHelper.response = { uuid: 'not-a-token' };
	await assert.rejects(client.generateLocalToken(pin, 'shared token'), /did not return a local token/);
	assert.equal(client.httpHelper.calls.length, 1);
});

test('the app creates a token for the discovered gateway using the cloud client', async () =>
{
	const { app } = createApp();
	let received;
	app.localBridgeInfo = { pin };
	app.tahomaCloud = {
		authenticated: true,
		generateLocalToken: async (...args) => { received = args; return { token: 'new-secret' }; },
	};
	assert.equal((await app.generateLocalToken()).token, 'new-secret');
	assert.equal(received[0], pin);
	assert.match(received[1], /^Homey shared token /);

	app.localBridgeInfo = null;
	await assert.rejects(app.generateLocalToken(), /gateway has been detected/);
	app.localBridgeInfo = { pin };
	app.tahomaCloud.authenticated = false;
	app.initSync = async () => {};
	await assert.rejects(app.generateLocalToken(), /Sign in to your Somfy cloud account/);
});

test('a failed token activation does not return the generated token', async () =>
{
	const { client } = createTahoma(false);
	client.authenticated = true;
	client.httpHelper.response = { token: 'new-secret' };
	client.httpHelper.post = async () => { throw new Error('Activation failed'); };
	await assert.rejects(client.generateLocalToken(pin, 'shared token'), /Activation failed/);
});

test('local account login persists the validated bearer and links the account to the gateway', async () =>
{
	const { app, settings } = createApp();
	let received;
	const localClient = {
		authenticated: false,
		getLocalAuthCode: async (...args) => { received = args; localClient.authenticated = true; return 'new-bearer'; },
		getDeviceData: async () => [],
	};
	const bridge = { pin, port: 8443 };
	assert.equal(await app.doLocalLoginForClient(localClient, username, 'test-password', 'europe', null, bridge), true);
	assert.equal(received[3], pin);
	assert.equal(settings.localBearersByPin[pin], 'new-bearer');
	assert.equal(settings.localBearer, 'new-bearer');
	assert.equal(app.tahomaLocal, localClient);
	assert.equal(app.doesSessionMatchBridgePin(app.getSessionByEmail(username), pin), true);
});

test('local-token-only login persists bridge auth without creating an account session', async () =>
{
	const { app, settings } = createApp();
	let received;
	const localClient = {
		authenticated: false,
		getLocalAuthCode: async (...args) => { received = args; localClient.authenticated = true; return 'new-bearer'; },
		getDeviceData: async () => [],
	};
	const bridge = { pin, port: 8443 };

	assert.equal(await app.doLocalLoginForClient(localClient, '', '', 'europe', ' local-token ', bridge), true);

	assert.equal(received[0], '');
	assert.equal(received[1], '');
	assert.deepEqual(plain(received[7]), { token: 'local-token' });
	assert.equal(settings.localToken, 'local-token');
	assert.equal(settings.localTokenPin, pin);
	assert.equal(settings.localBearer, 'new-bearer');
	assert.equal(settings.accountSessions, undefined);
});

test('local-token-only credentials are candidates for the matching bridge', () =>
{
	const { app } = createApp({ localToken: 'local-token', localTokenPin: pin });

	assert.deepEqual(plain(app.getCandidateCredentialsForLocalRouting('', pin)), [{
		username: '',
		password: '',
		region: 'europe',
		localToken: 'local-token',
	}]);
	assert.deepEqual(plain(app.getCandidateCredentialsForLocalRouting('', '9876-5432-1098')), []);
});

test('a rejected local account is cooled down without generating more tokens', async () =>
{
	const { app } = createApp();
	let calls = 0;
	const localClient = {
		lastLocalTokenError: { statusCode: 403 },
		getLocalAuthCode: async () => { calls++; return null; },
	};
	const bridge = { pin, port: 8443 };
	assert.equal(await app.doLocalLoginForClient(localClient, username, 'test-password', 'europe', null, bridge), false);
	assert.equal(await app.doLocalLoginForClient(localClient, username, 'test-password', 'europe', null, bridge), false);
	assert.equal(calls, 1);
});

test('entering a replacement local token does not silently reuse the cached bearer', async () =>
{
	const { app } = createApp();
	app.localBearersByPin[pin] = 'old-bearer';
	let received;
	const localClient = {
		authenticated: false,
		getLocalAuthCode: async (...args) => { received = args; return 'new-bearer'; },
		getDeviceData: async () => [],
	};
	await app.doLocalLoginForClient(localClient, username, 'test-password', 'europe', 'new-bearer', { pin, port: 8443 });
	assert.equal(received[5], null);
	assert.equal(received[7].token, 'new-bearer');
});

test('an explicit replacement token is applied even when an existing local client is authenticated', async () =>
{
	const { app } = createApp();
	app.localAuthenticatedBridgePin = pin;
	let calls = 0;
	const localClient = {
		authenticated: true,
supportedDevices: [{ deviceURL: `io://${pin}/1` }],
		getLocalAuthCode: async () => { calls++; return 'new-bearer'; },
		getDeviceData: async () => [],
	};
	await app.doLocalLoginForClient(localClient, username, 'test-password', 'europe', 'new-bearer', { pin, port: 8443 });
	assert.equal(calls, 1);
	assert.equal(app.localBearer, 'new-bearer');
});

test('a rejected cached bearer is discarded so the next allowed attempt can generate a replacement', async () =>
{
	const { app, settings } = createApp({ localBearer: 'expired-token' });
	app.localBearer = 'expired-token';
	app.localBearersByPin[pin] = 'expired-token';
	const bearers = [];
	const localClient = {
		authenticated: false,
		lastLocalTokenError: { statusCode: 401 },
		getLocalAuthCode: async (...args) =>
		{
			bearers.push(args[5]);
			return bearers.length === 1 ? null : 'replacement';
		},
		getDeviceData: async () => [],
	};
	const bridge = { pin, port: 8443 };
	assert.equal(await app.doLocalLoginForClient(localClient, username, 'test-password', 'europe', null, bridge), false);
	assert.equal(app.localBearer, null);
	assert.equal(settings.localBearer, undefined);
	assert.equal(app.localBearersByPin[pin], undefined);
	delete app.localCredentialRetryAfter[app.getLocalAttemptKey(pin, username, 'europe')];
	assert.equal(await app.doLocalLoginForClient(localClient, username, 'test-password', 'europe', null, bridge), true);
	assert.deepEqual(bearers, ['expired-token', undefined]);
	assert.equal(settings.localBearer, 'replacement');
});

test('rejecting an explicitly supplied token does not erase the previously cached bearer', async () =>
{
	const { app, settings } = createApp({ localBearer: 'cached-token' });
	app.localBearer = 'cached-token';
	app.localBearersByPin[pin] = 'cached-token';
	const localClient = {
		authenticated: false,
		lastLocalTokenError: { statusCode: 401 },
		getLocalAuthCode: async () => null,
	};
	assert.equal(await app.doLocalLoginForClient(localClient, username, 'test-password', 'europe', 'invalid-replacement', { pin, port: 8443 }), false);
	assert.equal(app.localBearersByPin[pin], 'cached-token');
	assert.equal(settings.localBearer, 'cached-token');
});
