import test from "node:test";
import assert from "node:assert/strict";

const {
	applyExtensionField,
	diffExtensions,
	readExtensionSnapshot,
} = await import("../src/core/extension-sync.js");

test("extension sync diffs top-level fields only", () => {
	const reference = { ModA: { version: 1 }, ModB: true };
	const target = { ModA: { version: 2 }, ModC: "x" };
	assert.deepEqual(diffExtensions(reference, target).map((diff) => diff.field), [
		"ModA",
		"ModB",
		"ModC",
	]);
});

test("extension field sync overwrites one top-level extension", () => {
	const synced = [];
	const win = {
		Player: {
			ExtensionSettings: {
				ModA: { version: 2, nested: true },
				ModB: false,
			},
		},
		ServerPlayerExtensionSettingsSync: (field) => synced.push(field),
	};
	const reference = readExtensionSnapshot({ Player: { ExtensionSettings: { ModA: { version: 1 } } } });
	assert.equal(applyExtensionField(win, reference, "ModA"), true);
	assert.deepEqual(win.Player.ExtensionSettings.ModA, { version: 1 });
	assert.equal(win.Player.ExtensionSettings.ModB, false);
	assert.deepEqual(synced, ["ModA"]);
});

test("extension field sync can delete a missing reference field", () => {
	const synced = [];
	const win = {
		Player: { ExtensionSettings: { ModA: 1 } },
		ServerPlayerExtensionSettingsSync: (field) => synced.push(field),
	};
	assert.equal(applyExtensionField(win, {}, "ModA"), true);
	assert.deepEqual(synced, ["ModA"]);
	assert.equal(Object.hasOwn(win.Player.ExtensionSettings, "ModA"), false);
});
