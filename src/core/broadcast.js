import { classifyMessage, displayNameOf, extractOriginalMessage, formatDisplayMessage, formatEmoteBody } from "./messages.js";

export const BROADCAST_TAG = "BCMBroadcast";
const MAX_FORWARD_CHARS = 2000;
const TARGETED_SEND_TTL = 8000;
const targetedSends = [];
const debugEvents = [];
const DEBUG_EVENT_LIMIT = 100;

function debugData(data) {
	if (!data || typeof data !== "object") return null;
	return {
		type: data.Type,
		sender: data.Sender,
		target: data.Target,
		targetPresent: Object.prototype.hasOwnProperty.call(data, "Target"),
		content: typeof data.Content === "string" ? data.Content.slice(0, 300) : data.Content,
		dictionary: Array.isArray(data.Dictionary)
			? data.Dictionary.slice(0, 8).map((entry) => {
				if (!entry || typeof entry !== "object") return entry;
				const copy = { ...entry };
				if (typeof copy.Text === "string") copy.Text = copy.Text.slice(0, 300);
				return copy;
			})
			: undefined,
	};
}

function pushDebug(entry) {
	debugEvents.push({ at: Date.now(), ...entry });
	while (debugEvents.length > DEBUG_EVENT_LIMIT) debugEvents.shift();
}

// Some mods (notably BCX's auto-greeting) send a private copy to the player as
// well as to the guest. If the server drops Target from the self copy, the
// display data looks public. Remember outgoing targeted sends so that echo can
// still be recognized and skipped.
export function rememberTargetedSend(message, data) {
	if (message !== "ChatRoomChat" || !data || typeof data.Content !== "string") return;
	if (data.Target === null || data.Target === undefined) return;
	const now = Date.now();
	targetedSends.push({
		type: data.Type,
		content: data.Content,
		at: now,
	});
	while (targetedSends.length > 0 && now - targetedSends[0].at > TARGETED_SEND_TTL) {
		targetedSends.shift();
	}
	if (targetedSends.length > 50) targetedSends.shift();
	pushDebug({
		direction: "outgoing",
		player: Number(window.Player?.MemberNumber) || 0,
		event: message,
		type: data.Type,
		content: data.Content,
		target: data.Target,
	});
}

export function isTargetedEcho(data) {
	if (!data || typeof data.Content !== "string") return false;
	const self = Number(window.Player?.MemberNumber) || 0;
	if (self === 0 || Number(data.Sender) !== self) return false;
	const now = Date.now();
	return targetedSends.some((entry) =>
		entry.type === data.Type
		&& entry.content === data.Content
		&& now - entry.at <= TARGETED_SEND_TTL);
}

export function hasBroadcastMarker(data) {
	return Array.isArray(data?.Dictionary)
		&& data.Dictionary.some((entry) => entry && entry.Tag === BROADCAST_TAG);
}

export function broadcastDictionary(text) {
	return [
		// BC special-cases the literal "Beep" action as a mod placeholder and
		// substitutes its text before Action translation, avoiding Interface.csv.
		{ Tag: "Beep", Text: text },
		{ Tag: BROADCAST_TAG, Version: 1 },
	];
}

export function makeBroadcastSource(data, sender, msg, room, metadata) {
	let source = null;
	let reason = "";
	const targetPresent = Object.prototype.hasOwnProperty.call(data || {}, "Target");
	const target = data?.Target;
	const marker = hasBroadcastMarker(data);
	const targetedEcho = isTargetedEcho(data);
	const kind = classifyMessage(data);
	const self = Number(window.Player?.MemberNumber) || 0;
	const fromSelf = self !== 0 && Number(data?.Sender) === self;
	// A received copy from another player may legitimately carry Target, but
	// the server can hide it; we no longer filter those. Only our own targeted
	// sends are excluded (BCX's auto-greeting sends a private self copy too).
	const ownTargeted = fromSelf && targetPresent && target !== null && target !== undefined;

	if (marker) {
		reason = "marker";
	} else if (ownTargeted) {
		reason = "self-target";
	} else if (targetedEcho) {
		reason = "targeted-echo";
	} else if (kind !== "chat" && kind !== "action" && kind !== "activity" && kind !== "emote") {
		reason = "kind";
	} else {
		source = {
			kind,
			msg: String(msg ?? ""),
			room: String(room || ""),
			senderName: displayNameOf(sender),
		};
		if (kind === "chat") {
			const original = extractOriginalMessage(data, metadata, kind, msg, sender);
			if (original) source.original = original;
		}
		reason = "forward";
	}

	pushDebug({
		direction: "display",
		player: Number(window.Player?.MemberNumber) || 0,
		message: debugData(data),
		msg: typeof msg === "string" ? msg.slice(0, 300) : msg,
		room,
		fromSelf,
		ownTargeted,
		targetPresent,
		targetedEcho,
		kind,
		reason,
		source,
	});
	return source;
}

export function broadcastDebugSnapshot() {
	return {
		now: Date.now(),
		player: Number(window.Player?.MemberNumber) || 0,
		targetedSends: targetedSends.map((entry) => ({ ...entry })),
		events: debugEvents.map((entry) => ({ ...entry })),
	};
}

export function installBroadcastDebug() {
	if (typeof window === "undefined") return;
	window.__BCMA_BROADCAST_DEBUG__ = {
		snapshot: () => JSON.parse(JSON.stringify(broadcastDebugSnapshot())),
		clear: () => {
			debugEvents.length = 0;
			targetedSends.length = 0;
		},
	};
}

export function buildBroadcastText(payload) {
	if (!payload || (payload.kind !== "chat" && payload.kind !== "action"
		&& payload.kind !== "activity" && payload.kind !== "emote")) {
		return "";
	}
	const room = String(payload.room || "").trim() || "未知房间";
	if (payload.kind === "emote") {
		const body = formatEmoteBody(payload.msg);
		if (!body) return "";
		const sender = String(payload.senderName || "").trim() || "未知";
		return `[${room}] ${sender}: ${body}`.slice(0, MAX_FORWARD_CHARS);
	}
	const body = formatDisplayMessage(payload.kind, payload.msg, false);
	if (!body) return "";
	let text;
	if (payload.kind === "chat") {
		const sender = String(payload.senderName || "").trim() || "未知";
		const original = String(payload.original || "").trim();
		text = `[${room}] ${sender}: ${body}`;
		if (original && original !== body) text += ` [${original}]`;
	} else {
		text = `[${room}] ${body}`;
	}
	return text.slice(0, MAX_FORWARD_CHARS);
}

export function sendBroadcastAction(text, target = null) {
	if (!text || typeof window.ServerSend !== "function" || !window.ChatRoomData) return false;
	try {
		const data = {
			Type: "Action",
			Content: "Beep",
			Dictionary: broadcastDictionary(text),
		};
		if (target !== null && target !== undefined) data.Target = target;
		window.ServerSend("ChatRoomChat", data);
		return true;
	} catch (err) {
		console.warn("[BC Multi] broadcast send failed", err);
		return false;
	}
}
