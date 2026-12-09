import test from "node:test";
import assert from "node:assert/strict";

globalThis.window = {};
const { BROADCAST_TAG, broadcastDictionary, buildBroadcastText, hasBroadcastMarker, makeBroadcastSource, rememberTargetedSend, sendBroadcastAction } =
	await import("../src/core/broadcast.js");
const { createBroadcastController } = await import("../src/parent/broadcast-controller.js");

test("broadcast source accepts chat/action/activity and skips marked messages", () => {
	const sender = { MemberNumber: 7, Nickname: "Alice" };
	const chat = makeBroadcastSource({ Type: "Chat" }, sender, "hello", "Room A");
	assert.deepEqual(chat, {
		kind: "chat",
		msg: "hello",
		room: "Room A",
		senderName: "Alice",
	});

	const action = makeBroadcastSource({ Type: "Action" }, sender, "waves", "Room A");
	assert.equal(action.kind, "action");

	const emote = makeBroadcastSource({ Type: "Emote" }, sender, "waves", "Room A");
	assert.equal(emote.kind, "emote");
	assert.equal(buildBroadcastText(emote), "[Room A] Alice: *waves*");
	assert.equal(
		buildBroadcastText({ kind: "emote", msg: "*waves", room: "Room A", senderName: "Alice" }),
		"[Room A] Alice: *waves*",
	);

	assert.equal(makeBroadcastSource({ Type: "Whisper" }, sender, "secret", "Room A"), null);
	assert.equal(makeBroadcastSource({
		Type: "Chat",
		Dictionary: [{ Tag: BROADCAST_TAG }],
	}, sender, "hello", "Room A"), null);
	globalThis.window = { Player: { MemberNumber: 7 } };
	assert.equal(makeBroadcastSource({ Type: "Chat", Sender: 7, Target: 7 }, sender, "private", "Room A"), null);
	assert.equal(makeBroadcastSource({ Type: "Chat", Sender: 7, Target: 9 }, sender, "private", "Room A"), null);
	assert.equal(makeBroadcastSource({ Type: "Action", Sender: 7, Target: 7 }, sender, "waves", "Room A"), null);
	assert.equal(makeBroadcastSource({ Type: "Activity", Sender: 7, Target: 7 }, sender, "hugs", "Room A"), null);
	assert.equal(makeBroadcastSource({ Type: "Emote", Sender: 7, Target: 7 }, sender, "waves", "Room A"), null);
	assert.equal(
		makeBroadcastSource(
			{ Type: "Chat", Sender: 9, Target: 7 },
			{ MemberNumber: 9, Nickname: "Bob" },
			"received targeted",
			"Room A",
		).kind,
		"chat",
	);
	assert.equal(makeBroadcastSource({ Type: "Chat", Sender: 7, Target: null }, sender, "public", "Room A").kind, "chat");
	globalThis.window = {};
	assert.equal(hasBroadcastMarker({ Dictionary: [{ Tag: BROADCAST_TAG }] }), true);
});

test("self copy of an outgoing targeted message is not forwarded", () => {
	globalThis.window = { Player: { MemberNumber: 7 } };
	rememberTargetedSend("ChatRoomChat", {
		Type: "Emote",
		Content: "Welcome, guest",
		Target: 9,
	});
	const skipped = makeBroadcastSource({
		Type: "Emote",
		Content: "Welcome, guest",
		Sender: 7,
	}, { MemberNumber: 7, Nickname: "Alice" }, "Welcome, guest", "Room A");
	assert.equal(skipped, null);
	const publicMessage = makeBroadcastSource({
		Type: "Emote",
		Content: "ordinary emote",
		Sender: 7,
	}, { MemberNumber: 7, Nickname: "Alice" }, "ordinary emote", "Room A");
	assert.equal(publicMessage.kind, "emote");
	globalThis.window = {};
});

test("chat broadcast appends a different ungarabled original", () => {
	const data = {
		Type: "Chat",
		Dictionary: [{ Effects: [], Original: "Hello there" }],
	};
	const source = makeBroadcastSource(data, { MemberNumber: 7, Nickname: "Alice" }, "Hlloo thre", "Room A");
	assert.equal(source.original, "Hello there");
	assert.equal(
		buildBroadcastText(source),
		"[Room A] Alice: Hlloo thre [Hello there]",
	);
	assert.equal(
		buildBroadcastText({ kind: "action", msg: "waves", room: "Room A", original: "ignored" }),
		"[Room A] waves",
	);
});

test("broadcast text formats chat and actions", () => {
	assert.equal(
		buildBroadcastText({ kind: "chat", msg: "hello", room: "Room A", senderName: "Alice" }),
		"[Room A] Alice: hello",
	);
	assert.equal(
		buildBroadcastText({ kind: "action", msg: "waves", room: "Room A" }),
		"[Room A] waves",
	);
	assert.equal(
		buildBroadcastText({ kind: "activity", msg: "hugs", room: "Room B" }),
		"[Room B] hugs",
	);
});

test("broadcast action uses the Beep placeholder to avoid missing text keys", () => {
	let sent = null;
	globalThis.window = {
		ChatRoomData: { Name: "Room B" },
		ServerSend: (event, data) => { sent = { event, data }; },
	};
	assert.equal(sendBroadcastAction("[Room A] Alice: hello"), true);
	assert.equal(sent.event, "ChatRoomChat");
	assert.equal(sent.data.Type, "Action");
	assert.equal(sent.data.Content, "Beep");
	assert.equal(sent.data.Dictionary[0].Tag, "Beep");
	assert.equal(sent.data.Dictionary[0].Text, "[Room A] Alice: hello");
	assert.equal(sent.data.Dictionary[1].Tag, BROADCAST_TAG);
	assert.equal(Object.hasOwn(sent.data, "Target"), false);
	sendBroadcastAction("self only", 33);
	assert.equal(sent.data.Target, 33);
	assert.equal(hasBroadcastMarker({ Dictionary: broadcastDictionary("x") }), true);
	globalThis.window = {};
});

test("broadcast controller applies visibility and room rules", () => {
	const posts = [];
	const settings = {
		broadcastChannels: [
			{ receiveKey: 2, sendKey: 3, visibility: "public" },
		],
	};
	const accounts = {
		postTo: (acc, message) => posts.push({ acc: acc.key, message }),
	};
	const state = {
		accounts: [
			{ key: 2, room: "Room A", inRoom: true, online: true, member: 22 },
			{ key: 3, room: "Room B", inRoom: true, online: true, member: 33 },
		],
	};
	const controller = createBroadcastController({ state, settings, accounts });
	controller.handleSource(2, { kind: "chat", msg: "hello", room: "Room A", senderName: "Alice" });
	assert.equal(posts.length, 1);
	assert.equal(posts[0].acc, 3);
	assert.equal(posts[0].message.text, "[Room A] Alice: hello");
	assert.equal(posts[0].message.target, null);

	posts.length = 0;
	state.accounts[1].room = "Room A";
	controller.handleSource(2, { kind: "chat", msg: "hello", room: "Room A", senderName: "Alice" });
	assert.equal(posts.length, 0);

	state.accounts[1].room = "Room B";
	settings.broadcastChannels[0].visibility = "self";
	controller.handleSource(2, { kind: "chat", msg: "hello", room: "Room A", senderName: "Alice" });
	assert.equal(posts.length, 1);
	assert.equal(posts[0].message.target, 33);

	posts.length = 0;
	settings.broadcastChannels[0].visibility = "off";
	controller.handleSource(2, { kind: "chat", msg: "hello", room: "Room A", senderName: "Alice" });
	assert.equal(posts.length, 0);
});
