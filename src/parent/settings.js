import { SETTINGS_KEY } from "../constants.js";

export const SOUND_MODES = Object.freeze(["all", "notification", "mute"]);

export function defaultSettings() {
	return {
		autoReconnect: true,
		restoreHistory: false,
		sounds: {
			active: "all",
			background: "mute",
		},
		log: {
			enabled: true,
		},
		broadcastChannels: [],
	};
}

function normalizePaneKey(value) {
	const key = Number(value);
	return Number.isInteger(key) && key > 0 ? key : null;
}

function normalizeVisibility(item) {
	if (item.visibility === "self" || item.visibility === "public" || item.visibility === "off") {
		return item.visibility;
	}
	// v1.3.4 and older stored a boolean.
	return item.enabled === true ? "public" : "off";
}

function normalizeBroadcastChannels(value) {
	if (!Array.isArray(value)) return [];
	const channels = [];
	for (const item of value) {
		if (!item || typeof item !== "object") continue;
		const receiveKey = normalizePaneKey(item.receiveKey);
		let sendKey = normalizePaneKey(item.sendKey);
		if (receiveKey && receiveKey === sendKey) sendKey = null;
		channels.push({
			receiveKey,
			sendKey,
			visibility: normalizeVisibility(item),
		});
	}
	return channels;
}

function normalizeSoundMode(value, fallback) {
	return SOUND_MODES.includes(value) ? value : fallback;
}

export function normalizeSettings(raw) {
	const fallback = defaultSettings();
	const data = raw && typeof raw === "object" ? raw : {};
	const sounds = data.sounds && typeof data.sounds === "object" ? data.sounds : {};
	const log = data.log && typeof data.log === "object" ? data.log : {};
	return {
		autoReconnect: typeof data.autoReconnect === "boolean" ? data.autoReconnect : fallback.autoReconnect,
		restoreHistory: typeof data.restoreHistory === "boolean" ? data.restoreHistory : fallback.restoreHistory,
		sounds: {
			active: normalizeSoundMode(sounds.active, fallback.sounds.active),
			background: normalizeSoundMode(sounds.background, fallback.sounds.background),
		},
		log: {
			enabled: typeof log.enabled === "boolean" ? log.enabled : fallback.log.enabled,
		},
		broadcastChannels: normalizeBroadcastChannels(data.broadcastChannels),
	};
}

export function loadSettings() {
	try {
		return normalizeSettings(JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null"));
	} catch {
		return normalizeSettings(null);
	}
}

export function saveSettings(settings) {
	try {
		localStorage.setItem(SETTINGS_KEY, JSON.stringify(normalizeSettings(settings)));
	} catch {
		/* ignore */
	}
}
