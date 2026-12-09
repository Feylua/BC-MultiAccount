export const QUICK_SKILLS = Object.freeze([
	"Bondage",
	"SelfBondage",
	"LockPicking",
	"Evasion",
	"Willpower",
	"Infiltration",
	"Dressage",
]);

export const QUICK_MONEY_STEPS = Object.freeze([-10000, -100, 100, 10000]);
export const QUICK_SKILL_STEPS = Object.freeze([-10, -1, 1, 10]);
export const QUICK_ITEM_DELAY_MS = 100;

function clamp(value, min, max) {
	return Math.min(max, Math.max(min, value));
}

function delay(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export function skillLevel(player, type) {
	const skill = Array.isArray(player?.Skill)
		? player.Skill.find((entry) => entry && entry.Type === type)
		: null;
	return clamp(Number(skill?.Level) || 0, 0, 10);
}

export function hasPrivateRoom(win) {
	if (!win) return false;
	if (typeof win.LogQuery === "function") return !!win.LogQuery("RentRoom", "PrivateRoom");
	return false;
}

export function hasWardrobe(win) {
	if (!win) return false;
	if (typeof win.LogQuery === "function") return !!win.LogQuery("Wardrobe", "PrivateRoom");
	const player = win.Player;
	return Array.isArray(player?.Wardrobe) && player.Wardrobe.some(Boolean);
}

export function collectItemAssets(win) {
	if (!win) return [];
	const groups = Array.isArray(win.AssetGroup) ? win.AssetGroup : [];
	const assets = [];
	const seen = new Set();
	for (const group of groups) {
		if (!group || (!group.Clothing && group.Category !== "Item")) continue;
		if (!Array.isArray(group.Asset)) continue;
		for (const asset of group.Asset) {
			if (!asset || typeof asset.Name !== "string" || !asset.Name || asset.Enable === false) continue;
			const key = `${group.Name}/${asset.Name}`;
			if (seen.has(key)) continue;
			seen.add(key);
			assets.push({ group: group.Name, name: asset.Name });
		}
	}
	return assets;
}

export function readQuickState(win) {
	const player = win?.Player;
	if (!player) return null;
	return {
		money: Number(player.Money) || 0,
		skills: QUICK_SKILLS.map((type) => ({ type, level: skillLevel(player, type) })),
		hasWardrobe: hasWardrobe(win),
		ownedItems: Array.isArray(player.Inventory) ? player.Inventory.length : 0,
		totalItems: collectItemAssets(win).length,
	};
}

export function adjustMoney(win, delta) {
	const player = win?.Player;
	if (!player) return null;
	const amount = Number(delta) || 0;
	player.Money = Math.max(0, Math.floor((Number(player.Money) || 0) + amount));
	if (typeof win.ServerPlayerSync === "function") win.ServerPlayerSync();
	return readQuickState(win);
}

export function adjustSkill(win, type, delta) {
	const player = win?.Player;
	if (!player || !QUICK_SKILLS.includes(type)) return null;
	const next = clamp(skillLevel(player, type) + (Number(delta) || 0), 0, 10);
	if (typeof win.SkillChange === "function") {
		win.SkillChange(player, type, next, 0);
	}
	return readQuickState(win);
}

function spendMoney(win, player, amount) {
	if (typeof win.CharacterChangeMoney === "function") {
		win.CharacterChangeMoney(player, -amount);
		return;
	}
	player.Money = Math.max(0, (Number(player.Money) || 0) - amount);
	if (typeof win.ServerPlayerSync === "function") win.ServerPlayerSync();
}

function addPrivateRoomLog(win, name) {
	if (typeof win.LogAdd === "function") {
		win.LogAdd(name, "PrivateRoom");
		return;
	}
	if (Array.isArray(win.Player?.Log)) {
		win.Player.Log.push({ Name: name, Group: "PrivateRoom" });
	}
}

export function acquireWardrobe(win) {
	const player = win?.Player;
	if (!player) return null;
	const state = readQuickState(win);
	if (state.hasWardrobe) return state;

	const roomOwned = hasPrivateRoom(win);
	const cost = roomOwned ? 100 : 350;
	const money = Number(player.Money) || 0;
	if (money < cost) {
		state.error = roomOwned
			? "金钱不足：购买衣柜需要 100。"
			: "金钱不足：购买私人房间和衣柜共需要 350。";
		return state;
	}

	if (!roomOwned) {
		spendMoney(win, player, 250);
		addPrivateRoomLog(win, "RentRoom");
	}
	spendMoney(win, player, 100);
	addPrivateRoomLog(win, "Wardrobe");
	return readQuickState(win);
}

export async function acquireAllItems(win, onProgress) {
	const player = win?.Player;
	if (!player) return null;
	const assets = collectItemAssets(win);
	const total = assets.length;
	const available = typeof win.InventoryAvailable === "function"
		? (name, group) => win.InventoryAvailable(player, name, group)
		: (name, group) => Array.isArray(player.Inventory)
			&& player.Inventory.some((item) => item?.Name === name && item?.Group === group);

	for (let index = 0; index < assets.length; index++) {
		const asset = assets[index];
		if (!available(asset.name, asset.group) && typeof win.InventoryAdd === "function") {
			try {
				win.InventoryAdd(player, asset.name, asset.group, false);
				onProgress?.({
					owned: Array.isArray(player.Inventory) ? player.Inventory.length : 0,
					total,
				});
				if (index < assets.length - 1) await delay(QUICK_ITEM_DELAY_MS);
			} catch (err) {
				console.warn("[BC Multi] inventory add failed", asset, err);
			}
		}
	}

	if (typeof win.ServerPlayerInventorySync === "function") win.ServerPlayerInventorySync();
	return readQuickState(win);
}
