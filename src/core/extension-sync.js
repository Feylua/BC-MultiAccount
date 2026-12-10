function clone(value) {
	if (value === undefined) return undefined;
	try {
		return JSON.parse(JSON.stringify(value));
	} catch {
		return value;
	}
}

export function readExtensionSnapshot(win) {
	const settings = win?.Player?.ExtensionSettings;
	if (!settings || typeof settings !== "object") return {};
	return clone(settings);
}

export function diffExtensions(reference, target) {
	const left = reference && typeof reference === "object" ? reference : {};
	const right = target && typeof target === "object" ? target : {};
	const fields = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort();
	const diffs = [];
	for (const field of fields) {
		if (JSON.stringify(left[field]) === JSON.stringify(right[field])) continue;
		diffs.push({
			setting: "ExtensionSettings",
			field,
			reference: clone(left[field]),
			target: clone(right[field]),
		});
	}
	return diffs;
}

export function applyExtensionField(win, reference, field) {
	const player = win?.Player;
	if (!player || typeof field !== "string") return false;
	if (!player.ExtensionSettings || typeof player.ExtensionSettings !== "object") {
		player.ExtensionSettings = {};
	}
	const source = reference && typeof reference === "object" ? reference : {};
	const removing = source[field] === undefined;
	// The API refuses to send `undefined`, so use null for a removal and only
	// drop the local key after the update has been sent.
	player.ExtensionSettings[field] = removing ? null : clone(source[field]);
	try {
		if (typeof win.ServerPlayerExtensionSettingsSync === "function") {
			win.ServerPlayerExtensionSettingsSync(field);
		} else if (typeof win.ServerAccountUpdate?.QueueData === "function") {
			win.ServerAccountUpdate.QueueData({ ExtensionSettings: player.ExtensionSettings });
		} else if (typeof win.ServerPlayerSync === "function") {
			win.ServerPlayerSync();
		}
	} finally {
		if (removing) delete player.ExtensionSettings[field];
	}
	return true;
}
