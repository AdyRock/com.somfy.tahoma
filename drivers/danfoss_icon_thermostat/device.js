/* jslint node: true */

'use strict';

const SensorDevice = require('../SensorDevice');

/**
 * Device class for the opening detector with the zigbee:DanfossHeatingFloorComponent controllable name in TaHoma
 * @extends {SensorDevice}
 */

const CapabilitiesXRef = [
	{
		somfyNameGet: 'core:TargetTemperatureState',
		somfyNameSet: ['setTargetTemperature'],
		homeyName: 'target_temperature',
	},
	{
		somfyNameGet: 'core:RoomTemperatureState',
		somfyNameSet: [],
		homeyName: 'measure_temperature',
	},
	{
		somfyNameGet: 'zigbee:DanfossScheduleTypeUsedState',
		somfyNameSet: ['setDanfossScheduleTypeUsed'],
		homeyName: 'ac_holiday_mode',
		compare: ['regular', 'vacation'],
	},
];

class DanfossIconThermostatDevice extends SensorDevice
{

	async onInit()
	{
		await super.onInit(CapabilitiesXRef);
		this.boostSync = true;
	}

	isRelatedDeviceURL(eventURL, referenceURL)
	{
		return !!eventURL && eventURL === referenceURL;
	}

	async getStates()
	{
		return super.getStates(false);
	}

	// Update the capabilities
	async syncEvents(events, local)
	{
		await this.syncEventsList(events, CapabilitiesXRef, local);
	}

}

module.exports = DanfossIconThermostatDevice;
