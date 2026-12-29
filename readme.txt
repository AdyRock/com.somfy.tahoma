
Connect your Somfy TaHoma, Switch or Connexoon account to Homey then control and read your devices, sensors and scenarios directly from Homey.

Use the power of Homey Flows to automate your Somfy devices.

TaHoma scenarios are fetched and executed through the Somfy cloud, even when devices use local mode. Scenarios require a Somfy cloud login and an internet connection; a local token alone is not sufficient.
Enable Information Log in the app settings to record successful scenario fetches, including the number, names and IDs of scenarios returned. Open the scenario selector in a Flow to fetch the list. Failed lookups are logged and reported to Homey rather than shown as an empty list.

Written to fully comply with Somfy's latest guidelines, so you can use the app with peace of mind.
The app requires one of the Somfy gateways, TaHoma, Connexoon, Switch or Connectivity kit.

For a local-only connection, add a Local-only connection in the app settings and enter the gateway PIN and its Developer Mode local API token. Local connections can be used alongside cloud accounts; add a separate connection for each gateway. If the gateway has not yet been discovered, the connection is saved and checked when it becomes available. The Homey must have local network access to a supported gateway. Cloud features such as scenarios still require a Somfy account login.
Adding a local-only connection does not stop cloud logins for saved cloud accounts. To use only local connections, select each cloud account in the app settings, press the bin icon and confirm deletion, including the additional confirmation if the account is still in use. This removes the saved login from Homey, not your Somfy account or paired devices. Locally supported devices can continue using the local connection; cloud-only features will no longer be available.
To obtain a token, enable Developer Mode in the TaHoma app and create a token there. Alternatively, on a Homey signed in to the Somfy cloud account, use Generate local token in the Local Tokens settings. This creates a separate token for the discovered gateway. Copy it when displayed and keep it secure; token UUIDs in the list are not authentication tokens and existing token values cannot be displayed again.
When adding a device without a saved account, choose either Somfy username and password or Local token on the sign-in page. A successfully used local token is saved for future connections.

Connectivity kit devices:
- Add the kit's status LED using Dimmable light (IO, Hue, ZWave). It supports brightness control rather than a separate on/off switch.
- Add RTS screens such as Screen Veranda using Blind or Shutter (RTS).
- Add RTS awnings such as Zonnescherm Tuin using Awning (RTS).
The RTS screen and awning support up, down, stop and the My favourite position, but do not report their position or support percentage positioning.
The kit's internal io2way and RTS bridges are not separate devices to add.

Somfy Zigbee devices:
- Add Somfy roller shades using Roller shutter (IO), including percentage positioning and the My favourite position.
- Add Zigbee smart plugs using Socket (IO), including on/off and the timer.
- Add remote channels using Somfy Ergonomic Remote. This driver reports ergonomics mode and battery information, not button presses.
Battery readings on related configuration endpoints are used automatically. Discrete battery reports provide a low-battery indicator rather than an estimated percentage.

Additional devices:
- Somfy IO smoke detectors show separate radio and sensor low-battery alarms, not a battery percentage.
- Add Sonos Audio Players using Audio Player (Sonos) for volume and mute control.
- Add RTS bioclimatic pergola screens using Pergola Screen (RTS) for open, close, stop and My favourite position. These devices do not report position.
- Add the privacy shutter of Somfy One+ and Somfy Protect security cameras using Security Camera Shutter, to open or close the camera's lens cover.

Suggestions or problems?
If you have a device that's not supported or a suggestion or problem with this app please go to the forum or the github page linked on this page and let me know.
