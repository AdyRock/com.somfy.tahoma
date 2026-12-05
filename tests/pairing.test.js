'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createApp, load, plain } = require('./helpers/harness');

function create(initialSettings = { username: 'primary@example.test', password: 'primary-password', region: 'europe' })
{
	const context = createApp(initialSettings);
	const Driver = load('drivers\\Driver.js');
	const driver = new Driver();
	driver.homey = context.homey;
	driver.deviceType = ['io:Blind'];
	driver.homey.__ = (key) => key;
	const handlers = {};
	let nextViews = 0;
	const session = {
		setHandler: (name, callback) => { handlers[name] = callback; },
		nextView: async () => { nextViews++; },
	};
	return { ...context, driver, session, handlers, nextViews: () => nextViews };
}

test('pairing supports saved-account selection, credential reuse and restoration of the primary', async () =>
{
	const { app, driver, session, handlers, nextViews } = create();
	app.upsertAccountSession({ username: 'second@example.test', password: 'secondary-password', region: 'usa' });
	const logins = [];
	const restored = [];
	app.newLogin_2 = async (...args) => { logins.push(args); return true; };
	app.restorePrimaryCloudSession = async (...args) => restored.push(args);
	await driver.onPair(session);
	assert.equal((await handlers.sessions_list()).length, 2);
	assert.equal((await handlers.session_select({ username: 'missing@example.test' })).found, false);
	const selected = await handlers.session_select({ username: 'second@example.test' });
	assert.equal(selected.found, true);
	assert.equal('password' in selected, false);
	await handlers.showView('login_credentials');
	assert.equal(nextViews(), 1);
	assert.equal(await handlers.login({}), true);
	assert.deepEqual(logins[0], ['second@example.test', 'secondary-password', 'usa', null, true]);
	await handlers.disconnect();
	assert.deepEqual(restored[0], ['primary@example.test', 'primary-password', 'europe']);
});

test('pairing rejects invalid identities and missing passwords before listing devices', async () =>
{
	const { driver, session, handlers } = create();
	await driver.onPair(session);
	await assert.rejects(handlers.login({ username: 'invalid', password: 'x' }), /valid email/);
	await assert.rejects(handlers.login({ username: 'new@example.test' }), /password/);
	await assert.rejects(handlers.list_devices(), /on_pair_login_failure/);
});

test('pairing automatically uses a saved local token when cloud credentials are absent', async () =>
{
	const { app, driver, session, handlers, nextViews } = create({ localToken: 'local-token' });
	let loginArgs;
	app.newLogin_2 = async (...args) =>
	{
		loginArgs = args;
		app.tahomaLocal = { authenticated: true };
		return true;
	};
	app.getDeviceData = async () => [];
	await driver.onPair(session);

	await handlers.showView('login_credentials');

	assert.equal(nextViews(), 1);
	assert.deepEqual(loginArgs, ['', '', 'europe', 'local-token', true]);
	assert.deepEqual(await handlers.list_devices(), []);
});

test('first-time pairing accepts and persists a local token without cloud credentials', async () =>
{
	const { app, homey, settings, driver, session, handlers } = create({});
	const pin = '1234-5678-9012';
	const Tahoma = load('lib\\Tahoma.js');
	const client = new Tahoma(homey, true);
	client.getLocalAPIVersion = async () => ({ protocolVersion: '1' });
	client.httpHelper.getHostName = () => `gateway-${pin}.local`;
	client.httpHelper.get = async (endpoint) =>
	{
		if (endpoint === '/setup')
		{
			return { devices: [{ deviceURL: `io://${pin}/1`, label: 'Blind', controllableName: 'io:Blind' }], gateways: [{ gatewayId: pin }] };
		}
		if (endpoint === '/setup/devices' || endpoint === '/setup/gateways')
		{
			return [];
		}
		throw new Error(`Unexpected request: ${endpoint}`);
	};
	app.homeyIP = '192.0.2.1';
	app.localBridgeInfo = { pin, port: 8443 };
	app.tahomaLocal = client;
	app.tahomaLocalsByPin = { [pin]: client };
	app.startSync = () => {};
	app.ensureCloudSessionAuthenticated = async () => { throw new Error('Cloud login must not be attempted'); };
	app.getDeviceData = async () => client.getDeviceData();
	await driver.onPair(session);

	try
	{
		assert.equal(await handlers.login({ loginMethod: 'token', localToken: ' supplied-token ' }), true);
		assert.equal(settings.localToken, 'supplied-token');
		assert.equal(settings.username, undefined);
		assert.equal(settings.password, undefined);
		assert.equal(settings.accountSessions, undefined);
		const devices = await handlers.list_devices();
		assert.equal(devices.length, 1);
		assert.equal(devices[0].data.deviceURL, `io://${pin}/1`);
		assert.equal(devices[0].settings, undefined);
	}
	finally
	{
		client.local_httpsAgent.destroy();
	}
});

test('explicit token pairing rejects an empty or failed token instead of using saved credentials', async () =>
{
	const { app, driver, session, handlers } = create({ localToken: 'saved-token' });
	const logins = [];
	app.newLogin_2 = async (...args) => { logins.push(args); return false; };
	await driver.onPair(session);
	await assert.rejects(handlers.login({ loginMethod: 'token', localToken: ' ' }), /enter a local token/);
	assert.equal(logins.length, 0);
	await assert.rejects(handlers.login({ loginMethod: 'token', localToken: 'bad-token' }), /Unable to authenticate with the local bridge/);
	assert.deepEqual(logins[0], ['', '', 'europe', 'bad-token', true]);
	await assert.rejects(handlers.list_devices(), /on_pair_login_failure/);
	await assert.rejects(handlers.login({ loginMethod: 'credentials' }), /valid email/);
	assert.equal(logins.length, 1);
});

test('pairing login page switches required fields and sends only the selected login method', () =>
{
	const driversPath = path.resolve(__dirname, '..', 'drivers');
	const html = fs.readFileSync(path.join(driversPath, 'io_roller_shutter', 'pair', 'login_credentials.html'), 'utf8');
	for (const entry of fs.readdirSync(driversPath, { withFileTypes: true }))
	{
		const page = path.join(driversPath, entry.name, 'pair', 'login_credentials.html');
		if (entry.isDirectory() && fs.existsSync(page))
		{
			assert.equal(fs.readFileSync(page, 'utf8'), html, `Login choice missing from ${entry.name}`);
		}
	}
	const elements = {};
	for (const match of html.matchAll(/\bid="([^"]+)"/g))
	{
		elements[match[1]] = {
			value: '',
			style: {},
			listeners: {},
			addEventListener(name, callback) { this.listeners[name] = callback; },
		};
	}
	elements.login_method.value = 'credentials';
	const submissions = [];
	const views = [];
	const alerts = [];
	let loginError = null;
	vm.runInNewContext(html.match(/<script type="text\/javascript">([\s\S]*?)<\/script>/)[1], {
		document: { getElementById: (id) => elements[id] },
		__: (key) => key,
		Homey: {
			setTitle() {},
			alert: (...args) => alerts.push(args),
			showView: (view) => views.push(view),
			emit: (event, payload, callback) =>
			{
				if (event === 'select_region_setup')
				{
					callback(null, { region: 'usa' });
				}
				else
				{
					submissions.push(plain(payload));
					callback(loginError, !loginError);
				}
			},
		},
	});
	assert.equal(elements.username.required, true);
	assert.equal(elements.local_token.disabled, true);
	elements.username.value = 'user@example.test';
	elements.password.value = 'password';
	elements.local_token.value = ' local-token ';
	elements.login_method.value = 'token';
	elements.login_method.listeners.change();
	assert.equal(elements.credentials_fields.style.display, 'none');
	assert.equal(elements.username.required, false);
	assert.equal(elements.username.disabled, true);
	assert.equal(elements.password.disabled, true);
	assert.equal(elements.local_token.required, true);
	assert.equal(elements.local_token.disabled, false);
	const submit = () => elements.login_form.listeners.submit({ preventDefault() {} });
	submit();
	assert.deepEqual(submissions[0], { loginMethod: 'token', username: '', password: '', region: 'usa', localToken: 'local-token' });
	assert.deepEqual(views, ['list_my_devices']);
	loginError = new Error('Rejected token');
	submit();
	assert.equal(alerts[0][0], 'Rejected token');
	assert.equal(views.length, 1);
	loginError = null;
	elements.login_method.value = 'credentials';
	elements.login_method.listeners.change();
	assert.equal(elements.token_fields.style.display, 'none');
	assert.equal(elements.username.disabled, false);
	assert.equal(elements.password.required, true);
	assert.equal(elements.local_token.required, false);
	submit();
	assert.deepEqual(submissions[2], { loginMethod: 'credentials', username: 'user@example.test', password: 'password', region: 'usa', localToken: '' });
});

test('device pairing filters controllable types, disambiguates gateway labels and records account ownership', async () =>
{
	const { app, driver } = create();
	app.getDeviceData = async () => [
		{ deviceURL: 'io://1234-5678-9012/1', label: 'Blind', controllableName: 'io:Blind' },
		{ deviceURL: 'io://9876-5432-1098/1', label: 'Blind', controllableName: 'io:Blind' },
		{ deviceURL: 'rts://1234-5678-9012/2', label: 'Other', controllableName: 'rts:Blind' },
	];
	const result = await driver.onReceiveSetupData();
	assert.equal(result.length, 2);
	assert.equal(result[0].name, 'Blind (1234-5678-9012)');
	assert.equal(result[1].name, 'Blind (9876-5432-1098)');
	assert.deepEqual(plain(result[0].settings), { sessionUsername: 'primary@example.test' });
	assert.equal(result[0].data.id, 'io://1234-5678-9012/1');
	assert.deepEqual(plain(driver.getDeviceType()), ['io:Blind']);
	app.getDeviceData = async () => { throw new Error('discovery failed'); };
	await assert.rejects(driver.onReceiveSetupData(), /discovery failed/);
});

test('repair reauthenticates with the supplied credentials and updates the stored session', async () =>
{
	const { app, driver, session, handlers } = create();
	const logins = [];
	app.newLogin_2 = async (...args) => { logins.push(args); return true; };
	await driver.onRepair(session);
	await assert.rejects(handlers.login({ username: 'invalid', password: 'x' }), /valid email/);
	assert.equal(await handlers.login({ username: ' Repair@Example.test ', password: 'replacement' }), true);
	assert.deepEqual(logins[0], ['repair@example.test', 'replacement', 'europe', null, true]);
	assert.equal(app.getAccountSessionDetails('repair@example.test').password, 'replacement');
});

test('repair reuses the saved password and region for a known account', async () =>
{
	const { app, driver, session, handlers } = create();
	app.upsertAccountSession({ username: 'second@example.test', password: 'secondary-password', region: 'usa' });
	const logins = [];
	app.newLogin_2 = async (...args) => { logins.push(args); return true; };
	await driver.onRepair(session);
	assert.equal(await handlers.login({ username: 'second@example.test' }), true);
	assert.deepEqual(logins[0], ['second@example.test', 'secondary-password', 'usa', null, true]);
});
