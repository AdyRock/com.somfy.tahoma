/* jslint node: true */

'use strict';

const SensorDevice = require('../SensorDevice');

const CapabilitiesXRef = [
	{
		homeyName: 'measure_battery',
		somfyNameGet: 'core:BatteryLevelState',
		somfyNameSet: [],
	},
	{
		homeyName: 'measure_temperature',
		somfyNameGet: 'core:TemperatureState',
		somfyNameSet: [],
	},
	{
		homeyName: 'measure_humidity',
		somfyNameGet: 'core:RelativeHumidityState',
		somfyNameSet: [],
	},
];

class SomfyThermostatDevice extends SensorDevice
{
	async onInit()
	{
		this.combineSubURLs = true;
		this.targetStates = {};
		await super.onInit(CapabilitiesXRef);
		this.boostSync = true;
		this.registerCapabilityListener('target_temperature', this.onCapabilityTargetTemperature.bind(this));
	}

	async onAdded()
	{
		await this.syncEvents(null);
	}

	async onCapabilityTargetTemperature(value, opts)
	{
		if (opts && opts.fromCloudSync)
		{
			await this.setCapabilityValue('target_temperature', value);
			return;
		}

		const action = {
			name: 'setDerogation',
			parameters: [value, 'further_notice'],
		};
		const deviceData = this.getData();
		const result = await this.homey.app.executeDeviceAction(deviceData.label, deviceData.deviceURL, action, this.boostSync);
		this.executionCmd = action.name;
		const { execId, local } = result;
		this.executionId = { id: execId, local };
		const executionIndex = this.executionCommands.findIndex((execution) => execution.name === action.name);
		if (executionIndex < 0)
		{
			this.executionCommands.push({ id: execId, name: action.name, local });
		}
		else
		{
			await this.homey.app.unBoostSync();
		}
	}

	async getStates()
	{
		let states = await super.getStates();
		if (!Array.isArray(states))
		{
			return states;
		}

		this.updateTargetStates(states);
		this.targetSyncPending = true;
		const humidityURL = this.getDeviceUrl(3);
		if (humidityURL)
		{
			try
			{
				const humidityStates = await this.homey.app.getDeviceStates(humidityURL);
				if (Array.isArray(humidityStates))
				{
					states = states.concat(humidityStates);
				}
			}
			catch (error)
			{
				this.logInformationSafe(this.getName(), {
					message: 'Failed to read thermostat humidity states',
					stack: error,
				});
			}
		}
		return states;
	}

	updateTargetStates(states)
	{
		let changed = false;
		for (const state of states)
		{
			if (state && ['core:TargetTemperatureState', 'core:DerogatedTargetTemperatureState', 'core:DerogationActivationState'].includes(state.name))
			{
				this.targetStates[state.name] = state.value;
				changed = true;
			}
		}
		return changed;
	}

	async syncTargetTemperature()
	{
		const name = this.targetStates['core:DerogationActivationState'] === 'active'
			? 'core:DerogatedTargetTemperatureState' : 'core:TargetTemperatureState';
		const value = this.targetStates[name];
		if (typeof value === 'number' && Number.isFinite(value) && this.getCapabilityValue('target_temperature') !== value)
		{
			await this.setCapabilityValue('target_temperature', value);
		}
	}

	async syncEvents(events, local)
	{
		if (events === null)
		{
			this.targetSyncPending = false;
			await this.syncEventsList(null, CapabilitiesXRef, local);
			if (this.targetSyncPending)
			{
				await this.syncTargetTemperature();
			}
			return;
		}

		if (Array.isArray(events))
		{
			const deviceURL = this.getDeviceUrl();
			if (!local && this.homey.app.isLocalDevice(this.getDeviceUrl(0), this.combineSubURLs))
			{
				return;
			}

			for (const event of events)
			{
				if (!event || event.name !== 'DeviceStateChangedEvent' || !Array.isArray(event.deviceStates))
				{
					await this.syncEventsList([event], CapabilitiesXRef, local);
					continue;
				}
				if (event.deviceURL === deviceURL && this.updateTargetStates(event.deviceStates))
				{
					await this.syncTargetTemperature();
				}
				await this.syncEventsList([event], CapabilitiesXRef, local);
				if (this.isRelatedDeviceURL(event.deviceURL, deviceURL))
				{
					for (const entry of CapabilitiesXRef)
					{
						if (event.deviceStates.some((state) => state && state.name === entry.somfyNameGet && state.value === 0))
						{
							await this.triggerCapabilityListener(entry.homeyName, 0, { fromCloudSync: true });
						}
					}
				}
			}
			return;
		}

		await this.syncEventsList(events, CapabilitiesXRef, local);
	}
}

module.exports = SomfyThermostatDevice;
