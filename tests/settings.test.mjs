import test from "node:test";
import assert from "node:assert/strict";

globalThis.__VERSION__ = "test";
const { defaultSettings, normalizeSettings } = await import("../src/parent/settings.js");

test("broadcast channels default to an empty list", () => {
	assert.deepEqual(defaultSettings().broadcastChannels, []);
	assert.deepEqual(normalizeSettings(null).broadcastChannels, []);
	assert.equal(defaultSettings().restoreHistory, false);
	assert.equal(normalizeSettings(null).restoreHistory, false);
});

test("broadcast channels normalize pane keys and visibility", () => {
	const settings = normalizeSettings({
		broadcastChannels: [
			{ receiveKey: 1, sendKey: 2, visibility: "self" },
			{ receiveKey: "3", sendKey: null, visibility: "public" },
			{ receiveKey: 4, sendKey: 5, enabled: true },
			{ receiveKey: 6, sendKey: 7, enabled: false },
		],
	});
	assert.deepEqual(settings.broadcastChannels, [
		{ receiveKey: 1, sendKey: 2, visibility: "self" },
		{ receiveKey: 3, sendKey: null, visibility: "public" },
		{ receiveKey: 4, sendKey: 5, visibility: "public" },
		{ receiveKey: 6, sendKey: 7, visibility: "off" },
	]);
});

test("broadcast channels reject same receive/send pane and invalid keys", () => {
	const settings = normalizeSettings({
		broadcastChannels: [
			{ receiveKey: 2, sendKey: 2, visibility: "public" },
			{ receiveKey: -1, sendKey: "x", visibility: "self" },
			{ receiveKey: null, sendKey: null },
		],
	});
	assert.deepEqual(settings.broadcastChannels, [
		{ receiveKey: 2, sendKey: null, visibility: "public" },
		{ receiveKey: null, sendKey: null, visibility: "self" },
		{ receiveKey: null, sendKey: null, visibility: "off" },
	]);
});
