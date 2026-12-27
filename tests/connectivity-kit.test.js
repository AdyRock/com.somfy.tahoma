'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const modules = new Map();

class HomeyDevice
{
	log() {}

	error(error) { throw error; }

	getData() { return this.data; }

	getName() { return this.data.label; }

	getClass() { return 'blinds'; }

	getSetting(key) { return this.settings[key]; }

	getState() { return { ...this.values }; }

	getCapabilityValue(name) { return this.values[name]; }

	hasCapability(name) { return this.capabilities.has(name); }

	async addCapability(name) { this.capabilities.add(name); }

	async removeCapability(name) { this.capabilities.delete(name); }

	registerCapabilityListener(name, listener) { this.listeners[name] = listener; }

	async triggerCapabilityListener(name, value, opts) { return this.listeners[name](value, opts); }

	async setCapabilityValue(name, value) { this.values[name] = value; }

	async setWarning(value) { this.warning = value; }
}

function load(relativePath)
{
	const filename = path.resolve(root, relativePath);
	if (modules.has(filename))
	{
		return modules.get(filename);
	}

	const module = { exports: {} };
	vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
		module,
		require: (name) =>
		{
			if (name === 'homey')
			{
				return { Device: HomeyDevice, Driver: HomeyDevice };
			}
			return load(path.relative(root, path.resolve(path.dirname(filename), `${name}.js`)));
		},
		clearTimeout,
		setImmediate,
	}, { filename });
	modules.set(filename, module.exports);
	return module.exports;
}

function create(relativePath, controllableName, capabilities, settings = {})
{
	const Device = load(relativePath);
	const device = new Device();
	device.data = { controllableName, label: 'Test device', deviceURL: 'ogp://test/1' };
	device.capabilities = new Set(capabilities);
	device.settings = settings;
	device.listeners = {};
	device.values = {};
	device.actions = [];
	device.driver = {};
	device.homey = {
		settings: { get: () => '' },
		flow: { getDeviceTriggerCard: () => ({}) },
		setTimeout: () => null,
		app: {
			logInformation: () => {},
			logStates: () => {},
			isLocalDevice: () => false,
			getDeviceData: async () => [],
			executeDeviceAction: async (label, url, action) =>
			{
				device.actions.push(JSON.parse(JSON.stringify(action)));
				return { execId: 'test', local: false };
			},
			cancelExecution: async () => {},
		},
	};
	return device;
}

async function sendState(device, value)
{
	device.executionId = null;
	device.executionCmd = '';
	device.lastDispatchedCommand = '';
	await device.listeners.windowcoverings_state(value);
	assert.equal(device.warning, null);
	return device.actions[device.actions.length - 1];
}

test('the three logged controllable types are discoverable using existing drivers', async () =>
{
	const cases = [
		['drivers\\dimmable_light\\driver.js', 'ogp:Light'],
		['drivers\\rts_interior_blind\\driver.js', 'ogp:Blind'],
		['drivers\\rts_horizontal_awning\\driver.js', 'ogp:Awning'],
	];
	for (const [filename, controllableName] of cases)
	{
		const driver = create(filename, controllableName, []);
		await driver.onInit();
		driver.homey.app.getDeviceData = async () => [
			driver.data,
			{ controllableName: 'ogp:Bridge', label: 'rts' },
			{ controllableName: 'ogp:Gateway', label: 'Connectivity kit-box' },
		];
		const devices = await driver.onReceiveSetupData();
		assert.equal(devices.length, 1);
		assert.equal(devices[0].data.controllableName, controllableName);
		assert.equal(devices[0].data.deviceURL, driver.data.deviceURL);
	}
});

test('OGP gates use state feedback and advertised pedestrian aliases', async () =>
{
	const driver = create('drivers\\io_sliding_gate\\driver.js', 'ogp:Gate', []);
	await driver.onInit();
	driver.homey.app.getDeviceData = async () => [driver.data];
	assert.equal((await driver.onReceiveSetupData()).length, 1);

	const device = create('drivers\\io_sliding_gate\\device.js', 'ogp:Gate',
		['pedestrian', 'windowcoverings_state']);
	device.homey.app.getDeviceData = async () => [{
		...device.data,
		attributes: [{
			name: 'core:SupportedAliases',
			value: [{ id: '42', type: 'pedestrian', features: ['openClose'] }],
		}],
	}];
	device.driver.triggerPedestrianChange = () => {};
	await device.onInit();
	assert.equal(device.hasCapability('pedestrian'), true);
	assert.equal(device.hasCapability('windowcoverings_closed'), true);
	assert.equal(device.hasCapability('windowcoverings_set'), false);
	assert.equal(device.openClosedStateName, 'core:OpenClosedState');

	await device.syncEvents([{
		name: 'DeviceStateChangedEvent',
		deviceURL: device.data.deviceURL,
		deviceStates: [{ name: 'core:OpenClosedState', value: 'closed' }],
	}], false);
	assert.equal(device.values.windowcoverings_state, 'down');
	assert.equal(device.values.windowcoverings_closed, true);
	assert.equal(device.values.pedestrian, false);

	await device.listeners.pedestrian(true);
	assert.deepEqual(device.actions.pop(), { name: 'goToAlias', parameters: ['42'] });
});

test('OGP gates do not expose pedestrian control without an advertised alias', async () =>
{
	const device = create('drivers\\io_sliding_gate\\device.js', 'ogp:Gate',
		['pedestrian', 'windowcoverings_state']);
	device.homey.app.getDeviceData = async () => [{ ...device.data, attributes: [] }];
	await device.onInit();
	assert.equal(device.hasCapability('pedestrian'), false);
});

test('existing RTS-paired OGP gates gain advertised state and pedestrian support', async () =>
{
	const device = create('drivers\\rts_gate_opener\\device.js', 'ogp:Gate',
		['open_button', 'close_button', 'stop_button']);
	device.homey.app.getDeviceMetadata = async () => ({
		definition: {
			commands: [{ commandName: 'goToAlias', nparams: 1 }],
			states: [{ qualifiedName: 'core:OpenClosedPedestrianState' }],
		},
		attributes: [{
			name: 'core:SupportedAliases',
			value: [{ id: '9', type: 'pedestrian' }],
		}],
	});
	device.homey.app.isLoggedIn = () => true;
	device.homey.app.getDeviceStates = async () => [
		{ name: 'core:OpenClosedPedestrianState', value: 'pedestrian' },
	];
	device.driver.triggerPedestrianChange = () => {};
	await device.onInit();
	assert.equal(device.hasCapability('pedestrian'), true);
	assert.equal(device.hasCapability('windowcoverings_closed'), true);

	await device.sync();
	assert.equal(device.values.pedestrian, true);
	assert.equal(device.values.windowcoverings_closed, false);

	await device.listeners.pedestrian(true);
	assert.deepEqual(device.actions.pop(), { name: 'goToAlias', parameters: ['9'] });
});

test('Velux interior blinds use the same groupable Homey class as roller shutters', () =>
{
	const interior = JSON.parse(fs.readFileSync(path.join(root, 'drivers/io_velux_interior_blind/driver.compose.json'), 'utf8'));
	const roller = JSON.parse(fs.readFileSync(path.join(root, 'drivers/io_velux_roller_shutter/driver.compose.json'), 'utf8'));
	assert.equal(interior.class, roller.class);
	assert.equal(interior.class, 'blinds');
});

test('Linky radio transmitter energy is discoverable with cumulative energy and current power', async () =>
{
	const controllableName = 'zigbee:LinkyRadioTransmitterSensorComponent';
	const driver = create('drivers\\io_energy_sensor\\driver.js', controllableName, []);
	await driver.onInit();
	driver.homey.app.getDeviceData = async () => [driver.data];
	const devices = await driver.onReceiveSetupData();
	assert.equal(devices.length, 1);
	assert.equal(devices[0].data.controllableName, controllableName);

	const device = create('drivers\\io_energy_sensor\\device.js', controllableName,
		['meter_power', 'measure_power']);
	await device.onInit();
	await device.syncEvents([{
		name: 'DeviceStateChangedEvent',
		deviceURL: device.data.deviceURL,
		deviceStates: [
			{ name: 'core:ElectricEnergyConsumptionState', value: 12345 },
			{ name: 'core:ElectricPowerConsumptionState', value: 678 },
		],
	}], true);
	assert.equal(device.values.meter_power, 12.345);
	assert.equal(device.values.measure_power, 678);
});

test('dynamic screens can be paired even when their controllable name changed', async () =>
{
	const driver = create('drivers\\io_vertical_exterior_blind\\driver.js', 'io:DynamicScreenIOComponent', []);
	await driver.onInit();
	driver.data.widget = 'DynamicScreen';
	driver.data.controllableName = 'io:NewDynamicScreenComponent';
	driver.homey.app.getDeviceData = async () => [driver.data];

	const devices = await driver.onReceiveSetupData();
	assert.equal(devices.length, 1);
	assert.equal(devices[0].data.controllableName, 'io:NewDynamicScreenComponent');

	const device = create('drivers\\io_vertical_exterior_blind\\device.js', 'io:DynamicScreenIOComponent',
		['windowcoverings_state', 'windowcoverings_set', 'windowcoverings_closed']);
	await device.onInit();
	await device.listeners.my_position();
	assert.deepEqual(device.actions.pop(), { name: 'goToAlias', parameters: ['1'] });
});

test('the status LED exposes dimming without unsupported on/off or timer controls', async () =>
{
	const device = create('drivers\\dimmable_light\\device.js', 'ogp:Light', ['onoff', 'dim', 'on_with_timer']);
	await device.onInit();
	assert.deepEqual([...device.capabilities], ['dim']);
	for (const [value, intensity] of [[0, 0], [0.42, 42], [1, 100]])
	{
		device.commandExecuting = '';
		device.executionId = null;
		await device.listeners.dim(value);
		assert.deepEqual(device.actions[device.actions.length - 1], { name: 'setIntensity', parameters: [intensity] });
	}
	await device.listeners.dim(0.42, { fromCloudSync: true });
	assert.equal(device.values.dim, 0.42);
});

test('OGP blinds restore My on existing devices and use the advertised alias', async () =>
{
	const device = create('drivers\\rts_interior_blind\\device.js', 'ogp:Blind', ['windowcoverings_state']);
	await device.onInit();
	assert.equal(device.hasCapability('my_position'), true);
	assert.equal(device.hasCapability('windowcoverings_set'), false);
	assert.equal(device.openClosedStateName, '');
	assert.equal(device.positionStateName, '');
	for (const [value, command] of [['up', 'open'], ['down', 'close'], ['idle', 'stop']])
	{
		assert.deepEqual(await sendState(device, value), { name: command, parameters: [] });
	}
	await device.listeners.my_position();
	assert.deepEqual(device.actions[device.actions.length - 1], { name: 'goToAlias', parameters: ['1'] });
	await device.onSettings({ newSettings: { invertUpDown: true }, changedKeys: ['invertUpDown'] });
	assert.equal((await sendState(device, 'up')).name, 'close');
	assert.equal((await sendState(device, 'down')).name, 'open');
});

test('OGP shutters support position feedback and the favorite alias on both pairing paths', async () =>
{
	for (const [filename, initialCapabilities] of [
		['drivers\\rts_interior_blind\\device.js', ['windowcoverings_state', 'my_position']],
		['drivers\\io_velux_roller_shutter\\device.js',
			['windowcoverings_state', 'windowcoverings_set', 'windowcoverings_closed']],
	])
	{
		const device = create(filename, 'ogp:Shutter', initialCapabilities);
		await device.onInit();
		assert.equal(device.hasCapability('windowcoverings_set'), true);
		assert.equal(device.hasCapability('windowcoverings_closed'), true);
		assert.equal(device.hasCapability('my_position'), true);

		device.homey.app.isLoggedIn = () => true;
		device.homey.app.getDeviceStates = async () => [
			{ name: 'core:OpenClosedState', value: 'open' },
			{ name: 'core:ClosureState', value: 25 },
		];
		await device.sync();
		assert.equal(device.values.windowcoverings_state, 'idle');
		assert.equal(device.values.windowcoverings_set, 0.75);
		assert.equal(device.values.windowcoverings_closed, false);

		await device.syncEvents([{
			name: 'DeviceStateChangedEvent',
			deviceURL: device.data.deviceURL,
			deviceStates: [
				{ name: 'core:OpenClosedState', value: 'closed' },
				{ name: 'core:ClosureState', value: 100 },
			],
		}], false);
		assert.equal(device.values.windowcoverings_state, 'down');
		assert.equal(device.values.windowcoverings_set, 0);
		assert.equal(device.values.windowcoverings_closed, true);

		device.executionCmd = '';
		device.executionId = null;
		await device.listeners.windowcoverings_set(0.4);
		assert.deepEqual(device.actions[device.actions.length - 1],
			{ name: 'setClosure', parameters: [60] });

		device.executionCmd = '';
		device.executionId = null;
		await device.listeners.my_position();
		assert.deepEqual(device.actions[device.actions.length - 1],
			{ name: 'goToAlias', parameters: ['1'] });
	}
});

test('MY position flow accepts OGP shutters paired as Velux roller shutters', () =>
{
	const card = JSON.parse(fs.readFileSync(
		path.join(root, '.homeycompose/flow/actions/set_my_position.json'), 'utf8',
	));
	assert.ok(card.args[0].filter.split('|').includes('io_velux_roller_shutter'));
});

test('OGP awnings support retract, extend, stop and My without position feedback', async () =>
{
	const device = create('drivers\\rts_horizontal_awning\\device.js', 'ogp:Awning', ['windowcoverings_state', 'my_position']);
	await device.onInit();
	assert.equal(device.hasCapability('windowcoverings_set'), false);
	assert.equal(device.hasCapability('windowcoverings_closed'), false);
	assert.equal(device.openClosedStateName, '');
	assert.equal(device.positionStateName, '');
	for (const [value, command] of [['up', 'rollUp'], ['down', 'rollOut'], ['idle', 'stop']])
	{
		assert.deepEqual(await sendState(device, value), { name: command, parameters: [] });
	}
	await device.listeners.my_position();
	assert.deepEqual(device.actions[device.actions.length - 1], { name: 'goToAlias', parameters: ['1'] });
});

test('OGP awning inversion works at startup and after changing settings', async () =>
{
	const device = create('drivers\\rts_horizontal_awning\\device.js', 'ogp:Awning', ['windowcoverings_state', 'my_position'], { invertUpDown: true });
	await device.onInit();
	assert.equal((await sendState(device, 'up')).name, 'rollOut');
	assert.equal((await sendState(device, 'down')).name, 'rollUp');
	await device.onSettings({ newSettings: { invertUpDown: false }, changedKeys: ['invertUpDown'] });
	assert.equal((await sendState(device, 'up')).name, 'rollUp');
	assert.equal((await sendState(device, 'down')).name, 'rollOut');
	assert.equal((await sendState(device, 'idle')).name, 'stop');
});

test('io Awning Valance inversion works at startup and after changing settings', async () =>
{
	for (const invertUpDown of [false, true])
	{
		const device = create('drivers\\io_horizontal_awning\\device.js', 'io:AwningValanceIOComponent',
			['windowcoverings_state', 'windowcoverings_set'], { invertUpDown });
		await device.onInit();
		assert.equal((await sendState(device, 'up')).name, invertUpDown ? 'close' : 'open');
		assert.equal((await sendState(device, 'down')).name, invertUpDown ? 'open' : 'close');
		assert.equal((await sendState(device, 'idle')).name, 'stop');

		await device.onSettings({ newSettings: { invertUpDown: !invertUpDown }, changedKeys: ['invertUpDown'] });
		assert.equal((await sendState(device, 'up')).name, invertUpDown ? 'open' : 'close');
		assert.equal((await sendState(device, 'down')).name, invertUpDown ? 'close' : 'open');
	}
});

test('horizontal awning deployment state preserves the retracted up state when inverted', async () =>
{
	for (const invertUpDown of [false, true])
	{
		const device = create('drivers\\io_horizontal_awning\\device.js', 'io:HorizontalAwningIOComponent',
			['windowcoverings_state', 'windowcoverings_set'], { invertUpDown });
		await device.onInit();

		assert.equal(device.getWindowcoveringsStateForClosure(0), 'up');
		assert.equal(device.getWindowcoveringsStateForClosure(100), 'down');
		assert.equal(device.getWindowcoveringsStateForClosure(50), 'idle');
	}
});

test('legacy RTS blind and awning commands remain unchanged', async () =>
{
	for (const [filename, controllableName] of [
		['drivers\\rts_interior_blind\\device.js', 'rts:BlindRTSComponent'],
		['drivers\\rts_horizontal_awning\\device.js', 'rts:HorizontalAwningRTSComponent'],
	])
	{
		const device = create(filename, controllableName, ['windowcoverings_state', 'my_position']);
		await device.onInit();
		assert.equal((await sendState(device, 'up')).name, 'open');
		assert.equal((await sendState(device, 'down')).name, 'close');
		await device.listeners.my_position();
		assert.deepEqual(device.actions[device.actions.length - 1], { name: 'my', parameters: [] });
		await device.onSettings({ newSettings: { invertUpDown: true }, changedKeys: ['invertUpDown'] });
		assert.equal((await sendState(device, 'up')).name, 'close');
		assert.equal((await sendState(device, 'down')).name, 'open');
	}
});

test('Somfy Zigbee shades retain My and support percentage positioning', async () =>
{
	const device = create('drivers\\io_roller_shutter\\device.js', 'zigbee:SomfyRollerShadeComponent',
		['windowcoverings_state', 'windowcoverings_set', 'windowcoverings_closed']);
	await device.onInit();
	assert.equal(device.hasCapability('my_position'), true);
	await device.listeners.my_position();
	assert.deepEqual(device.actions.pop(), { name: 'my', parameters: [] });
	for (const [value, position] of [[0, 100], [0.25, 75], [1, 0]])
	{
		device.executionCmd = '';
		await device.listeners.windowcoverings_set(value);
		assert.deepEqual(device.actions.pop(), { name: 'setPosition', parameters: [position] });
	}
	assert.equal(device.openClosedStateName, '');
	assert.equal(device.positionStateName, 'core:ClosureState');
});

test('window covering state returns from idle when closure reaches an endpoint', async () =>
{
	const device = create('drivers\\io_vertical_exterior_blind\\device.js', 'ogp:Blind',
		['windowcoverings_state', 'windowcoverings_set', 'windowcoverings_closed']);
	await device.onInit();

	await device.syncEvents([
		{
			name: 'DeviceStateChangedEvent',
			deviceURL: device.data.deviceURL,
			deviceStates: [{ name: 'core:OpenClosedState', value: 'open' }],
		},
	], false);
	assert.equal(device.values.windowcoverings_state, 'up');

	for (const [position, state, closed] of [
		[21, 'idle', false],
		[0, 'up', false],
		[85, 'idle', false],
		[100, 'down', true],
	])
	{
		await device.syncEvents([{
			name: 'DeviceStateChangedEvent',
			deviceURL: device.data.deviceURL,
			deviceStates: [{ name: 'core:ClosureState', value: position }],
		}], false);
		assert.equal(device.values.windowcoverings_state, state);
		assert.equal(device.values.windowcoverings_closed, closed);
	}
});

test('window covering position commands reject immediate device failures', async () =>
{
	const device = create('drivers\\io_roller_shutter\\device.js', 'io:RollerShutterIOComponent',
		['windowcoverings_set']);
	await device.onInit();
	const error = new Error('Rain detector blocked the command');
	device.homey.app.executeDeviceAction = async () => { throw error; };

	await assert.rejects(device.listeners.windowcoverings_set(0.15), (err) => err === error);
	assert.equal(device.warning, error.message);
	assert.equal(device.executionCmd, '');
});

test('Velux feedback agrees between polling and events for every inversion setting', async () =>
{
	for (const invertPosition of [false, true])
	{
		for (const invertUpDown of [false, true])
		{
			for (const invertTile of [false, true])
			{
				const device = create('drivers\\io_velux_interior_blind\\device.js', 'ogp:Blind',
					['windowcoverings_state', 'windowcoverings_set', 'windowcoverings_closed'],
					{ invertPosition, invertUpDown, invertTile });
				await device.onInit();
				device.homey.app.isLoggedIn = () => true;
				for (const closure of [0, 8, 90, 100, '0', '90', '100'])
				{
					const raw = Number(closure);
					const physicalState = raw === 0 ? 'open' : 'closed';
					const expectedState = raw === 0 || raw === 100
						? device.windowcoveringsStatesMap[physicalState] : 'idle';
					const expectedClosed = invertTile ? expectedState === 'up' : expectedState === 'down';
					const expectedPosition = invertPosition ? raw / 100 : 1 - raw / 100;
					const states = Object.freeze([
						Object.freeze({ name: 'core:OpenClosedState', value: physicalState }),
						Object.freeze({ name: 'core:ClosureState', value: closure }),
					]);
					device.homey.app.getDeviceStates = async () => states;
					await device.sync();
					assert.equal(device.values.windowcoverings_state, expectedState);
					assert.equal(device.values.windowcoverings_closed, expectedClosed);
					assert.ok(Math.abs(device.values.windowcoverings_set - expectedPosition) < 1e-12);
					await device.syncEvents([{
						name: 'DeviceStateChangedEvent',
						deviceURL: device.data.deviceURL,
						deviceStates: states,
					}], false);
					assert.equal(device.values.windowcoverings_state, expectedState);
					assert.equal(device.values.windowcoverings_closed, expectedClosed);
					assert.ok(Math.abs(device.values.windowcoverings_set - expectedPosition) < 1e-12);
				}
				for (const [physicalState, position] of [['open', 1], ['closed', 0]])
				{
					const state = device.windowcoveringsStatesMap[physicalState];
					const closed = invertTile ? state === 'up' : state === 'down';
					await device.listeners.windowcoverings_set(invertPosition ? 1 - position : position, { fromCloudSync: true });
					assert.equal(device.values.windowcoverings_closed, closed);
					await device.syncEvents([{
						name: 'DeviceStateChangedEvent',
						deviceURL: device.data.deviceURL,
						deviceStates: [{ name: 'core:OpenClosedState', value: physicalState }],
					}], false);
					assert.equal(device.values.windowcoverings_state, state);
					assert.equal(device.values.windowcoverings_closed, closed);
				}
			}
		}
	}
});

test('Velux closure-only feedback updates polling and events without reversing physical endpoints', async () =>
{
	const device = create('drivers\\io_velux_interior_blind\\device.js', 'ogp:Blind',
		['windowcoverings_state', 'windowcoverings_set', 'windowcoverings_closed'],
		{ invertPosition: true });
	await device.onInit();
	device.homey.app.isLoggedIn = () => true;
	for (const [closure, state, closed] of [[100, 'down', true], [0, 'up', false], [90, 'idle', false]])
	{
		const states = [{ name: 'core:ClosureState', value: closure }];
		device.homey.app.getDeviceStates = async () => states.map((entry) => ({ ...entry }));
		await device.sync();
		assert.equal(device.values.windowcoverings_state, state);
		assert.equal(device.values.windowcoverings_closed, closed);
		await device.syncEvents([{
			name: 'DeviceStateChangedEvent',
			deviceURL: device.data.deviceURL,
			deviceStates: states,
		}], false);
		assert.equal(device.values.windowcoverings_state, state);
		assert.equal(device.values.windowcoverings_closed, closed);
	}
});

test('Velux position feedback takes precedence over binary feedback regardless of state order', async () =>
{
	const device = create('drivers\\io_velux_interior_blind\\device.js', 'ogp:Blind',
		['windowcoverings_state', 'windowcoverings_set', 'windowcoverings_closed']);
	await device.onInit();
	device.homey.app.isLoggedIn = () => true;
	for (const closure of [0, 90, 100])
	{
		for (const reverse of [false, true])
		{
			const states = [
				{ name: 'core:ClosureState', value: closure },
				{ name: 'core:OpenClosedState', value: closure === 0 ? 'closed' : 'open' },
			];
			if (reverse)
			{
				states.reverse();
			}
			device.homey.app.getDeviceStates = async () => states;
			await device.sync();
			const polled = { ...device.values };
			await device.syncEvents([{
				name: 'DeviceStateChangedEvent',
				deviceURL: device.data.deviceURL,
				deviceStates: states,
			}], false);
			assert.deepEqual(device.values, polled);
			assert.equal(device.values.windowcoverings_state, closure === 0 ? 'up' : closure === 100 ? 'down' : 'idle');
			assert.equal(device.values.windowcoverings_closed, closure === 100);
		}
	}
});

test('Velux feedback waits for capability writes so newer open feedback wins', async () =>
{
	const device = create('drivers\\io_velux_interior_blind\\device.js', 'ogp:Blind',
		['windowcoverings_state', 'windowcoverings_set', 'windowcoverings_closed']);
	await device.onInit();
	device.setCapabilityValue = async (name, value) =>
	{
		await new Promise((resolve) => setTimeout(resolve, value === 'down' || value === true ? 20 : 1));
		device.values[name] = value;
	};
	await device.syncEvents([100, 0].map((value) => ({
		name: 'DeviceStateChangedEvent',
		deviceURL: device.data.deviceURL,
		deviceStates: [{ name: 'core:ClosureState', value }],
	})), false);
	await new Promise((resolve) => setTimeout(resolve, 40));
	assert.equal(device.values.windowcoverings_state, 'up');
	assert.equal(device.values.windowcoverings_closed, false);
	device.homey.app.isLoggedIn = () => true;
	device.homey.app.getDeviceStates = async () => [
		{ name: 'core:OpenClosedState', value: 'closed' },
		{ name: 'core:ClosureState', value: 100 },
	];
	await device.syncEvents(null, false);
	assert.equal(device.values.windowcoverings_state, 'down');
	assert.equal(device.values.windowcoverings_closed, true);
});

test('Zigbee smart plugs can be paired as sockets and support on/off and timers', async () =>
{
	const driver = create('drivers\\on_off_socket\\driver.js', 'zigbee:OnOffComponent', []);
	await driver.onInit();
	driver.homey.app.getDeviceData = async () => [driver.data];
	assert.equal((await driver.onReceiveSetupData()).length, 1);
	const device = create('drivers\\on_off_socket\\device.js', 'zigbee:OnOffComponent', ['onoff', 'on_with_timer']);
	await device.onInit();
	assert.equal(device.hasCapability('on_with_timer'), true);
	for (const [value, command] of [[true, 'on'], [false, 'off']])
	{
		device.commandExecuting = '';
		device.executionId = null;
		await device.listeners.onoff(value);
		assert.deepEqual(device.actions.pop(), { name: command, parameters: [] });
	}
	device.executionId = null;
	await device.listeners.on_with_timer(5);
	assert.deepEqual(device.actions.pop(), { name: 'onWithTimer', parameters: [5] });
});

test('configuration endpoints supply battery percentages or discrete alarms without fabricated percentages', async () =>
{
	for (const state of [
		{ name: 'core:BatteryLevelState', value: 99 },
		{ name: 'core:BatteryDiscreteLevelState', value: 'good' },
		{ name: 'core:BatteryDiscreteLevelState', value: 'low' },
	])
	{
		const device = create('drivers\\Device.js', 'zigbee:SomfyRollerShadeComponent', []);
		device.data.deviceURL = 'zigbee://test/123/1';
		device.homey.app.getDeviceData = async () => [
			{ deviceURL: 'zigbee://test/456/232', states: [{ name: 'core:BatteryLevelState', value: 1 }] },
			{ deviceURL: 'zigbee://test/123/232', states: [state] },
		];
		await device.syncBatteryLevelCapability([], []);
		if (state.name === 'core:BatteryLevelState')
		{
			assert.equal(device.values.measure_battery, 99);
		}
		else
		{
			assert.equal(device.hasCapability('measure_battery'), false);
			assert.equal(device.values.alarm_battery, state.value !== 'good');
		}
	}
});

test('discrete battery events from a shade configuration endpoint update the shade alarm', async () =>
{
	const device = create('drivers\\io_roller_shutter\\device.js', 'zigbee:SomfyRollerShadeComponent',
		['windowcoverings_state', 'windowcoverings_set', 'my_position', 'windowcoverings_closed']);
	device.data.deviceURL = 'zigbee://test/123/1';
	await device.onInit();
	for (const [value, alarm] of [['low', true], ['good', false]])
	{
		await device.syncEvents([{
			name: 'DeviceStateChangedEvent',
			deviceURL: 'zigbee://test/123/232',
			deviceStates: [{ name: 'core:BatteryDiscreteLevelState', value }],
		}], true);
		assert.equal(device.values.alarm_battery, alarm);
	}
});

test('remote events use only related endpoints and accept empty event batches', async () =>
{
	const device = create('drivers\\zigbee_remote_ergonomics\\device.js', 'zigbee:SomfyRemoteWithErgonomicsComponent',
		['measure_battery', 'ergonomics_mode']);
	device.data.deviceURL = 'zigbee://test/51050/1';
	await device.onInit();
	await device.syncEvents([], true);
	await device.syncEvents([{
		name: 'DeviceStateChangedEvent',
		deviceURL: 'zigbee://test/51050/232',
		deviceStates: [{ name: 'core:BatteryLevelState', value: 99 }],
	}], true);
	assert.equal(device.values.measure_battery, 99);
	await device.syncEvents([{
		name: 'DeviceStateChangedEvent',
		deviceURL: 'zigbee://test/99999/232',
		deviceStates: [{ name: 'core:BatteryLevelState', value: 1 }],
	}], true);
	assert.equal(device.values.measure_battery, 99);
});

test('shade polling reads battery data from its configuration endpoint', async () =>
{
	for (const state of [
		{ name: 'core:BatteryLevelState', value: 100 },
		{ name: 'core:BatteryDiscreteLevelState', value: 'good' },
	])
	{
		const device = create('drivers\\io_roller_shutter\\device.js', 'zigbee:SomfyRollerShadeComponent',
			['windowcoverings_state', 'windowcoverings_set', 'my_position', 'windowcoverings_closed']);
		device.data.deviceURL = 'zigbee://test/123/1';
		await device.onInit();
		device.homey.app.isLoggedIn = () => true;
		device.homey.app.getDeviceStates = async () => [];
		device.homey.app.getDeviceData = async () => [{ deviceURL: 'zigbee://test/123/232', states: [state] }];
		await device.sync();
		if (state.name === 'core:BatteryLevelState')
		{
			assert.equal(device.values.measure_battery, 100);
		}
		else
		{
			assert.equal(device.values.alarm_battery, false);
			assert.equal(device.hasCapability('measure_battery'), false);
		}
	}
});

test('remote polling gets the physical remote battery for each channel', async () =>
{
	for (const channel of [1, 2, 3, 4, 5])
	{
		const device = create('drivers\\zigbee_remote_ergonomics\\device.js', 'zigbee:SomfyRemoteWithErgonomicsComponent',
			['measure_battery', 'ergonomics_mode']);
		device.data.deviceURL = `zigbee://test/51050/${channel}`;
		await device.onInit();
		device.homey.app.isLoggedIn = () => true;
		device.homey.app.getDeviceStates = async () => [];
		device.homey.app.getDeviceData = async () => [{
			deviceURL: 'zigbee://test/51050/232',
			states: [{ name: 'core:BatteryLevelState', value: 99 }],
		}];
		await device.syncEvents(null, true);
		assert.equal(device.values.measure_battery, 99);
	}
});

function garageDoorMetadata(aliases = [{ type: 'partial', id: '55305', features: ['openClose'] }])
{
	return {
		definition: {
			commands: [
				{ commandName: 'open', nparams: 0 },
				{ commandName: 'close', nparams: 0 },
				{ commandName: 'stop', nparams: 0 },
				{ commandName: 'goToAlias', nparams: 1 },
			],
		},
		attributes: [{ name: 'core:SupportedAliases', value: aliases, type: 10 }],
	};
}

function createGarageDoor(metadata, controllableName = 'io:DynamicGarageDoor', invertUpDown = false)
{
	const device = create('drivers/io_garage_door_partial/device.js', controllableName,
		['windowcoverings_state', 'my_position'], { invertUpDown });
	device.data.deviceURL = 'io://test/garage-door';
	device.homey.app.getDeviceMetadata = async () => metadata;
	return device;
}

test('dynamic garage door sends STOP after open and close, even if cancellation fails', async () =>
{
	for (const invertUpDown of [false, true])
	{
		const device = createGarageDoor(garageDoorMetadata(), 'io:DynamicGarageDoor', invertUpDown);
		const cancellations = [];
		device.homey.app.cancelExecution = async (label, id, local, url) =>
		{
			cancellations.push([id, local, url]);
			if (device.actions.at(-1).name !== 'stop')
			{
				throw new Error('Execution already completed');
			}
		};
		await device.onInit();
		assert.deepEqual(device.actions, []);
		await device.listeners.windowcoverings_state('up');
		await device.listeners.windowcoverings_state('idle');
		await device.listeners.windowcoverings_state('down');
		await device.listeners.windowcoverings_state('idle');
		assert.deepEqual(device.actions, [
			{ name: invertUpDown ? 'close' : 'open', parameters: [] },
			{ name: 'stop', parameters: [] },
			{ name: invertUpDown ? 'open' : 'close', parameters: [] },
			{ name: 'stop', parameters: [] },
		]);
		assert.deepEqual(cancellations, Array.from({ length: 3 }, () => ['test', false, device.data.deviceURL]));

		await device.onSettings({ newSettings: { invertUpDown: !invertUpDown }, changedKeys: ['invertUpDown'] });
		await device.listeners.windowcoverings_state('idle');
		assert.deepEqual(device.actions.at(-1), { name: 'stop', parameters: [] });
		assert.equal(device.actions.length, 5);
	}
});

test('dynamic garage door MY Position sends the advertised partial alias ID', async () =>
{
	const device = createGarageDoor(garageDoorMetadata());
	const cancellations = [];
	device.homey.app.cancelExecution = async (...args) => cancellations.push(args);
	device.homey.app.triggerCommandComplete = () => {};
	device.driver.triggerDeviceCommandComplete = () => {};
	await device.onInit();
	await device.listeners.my_position();
	await device.listeners.my_position();
	assert.deepEqual(device.actions, [{ name: 'goToAlias', parameters: ['55305'] }]);
	assert.deepEqual(cancellations, []);

	await device.syncEvents([{ name: 'ExecutionStateChangedEvent', execId: 'test', newState: 'COMPLETED' }], true);

	const favorite = { type: 'favorite1', id: '1' };
	const invalidPartial = { type: 'partial', id: ' ' };
	device.homey.app.getDeviceMetadata = async () => garageDoorMetadata([favorite, invalidPartial, { type: 'partial', id: '67890' }]);
	await device.listeners.my_position();
	assert.deepEqual(device.actions.at(-1), { name: 'goToAlias', parameters: ['67890'] });

	device.homey.app.getDeviceMetadata = async () => garageDoorMetadata([favorite, invalidPartial]);
	await device.listeners.my_position();
	assert.equal(device.actions.length, 2);
});

test('dynamic garage door MY Position can be sent after STOP without cancelling STOP', async () =>
{
	const device = createGarageDoor(garageDoorMetadata());
	const cancellations = [];
	device.homey.app.cancelExecution = async () =>
	{
		const { name } = device.actions.at(-1);
		cancellations.push(name);
		if (name === 'stop')
		{
			throw new Error('Execution already completed');
		}
	};
	await device.onInit();
	await device.listeners.windowcoverings_state('up');
	await device.listeners.windowcoverings_state('idle');
	await device.listeners.my_position();
	assert.deepEqual(device.actions, [
		{ name: 'open', parameters: [] },
		{ name: 'stop', parameters: [] },
		{ name: 'goToAlias', parameters: ['55305'] },
	]);
	assert.deepEqual(cancellations, ['open']);
});

test('a garage door STOP supersedes MY Position while its alias lookup is pending', async () =>
{
	const device = createGarageDoor(garageDoorMetadata());
	await device.onInit();
	await device.listeners.windowcoverings_state('up');
	await device.listeners.windowcoverings_state('idle');

	const { promise, resolve } = Promise.withResolvers();
	device.homey.app.getDeviceMetadata = () => promise;
	const myPosition = device.listeners.my_position();
	await device.listeners.windowcoverings_state('idle');
	resolve(garageDoorMetadata());
	await myPosition;

	assert.deepEqual(device.actions.map((action) => action.name), ['open', 'stop', 'stop']);
});

test('garage door inversion keeps STOP disabled where unsupported', async () =>
{
	for (const [type, metadata, myCommand] of [
		['io:DynamicGarageDoor', null, null],
		['io:DynamicGarageDoor', { definition: { commands: [{ commandName: 'open', nparams: 0 }] } }, null],
		['io:DiscreteGarageOpenerWithPartialPositionIOComponent', garageDoorMetadata(), 'partialPosition'],
		['io:DiscreteGarageOpenerIOComponent', garageDoorMetadata(), null],
		['ogp:GarageDoor', garageDoorMetadata(), null],
	])
	{
		const device = createGarageDoor(metadata, type);
		await device.onInit();
		await device.onSettings({ newSettings: { invertUpDown: true }, changedKeys: ['invertUpDown'] });
		await device.listeners.windowcoverings_state('idle');
		assert.deepEqual(device.actions, []);
		if (device.hasCapability('my_position'))
		{
			await device.listeners.my_position();
		}
		assert.deepEqual(device.actions, myCommand ? [{ name: myCommand, parameters: [] }] : []);
	}
});
