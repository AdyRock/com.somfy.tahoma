/* jslint node: true */

'use strict';

module.exports = {
	async login({ homey, body })
	{
		return homey.app.newLogin(body);
	},
	async logout({ homey, body })
	{
		return homey.app.logOut();
	},
	async ListAccountSessions({ homey, body })
	{
		return homey.app.getAccountSessionsForSettings();
	},
	async GetAccountSession({ homey, body })
	{
		return homey.app.getAccountSessionDetails(body && body.username);
	},
	async SaveAccountSession({ homey, body })
	{
		return homey.app.saveAccountSession(body || {});
	},
	async DeleteAccountSession({ homey, body })
	{
		return homey.app.deleteAccountSession(body && body.username, !!(body && body.force));
	},
	async GetDeviceLog({ homey, body })
	{
		return homey.app.logDevices();
	},
	async SendDeviceLog({ homey, body })
	{
		return homey.app.sendLog('deviceLog', body || {});
	},
	async SendInfoLog({ homey, body })
	{
		return homey.app.sendLog('infoLog', body || {});
	},
	async SendEventLog({ homey, body })
	{
		return homey.app.sendLog('eventLog', body || {});
	},
	async GetLocalTokens({ homey, body })
	{
		return homey.app.getLocalTokens();
	},
	async GenerateLocalToken({ homey, body })
	{
		return homey.app.generateLocalToken();
	},
	async DeleteLocalToken({ homey, body })
	{
		return homey.app.deleteLocalToken(body.uuid);
	},
	async GetDriverSupportMatrix({ homey, body })
	{
		return homey.app.getDriverSupportMatrix();
	},
	async SendUnsupportedDevices({ homey, body })
	{
		return homey.app.sendUnsupportedDevices(body && body.unsupportedDevices);
	},
};
