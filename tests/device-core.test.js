'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { load, createHomey, plain } = require('./helpers/harness');

const Device = load('drivers\\Device.js');
const url = 'io://1234-5678-9012/123#1';

function create(DeviceType = Device)
{
	const device = new DeviceType();
	const context = createHomey();
	device.homey = context.homey;
	device.data = { deviceURL: url, label: 'Blind' };
	device.getData = () => device.data;
	device.getName = () => 'Blind';
	device.getClass = () => 'blinds';
	device.getSettings = () => ({});
	device.getSetting = () => null;
	device.setSettings = async () => {};
	device.setAvailable = async () => {};
	device.driver = {};
	device.values = {};
	device.getCapabilityValue = (name) => device.values[name];
	device.setCapabilityValue = async (name, value) => { device.values[name] = value; };
	device.capabilities = new Set();
	device.hasCapability = (name) => device.capabilities.has(name);
	device.addCapability = async (name) => device.capabilities.add(name);
	const listeners = {};
	device.registerCapabilityListener = (name, listener) => { listeners[name] = listener; };
	device.registerMultipleCapabilityListener = () => {};
	device.triggerCapabilityListener = async (name, value, options) => listeners[name](value, options);
	device.executionCommands = [];
	const actions = [];
	const cancellations = [];
	device.homey.app = {
		logInformation: (...args) => context.logs.push(args),
		logStates: () => {},
		executeDeviceAction: async (...args) => { actions.push(args); return { execId: 'one', local: false }; },
		cancelExecution: async (...args) => cancellations.push(args),
	};
	return { device, actions, cancellations, ...context };
}

for (const [index, expected] of [[undefined, url], [0, url.split('#')[0]], [1, url], [2, `${url.split('#')[0]}#2`]])
{
	test(`base device URL selection supports sub-device index ${index}`, () =>
	{
		const { device } = create();
		assert.equal(device.getDeviceUrl(index), expected);
		device.data.deviceURL = 'io://gateway/123';
		assert.equal(device.getDeviceUrl(2), null);
		device.data.deviceURL = '';
		assert.equal(device.getDeviceUrl(), null);
	});
}

test('component relationships exclude devices whose ID merely shares a prefix', () =>
{
	const { device } = create();
	device.combineSubURLs = true;
	assert.equal(device.isRelatedDeviceURL(`${url.split('#')[0]}#2`, url), true);
	assert.equal(device.isRelatedDeviceURL('io://1234-5678-9012/1234#1', url), false);
	assert.equal(device.isRelatedDeviceURL(null, url), false);
	assert.equal(device.getDeviceComponentRoot('invalid'), null);
	assert.equal(device.getDeviceComponentRoot('zigbee://gateway/123/232'), 'zigbee://gateway/123');
});

for (const [value, xref, expected] of [
	[true, { somfyNameSet: ['off', 'on'], ignoreValue: true }, { name: 'on', parameters: [] }],
	[false, { somfyNameSet: ['off', 'on'], ignoreValue: true }, { name: 'off', parameters: [] }],
	[0.25, { somfyNameSet: ['setClosure'], scale: 100 }, { name: 'setClosure', parameters: [25] }],
	[0.25, { somfyNameSet: ['setClosure'], scale: 100, invert: true }, { name: 'setClosure', parameters: [75] }],
	[true, { somfyNameSet: ['setMode'], parameters: ['off', 'on'] }, { name: 'setMode', parameters: ['on'] }],
	[false, { somfyNameSet: ['setMode'], compare: ['off', 'on'] }, { name: 'setMode', parameters: ['off'] }],
	[true, { somfyNameSet: ['setMode'], parameters: 'fixed' }, { name: 'setMode', parameters: ['fixed'] }],
	[true, { somfyNameSet: ['setMode'], parameterArray: [1, 2] }, { name: 'setMode', parameters: [1, 2] }],
	['', { somfyNameSet: ['stop'] }, { name: 'stop' }],
])
{
	test(`base capability command transforms ${JSON.stringify(xref)} with value ${JSON.stringify(value)}`, async () =>
	{
		const { device, actions } = create();
		await device.onCapability({ homeyName: 'test', ...xref }, value);
		assert.deepEqual(plain(actions[0][2]), expected);
		assert.equal(device.executionCommands[0].id, 'one');
		assert.equal(device.executionCommands[0].name, expected.name);
	});
}

test('replacing a running capability command cancels it through the device owner route', async () =>
{
	const { device, cancellations, actions } = create();
	device.executionCommands = [{ id: 'old', name: 'setClosure', local: false }];
	await device.onCapability({ somfyNameSet: ['setClosure'], scale: 100 }, 0.5);
	assert.deepEqual(cancellations[0], ['Blind', 'old', false, url]);
	assert.equal(actions.length, 1);
	assert.equal(device.executionCommands[0].id, 'one');
});

test('cloud-originated capability changes update state without sending another physical command', async () =>
{
	const { device, actions } = create();
	device.driver = {};
	await device.onCapability({ homeyName: 'dim' }, 0.5, { fromCloudSync: true });
	assert.equal(device.values.dim, 0.5);
	assert.equal(actions.length, 0);
});

for (const [name, value, expected] of [
	['core:BatteryLevelState', 75, 75], ['core:BatteryLevelState', '55', 55],
	['core:BatteryLevelState', -10, 0], ['core:BatteryLevelState', 150, 100],
	['core:BatteryLevelState', null, null], ['core:BatteryLevelState', 'bad', null],
	['core:BatteryState', 'FULL', 100], ['core:BatteryState', 'verylow', 0],
	['core:BatteryState', 'unknown', null], ['core:BatteryDiscreteLevelState', 'low', null],
])
{
	test(`battery conversion ${name}=${JSON.stringify(value)}`, () =>
	{
		assert.equal(create().device.getBatteryLevelPercent(name, value), expected);
	});
}

test('base device initialization adds mapped capabilities and rejects command failures', async () =>
{
	const { device } = create();
	await device.onInit([{ homeyName: 'dim', somfyNameSet: ['setIntensity'] }]);
	assert.equal(device.hasCapability('dim'), true);
	assert.equal(device.executionCommands.length, 0);
	const error = new Error('device command failed');
	device.homey.app.executeDeviceAction = async () => { throw error; };
	await assert.rejects(device.onCapability({ somfyNameSet: ['open'], ignoreValue: true }, true), (err) => err === error);
	assert.equal(device.executionCommands.length, 0);
});

for (const [driverName, states, expected] of [
	['io_rain_sensor', [{ name: 'core:RainState', value: 'detected' }], { alarm_rain: true }],
	['io_light_sensor', [{ name: 'core:LuminanceState', value: 1250 }], { measure_luminance: 1250, defect_state: null, alarm_battery: false }],
	['humidity_sensor', [{ name: 'core:RelativeHumidityState', value: 42 }], { measure_humidity: 42 }],
])
{
	test(`adding ${driverName} fetches and applies current capabilities without commands`, async () =>
	{
		const Sensor = load(`drivers\\${driverName}\\device.js`, { '../SensorDevice': Device });
		const { device, actions } = create(Sensor);
		device.data.deviceURL = url.split('#')[0];
		device.homey.__ = (key) => key;
		const requests = [];
		device.homey.app.isLoggedIn = () => true;
		device.homey.app.getDeviceStates = async (deviceURL) => { requests.push(deviceURL); return states; };
		await device.onInit();
		assert.deepEqual(device.values, {});

		await device.onAdded();

		assert.deepEqual(requests, [device.data.deviceURL]);
		assert.deepEqual(device.values, expected);
		assert.equal(actions.length, 0);
	});
}

test('adding a shutter uses its full-state sync and populates position and battery', async () =>
{
	const WindowCoverings = load('drivers\\WindowCoveringsDevice.js', { './Device': Device });
	const { device, actions } = create(WindowCoverings);
	device.data.deviceURL = url.split('#')[0];
	device.capabilities = new Set(['windowcoverings_state', 'windowcoverings_set', 'measure_battery']);
	device.homey.app.isLoggedIn = () => true;
	device.homey.app.getDeviceStates = async () => [
		{ name: 'core:ClosureState', value: 75 },
		{ name: 'core:OpenClosedState', value: 'closed' },
		{ name: 'core:BatteryLevelState', value: 80 },
	];
	await device.onInit();

	await device.onAdded();

	assert.equal(device.values.windowcoverings_set, 0.25);
	assert.equal(device.values.windowcoverings_state, 'idle');
	assert.equal(device.values.measure_battery, 80);
	assert.equal(actions.length, 0);
});

for (const colorMode of ['rgb', 'hue-saturation'])
{
	test(`adding a ${colorMode} light populates normalized capabilities without physical commands`, async () =>
	{
		const LightController = load('drivers\\LightControllerDevice.js', { './Device': Device });
		const Light = colorMode === 'rgb'
			? load('drivers\\color_light\\device.js', { '../Device': Device })
			: load('drivers\\color_temperature_light\\device.js', { '../LightControllerDevice': LightController });
		const { device, actions } = create(Light);
		device.data.deviceURL = url.split('#')[0];
		device.capabilities = new Set(['onoff', 'dim', 'light_hue', 'light_saturation']);
		device.homey.app.isLoggedIn = () => true;
		device.homey.app.getDeviceStates = async () => [
			{ name: 'core:OnOffState', value: 'on' },
			{ name: 'core:LightIntensityState', value: 60 },
			...(colorMode === 'rgb' ? [
				{ name: 'core:RedColorIntensityState', value: 0 },
				{ name: 'core:GreenColorIntensityState', value: 255 },
				{ name: 'core:BlueColorIntensityState', value: 0 },
			] : [
				{ name: 'core:ColorHueState', value: 120 },
				{ name: 'core:ColorSaturationState', value: 100 },
			]),
		];
		await device.onInit();

		await device.onAdded();

		assert.equal(device.values.onoff, true);
		assert.equal(device.values.dim, 0.6);
		assert.equal(device.values.light_hue, 1 / 3);
		assert.equal(device.values.light_saturation, 1);
		assert.equal(actions.length, 0);
	});
}

test('an initial state-fetch failure is logged without inventing capability values', async () =>
{
	const { device, logs } = create();
	device.homey.app.isLoggedIn = () => true;
	device.homey.app.getDeviceStates = async () => { throw new Error('Gateway unavailable'); };
	await device.onInit([{ homeyName: 'dim', somfyNameGet: 'core:LightIntensityState', scale: 100 }]);

	await device.onAdded();

	assert.deepEqual(device.values, {});
	assert.ok(logs.some(([source, details]) => source === 'Device initial sync error' && details.stack.message === 'Gateway unavailable'));
});

test('Somfy IO smoke detectors remove battery percentages and preserve both battery alarms', async () =>
{
	const SmokeDetector = load('drivers\\smoke_detector\\device.js', { '../SensorDevice': Device });
	const { device } = create(SmokeDetector);
	device.data.controllableName = 'io:SomfySmokeIOSystemSensor';
	device.data.deviceURL = url.split('#')[0];
	device.capabilities.add('measure_battery');
	device.removeCapability = async (name) => device.capabilities.delete(name);
	device.homey.__ = (key) => key;
	device.homey.app.isLoggedIn = () => true;
	device.homey.app.getDeviceStates = async () => [
		{ name: 'core:SmokeState', value: 'notDetected' },
		{ name: 'io:MaintenanceRadioPartBatteryState', value: 'normal' },
		{ name: 'io:MaintenanceSensorPartBatteryState', value: 'low' },
	];

	await device.onInit();
	await device.onAdded();

	assert.equal(device.hasCapability('measure_battery'), false);
	assert.equal(device.hasCapability('alarm_battery.radio'), true);
	assert.equal(device.hasCapability('alarm_battery.sensor'), true);
	assert.equal(device.values['alarm_battery.radio'], false);
	assert.equal(device.values['alarm_battery.sensor'], true);
	assert.equal(await device.updateBatteryLevelCapability({ name: 'core:BatteryState', value: 'normal' }), false);
	assert.equal(await device.updateBatteryLevelCapability({ name: 'core:BatteryLevelState', value: 75 }), false);
	assert.equal(device.hasCapability('measure_battery'), false);

	device.data.controllableName = 'rtds:RTDSSmokeSensor';
	assert.equal(await device.updateBatteryLevelCapability({ name: 'core:BatteryLevelState', value: 75 }), true);
	assert.equal(device.values.measure_battery, 75);
});
