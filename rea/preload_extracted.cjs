;!function(){try{var e="undefined"!=typeof window?window:"undefined"!=typeof global?global:"undefined"!=typeof globalThis?globalThis:"undefined"!=typeof self?self:{},n=(new e.Error).stack;n&&(e._sentryDebugIds=e._sentryDebugIds||{},e._sentryDebugIds[n]="94905fe3-3439-4cf0-9c3a-ed8a84148b96",e._sentryDebugIdIdentifier="sentry-dbid-94905fe3-3439-4cf0-9c3a-ed8a84148b96")}catch(e){}}();
let electron = require("electron");
function macosWindowButtonInset(zoom) {
	return Math.round(42 * zoom / 2 - 7);
}
function macosTitlebarControlsLeft(zoom) {
	return (macosWindowButtonInset(zoom) + 60) / zoom + 44 / 3;
}
//#endregion
//#region ../../packages/shared/src/productCapabilities.ts
/** Product-level capability availability in the DeepAI desktop fork.
* Keep the provider, local workspace, and direct-pairing layers independent.
*/
const PRODUCT_CAPABILITIES = {
	managedSsh: false,
	agentDelegation: true,
	connect: false,
	mobilePush: false,
	upstreamAnalytics: false,
	upstreamChannelBranding: false,
	hostSelfUpdate: false,
	cliReleaseDownload: false
};
//#endregion
//#region ../../node_modules/.pnpm/@clerk+electron@0.0.44_@cle_825db3630672e2c6fb24109b60b6384b/node_modules/@clerk/electron/dist/esm/ipc-DSk37snY.js
const TOKEN_CACHE_CHANNELS = {
	getToken: "clerk:token-cache:get",
	saveToken: "clerk:token-cache:save",
	clearToken: "clerk:token-cache:clear"
};
const OAUTH_TRANSPORT_CHANNELS = {
	getRedirectUrl: "clerk:oauth-transport:get-redirect-url",
	open: "clerk:oauth-transport:open"
};
const PASSKEY_CHANNELS = {
	create: "clerk:passkeys:create",
	get: "clerk:passkeys:get",
	capabilities: "clerk:passkeys:capabilities"
};
//#endregion
//#region ../../node_modules/.pnpm/@clerk+electron@0.0.44_@cle_825db3630672e2c6fb24109b60b6384b/node_modules/@clerk/electron/dist/esm/preload/index.js
/** Exposes the native passkey bridge to the renderer. */
function setupPasskeysPreload() {
	const bridge = {
		create: (options) => electron.ipcRenderer.invoke(PASSKEY_CHANNELS.create, options),
		get: (options) => electron.ipcRenderer.invoke(PASSKEY_CHANNELS.get, options),
		capabilities: () => electron.ipcRenderer.invoke(PASSKEY_CHANNELS.capabilities),
		electronMajor: Number.parseInt(process.versions.electron ?? "", 10) || 0,
		platform: process.platform
	};
	if (process.contextIsolated) electron.contextBridge.exposeInMainWorld("__clerk_internal_electron_passkeys", bridge);
	else window.__clerk_internal_electron_passkeys = bridge;
}
/**
* Exposes Clerk's Electron bridge from the preload script to the renderer.
*
* Call this from an Electron preload script. It publishes a narrow internal bridge used by
* `@clerk/electron/react` for token storage and OAuth transport.
*/
function exposeClerkBridge(options) {
	const bridge = {
		tokenCache: {
			getToken: (key) => electron.ipcRenderer.invoke(TOKEN_CACHE_CHANNELS.getToken, key),
			saveToken: (key, value) => electron.ipcRenderer.invoke(TOKEN_CACHE_CHANNELS.saveToken, key, value),
			clearToken: (key) => electron.ipcRenderer.invoke(TOKEN_CACHE_CHANNELS.clearToken, key)
		},
		oauthTransport: {
			getRedirectUrl: () => electron.ipcRenderer.invoke(OAUTH_TRANSPORT_CHANNELS.getRedirectUrl),
			open: (url) => electron.ipcRenderer.invoke(OAUTH_TRANSPORT_CHANNELS.open, url)
		}
	};
	if (process.contextIsolated) electron.contextBridge.exposeInMainWorld("__clerk_internal_electron", bridge);
	else window.__clerk_internal_electron = bridge;
	if (options?.passkeys) setupPasskeysPreload();
}
//#endregion
//#region src/ipc/channels.ts
const IMPORT_LEGACY_HISTORY_CHANNEL = "desktop:import-legacy-history";
const LIST_LEGACY_HISTORY_CHANNEL = "desktop:list-legacy-history";
const READ_LEGACY_HISTORY_CHANNEL = "desktop:read-legacy-history";
const REMOVE_LEGACY_HISTORY_CHANNEL = "desktop:remove-legacy-history";
const PICK_FOLDER_CHANNEL = "desktop:pick-folder";
const SET_NOTIFICATION_BADGE_CHANNEL = "desktop:set-notification-badge";
const PICK_PROJECT_FAVICON_CHANNEL = "desktop:pick-project-favicon";
const PICK_THEME_FILES_CHANNEL = "desktop:pick-theme-files";
const SET_THEME_CHANNEL = "desktop:set-theme";
const CONTEXT_MENU_CHANNEL = "desktop:context-menu";
const OPEN_EXTERNAL_CHANNEL = "desktop:open-external";
const OPEN_SYSTEM_SETTINGS_CHANNEL = "desktop:open-system-settings";
const PROBE_REMOTE_EDITORS_CHANNEL = "desktop:probe-remote-editors";
const MENU_ACTION_CHANNEL = "desktop:menu-action";
const PASTE_AS_TEXT_CHANNEL = "desktop:paste-as-text";
const SNAP_SHOT_EVENT_CHANNEL = "desktop:snap-shot-event";
const QUIT_SHORTCUT_CHANNEL = "desktop:quit-shortcut";
const TRACKPAD_SCROLL_END_CHANNEL = "desktop:trackpad-scroll-end";
const TRACKPAD_SCROLL_END_SUBSCRIBE_CHANNEL = "desktop:trackpad-scroll-end-subscribe";
const TRACKPAD_SCROLL_END_UNSUBSCRIBE_CHANNEL = "desktop:trackpad-scroll-end-unsubscribe";
const GET_WINDOW_FULLSCREEN_STATE_CHANNEL = "desktop:get-window-fullscreen-state";
const WINDOW_FULLSCREEN_STATE_CHANNEL = "desktop:window-fullscreen-state";
const DESKTOP_APP_ACTIVATION_READY_CHANNEL = "desktop:app-activation-ready";
const DESKTOP_APP_ACTIVATION_COMPLETE_CHANNEL = "desktop:app-activation-complete";
const DESKTOP_APP_ACTIVATION_REQUEST_CHANNEL = "desktop:app-activation-request";
const UPDATE_STATE_CHANNEL = "desktop:update-state";
const UPDATE_GET_STATE_CHANNEL = "desktop:update-get-state";
const UPDATE_SET_CHANNEL_CHANNEL = "desktop:update-set-channel";
const UPDATE_DOWNLOAD_CHANNEL = "desktop:update-download";
const UPDATE_INSTALL_CHANNEL = "desktop:update-install";
const UPDATE_CHECK_CHANNEL = "desktop:update-check";
const CLI_COMMAND_GET_STATE_CHANNEL = "desktop:cli-command-get-state";
const CLI_COMMAND_INSTALL_CHANNEL = "desktop:cli-command-install";
const CLI_COMMAND_UNINSTALL_CHANNEL = "desktop:cli-command-uninstall";
const GET_APP_BRANDING_CHANNEL = "desktop:get-app-branding";
const GET_SYSTEM_LOCALE_CHANNEL = "desktop:get-system-locale";
const GET_LOCAL_ENVIRONMENT_BOOTSTRAPS_CHANNEL = "desktop:get-local-environment-bootstraps";
const GET_LOCAL_ENVIRONMENT_ENABLED_CHANNEL = "desktop:get-local-environment-enabled";
const SET_LOCAL_ENVIRONMENT_ENABLED_CHANNEL = "desktop:set-local-environment-enabled";
const GET_LOCAL_ENVIRONMENT_BEARER_TOKEN_CHANNEL = "desktop:get-local-environment-bearer-token";
const SET_ANALYTICS_ENABLED_CHANNEL = "desktop:set-analytics-enabled";
const GET_CLIENT_SETTINGS_CHANNEL = "desktop:get-client-settings";
const SET_CLIENT_SETTINGS_CHANNEL = "desktop:set-client-settings";
const SETUP_SNAP_SHOT_CHANNEL = "desktop:setup-snap-shot";
const PREVIEW_SNAP_SHOT_CONFIG_CHANNEL = "desktop:preview-snap-shot-config";
const APPLY_SNAP_SHOT_CONFIG_CHANNEL = "desktop:apply-snap-shot-config";
const REQUEST_SNAP_SHOT_PERMISSIONS_CHANNEL = "desktop:request-snap-shot-permissions";
const GET_SNAP_SHOT_STATE_CHANNEL = "desktop:get-snap-shot-state";
const CHECK_SNAP_SHOT_SHORTCUT_CHANNEL = "desktop:check-snap-shot-shortcut";
const SET_SNAP_SHOT_SHORTCUT_SUPPRESSED_CHANNEL = "desktop:set-snap-shot-shortcut-suppressed";
const LIST_PENDING_SNAP_SHOTS_CHANNEL = "desktop:list-pending-snap-shots";
const READ_SNAP_SHOT_CHANNEL = "desktop:read-snap-shot";
const SET_SNAP_SHOT_ANIMATION_DESTINATION_CHANNEL = "desktop:set-snap-shot-animation-destination";
const DISMISS_SNAP_SHOT_ANIMATION_CHANNEL = "desktop:dismiss-snap-shot-animation";
const ACKNOWLEDGE_SNAP_SHOT_CHANNEL = "desktop:acknowledge-snap-shot";
const GET_CONNECTION_CATALOG_CHANNEL = "desktop:get-connection-catalog";
const SET_CONNECTION_CATALOG_CHANNEL = "desktop:set-connection-catalog";
const CLEAR_CONNECTION_CATALOG_CHANNEL = "desktop:clear-connection-catalog";
const GET_SERVER_EXPOSURE_STATE_CHANNEL = "desktop:get-server-exposure-state";
const SET_SERVER_EXPOSURE_MODE_CHANNEL = "desktop:set-server-exposure-mode";
const SET_TAILSCALE_SERVE_ENABLED_CHANNEL = "desktop:set-tailscale-serve-enabled";
const GET_ADVERTISED_ENDPOINTS_CHANNEL = "desktop:get-advertised-endpoints";
const GET_WSL_STATE_CHANNEL = "desktop:get-wsl-state";
const SET_WSL_BACKEND_ENABLED_CHANNEL = "desktop:set-wsl-backend-enabled";
const SET_WSL_DISTRO_CHANNEL = "desktop:set-wsl-distro";
const SET_WSL_ONLY_CHANNEL = "desktop:set-wsl-only";
const PREVIEW_SET_FORWARDED_SHORTCUTS_CHANNEL = "desktop:preview-set-forwarded-shortcuts";
const PREVIEW_CREATE_TAB_CHANNEL = "desktop:preview-create-tab";
const PREVIEW_CLOSE_TAB_CHANNEL = "desktop:preview-close-tab";
const PREVIEW_REGISTER_WEBVIEW_CHANNEL = "desktop:preview-register-webview";
const PREVIEW_NAVIGATE_CHANNEL = "desktop:preview-navigate";
const PREVIEW_GO_BACK_CHANNEL = "desktop:preview-go-back";
const PREVIEW_GO_FORWARD_CHANNEL = "desktop:preview-go-forward";
const PREVIEW_REFRESH_CHANNEL = "desktop:preview-refresh";
const PREVIEW_ZOOM_IN_CHANNEL = "desktop:preview-zoom-in";
const PREVIEW_ZOOM_OUT_CHANNEL = "desktop:preview-zoom-out";
const PREVIEW_RESET_ZOOM_CHANNEL = "desktop:preview-reset-zoom";
const PREVIEW_SET_ZOOM_FACTOR_CHANNEL = "desktop:preview-set-zoom-factor";
const PREVIEW_HARD_RELOAD_CHANNEL = "desktop:preview-hard-reload";
const PREVIEW_SET_COLOR_SCHEME_CHANNEL = "desktop:preview-set-color-scheme";
const PREVIEW_SET_AUDIO_MUTED_CHANNEL = "desktop:preview-set-audio-muted";
const PREVIEW_OPEN_DEVTOOLS_CHANNEL = "desktop:preview-open-devtools";
const PREVIEW_CLEAR_COOKIES_CHANNEL = "desktop:preview-clear-cookies";
const PREVIEW_CLEAR_CACHE_CHANNEL = "desktop:preview-clear-cache";
const PREVIEW_GET_CONFIG_CHANNEL = "desktop:preview-get-config";
const PREVIEW_IMPORT_SOURCES_CHANNEL = "desktop:preview-import-sources";
const PREVIEW_IMPORT_COOKIES_CHANNEL = "desktop:preview-import-cookies";
const PREVIEW_SET_ANNOTATION_THEME_CHANNEL = "desktop:preview-set-annotation-theme";
const PREVIEW_SET_ANNOTATION_SEND_ENABLED_CHANNEL = "desktop:preview-set-annotation-send-enabled";
const PREVIEW_PICK_ELEMENT_CHANNEL = "desktop:preview-pick-element";
const PREVIEW_CANCEL_PICK_ELEMENT_CHANNEL = "desktop:preview-cancel-pick-element";
const PREVIEW_CAPTURE_SCREENSHOT_CHANNEL = "desktop:preview-capture-screenshot";
const PREVIEW_REVEAL_ARTIFACT_CHANNEL = "desktop:preview-reveal-artifact";
const PREVIEW_COPY_ARTIFACT_CHANNEL = "desktop:preview-copy-artifact";
const PREVIEW_PICTURE_IN_PICTURE_OPEN_CHANNEL = "desktop:preview-pip-open";
const PREVIEW_PICTURE_IN_PICTURE_CLOSE_CHANNEL = "desktop:preview-pip-close";
const PREVIEW_RECORDING_START_CHANNEL = "desktop:preview-recording-start";
const PREVIEW_RECORDING_STOP_CHANNEL = "desktop:preview-recording-stop";
const PREVIEW_RECORDING_SAVE_CHANNEL = "desktop:preview-recording-save";
const PREVIEW_RECORDING_FRAME_CHANNEL = "desktop:preview-recording-frame";
const PREVIEW_STATE_CHANGE_CHANNEL = "desktop:preview-state-change";
const PREVIEW_POINTER_EVENT_CHANNEL = "desktop:preview-pointer-event";
const PREVIEW_OPEN_LINK_CHANNEL = "desktop:preview-open-link";
const CHECK_SYSTEM_PERMISSION_CHANNEL = "desktop:check-system-permission";
const PREVIEW_RECORDING_INPUT_CHANNEL = "desktop:preview-recording-input";
const RECEIVE_PROVIDER_AUTH_CALLBACK_CHANNEL = "desktop:receive-provider-auth-callback";
const CANCEL_PROVIDER_AUTH_CALLBACK_CHANNEL = "desktop:cancel-provider-auth-callback";
const TAKE_LEGACY_LOCAL_STORAGE_CHANNEL = "desktop:take-legacy-local-storage";
const COMPLETE_LEGACY_LOCAL_STORAGE_CHANNEL = "desktop:complete-legacy-local-storage";
const SAVE_TEXT_FILE_CHANNEL = "desktop:save-text-file";
const PREVIEW_LEGACY_PREFERENCES_CHANNEL = "desktop:preview-legacy-preferences";
const READ_LEGACY_DRAFTS_CHANNEL = "desktop:read-legacy-drafts";
const LEGACY_UPGRADE_STATUS_CHANNEL = "deepai:legacy-upgrade-status";
const DOWNLOADS_LIST_CHANNEL = "desktop:downloads-list";
const DOWNLOADS_REVEAL_CHANNEL = "desktop:downloads-reveal";
const MANAGED_CONNECTION_CHANNEL = "deepai:managed-connection";
const SYSTEM_WAKE_CHANNEL = "desktop:system-wake";
const GET_LOCAL_ENVIRONMENT_BOOTSTRAPS_ASYNC_CHANNEL = "desktop:get-local-environment-bootstraps-async";
//#endregion
//#region src/legacyLocalStorageMerge.ts
const PROMPT_STASH_KEY = "t3code:prompt-stash:v2";
const COMPOSER_DRAFTS_KEY = "t3code:composer-drafts:v1";
const NOT_IMPORTED_KEYS = /* @__PURE__ */ new Set(["t3.backgroundActivity.clientId", "t3code:snap-shot-setup-resume:v1"]);
/** Matches MAX_STASH_ENTRIES in apps/web/src/promptStashStore.ts. */
const MAX_STASH_ENTRIES = 20;
const DRAFT_RECORD_FIELDS = [
	"draftsByThreadKey",
	"draftThreadsByThreadKey",
	"logicalProjectDraftThreadKeyByLogicalProjectKey"
];
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
function parseObject(raw) {
	try {
		const parsed = JSON.parse(raw);
		return isObject(parsed) ? parsed : null;
	} catch {
		return null;
	}
}
/** V2 entries first, then V1 entries V2 does not already have, up to the stash cap. */
function mergePromptStash(current, legacy) {
	const currentEntries = isObject(current.state) ? current.state.entries : null;
	const legacyEntries = isObject(legacy.state) ? legacy.state.entries : null;
	if (!Array.isArray(currentEntries) || !Array.isArray(legacyEntries)) return null;
	if (current.version !== legacy.version) return null;
	const ids = new Set(currentEntries.map((entry) => isObject(entry) ? entry.id : void 0));
	const added = legacyEntries.filter((entry) => isObject(entry) && !ids.has(entry.id));
	const state = isObject(current.state) ? current.state : {};
	return {
		...current,
		state: {
			...state,
			entries: [...currentEntries, ...added].slice(0, MAX_STASH_ENTRIES)
		}
	};
}
/** Adds V1 drafts for threads V2 has no draft for. Shapes must share a version. */
function mergeComposerDrafts(current, legacy) {
	if (current.version !== legacy.version) return null;
	if (!isObject(current.state) || !isObject(legacy.state)) return null;
	const state = { ...current.state };
	for (const field of DRAFT_RECORD_FIELDS) {
		const currentRecord = state[field];
		const legacyRecord = legacy.state[field];
		if (!isObject(currentRecord) || !isObject(legacyRecord)) return null;
		state[field] = {
			...legacyRecord,
			...currentRecord
		};
	}
	return {
		...current,
		state
	};
}
const isMergedKey = (key) => key === PROMPT_STASH_KEY || key === COMPOSER_DRAFTS_KEY;
function mergeValue(key, current, legacy) {
	const merge = key === PROMPT_STASH_KEY ? mergePromptStash : key === COMPOSER_DRAFTS_KEY ? mergeComposerDrafts : null;
	if (merge === null) return null;
	const currentObject = parseObject(current);
	const legacyObject = parseObject(legacy);
	if (currentObject === null || legacyObject === null) return null;
	const merged = merge(currentObject, legacyObject);
	return merged === null ? null : JSON.stringify(merged);
}
/** Returns false when a write failed, so the caller can retry on a later launch. */
function mergeLegacyLocalStorage(storage, legacyItems) {
	let complete = true;
	const keys = Object.keys(legacyItems).sort((left, right) => Number(isMergedKey(right)) - Number(isMergedKey(left)));
	for (const key of keys) {
		if (NOT_IMPORTED_KEYS.has(key)) continue;
		const legacy = legacyItems[key];
		const current = storage.getItem(key);
		const next = current === null ? legacy : mergeValue(key, current, legacy);
		if (next === null || next === current) continue;
		try {
			storage.setItem(key, next);
		} catch {
			complete = false;
		}
	}
	return complete;
}
//#endregion
//#region src/preload.ts
const SNAP_SHOT_EVENT_TYPES = /* @__PURE__ */ new Set([
	"requested",
	"started",
	"ready",
	"failed",
	"shortcut-changed"
]);
function isSnapShotEvent(value) {
	if (typeof value !== "object" || value === null) return false;
	const { type, id } = value;
	return typeof type === "string" && SNAP_SHOT_EVENT_TYPES.has(type) && (id === void 0 || typeof id === "string");
}
if (PRODUCT_CAPABILITIES.connect) exposeClerkBridge({ passkeys: true });
try {
	const legacyItems = electron.ipcRenderer.sendSync(TAKE_LEGACY_LOCAL_STORAGE_CHANNEL);
	if (typeof legacyItems === "object" && legacyItems !== null) {
		if (mergeLegacyLocalStorage(window.localStorage, legacyItems)) electron.ipcRenderer.invoke(COMPLETE_LEGACY_LOCAL_STORAGE_CHANNEL);
	}
} catch {}
const clientPlatform = process.platform;
if (clientPlatform === "darwin") {
	let lastWindowControlInset;
	const syncWindowControlInset = () => {
		const inset = `${macosTitlebarControlsLeft(electron.webFrame.getZoomFactor())}px`;
		if (inset === lastWindowControlInset) return;
		lastWindowControlInset = inset;
		document.documentElement.style.setProperty("--desktop-window-controls-inset", inset);
	};
	window.addEventListener("DOMContentLoaded", syncWindowControlInset, { once: true });
	window.addEventListener("resize", syncWindowControlInset);
}
const removedSshConnection = async () => {
	throw new Error("SSH server connections have been replaced by DeepAI Connect. Link this server in Settings → Connections → DeepAI Connect.");
};
let cachedLocalEnvironmentEnabled;
let cachedAppBranding;
let trackpadScrollEndListenerCount = 0;
electron.contextBridge.exposeInMainWorld("desktopBridge", {
	managedConnection: (request) => electron.ipcRenderer.invoke(MANAGED_CONNECTION_CHANNEL, request),
	getAppBranding: () => {
		if (cachedAppBranding !== void 0) return cachedAppBranding;
		const result = electron.ipcRenderer.sendSync(GET_APP_BRANDING_CHANNEL);
		if (typeof result !== "object" || result === null) return null;
		cachedAppBranding = result;
		return cachedAppBranding;
	},
	getPathForFile: (file) => electron.webUtils.getPathForFile(file),
	getClientPlatform: () => clientPlatform,
	setNotificationBadge: (badge) => electron.ipcRenderer.invoke(SET_NOTIFICATION_BADGE_CHANNEL, badge),
	onNotificationBadgeClear: (listener) => {
		const handler = () => listener();
		electron.ipcRenderer.on(SET_NOTIFICATION_BADGE_CHANNEL, handler);
		return () => electron.ipcRenderer.removeListener(SET_NOTIFICATION_BADGE_CHANNEL, handler);
	},
	onTrackpadScrollEnd: (listener) => {
		let active = true;
		const handler = () => listener();
		if (trackpadScrollEndListenerCount === 0) electron.ipcRenderer.send(TRACKPAD_SCROLL_END_SUBSCRIBE_CHANNEL);
		trackpadScrollEndListenerCount += 1;
		electron.ipcRenderer.on(TRACKPAD_SCROLL_END_CHANNEL, handler);
		return () => {
			if (!active) return;
			active = false;
			electron.ipcRenderer.removeListener(TRACKPAD_SCROLL_END_CHANNEL, handler);
			trackpadScrollEndListenerCount = Math.max(0, trackpadScrollEndListenerCount - 1);
			if (trackpadScrollEndListenerCount === 0) electron.ipcRenderer.send(TRACKPAD_SCROLL_END_UNSUBSCRIBE_CHANNEL);
		};
	},
	onSystemWake: (listener) => {
		const handler = () => listener();
		electron.ipcRenderer.on(SYSTEM_WAKE_CHANNEL, handler);
		return () => electron.ipcRenderer.removeListener(SYSTEM_WAKE_CHANNEL, handler);
	},
	getSystemLocale: () => {
		const result = electron.ipcRenderer.sendSync(GET_SYSTEM_LOCALE_CHANNEL);
		return typeof result === "string" ? result : null;
	},
	getLocalEnvironmentBootstraps: () => {
		const result = electron.ipcRenderer.sendSync(GET_LOCAL_ENVIRONMENT_BOOTSTRAPS_CHANNEL);
		if (!Array.isArray(result)) return [];
		return result;
	},
	listLocalEnvironmentBootstraps: async () => {
		const result = await electron.ipcRenderer.invoke(GET_LOCAL_ENVIRONMENT_BOOTSTRAPS_ASYNC_CHANNEL);
		if (!Array.isArray(result)) return [];
		return result;
	},
	getLocalEnvironmentBearerToken: (rejectedToken) => electron.ipcRenderer.invoke(GET_LOCAL_ENVIRONMENT_BEARER_TOKEN_CHANNEL, rejectedToken),
	getLocalEnvironmentEnabled: () => {
		cachedLocalEnvironmentEnabled ??= electron.ipcRenderer.sendSync(GET_LOCAL_ENVIRONMENT_ENABLED_CHANNEL) !== false;
		return cachedLocalEnvironmentEnabled;
	},
	setLocalEnvironmentEnabled: (enabled) => {
		cachedLocalEnvironmentEnabled = void 0;
		return electron.ipcRenderer.invoke(SET_LOCAL_ENVIRONMENT_ENABLED_CHANNEL, enabled);
	},
	setAnalyticsEnabled: (enabled) => electron.ipcRenderer.invoke(SET_ANALYTICS_ENABLED_CHANNEL, enabled),
	getClientSettings: () => electron.ipcRenderer.invoke(GET_CLIENT_SETTINGS_CHANNEL),
	setClientSettings: (settings) => electron.ipcRenderer.invoke(SET_CLIENT_SETTINGS_CHANNEL, settings),
	requestSnapShotPermissions: (includeAccessibility) => electron.ipcRenderer.invoke(REQUEST_SNAP_SHOT_PERMISSIONS_CHANNEL, includeAccessibility),
	getSnapShotState: () => electron.ipcRenderer.invoke(GET_SNAP_SHOT_STATE_CHANNEL),
	setupSnapShot: (action) => electron.ipcRenderer.invoke(SETUP_SNAP_SHOT_CHANNEL, action),
	previewSnapShotConfig: (request) => electron.ipcRenderer.invoke(PREVIEW_SNAP_SHOT_CONFIG_CHANNEL, request),
	applySnapShotConfig: (id) => electron.ipcRenderer.invoke(APPLY_SNAP_SHOT_CONFIG_CHANNEL, id),
	checkSnapShotShortcut: (shortcut) => electron.ipcRenderer.invoke(CHECK_SNAP_SHOT_SHORTCUT_CHANNEL, shortcut),
	setSnapShotShortcutSuppressed: (suppressed) => electron.ipcRenderer.invoke(SET_SNAP_SHOT_SHORTCUT_SUPPRESSED_CHANNEL, suppressed),
	listPendingSnapShots: () => electron.ipcRenderer.invoke(LIST_PENDING_SNAP_SHOTS_CHANNEL),
	readSnapShot: (id) => electron.ipcRenderer.invoke(READ_SNAP_SHOT_CHANNEL, id),
	setSnapShotAnimationDestination: (destination) => electron.ipcRenderer.invoke(SET_SNAP_SHOT_ANIMATION_DESTINATION_CHANNEL, destination),
	dismissSnapShotAnimation: (id) => electron.ipcRenderer.invoke(DISMISS_SNAP_SHOT_ANIMATION_CHANNEL, id),
	acknowledgeSnapShot: (id) => electron.ipcRenderer.invoke(ACKNOWLEDGE_SNAP_SHOT_CHANNEL, id),
	getConnectionCatalog: () => electron.ipcRenderer.invoke(GET_CONNECTION_CATALOG_CHANNEL),
	setConnectionCatalog: (catalog) => electron.ipcRenderer.invoke(SET_CONNECTION_CATALOG_CHANNEL, catalog),
	clearConnectionCatalog: () => electron.ipcRenderer.invoke(CLEAR_CONNECTION_CATALOG_CHANNEL),
	discoverSshHosts: async () => [],
	resolveSshHost: removedSshConnection,
	ensureSshEnvironment: removedSshConnection,
	disconnectSshEnvironment: async () => {},
	fetchSshEnvironmentDescriptor: removedSshConnection,
	bootstrapSshBearerSession: removedSshConnection,
	fetchSshSessionState: removedSshConnection,
	issueSshWebSocketTicket: removedSshConnection,
	onSshPasswordPrompt: () => () => {},
	resolveSshPasswordPrompt: removedSshConnection,
	getServerExposureState: () => electron.ipcRenderer.invoke(GET_SERVER_EXPOSURE_STATE_CHANNEL),
	setServerExposureMode: (mode) => electron.ipcRenderer.invoke(SET_SERVER_EXPOSURE_MODE_CHANNEL, mode),
	setTailscaleServeEnabled: (input) => electron.ipcRenderer.invoke(SET_TAILSCALE_SERVE_ENABLED_CHANNEL, input),
	getAdvertisedEndpoints: () => electron.ipcRenderer.invoke(GET_ADVERTISED_ENDPOINTS_CHANNEL),
	getWslState: () => electron.ipcRenderer.invoke(GET_WSL_STATE_CHANNEL),
	setWslBackendEnabled: (enabled) => electron.ipcRenderer.invoke(SET_WSL_BACKEND_ENABLED_CHANNEL, enabled),
	setWslDistro: (distro) => electron.ipcRenderer.invoke(SET_WSL_DISTRO_CHANNEL, distro),
	setWslOnly: (enabled) => electron.ipcRenderer.invoke(SET_WSL_ONLY_CHANNEL, enabled),
	previewLegacyPreferences: () => electron.ipcRenderer.invoke(PREVIEW_LEGACY_PREFERENCES_CHANNEL, void 0),
	readLegacyDrafts: (input) => electron.ipcRenderer.invoke(READ_LEGACY_DRAFTS_CHANNEL, input),
	importLegacyHistory: () => electron.ipcRenderer.invoke(IMPORT_LEGACY_HISTORY_CHANNEL, void 0),
	listLegacyHistory: () => electron.ipcRenderer.invoke(LIST_LEGACY_HISTORY_CHANNEL, void 0),
	getLegacyUpgradeStatus: () => electron.ipcRenderer.invoke(LEGACY_UPGRADE_STATUS_CHANNEL, void 0),
	readLegacyHistory: (uuid) => electron.ipcRenderer.invoke(READ_LEGACY_HISTORY_CHANNEL, uuid),
	removeLegacyHistory: (uuid) => electron.ipcRenderer.invoke(REMOVE_LEGACY_HISTORY_CHANNEL, uuid),
	pickFolder: (options) => electron.ipcRenderer.invoke(PICK_FOLDER_CHANNEL, options),
	pickProjectFavicon: (initialPath) => electron.ipcRenderer.invoke(PICK_PROJECT_FAVICON_CHANNEL, initialPath),
	saveTextFile: (input) => electron.ipcRenderer.invoke(SAVE_TEXT_FILE_CHANNEL, input),
	pickThemeFiles: () => electron.ipcRenderer.invoke(PICK_THEME_FILES_CHANNEL, void 0),
	setTheme: (theme) => electron.ipcRenderer.invoke(SET_THEME_CHANNEL, theme),
	showContextMenu: (items, position) => electron.ipcRenderer.invoke(CONTEXT_MENU_CHANNEL, {
		items,
		...position === void 0 ? {} : { position }
	}),
	receiveProviderAuthCallback: (url) => electron.ipcRenderer.invoke(RECEIVE_PROVIDER_AUTH_CALLBACK_CHANNEL, url),
	cancelProviderAuthCallback: (url) => electron.ipcRenderer.invoke(CANCEL_PROVIDER_AUTH_CALLBACK_CHANNEL, url),
	openExternal: (url) => electron.ipcRenderer.invoke(OPEN_EXTERNAL_CHANNEL, url),
	checkSystemPermission: (pane) => electron.ipcRenderer.invoke(CHECK_SYSTEM_PERMISSION_CHANNEL, pane),
	openSystemSettings: (pane) => electron.ipcRenderer.invoke(OPEN_SYSTEM_SETTINGS_CHANNEL, pane),
	probeRemoteEditors: () => electron.ipcRenderer.invoke(PROBE_REMOTE_EDITORS_CHANNEL, void 0),
	pasteAsText: () => electron.ipcRenderer.invoke(PASTE_AS_TEXT_CHANNEL, void 0),
	onMenuAction: (listener) => {
		const wrappedListener = (_event, action) => {
			if (typeof action !== "string") return;
			listener(action);
		};
		electron.ipcRenderer.on(MENU_ACTION_CHANNEL, wrappedListener);
		return () => {
			electron.ipcRenderer.removeListener(MENU_ACTION_CHANNEL, wrappedListener);
		};
	},
	onSnapShotEvent: (listener) => {
		const wrappedListener = (_event, event) => {
			if (!isSnapShotEvent(event)) return;
			listener(event);
		};
		electron.ipcRenderer.on(SNAP_SHOT_EVENT_CHANNEL, wrappedListener);
		return () => {
			electron.ipcRenderer.removeListener(SNAP_SHOT_EVENT_CHANNEL, wrappedListener);
		};
	},
	onQuitShortcut: (listener) => {
		const wrappedListener = (_event, hint) => {
			if (typeof hint !== "object" || hint === null || !("state" in hint)) return;
			if (hint.state === "up") {
				listener({ state: "up" });
				return;
			}
			if (hint.state === "down" && "mode" in hint && (hint.mode === "hold" || hint.mode === "double-click")) listener({
				state: "down",
				mode: hint.mode
			});
		};
		electron.ipcRenderer.on(QUIT_SHORTCUT_CHANNEL, wrappedListener);
		return () => {
			electron.ipcRenderer.removeListener(QUIT_SHORTCUT_CHANNEL, wrappedListener);
		};
	},
	getWindowFullscreenState: () => electron.ipcRenderer.sendSync(GET_WINDOW_FULLSCREEN_STATE_CHANNEL) === true,
	onWindowFullscreenStateChange: (listener) => {
		const wrappedListener = (_event, fullscreen) => {
			if (typeof fullscreen !== "boolean") return;
			listener(fullscreen);
		};
		electron.ipcRenderer.on(WINDOW_FULLSCREEN_STATE_CHANNEL, wrappedListener);
		return () => {
			electron.ipcRenderer.removeListener(WINDOW_FULLSCREEN_STATE_CHANNEL, wrappedListener);
		};
	},
	downloads: {
		list: () => electron.ipcRenderer.invoke(DOWNLOADS_LIST_CHANNEL),
		reveal: (id) => electron.ipcRenderer.invoke(DOWNLOADS_REVEAL_CHANNEL, id)
	},
	getUpdateState: () => electron.ipcRenderer.invoke(UPDATE_GET_STATE_CHANNEL),
	setUpdateChannel: (channel) => electron.ipcRenderer.invoke(UPDATE_SET_CHANNEL_CHANNEL, channel),
	checkForUpdate: () => electron.ipcRenderer.invoke(UPDATE_CHECK_CHANNEL),
	downloadUpdate: () => electron.ipcRenderer.invoke(UPDATE_DOWNLOAD_CHANNEL),
	installUpdate: () => electron.ipcRenderer.invoke(UPDATE_INSTALL_CHANNEL),
	cliCommand: {
		getState: () => electron.ipcRenderer.invoke(CLI_COMMAND_GET_STATE_CHANNEL),
		install: () => electron.ipcRenderer.invoke(CLI_COMMAND_INSTALL_CHANNEL),
		uninstall: () => electron.ipcRenderer.invoke(CLI_COMMAND_UNINSTALL_CHANNEL)
	},
	onUpdateState: (listener) => {
		const wrappedListener = (_event, state) => {
			if (typeof state !== "object" || state === null) return;
			listener(state);
		};
		electron.ipcRenderer.on(UPDATE_STATE_CHANNEL, wrappedListener);
		return () => {
			electron.ipcRenderer.removeListener(UPDATE_STATE_CHANNEL, wrappedListener);
		};
	},
	appActivation: {
		setReady: (ready) => electron.ipcRenderer.invoke(DESKTOP_APP_ACTIVATION_READY_CHANNEL, ready),
		complete: (response) => electron.ipcRenderer.invoke(DESKTOP_APP_ACTIVATION_COMPLETE_CHANNEL, response),
		onRequest: (listener) => {
			const wrappedListener = (_event, request) => {
				if (typeof request !== "object" || request === null) return;
				listener(request);
			};
			electron.ipcRenderer.on(DESKTOP_APP_ACTIVATION_REQUEST_CHANNEL, wrappedListener);
			return () => {
				electron.ipcRenderer.removeListener(DESKTOP_APP_ACTIVATION_REQUEST_CHANNEL, wrappedListener);
			};
		}
	},
	preview: {
		setForwardedShortcuts: (shortcuts) => electron.ipcRenderer.invoke(PREVIEW_SET_FORWARDED_SHORTCUTS_CHANNEL, shortcuts),
		createTab: (tabId, defaults) => electron.ipcRenderer.invoke(PREVIEW_CREATE_TAB_CHANNEL, {
			tabId,
			zoomFactor: defaults?.zoomFactor,
			serverTab: defaults?.serverTab,
			colorScheme: defaults?.colorScheme
		}),
		closeTab: (tabId) => electron.ipcRenderer.invoke(PREVIEW_CLOSE_TAB_CHANNEL, { tabId }),
		registerWebview: (tabId, webContentsId) => electron.ipcRenderer.invoke(PREVIEW_REGISTER_WEBVIEW_CHANNEL, {
			tabId,
			webContentsId
		}),
		navigate: (tabId, url) => electron.ipcRenderer.invoke(PREVIEW_NAVIGATE_CHANNEL, {
			tabId,
			url
		}),
		goBack: (tabId) => electron.ipcRenderer.invoke(PREVIEW_GO_BACK_CHANNEL, { tabId }),
		goForward: (tabId) => electron.ipcRenderer.invoke(PREVIEW_GO_FORWARD_CHANNEL, { tabId }),
		refresh: (tabId) => electron.ipcRenderer.invoke(PREVIEW_REFRESH_CHANNEL, { tabId }),
		zoomIn: (tabId) => electron.ipcRenderer.invoke(PREVIEW_ZOOM_IN_CHANNEL, { tabId }),
		zoomOut: (tabId) => electron.ipcRenderer.invoke(PREVIEW_ZOOM_OUT_CHANNEL, { tabId }),
		resetZoom: (tabId) => electron.ipcRenderer.invoke(PREVIEW_RESET_ZOOM_CHANNEL, { tabId }),
		setZoomFactor: (tabId, zoomFactor) => electron.ipcRenderer.invoke(PREVIEW_SET_ZOOM_FACTOR_CHANNEL, {
			tabId,
			zoomFactor
		}),
		hardReload: (tabId) => electron.ipcRenderer.invoke(PREVIEW_HARD_RELOAD_CHANNEL, { tabId }),
		setColorScheme: (tabId, colorScheme) => electron.ipcRenderer.invoke(PREVIEW_SET_COLOR_SCHEME_CHANNEL, {
			tabId,
			colorScheme
		}),
		setAudioMuted: (tabId, audioMuted) => electron.ipcRenderer.invoke(PREVIEW_SET_AUDIO_MUTED_CHANNEL, {
			tabId,
			audioMuted
		}),
		openDevTools: (tabId) => electron.ipcRenderer.invoke(PREVIEW_OPEN_DEVTOOLS_CHANNEL, { tabId }),
		listBrowserImportSources: () => electron.ipcRenderer.invoke(PREVIEW_IMPORT_SOURCES_CHANNEL),
		importBrowserCookies: (input) => electron.ipcRenderer.invoke(PREVIEW_IMPORT_COOKIES_CHANNEL, input),
		clearCookies: (environmentId, profileId) => electron.ipcRenderer.invoke(PREVIEW_CLEAR_COOKIES_CHANNEL, {
			environmentId,
			profileId
		}),
		clearCache: (environmentId, profileId) => electron.ipcRenderer.invoke(PREVIEW_CLEAR_CACHE_CHANNEL, {
			environmentId,
			profileId
		}),
		getPreviewConfig: (environmentId, profileId) => electron.ipcRenderer.invoke(PREVIEW_GET_CONFIG_CHANNEL, {
			environmentId,
			profileId
		}),
		setAnnotationTheme: (theme) => electron.ipcRenderer.invoke(PREVIEW_SET_ANNOTATION_THEME_CHANNEL, { theme }),
		setAnnotationSendEnabled: (tabId, enabled) => electron.ipcRenderer.invoke(PREVIEW_SET_ANNOTATION_SEND_ENABLED_CHANNEL, {
			tabId,
			enabled
		}),
		pickElement: (tabId) => electron.ipcRenderer.invoke(PREVIEW_PICK_ELEMENT_CHANNEL, { tabId }),
		cancelPickElement: (tabId) => electron.ipcRenderer.invoke(PREVIEW_CANCEL_PICK_ELEMENT_CHANNEL, { tabId }),
		captureScreenshot: (tabId) => electron.ipcRenderer.invoke(PREVIEW_CAPTURE_SCREENSHOT_CHANNEL, { tabId }),
		revealArtifact: (path) => electron.ipcRenderer.invoke(PREVIEW_REVEAL_ARTIFACT_CHANNEL, { path }),
		copyArtifactToClipboard: (path) => electron.ipcRenderer.invoke(PREVIEW_COPY_ARTIFACT_CHANNEL, { path }),
		pictureInPicture: {
			open: (tabId) => electron.ipcRenderer.invoke(PREVIEW_PICTURE_IN_PICTURE_OPEN_CHANNEL, { tabId }),
			close: (tabId) => electron.ipcRenderer.invoke(PREVIEW_PICTURE_IN_PICTURE_CLOSE_CHANNEL, { tabId })
		},
		recording: {
			onInput: (listener) => {
				const wrappedListener = (_event, event) => {
					if (typeof event !== "object" || event === null) return;
					listener(event);
				};
				electron.ipcRenderer.on(PREVIEW_RECORDING_INPUT_CHANNEL, wrappedListener);
				return () => electron.ipcRenderer.removeListener(PREVIEW_RECORDING_INPUT_CHANNEL, wrappedListener);
			},
			startScreencast: (tabId) => electron.ipcRenderer.invoke(PREVIEW_RECORDING_START_CHANNEL, { tabId }),
			stopScreencast: (tabId) => electron.ipcRenderer.invoke(PREVIEW_RECORDING_STOP_CHANNEL, { tabId }),
			save: (tabId, mimeType, data) => electron.ipcRenderer.invoke(PREVIEW_RECORDING_SAVE_CHANNEL, {
				tabId,
				mimeType,
				data
			}),
			onFrame: (listener) => {
				const wrappedListener = (_event, frame) => {
					if (typeof frame !== "object" || frame === null) return;
					listener(frame);
				};
				electron.ipcRenderer.on(PREVIEW_RECORDING_FRAME_CHANNEL, wrappedListener);
				return () => electron.ipcRenderer.removeListener(PREVIEW_RECORDING_FRAME_CHANNEL, wrappedListener);
			}
		},
		onStateChange: (listener) => {
			const wrappedListener = (_event, tabId, state) => {
				if (typeof tabId !== "string" || typeof state !== "object" || state === null) return;
				listener(tabId, state);
			};
			electron.ipcRenderer.on(PREVIEW_STATE_CHANGE_CHANNEL, wrappedListener);
			return () => electron.ipcRenderer.removeListener(PREVIEW_STATE_CHANGE_CHANNEL, wrappedListener);
		},
		onPointerEvent: (listener) => {
			const wrappedListener = (_event, pointerEvent) => {
				if (typeof pointerEvent !== "object" || pointerEvent === null) return;
				listener(pointerEvent);
			};
			electron.ipcRenderer.on(PREVIEW_POINTER_EVENT_CHANNEL, wrappedListener);
			return () => electron.ipcRenderer.removeListener(PREVIEW_POINTER_EVENT_CHANNEL, wrappedListener);
		},
		onOpenLink: (listener) => {
			const wrappedListener = (_event, linkEvent) => {
				if (typeof linkEvent !== "object" || linkEvent === null) return;
				listener(linkEvent);
			};
			electron.ipcRenderer.on(PREVIEW_OPEN_LINK_CHANNEL, wrappedListener);
			return () => electron.ipcRenderer.removeListener(PREVIEW_OPEN_LINK_CHANNEL, wrappedListener);
		}
	}
});
//#endregion

//# sourceMappingURL=preload.cjs.map
//# debugId=94905fe3-3439-4cf0-9c3a-ed8a84148b96
