import { isEditableField } from "./settings-sync-i18n.js";

export const SYNC_SETTING_KEYS = Object.freeze([
	"ChatSettings",
	"VisualSettings",
	"AudioSettings",
	"GameplaySettings",
	"ArousalSettings",
	"ImmersionSettings",
	"RestrictionSettings",
	"OnlineSettings",
	"GraphicsSettings",
	"NotificationSettings",
	"GenderSettings",
	"OnlineSharedSettings",
]);

const OTHER_SETTING = "Other";
const OTHER_FIELDS = Object.freeze([
	"AllowedInteractions",
	"ChatSearchSettings",
	"KeybindingSettings",
	"PermissionItems",
]);
const SYNC_SECTIONS = [...SYNC_SETTING_KEYS, OTHER_SETTING];

function clone(value) {
	if (value === undefined) return undefined;
	try {
		return JSON.parse(JSON.stringify(value));
	} catch {
		return value;
	}
}

function objectOf(value) {
	return value && typeof value === "object" ? value : {};
}

export function readSettingsSnapshot(win) {
	const player = win?.Player;
	if (!player) return null;
	const snapshot = {};
	for (const key of SYNC_SETTING_KEYS) {
		snapshot[key] = clone(player[key]);
	}
	const other = {};
	for (const field of OTHER_FIELDS) other[field] = clone(player[field]);
	snapshot[OTHER_SETTING] = other;
	return snapshot;
}

export function diffSettings(reference, target) {
	if (!reference || !target) return [];
	const diffs = [];
	for (const setting of SYNC_SECTIONS) {
		const left = objectOf(reference[setting]);
		const right = objectOf(target[setting]);
		const fields = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort();
		for (const field of fields) {
			if (JSON.stringify(left[field]) === JSON.stringify(right[field])) continue;
			diffs.push({
				setting,
				field,
				reference: clone(left[field]),
				target: clone(right[field]),
			});
		}
	}
	return diffs;
}

function syncSetting(win, setting) {
	if (!win?.Player) return;
	if (typeof win.ServerAccountUpdate?.QueueData === "function") {
		win.ServerAccountUpdate.QueueData({ [setting]: win.Player[setting] });
	} else if (typeof win.ServerPlayerSync === "function") {
		win.ServerPlayerSync();
	}
}

function syncOtherField(win, field) {
	if (!win?.Player) return;
	if (field === "PermissionItems") {
		if (typeof win.ServerAccountUpdate?.QueueData === "function"
			&& typeof win.ServerPackItemPermissions === "function") {
			win.ServerAccountUpdate.QueueData(win.ServerPackItemPermissions(win.Player.PermissionItems));
			return;
		}
	}
	if (typeof win.ServerAccountUpdate?.QueueData === "function") {
		win.ServerAccountUpdate.QueueData({ [field]: win.Player[field] });
	} else if (typeof win.ServerPlayerSync === "function") {
		win.ServerPlayerSync();
	}
}

export function applySettingsField(win, reference, setting, field) {
	if (!win?.Player || typeof field !== "string") return false;
	if (setting === OTHER_SETTING) {
		if (!OTHER_FIELDS.includes(field)) return false;
		const source = objectOf(reference?.[OTHER_SETTING]);
		if (source[field] === undefined) delete win.Player[field];
		else win.Player[field] = clone(source[field]);
		syncOtherField(win, field);
		return true;
	}
	if (!SYNC_SETTING_KEYS.includes(setting)) return false;
	const source = objectOf(reference?.[setting]);
	const player = win.Player;
	const target = objectOf(player[setting]);
	if (source[field] === undefined) delete target[field];
	else target[field] = clone(source[field]);
	player[setting] = target;
	syncSetting(win, setting);
	return true;
}

export function applyAllSettings(win, reference, editableOnly = false) {
	if (!win?.Player || !reference) return 0;
	const target = readSettingsSnapshot(win);
	const diffs = diffSettings(reference, target)
		.filter((diff) => !editableOnly || isEditableField(diff.setting, diff.field));
	const bySetting = new Map();
	for (const diff of diffs) {
		if (!bySetting.has(diff.setting)) bySetting.set(diff.setting, new Set());
		bySetting.get(diff.setting).add(diff.field);
	}
	for (const [setting, fields] of bySetting) {
		if (setting === OTHER_SETTING) {
			const source = objectOf(reference[OTHER_SETTING]);
			for (const field of fields) {
				if (source[field] === undefined) delete win.Player[field];
				else win.Player[field] = clone(source[field]);
			}
			for (const field of fields) syncOtherField(win, field);
			continue;
		}
		const source = objectOf(reference[setting]);
		const player = win.Player;
		const targetSetting = objectOf(player[setting]);
		for (const field of fields) {
			if (source[field] === undefined) delete targetSetting[field];
			else targetSetting[field] = clone(source[field]);
		}
		player[setting] = targetSetting;
		syncSetting(win, setting);
	}
	return diffs.length;
}
