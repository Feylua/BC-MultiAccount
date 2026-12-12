import { MSG } from "../protocol.js";
import { restoreHistoryWhenReady } from "../core/restore-history.js";

const KINDS = new Set(["chat", "whisper", "emote", "action", "activity", "system"]);

export function createHistoryRestore({ state, settings, accounts, logger }) {
	let overlay;
	let panel;
	let accountLabel;
	let pending = null;
	const queue = [];

	function ensureUi() {
		if (overlay) return;
		overlay = document.createElement("div");
		overlay.id = "bcma-history-overlay";
		overlay.hidden = true;

		panel = document.createElement("section");
		panel.id = "bcma-history-panel";
		panel.setAttribute("role", "dialog");
		panel.setAttribute("aria-modal", "true");
		panel.setAttribute("aria-label", "回填历史消息");

		const title = document.createElement("h2");
		title.className = "bcma-history-title";
		title.textContent = "回填历史消息";

		accountLabel = document.createElement("div");
		accountLabel.className = "bcma-history-account";

		const text = document.createElement("p");
		text.className = "bcma-history-text";
		text.textContent = "是否回填该帐号的历史消息？";

		const actions = document.createElement("div");
		actions.className = "bcma-history-actions";
		const options = [
			["2小时", 2],
			["24小时", 24],
			["取消", null],
		];
		for (const [label, hours] of options) {
			const button = document.createElement("button");
			button.type = "button";
			button.className = hours === null ? "bcma-history-btn cancel" : "bcma-history-btn";
			button.textContent = label;
			button.addEventListener("click", () => {
				const acc = pending;
				close();
				if (acc && hours) void restore(acc, hours);
			});
			actions.appendChild(button);
		}

		panel.append(title, accountLabel, text, actions);
		overlay.appendChild(panel);
		overlay.addEventListener("click", (event) => {
			if (event.target === overlay) close();
		});
		document.body.appendChild(overlay);
	}

	function labelOf(acc) {
		const index = state.accounts.indexOf(acc) + 1;
		return `[${index || "?"}-${acc.name || "未登录"}]`;
	}

	function show(acc) {
		if (!state.accounts.includes(acc)) return;
		ensureUi();
		pending = acc;
		accountLabel.textContent = labelOf(acc);
		overlay.hidden = false;
	}

	function close() {
		if (overlay) overlay.hidden = true;
		pending = null;
		const next = queue.shift();
		if (next) setTimeout(() => show(next), 60);
	}

	function maybePrompt(acc) {
		if (!settings.restoreHistory) return;
		if (!acc || !state.accounts.includes(acc)) return;
		if (!acc.loggedIn || !acc.inRoom || !(Number(acc.member) > 0)) return;
		if (acc.restorePrompted) return;
		acc.restorePrompted = true;
		if (overlay && !overlay.hidden) {
			queue.push(acc);
			return;
		}
		show(acc);
	}

	function onAccount(acc) {
		if (!acc) return;
		if (!acc.loggedIn) {
			acc.restorePrompted = false;
			if (pending === acc) close();
			const index = queue.indexOf(acc);
			if (index >= 0) queue.splice(index, 1);
			return;
		}
		maybePrompt(acc);
	}

	function refresh() {
		if (!settings.restoreHistory) {
			queue.length = 0;
			if (overlay && !overlay.hidden) close();
			return;
		}
		for (const acc of state.accounts) maybePrompt(acc);
	}

	function remove(key) {
		if (pending && pending.key === key) close();
		for (let i = queue.length - 1; i >= 0; i -= 1) {
			if (queue[i].key === key) queue.splice(i, 1);
		}
	}

	function mergeRecords(records) {
		const result = [];
		const seen = new Set();
		for (const record of records) {
			if (!record || typeof record !== "object") continue;
			const uid = typeof record.uid === "string" && record.uid
				? record.uid
				: [record.playerId, record.member, record.ts, record.kind, record.text].join("|");
			if (seen.has(uid)) continue;
			seen.add(uid);
			result.push(record);
		}
		return result.sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0));
	}

	async function restore(acc, hours) {
		if (!acc || !state.accounts.includes(acc)) return;
		const now = Date.now();
		const from = now - hours * 60 * 60 * 1000;
		const cached = await logger.queryCache(from, now).catch(() => []);
		const records = mergeRecords([...logger.currentRecords(), ...(Array.isArray(cached) ? cached : [])])
			.filter((record) => Number(record.playerId) === Number(acc.member))
			.filter((record) => KINDS.has(record.kind))
			.filter((record) => {
				const ts = Number(record.ts);
				return !Number.isFinite(ts) || (ts >= from && ts <= now);
			});
		if (!records.length) return;
		if (acc.top) {
			restoreHistoryWhenReady(window, records);
		} else {
			accounts.postTo(acc, { type: MSG.RESTORE_HISTORY, records });
		}
	}

	return { onAccount, refresh, remove };
}
