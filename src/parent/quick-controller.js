import {
	acquireAllItems,
	acquireWardrobe,
	adjustMoney,
	adjustSkill,
	readQuickState,
} from "../core/quick.js";

export function createQuickController({ state }) {
	function accountFor(key) {
		return state.accounts.find((acc) => acc.key === Number(key)) || null;
	}

	function windowFor(key) {
		const account = accountFor(key);
		if (!account) return null;
		if (account.top) return window;
		return account.frame?.contentWindow || null;
	}

	function getState(key) {
		return readQuickState(windowFor(key));
	}

	function action(key, action) {
		const win = windowFor(key);
		if (!win || !action) return null;
		switch (action.type) {
			case "money":
				return adjustMoney(win, action.delta);
			case "skill":
				return adjustSkill(win, action.skill, action.delta);
			case "wardrobe":
				return acquireWardrobe(win);
			case "items":
				return acquireAllItems(win, action.onProgress);
			default:
				return null;
		}
	}

	return { getState, action };
}
