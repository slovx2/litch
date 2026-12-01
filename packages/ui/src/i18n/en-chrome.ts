export const enChrome = {
  'chrome.device.title': 'Device Chrome',
  'chrome.device.enabled': 'Available to conversations on this device.',
  'chrome.device.disabled': 'Access disabled',
  'chrome.device.prepareStep': 'Prepare the connection',
  'chrome.device.prepareNote':
    'Run this on the Linux device as the Chrome user. A dedicated Chrome profile is recommended.',
  'chrome.device.installStep': 'Install Litch Browser',
  'chrome.device.installNote': 'Install the extension in Chrome on {host}.',
  'chrome.device.accessStep': 'Allow access',
  'chrome.device.enableNote':
    'After preparing the connection and installing the extension, run this command to grant access.',
  'chrome.device.accessOn': 'Conversations on this device have access.',
  'chrome.device.connect': 'Connect…',
  'chrome.device.disableCommand': 'Show disable command',
  'chrome.device.disableNote':
    'Run this command on {host} to turn off Chrome access for conversations on that device.',
  'chrome.device.conflict': 'Host already registered',
  'chrome.device.incompatible': 'Version mismatch',
  'chrome.device.updateNote': 'Update Litch or the Chrome extension to reconnect.',
  'chrome.device.stopped': 'Control stopped',
  'chrome.device.error': 'Could not start',
  'chrome.device.errorNote': 'Run the prepare command on the Linux device to check registration.',
  'chrome.device.copy': 'Copy command',
  'chrome.device.copied': 'Copied',
  'chrome.device.copyError': 'Clipboard unavailable. Select and copy the command.',
  'chrome.device.approval': 'Chrome · {host}',
  'chrome.device.signIn': 'Sign in using Chrome on {host}. Return control here when finished.',
  'chrome.tab': 'Allow control of this Chrome tab?',
  'chrome.tabAllow': 'Allow control',
  'chrome.trustDone':
    'All Chrome sites are trusted. Manage this and the blocklist in Settings → Chrome.',
  'chrome.instance': 'Allow access to this Chrome instance',
  'chrome.instanceLabel': 'Instance',
  'chrome.instanceNote':
    'Allow the agent to list tab titles and URLs in this Chrome instance. Page access follows Chrome site permissions; user tabs still require individual claims.',
  'chrome.title': 'Chrome',
  'chrome.note':
    'The agent works in Chrome on this computer and can use your signed-in sites and tabs. When the master switch is on, conversations here and on the selected devices below can use it without separate instance or tab approval. Site permissions control page access; sign-in still requires confirmation.',
  'chrome.stopped':
    'Chrome control was stopped by the user. Click the Litch extension in the Chrome toolbar to resume.',
  'chrome.enable': 'Allow agents to use Chrome',
  'chrome.unsupported': 'Not available on this platform.',
  'chrome.browsers.darwin': 'Supports Google Chrome.',
  'chrome.browsers.win32': 'Supports Google Chrome. Edge and other browsers are not supported yet.',
  'chrome.browsers.linux': 'Supports Google Chrome, and Chromium when it is installed.',
  'chrome.checking': 'Checking extension connection…',
  'chrome.unprepared': 'Chrome connection is not set up',
  'chrome.disconnected': 'Waiting for the extension to connect',
  'chrome.waitingHelp':
    'Keep Chrome open. If the extension is already installed, check that Litch Browser is enabled on the extensions page. This status updates automatically.',
  'chrome.extensionOutdated':
    'The extension is too old for this version of Litch. Reload it on the extensions page.',
  'chrome.extensionOutdatedStore':
    'The extension is too old for this version of Litch. Click Update on the extensions page or wait for Chrome to update it.',
  'chrome.litchOutdated': 'The extension is newer than this Litch supports. Update Litch.',
  'chrome.reloadAvailable':
    'Version {version} is in the extension folder. Reload the extension to update.',
  'chrome.connected': 'Extension connected',
  'chrome.extensionName': 'Litch Browser',
  'chrome.incompatible': 'Incompatible version',
  'chrome.connectAction': 'Connect…',
  'chrome.updateAction': 'Update…',
  'chrome.setupTitle': 'Connect Chrome',
  'chrome.prepare': 'Prepare extension',
  'chrome.extensions': 'Open extensions',
  'chrome.store': 'Open in Chrome Web Store',
  'chrome.storeInstallAction': 'Install from Chrome Web Store',
  'chrome.storeInstall':
    'Add Litch Browser in Chrome when the store opens. It connects automatically after installation; no refresh is needed here.',
  'chrome.unpacked': 'Alternative: manual installation',
  'chrome.manualPrepare':
    'If the store is unavailable, prepare the local extension and load it using Developer mode.',
  'chrome.directory': 'Open extension folder',
  'chrome.stop': 'Stop all Chrome control',
  'chrome.install':
    'On the Chrome extensions page, enable Developer mode, choose Load unpacked, and select the folder below. Reload the extension after updating Litch.',
  'chrome.version': 'Folder version {version}',
  'chrome.remote': 'Remote devices allowed to use Chrome',
  'chrome.remoteNote':
    'Only selected remote devices can use Chrome on this computer. They need no instance or tab approval and follow the same site permissions.',
  'chrome.signIn': 'Sign in with Chrome',
  'chrome.signInNote':
    'Open the Litch tab group in Chrome and sign in yourself. This card does not switch windows. Agent observation and actions in this Chrome instance are paused. Returning control reloads the page.',
  'chrome.signInDone': 'Sign-in complete',
  'chrome.approve': 'Allow access to a Chrome website',
} as const
