import { MSG } from "../protocol.js";
import { buildBroadcastText, sendBroadcastAction } from "../core/broadcast.js";

export function createBroadcastController({ state, settings, accounts }) {
	function handleSource(sourceKey, payload) {
		if (!payload || typeof sourceKey !== "number") return;
		const sourceRoom = String(payload.room || "").trim();
		if (!sourceRoom) return;
		const text = buildBroadcastText(payload);
		if (!text) return;

		const channels = Array.isArray(settings.broadcastChannels) ? settings.broadcastChannels : [];
		const deliveries = new Map();
		for (const channel of channels) {
			if (!channel) continue;
			const visibility = channel.visibility;
			if (visibility !== "self" && visibility !== "public") continue;
			if (channel.receiveKey !== sourceKey) continue;
			const target = state.accounts.find((acc) => acc.key === channel.sendKey);
			if (!target || !target.room || target.room === sourceRoom) continue;
			if (target.inRoom === false || target.online === false) continue;
			const member = Number(target.member) || 0;
			if (visibility === "self" && member === 0) continue;
			// One B should receive one copy. Prefer public if both modes exist.
			const previous = deliveries.get(target.key);
			if (previous && previous.visibility === "public") continue;
			deliveries.set(target.key, {
				target,
				visibility,
				targetId: visibility === "self" ? member : null,
			});
		}

		for (const { target, targetId } of deliveries.values()) {
			if (target.top) {
				sendBroadcastAction(text, targetId);
			} else {
				accounts.postTo(target, {
					type: MSG.BROADCAST_FORWARD,
					text,
					target: targetId,
				});
			}
		}
	}

	return { handleSource };
}
