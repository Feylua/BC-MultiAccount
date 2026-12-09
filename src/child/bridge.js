import { CHANNEL } from "../constants.js";
import { MSG } from "../protocol.js";
import { sendBroadcastAction } from "../core/broadcast.js";

export function createChildBridge(id) {
	function post(type, payload = {}) {
		try {
			window.parent.postMessage({
				channel: CHANNEL,
				type,
				id,
				...payload,
			}, "*");
		} catch (err) {
			console.warn("[BC Multi] postMessage failed", err);
		}
	}

	function listen(handler) {
		window.addEventListener("message", (event) => {
			const data = event.data;
			if (!data || data.channel !== CHANNEL) return;
			if (data.type === MSG.BROADCAST_FORWARD) {
				sendBroadcastAction(data.text, data.target);
				return;
			}
			handler(data);
		});
	}

	return { post, listen };
}
