import test from "node:test";
import assert from "node:assert/strict";

const {
	applyAllSettings,
	applySettingsField,
	diffSettings,
	readSettingsSnapshot,
} = await import("../src/core/settings-sync.js");
const { fieldLabel, isEditableField, settingLabel } = await import("../src/core/settings-sync-i18n.js");

function makeWindow() {
	const queued = [];
	const win = {
		Player: {
			ChatSettings: { FontSize: "Medium", ColorNames: true },
			VisualSettings: { ForceFullHeight: false },
			AudioSettings: { Volume: 1 },
			GameplaySettings: {},
			ArousalSettings: {},
			ImmersionSettings: {},
			RestrictionSettings: {},
			OnlineSettings: {},
			GraphicsSettings: {},
			NotificationSettings: {},
			GenderSettings: {},
			OnlineSharedSettings: { AllowFullWardrobeAccess: false, GameVersion: "R134" },
			AllowedInteractions: 2,
			ChatSearchSettings: { Language: "" },
			KeybindingSettings: "",
			PermissionItems: {},
		},
		ServerAccountUpdate: {
			QueueData: (data) => queued.push(data),
		},
		ServerPackItemPermissions: (permissions) => ({ BlockItems: permissions }),
	};
	return { win, queued };
}

test("settings sync labels prefer the Chinese game option text", () => {
	assert.equal(settingLabel("ChatSettings"), "聊天设置");
	assert.equal(fieldLabel("ChatSettings", "FontSize"), "字体大小");
	assert.equal(fieldLabel("RestrictionSettings", "BypassStruggle"), "无视挣扎小游戏");
	assert.equal(fieldLabel("ChatSettings", "UnknownField"), "UnknownField");
	assert.equal(isEditableField("ChatSettings", "FontSize"), true);
	assert.equal(isEditableField("ArousalSettings", "OrgasmCount"), false);
	assert.equal(isEditableField("ArousalSettings", "ChangeTime"), false);
	assert.equal(isEditableField("ChatSettings", "UnknownField"), false);
	assert.equal(fieldLabel("OnlineSharedSettings", "AllowFullWardrobeAccess"), "允许其他玩家修改你所有外观");
	assert.equal(isEditableField("OnlineSharedSettings", "AllowFullWardrobeAccess"), true);
	assert.equal(isEditableField("OnlineSharedSettings", "GameVersion"), false);
	assert.equal(settingLabel("Other"), "其他");
	assert.equal(isEditableField("Other", "AllowedInteractions"), true);
	assert.equal(isEditableField("Other", "ChatSearchSettings"), true);
	assert.equal(isEditableField("Other", "KeybindingSettings"), true);
	assert.equal(isEditableField("Other", "PermissionItems"), false);
});

test("other category includes four top-level fields and permission sync uses packing", () => {
	const { win, queued } = makeWindow();
	const reference = readSettingsSnapshot(win);
	reference.Other.AllowedInteractions = 4;
	reference.Other.ChatSearchSettings = { Language: "CN" };
	reference.Other.KeybindingSettings = "custom";
	reference.Other.PermissionItems = { Hide: true };
	assert.equal(applyAllSettings(win, reference, true), 3);
	assert.equal(win.Player.AllowedInteractions, 4);
	assert.equal(win.Player.ChatSearchSettings.Language, "CN");
	assert.equal(win.Player.KeybindingSettings, "custom");
	assert.equal(win.Player.PermissionItems.Hide, undefined);
	assert.equal(applySettingsField(win, reference, "Other", "PermissionItems"), true);
	assert.deepEqual(queued.at(-1), { BlockItems: { Hide: true } });
});

test("one-key sync can be limited to editable fields", () => {
	const { win } = makeWindow();
	win.Player.ArousalSettings = { OrgasmCount: 5 };
	const reference = readSettingsSnapshot(win);
	reference.ChatSettings.FontSize = "Large";
	reference.ArousalSettings.OrgasmCount = 9;
	assert.equal(applyAllSettings(win, reference, true), 1);
	assert.equal(win.Player.ChatSettings.FontSize, "Large");
	assert.equal(win.Player.ArousalSettings.OrgasmCount, 5);
	assert.equal(applyAllSettings(win, reference), 1);
	assert.equal(win.Player.ArousalSettings.OrgasmCount, 9);
});

test("settings snapshot and diff list direct fields", () => {
	const { win } = makeWindow();
	win.Player.ChatSettings.FontSize = "Large";
	win.Player.VisualSettings.ForceFullHeight = true;
	const reference = readSettingsSnapshot(win);
	win.Player.ChatSettings.FontSize = "Medium";
	win.Player.VisualSettings.ForceFullHeight = false;
	const target = readSettingsSnapshot(win);
	const diffs = diffSettings(reference, target);
	assert.deepEqual(diffs.map((diff) => `${diff.setting}.${diff.field}`).sort(), [
		"ChatSettings.FontSize",
		"VisualSettings.ForceFullHeight",
	]);
});

test("applySettingsField overwrites a single target field", () => {
	const { win, queued } = makeWindow();
	const reference = readSettingsSnapshot(win);
	reference.ChatSettings.FontSize = "Large";
	assert.equal(applySettingsField(win, reference, "ChatSettings", "FontSize"), true);
	assert.equal(win.Player.ChatSettings.FontSize, "Large");
	assert.equal(queued.length, 1);
	assert.equal(queued[0].ChatSettings, win.Player.ChatSettings);
});

test("applyAllSettings overwrites every differing field and syncs each setting once", () => {
	const { win, queued } = makeWindow();
	const reference = readSettingsSnapshot(win);
	reference.ChatSettings.FontSize = "Large";
	reference.VisualSettings.ForceFullHeight = true;
	const count = applyAllSettings(win, reference);
	assert.equal(count, 2);
	assert.equal(win.Player.ChatSettings.FontSize, "Large");
	assert.equal(win.Player.VisualSettings.ForceFullHeight, true);
	assert.equal(queued.length, 2);
});
