import {
	applyAllSettings,
	applySettingsField,
	diffSettings,
	readSettingsSnapshot,
} from "../core/settings-sync.js";
import {
	applyListDelta,
	diffList,
	readListSnapshot,
} from "../core/list-sync.js";
import {
	applyExtensionField,
	diffExtensions,
	readExtensionSnapshot,
} from "../core/extension-sync.js";

export function createSyncController({ state }) {
	function windowFor(key) {
		const account = state.accounts.find((acc) => acc.key === Number(key));
		if (!account) return null;
		return account.top ? window : account.frame?.contentWindow || null;
	}

	function snapshot(key) {
		return readSettingsSnapshot(windowFor(key));
	}

	function compare(referenceKey, targetKey) {
		const referenceWin = windowFor(referenceKey);
		const targetWin = windowFor(targetKey);
		const reference = readSettingsSnapshot(referenceWin);
		const target = readSettingsSnapshot(targetWin);
		if (!reference || !target) return null;
		return {
			referenceKey: Number(referenceKey),
			targetKey: Number(targetKey),
			reference,
			target,
			diffs: diffSettings(reference, target),
		};
	}

	function applyField(referenceKey, targetKey, setting, field, referenceSnapshot) {
		const reference = referenceSnapshot || snapshot(referenceKey);
		const targetWin = windowFor(targetKey);
		if (!reference || !targetWin) return false;
		return applySettingsField(targetWin, reference, setting, field);
	}

	function applyAll(referenceKey, targetKey, referenceSnapshot, editableOnly = false) {
		const reference = referenceSnapshot || snapshot(referenceKey);
		const targetWin = windowFor(targetKey);
		if (!reference || !targetWin) return 0;
		return applyAllSettings(targetWin, reference, editableOnly);
	}

	function listSnapshot(key) {
		return readListSnapshot(windowFor(key));
	}

	function listDiff(referenceKey, targetKey, field) {
		const reference = listSnapshot(referenceKey);
		const target = listSnapshot(targetKey);
		if (!reference || !target) return null;
		return diffList(reference, target, field);
	}

	function applyList(referenceKey, targetKey, field, adding) {
		const reference = listSnapshot(referenceKey);
		const targetWin = windowFor(targetKey);
		const target = listSnapshot(targetKey);
		if (!reference || !target || !targetWin) return null;
		const diff = diffList(reference, target, field);
		const ids = adding ? diff.added : diff.removed;
		if (!ids.length) return target;
		return applyListDelta(targetWin, field, adding, ids);
	}

	function extensionSnapshot(key) {
		return readExtensionSnapshot(windowFor(key));
	}

	function extensionDiff(referenceKey, targetKey) {
		const reference = extensionSnapshot(referenceKey);
		const target = extensionSnapshot(targetKey);
		if (!reference || !target) return null;
		return diffExtensions(reference, target);
	}

	function applyExtension(referenceKey, targetKey, field, referenceSnapshot) {
		const reference = referenceSnapshot || extensionSnapshot(referenceKey);
		const targetWin = windowFor(targetKey);
		if (!reference || !targetWin) return false;
		return applyExtensionField(targetWin, reference, field);
	}

	return {
		snapshot,
		compare,
		applyField,
		applyAll,
		listSnapshot,
		listDiff,
		applyList,
		extensionSnapshot,
		extensionDiff,
		applyExtension,
	};
}
