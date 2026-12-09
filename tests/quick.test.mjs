import test from "node:test";
import assert from "node:assert/strict";

const {
	acquireAllItems,
	acquireWardrobe,
	adjustMoney,
	adjustSkill,
	collectItemAssets,
	readQuickState,
} = await import("../src/core/quick.js");

function makeWindow() {
	const player = {
		Name: "Alice",
		Money: 500,
		Skill: [
			{ Type: "Bondage", Level: 5, Progress: 42 },
			{ Type: "Dressage", Level: 10, Progress: 0 },
		],
		Wardrobe: [null, null],
		WardrobeCharacterNames: ["", ""],
		Inventory: [{ Name: "Old", Group: "ItemMisc" }],
		Log: [],
	};
	const assets = [
		{ Name: "Old", Group: "ItemMisc" },
		{ Name: "New", Group: "ItemMisc" },
	];
	let inventorySyncs = 0;
	const win = {
		Player: player,
		AssetGroup: [
			{ Name: "ItemMisc", Category: "Item", Asset: [{ Name: "Old", Value: 10 }, { Name: "New", Value: 20 }] },
			{ Name: "Body", Category: "Appearance", Clothing: false, Asset: [{ Name: "Body", Value: 0 }] },
			{ Name: "Cloth", Category: "Appearance", Clothing: true, Asset: [{ Name: "Dress", Value: 30 }] },
		],
		InventoryAvailable: (C, name, group) => C.Inventory.some((item) => item.Name === name && item.Group === group),
		InventoryAdd: (C, name, group) => C.Inventory.push({ Name: name, Group: group }),
		ServerPlayerInventorySync: () => { inventorySyncs += 1; },
		ServerPlayerSync: () => {},
		CharacterChangeMoney: (C, amount) => { C.Money += amount; },
		LogQuery: (name, group) => player.Log.some((entry) => entry.Name === name && entry.Group === group),
		LogAdd: (name, group) => player.Log.push({ Name: name, Group: group }),
		SkillChange: (C, type, level, progress) => {
			const skill = C.Skill.find((entry) => entry.Type === type);
			if (skill) {
				skill.Level = level;
				skill.Progress = progress;
			} else {
				C.Skill.push({ Type: type, Level: level, Progress: progress });
			}
		},
	};
	return { win, player, assets, getSyncs: () => inventorySyncs };
}

test("quick state reads money, seven skills, wardrobe and item counts", () => {
	const { win } = makeWindow();
	const state = readQuickState(win);
	assert.equal(state.money, 500);
	assert.equal(state.skills.length, 7);
	assert.deepEqual(state.skills[0], { type: "Bondage", level: 5 });
	assert.deepEqual(state.skills[6], { type: "Dressage", level: 10 });
	assert.equal(state.hasWardrobe, false);
	assert.equal(state.ownedItems, 1);
	assert.equal(state.totalItems, 3);
});

test("item total includes owned free items", () => {
	const { win, player } = makeWindow();
	const cloth = win.AssetGroup.find((group) => group.Name === "Cloth");
	cloth.Asset.push({ Name: "Free", Value: 0 });
	player.Inventory.push({ Name: "Free", Group: "Cloth" });
	assert.equal(readQuickState(win).totalItems, 4);
});

test("quick money clamps at zero", () => {
	const { win, player } = makeWindow();
	adjustMoney(win, -10000);
	assert.equal(player.Money, 0);
	adjustMoney(win, 100);
	assert.equal(player.Money, 100);
});

test("quick skill clamps to 0-10 and resets progress", () => {
	const { win, player } = makeWindow();
	adjustSkill(win, "Bondage", 10);
	assert.equal(player.Skill.find((s) => s.Type === "Bondage").Level, 10);
	assert.equal(player.Skill.find((s) => s.Type === "Bondage").Progress, 0);
	adjustSkill(win, "Bondage", 10);
	assert.equal(player.Skill.find((s) => s.Type === "Bondage").Level, 10);
	adjustSkill(win, "Evasion", -10);
	assert.equal(player.Skill.find((s) => s.Type === "Evasion").Level, 0);
});

test("quick wardrobe acquisition buys the room and the wardrobe", () => {
	const { win, player } = makeWindow();
	const state = acquireWardrobe(win);
	assert.equal(player.Money, 150);
	assert.equal(state.hasWardrobe, true);
	assert.equal(player.Log.some((entry) => entry.Name === "RentRoom"), true);
	assert.equal(player.Log.some((entry) => entry.Name === "Wardrobe"), true);
});

test("quick wardrobe acquisition reports insufficient money", () => {
	const { win, player } = makeWindow();
	player.Money = 349;
	const state = acquireWardrobe(win);
	assert.equal(state.error.includes("350"), true);
	assert.equal(player.Money, 349);
	assert.equal(player.Log.length, 0);
});

test("quick item acquisition adds missing items and syncs once", async () => {
	const { win, player, getSyncs } = makeWindow();
	const progress = [];
	const state = await acquireAllItems(win, (value) => progress.push(value));
	assert.equal(player.Inventory.length, 3);
	assert.equal(state.ownedItems, 3);
	assert.equal(progress.length, 2);
	assert.equal(getSyncs(), 1);
});
