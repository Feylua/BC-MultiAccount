export const LIST_SYNC_FIELDS = Object.freeze([
	{ key: "WhiteList", label: "白名单" },
	{ key: "BlackList", label: "黑名单" },
	{ key: "GhostList", label: "屏蔽名单" },
]);

const LIST_KEYS = new Set(LIST_SYNC_FIELDS.map((item) => item.key));

function normalizedIds(value) {
	if (!Array.isArray(value)) return [];
	return [...new Set(value
		.map((id) => Number(id))
		.filter((id) => Number.isInteger(id) && id > 0))]
		.sort((a, b) => a - b);
}

export function readListSnapshot(win) {
	const player = win?.Player;
	if (!player) return null;
	const snapshot = {};
	for (const { key } of LIST_SYNC_FIELDS) snapshot[key] = normalizedIds(player[key]);
	return snapshot;
}

export function diffList(reference, target, field) {
	if (!LIST_KEYS.has(field)) return { added: [], removed: [] };
	const left = new Set(normalizedIds(reference?.[field]));
	const right = new Set(normalizedIds(target?.[field]));
	return {
		added: [...left].filter((id) => !right.has(id)).sort((a, b) => a - b),
		removed: [...right].filter((id) => !left.has(id)).sort((a, b) => a - b),
	};
}

export function applyListDelta(win, field, adding, ids) {
	const player = win?.Player;
	if (!player || !LIST_KEYS.has(field)) return null;
	if (!Array.isArray(player[field])) player[field] = [];
	const list = player[field];
	const self = Number(player.MemberNumber) || 0;
	const values = normalizedIds(ids).filter((id) => id !== self);
	if (!values.length) return readListSnapshot(win);

	let changed = false;
	if (typeof win.ChatRoomListUpdate === "function") {
		for (const id of values) {
			const before = list.length;
			win.ChatRoomListUpdate(list, adding, id, undefined, false);
			if (list.length !== before) changed = true;
		}
	} else {
		const set = new Set(list);
		for (const id of values) {
			if (adding && !set.has(id)) {
				set.add(id);
				changed = true;
			} else if (!adding && set.has(id)) {
				set.delete(id);
				changed = true;
			}
		}
		player[field] = [...set].sort((a, b) => a - b);
	}
	if (changed && typeof win.ServerPlayerRelationsSync === "function") {
		win.ServerPlayerRelationsSync();
	}
	return readListSnapshot(win);
}
