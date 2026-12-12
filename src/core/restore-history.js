const KINDS = new Set(["chat", "whisper", "emote", "action", "activity", "system"]);
const TYPE_BY_KIND = Object.freeze({
	chat: "Chat",
	whisper: "Whisper",
	emote: "Emote",
	action: "Action",
	activity: "Activity",
	system: "ServerMessage",
});
const NON_DIALOGUE = new Set(["action", "activity", "system"]);

function two(value) {
	return String(value).padStart(2, "0");
}

function clock(ts) {
	const date = new Date(Number(ts) || Date.now());
	return `${two(date.getHours())}:${two(date.getMinutes())}`;
}

function uidOf(record) {
	if (typeof record.uid === "string" && record.uid) return record.uid;
	return [
		record.playerId || 0,
		record.member || 0,
		record.ts || 0,
		record.kind || "",
		record.text || "",
	].join("|");
}

function buildSeparator(win, room, count, ts) {
	const doc = win.document;
	let sep = null;
	try {
		if (win.ChatRoomSep && typeof win.ChatRoomSep.Create === "function") {
			sep = win.ChatRoomSep.Create(false);
		}
	} catch {
		sep = null;
	}

	if (!sep) {
		sep = doc.createElement("div");
		sep.className = "ChatMessage ChatMessageAction chat-room-sep";
		const holder = doc.createElement("div");
		holder.className = "chat-room-sep-div";
		const collapse = doc.createElement("button");
		collapse.type = "button";
		collapse.className = "chat-room-sep-collapse";
		collapse.setAttribute("aria-expanded", "true");
		collapse.textContent = "˅";
		const header = doc.createElement("button");
		header.type = "button";
		header.className = "chat-room-sep-header";
		holder.append(collapse, header);
		sep.appendChild(holder);
		collapse.addEventListener("click", () => {
			const collapsed = collapse.getAttribute("aria-expanded") === "false";
			const next = collapsed ? "true" : "false";
			collapse.setAttribute("aria-expanded", next);
			collapse.textContent = collapsed ? "˅" : "˃";
			let sibling = sep.nextSibling;
			while (sibling && !sibling.classList?.contains("chat-room-sep")) {
				sibling.toggleAttribute("hidden", !collapsed);
				sibling = sibling.nextSibling;
			}
		});
	}

	const time = clock(ts);
	sep.dataset.time = time;
	sep.dataset.sender = String(win.Player?.MemberNumber ?? "");
	const header = sep.querySelector(".chat-room-sep-header");
	if (header) {
		header.dataset.room = room;
		header.dataset.space = "";
		header.dataset.private = "false";
		header.dataset.messages = String(count);
		try {
			if (win.ChatRoomSep && typeof win.ChatRoomSep.GetDisplayName === "function") {
				header.replaceChildren(...win.ChatRoomSep.GetDisplayName(sep));
			} else {
				header.textContent = room;
			}
		} catch {
			header.textContent = room;
		}
	}
	return sep;
}

function buildMessage(win, record) {
	const doc = win.document;
	const kind = record.kind;
	if (!KINDS.has(kind)) return null;
	const type = TYPE_BY_KIND[kind];
	const text = String(record.text ?? "");
	if (!text) return null;

	const el = doc.createElement("div");
	el.className = `ChatMessage ChatMessage${type}`;
	if (NON_DIALOGUE.has(kind)) el.classList.add("ChatMessageNonDialogue");
	el.dataset.time = clock(record.ts);
	el.dataset.sender = record.member ? String(record.member) : "";
	if (record.target != null) el.dataset.target = String(record.target);
	el.dataset.bcmaUid = uidOf(record);
	if (record.color) el.style.setProperty("--label-color", record.color);

	const metadata = doc.createElement("div");
	metadata.className = "chat-room-metadata";
	metadata.setAttribute("aria-hidden", "true");
	const time = doc.createElement("time");
	time.className = "chat-room-time";
	time.textContent = clock(record.ts);
	time.dateTime = new Date(Number(record.ts) || Date.now()).toISOString();
	const sender = doc.createElement("span");
	sender.className = "chat-room-sender";
	sender.textContent = record.member ? String(record.member) : "";
	metadata.append(time, sender);
	el.appendChild(metadata);

	const content = doc.createElement("span");
	content.className = "chat-room-message-content";
	content.textContent = text;

	if (kind === "chat" || kind === "whisper") {
		const name = doc.createElement("span");
		name.className = "ChatMessageName";
		name.textContent = record.name || "未知";
		if (record.color) name.style.color = record.color;
		if (kind === "whisper") {
			const tag = doc.createElement("span");
			tag.className = "bcma-restored-whisper";
			tag.textContent = "悄悄话 ";
			el.append(tag);
		}
		el.append(name, doc.createTextNode(": "), content);
	} else if (kind === "system") {
		el.append(doc.createElement("br"), content);
	} else {
		el.append(content);
	}

	if ((kind === "chat" || kind === "whisper") && record.original) {
		el.append(doc.createElement("br"));
		const original = doc.createElement("span");
		original.className = "chat-room-message-original";
		original.textContent = `[${record.original}]`;
		el.append(original);
	}
	return el;
}

export function restoreHistory(win, records) {
	const doc = win?.document;
	const chatLog = doc?.getElementById("TextAreaChatLog");
	if (!chatLog || !Array.isArray(records)) return 0;

	const existing = new Set();
	for (const node of chatLog.querySelectorAll("[data-bcma-uid]")) {
		if (node.dataset?.bcmaUid) existing.add(node.dataset.bcmaUid);
	}

	const rows = records
		.filter((record) => record && typeof record === "object")
		.map((record) => ({ ...record, _uid: uidOf(record) }))
		.filter((record) => KINDS.has(record.kind) && !existing.has(record._uid))
		.sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0));
	if (!rows.length) return 0;

	const groups = [];
	for (const record of rows) {
		const room = String(record.room || "未知房间");
		const last = groups[groups.length - 1];
		if (!last || last.room !== room) groups.push({ room, records: [record] });
		else last.records.push(record);
	}

	const fragment = doc.createDocumentFragment();
	let inserted = 0;
	for (const group of groups) {
		fragment.appendChild(buildSeparator(win, group.room, group.records.length, group.records[0].ts));
		for (const record of group.records) {
			const message = buildMessage(win, record);
			if (!message) continue;
			fragment.appendChild(message);
			inserted += 1;
		}
	}
	if (!inserted) return 0;
	chatLog.prepend(fragment);
	return inserted;
}

export function restoreHistoryWhenReady(win, records, attempts = 20) {
	if (restoreHistory(win, records) > 0) return true;
	if (attempts <= 0) return false;
	if (win?.document?.getElementById("TextAreaChatLog")) return false;
	win.setTimeout(() => restoreHistoryWhenReady(win, records, attempts - 1), 250);
	return true;
}
