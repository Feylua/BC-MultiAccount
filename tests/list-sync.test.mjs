import test from "node:test";
import assert from "node:assert/strict";

const {
	applyListDelta,
	diffList,
	readListSnapshot,
} = await import("../src/core/list-sync.js");

function makeWindow() {
	const player = {
		MemberNumber: 7,
		WhiteList: [1, 2],
		BlackList: [3],
		GhostList: [],
	};
	let syncs = 0;
	const win = {
		Player: player,
		ChatRoomListUpdate: (list, adding, id) => {
			const index = list.indexOf(id);
			if (adding && index < 0) list.push(id);
			else if (!adding && index >= 0) list.splice(index, 1);
		},
		ServerPlayerRelationsSync: () => { syncs += 1; },
	};
	return { win, player, syncs: () => syncs };
}

test("list sync computes additions and removals", () => {
	const { win } = makeWindow();
	const reference = readListSnapshot({
		Player: { WhiteList: [1, 3], BlackList: [3], GhostList: [9] },
	});
	const target = readListSnapshot(win);
	assert.deepEqual(diffList(reference, target, "WhiteList"), {
		added: [3],
		removed: [2],
	});
});

test("list sync adds and removes ids with one relation sync", () => {
	const { win, player, syncs } = makeWindow();
	const added = applyListDelta(win, "WhiteList", true, [3, 4]);
	assert.deepEqual(added.WhiteList, [1, 2, 3, 4]);
	const removed = applyListDelta(win, "WhiteList", false, [1, 9]);
	assert.deepEqual(removed.WhiteList, [2, 3, 4]);
	assert.equal(syncs(), 2);
});

test("list sync ignores self and invalid ids", () => {
	const { win, player } = makeWindow();
	applyListDelta(win, "GhostList", true, [7, -1, "x", 5]);
	assert.deepEqual(player.GhostList, [5]);
});
