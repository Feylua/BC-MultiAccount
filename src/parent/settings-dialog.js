const SOUND_OPTIONS = [
	{ value: "all", label: "所有声音" },
	{ value: "notification", label: "仅提示音" },
	{ value: "mute", label: "静音" },
];

const POS_KEY = "bcma.settingsPos";

function formatBytes(bytes) {
	const value = Number(bytes) || 0;
	if (value < 1024) return `${value} B`;
	if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
	return `${(value / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTime(ts) {
	if (!ts) return "暂无缓存";
	return new Date(ts).toLocaleString();
}

export function createSettingsDialog({ settings, onChange, logger, logDialog, getAccounts, quick }) {
	let overlay;
	let panel;
	let generalPane;
	let broadcastPane;
	let quickPane;
	let tabBar;
	let channelsList;
	let activeTab = "general";
	let lastBroadcastSignature = "";
	let quickKey = null;
	let quickSelect;
	let quickBody;
	let quickStatus;
	let quickBusy = false;
	let autoInput;
	let logEnabledInput;
	let cacheStart;
	let cacheSize;
	const activeRadios = [];
	const backgroundRadios = [];
	const accounts = () => (typeof getAccounts === "function" ? getAccounts() : []);

	function addRadio(target, name, value, labelText, checked) {
		const label = document.createElement("label");
		label.className = "bcma-settings-radio";
		const input = document.createElement("input");
		input.type = "radio";
		input.name = name;
		input.value = value;
		input.checked = checked;
		input.addEventListener("change", () => target());
		label.appendChild(input);
		label.appendChild(document.createTextNode(labelText));
		return { label, input };
	}

	function addButton(text, className, onClick) {
		const button = document.createElement("button");
		button.type = "button";
		button.className = `bcma-settings-button ${className || ""}`.trim();
		button.textContent = text;
		button.addEventListener("click", onClick);
		return button;
	}

	function sync() {
		autoInput.checked = !!settings.autoReconnect;
		logEnabledInput.checked = settings.log?.enabled !== false;
		for (const { input } of activeRadios) input.checked = input.value === settings.sounds.active;
		for (const { input } of backgroundRadios) input.checked = input.value === settings.sounds.background;
	}

	function emit() {
		sync();
		try {
			onChange(settings);
		} catch (err) {
			console.error("[BC Multi] settings save failed", err);
		}
	}

	async function refreshCacheInfo() {
		if (!logger || !cacheStart || !cacheSize) return;
		try {
			const stats = await logger.cacheStats();
			cacheStart.textContent = formatTime(stats.earliest);
			cacheSize.textContent = stats.count > 0
				? `${stats.count} 条 · ${formatBytes(stats.bytes)}`
				: "0 条 · 0 B";
		} catch {
			cacheStart.textContent = "读取失败";
			cacheSize.textContent = "—";
		}
	}

	function setupDrag(header) {
		let drag = null;
		header.addEventListener("pointerdown", (event) => {
			if (event.target.closest("#bcma-settings-close")) return;
			const rect = panel.getBoundingClientRect();
			drag = { dx: event.clientX - rect.left, dy: event.clientY - rect.top, pointerId: event.pointerId };
			panel.style.left = `${rect.left}px`;
			panel.style.top = `${rect.top}px`;
			panel.style.transform = "none";
			header.setPointerCapture(event.pointerId);
			event.preventDefault();
		});
		header.addEventListener("pointermove", (event) => {
			if (!drag) return;
			const maxLeft = Math.max(0, window.innerWidth - panel.offsetWidth);
			const maxTop = Math.max(0, window.innerHeight - panel.offsetHeight);
			panel.style.left = `${Math.max(0, Math.min(maxLeft, event.clientX - drag.dx))}px`;
			panel.style.top = `${Math.max(0, Math.min(maxTop, event.clientY - drag.dy))}px`;
		});
		const end = (event) => {
			if (!drag) return;
			drag = null;
			try {
				header.releasePointerCapture(event.pointerId);
			} catch {
				/* ignore */
			}
			try {
				localStorage.setItem(POS_KEY, JSON.stringify({ left: panel.style.left, top: panel.style.top }));
			} catch {
				/* ignore */
			}
		};
		header.addEventListener("pointerup", end);
		header.addEventListener("pointercancel", end);
	}

	function restorePosition() {
		if (!panel) return;
		try {
			const saved = JSON.parse(localStorage.getItem(POS_KEY) || "null");
			if (saved && saved.left && saved.top) {
				panel.style.left = saved.left;
				panel.style.top = saved.top;
				panel.style.transform = "none";
				const rect = panel.getBoundingClientRect();
				panel.style.left = `${Math.max(0, Math.min(rect.left, window.innerWidth - rect.width))}px`;
				panel.style.top = `${Math.max(0, Math.min(rect.top, window.innerHeight - rect.height))}px`;
				return;
			}
		} catch {
			/* ignore */
		}
		panel.style.left = "50%";
		panel.style.top = "50%";
		panel.style.transform = "translate(-50%, -50%)";
	}

	function broadcastChannels() {
		if (!Array.isArray(settings.broadcastChannels)) settings.broadcastChannels = [];
		return settings.broadcastChannels;
	}

	function accountSignature() {
		return accounts().map((acc, index) =>
			`${acc.key}:${index}:${acc.name || ""}:${acc.room || ""}`).join("|");
	}

	function endpointLabel(acc, index) {
		return `[${index + 1}-${acc.name || "空"}-${acc.room || "空"}]`;
	}

	function setTab(tab) {
		activeTab = tab === "broadcast" || tab === "quick" ? tab : "general";
		if (tabBar) {
			for (const button of tabBar.querySelectorAll(".bcma-settings-tab")) {
				const active = button.dataset.tab === activeTab;
				button.classList.toggle("active", active);
				button.setAttribute("aria-selected", active ? "true" : "false");
			}
		}
		if (generalPane) generalPane.hidden = activeTab !== "general";
		if (broadcastPane) broadcastPane.hidden = activeTab !== "broadcast";
		if (quickPane) quickPane.hidden = activeTab !== "quick";
		if (activeTab === "broadcast") renderChannels();
		if (activeTab === "quick") refreshQuick();
	}

	function paneKey(value, exclude) {
		const key = Number(value);
		if (!Number.isInteger(key) || key <= 0) return null;
		if (exclude && key === exclude) return null;
		return key;
	}

	function endpointField(side) {
		return side === "receive" ? "receiveKey" : "sendKey";
	}

	function endpointSelect(channel, side) {
		const select = document.createElement("select");
		select.className = "bcma-broadcast-select";
		select.dataset.side = side;
		const field = endpointField(side);
		const other = side === "receive" ? channel.sendKey : channel.receiveKey;
		const addOption = (value, label) => {
			const option = document.createElement("option");
			option.value = value;
			option.dataset.key = value;
			option.textContent = label;
			select.appendChild(option);
		};
		addOption("", "[空]");
		accounts().forEach((acc, index) => {
			// The opposite endpoint must not offer the same pane.
			if (acc.key === other) return;
			addOption(String(acc.key), endpointLabel(acc, index));
		});
		if (channel[field] && channel[field] === other) channel[field] = null;
		const current = channel[field];
		select.value = current && accounts().some((acc) => acc.key === current)
			? String(current)
			: "";
		return select;
	}

	function handleEndpointEvent(event) {
		const select = event.target?.closest?.("select[data-side]");
		if (!select || !channelsList?.contains(select)) return;
		const row = select.closest(".bcma-broadcast-row");
		const index = Number(row?.dataset.index);
		const channel = broadcastChannels()[index];
		if (!row || !channel) return;

		const side = select.dataset.side;
		if (side !== "receive" && side !== "send") return;
		const field = endpointField(side);
		const selected = select.selectedOptions?.[0];
		const next = paneKey(selected?.dataset.key ?? select.value);
		const currentOther = side === "receive" ? channel.sendKey : channel.receiveKey;
		if (channel[field] === next && next !== currentOther) return;

		if (next && next === currentOther) {
			if (side === "receive") channel.sendKey = null;
			else channel.receiveKey = null;
		}
		channel[field] = next;

		const receive = row.querySelector('select[data-side="receive"]');
		const send = row.querySelector('select[data-side="send"]');
		if (receive) syncEndpointSelect(receive, channel, "receive");
		if (send) syncEndpointSelect(send, channel, "send");
		// Re-assert the selected value: option rebuilding must never erase an
		// intentional user selection.
		channel[field] = next;
		emit();
	}

	function syncEndpointSelect(select, channel, side) {
		const field = endpointField(side);
		const other = side === "receive" ? channel.sendKey : channel.receiveKey;
		const list = accounts();
		const valid = new Map();
		list.forEach((acc, index) => {
			if (acc.key === other) return;
			valid.set(String(acc.key), endpointLabel(acc, index));
		});

		for (const option of [...select.options]) {
			if (option.value !== "" && !valid.has(option.value)) option.remove();
		}
		for (const acc of list) {
			const key = String(acc.key);
			if (!valid.has(key)) continue;
			let option = [...select.options].find((item) => item.value === key);
			if (!option) {
				option = document.createElement("option");
				option.value = key;
				option.dataset.key = key;
				select.appendChild(option);
			}
			const label = valid.get(key);
			if (option.textContent !== label) option.textContent = label;
		}

		select.value = channel[field] && valid.has(String(channel[field]))
			? String(channel[field])
			: "";
	}

	function refreshEndpointLabels() {
		if (!channelsList) return;
		const channels = broadcastChannels();
		const rows = [...channelsList.querySelectorAll(".bcma-broadcast-row")];
		// Explicit add/delete/tab changes rebuild the rows. Account/room updates
		// must never rebuild them here: an open native select would be detached.
		if (rows.length !== channels.length) return;
		rows.forEach((row, index) => {
			const channel = channels[index];
			const receive = row.querySelector('select[data-side="receive"]');
			const send = row.querySelector('select[data-side="send"]');
			if (receive) syncEndpointSelect(receive, channel, "receive");
			if (send) syncEndpointSelect(send, channel, "send");
		});
		lastBroadcastSignature = accountSignature();
	}

	function renderChannels() {
		if (!channelsList) return;
		lastBroadcastSignature = accountSignature();
		channelsList.replaceChildren();
		const channels = broadcastChannels();
		if (channels.length === 0) {
			const empty = document.createElement("div");
			empty.className = "bcma-broadcast-empty";
			empty.textContent = "暂无通道";
			channelsList.appendChild(empty);
			return;
		}

		const head = document.createElement("div");
		head.className = "bcma-broadcast-head";
		for (const text of ["编号", "接收", "发送", "可见", ""]) {
			const cell = document.createElement("span");
			cell.textContent = text;
			head.appendChild(cell);
		}
		channelsList.appendChild(head);

		for (const channel of channels) {
			if (channel.receiveKey && channel.receiveKey === channel.sendKey) channel.sendKey = null;
		}

		channels.forEach((channel, index) => {
			const row = document.createElement("div");
			row.className = "bcma-broadcast-row";
			row.dataset.index = String(index);

			const number = document.createElement("span");
			number.className = "bcma-broadcast-number";
			number.textContent = String(index + 1);

			const receive = document.createElement("label");
			receive.className = "bcma-broadcast-endpoint";
			receive.append(document.createTextNode("从 "), endpointSelect(channel, "receive"));

			const send = document.createElement("label");
			send.className = "bcma-broadcast-endpoint";
			send.append(document.createTextNode("到 "), endpointSelect(channel, "send"));

			const visibility = document.createElement("select");
			visibility.className = "bcma-broadcast-select bcma-broadcast-visibility";
			visibility.title = "广播消息的可见范围";
			for (const [value, label] of [
				["off", "不启用"],
				["self", "自身可见"],
				["public", "公开可见"],
			]) {
				const option = document.createElement("option");
				option.value = value;
				option.textContent = label;
				visibility.appendChild(option);
			}
			visibility.value = channel.visibility || "off";
			visibility.addEventListener("change", () => {
				channel.visibility = visibility.value;
				emit();
			});

			const remove = document.createElement("button");
			remove.type = "button";
			remove.className = "bcma-broadcast-remove";
			remove.textContent = "×";
			remove.title = "删除该通道";
			remove.addEventListener("click", () => {
				channels.splice(index, 1);
				renderChannels();
				emit();
			});

			row.append(number, receive, send, visibility, remove);
			channelsList.appendChild(row);
		});
	}

	function buildBroadcastPane() {
		const intro = document.createElement("div");
		intro.className = "bcma-broadcast-intro";
		intro.textContent = "可见范围：不启用 / 自身可见（仅发送账号自己看到）/ 公开可见（全房间可见）。接收与发送窗格不能相同。";
		const add = addButton("新增通道", "primary", () => {
			broadcastChannels().push({ receiveKey: null, sendKey: null, visibility: "off" });
			renderChannels();
			emit();
		});
		const toolbar = document.createElement("div");
		toolbar.className = "bcma-broadcast-toolbar";
		toolbar.appendChild(add);
		channelsList = document.createElement("div");
		channelsList.className = "bcma-broadcast-list";
		channelsList.addEventListener("change", handleEndpointEvent);
		broadcastPane.append(intro, toolbar, channelsList);
		renderChannels();
	}

	function refreshBroadcast() {
		if (!overlay || overlay.hidden || activeTab !== "broadcast") return;
		if (accountSignature() === lastBroadcastSignature) return;
		// Account/room changes update option labels in place. Rebuilding the rows
		// here would close an open native select and swallow its change event.
		refreshEndpointLabels();
	}

	function pruneAccount(key) {
		const channels = broadcastChannels();
		const before = channels.length;
		settings.broadcastChannels = channels.filter((channel) =>
			channel.receiveKey !== key && channel.sendKey !== key);
		if (settings.broadcastChannels.length !== before) {
			emit();
			if (activeTab === "broadcast") renderChannels();
		}
		if (quickKey === key) quickKey = null;
		if (activeTab === "quick") refreshQuick();
	}

	function quickLabel(acc, index) {
		return `[${index + 1}-${acc.name || "空"}]`;
	}

	function populateQuickSelect() {
		const list = accounts();
		if (!list.length) {
			quickKey = null;
			if (quickSelect) quickSelect.replaceChildren();
			return;
		}
		if (!quickKey || !list.some((acc) => acc.key === quickKey)) quickKey = list[0].key;
		if (!quickSelect) return;
		quickSelect.replaceChildren();
		list.forEach((acc, index) => {
			const option = document.createElement("option");
			option.value = String(acc.key);
			option.textContent = quickLabel(acc, index);
			quickSelect.appendChild(option);
		});
		quickSelect.value = String(quickKey);
	}

	function quickButton(text, title, onClick, disabled = false) {
		const button = document.createElement("button");
		button.type = "button";
		button.className = "bcma-quick-btn";
		button.textContent = text;
		button.title = title;
		button.disabled = disabled;
		button.addEventListener("click", onClick);
		return button;
	}

	function setQuickStatus(text, error = false) {
		if (!quickStatus) return;
		quickStatus.textContent = text || "";
		quickStatus.classList.toggle("error", error);
	}

	function renderQuickState(state) {
		if (!quickBody) return;
		quickBody.replaceChildren();
		if (!state) {
			setQuickStatus("该窗格尚未登录或角色数据不可用。", true);
			return;
		}
		setQuickStatus(state.error || "", !!state.error);

		const moneyRow = document.createElement("div");
		moneyRow.className = "bcma-quick-row";
		moneyRow.append(quickButton("-10000", "金钱 -10000", () => runQuick({ type: "money", delta: -10000 })));
		moneyRow.append(quickButton("-100", "金钱 -100", () => runQuick({ type: "money", delta: -100 })));
		const moneyValue = document.createElement("span");
		moneyValue.className = "bcma-quick-value";
		moneyValue.textContent = `金钱:${state.money}`;
		moneyRow.append(moneyValue);
		moneyRow.append(quickButton("+100", "金钱 +100", () => runQuick({ type: "money", delta: 100 })));
		moneyRow.append(quickButton("+10000", "金钱 +10000", () => runQuick({ type: "money", delta: 10000 })));
		quickBody.appendChild(moneyRow);

		for (const skill of state.skills) {
			const row = document.createElement("div");
			row.className = "bcma-quick-row";
			row.append(quickButton("-10", `${skill.type} -10`, () => runQuick({
				type: "skill", skill: skill.type, delta: -10,
			}), skill.level <= 0));
			row.append(quickButton("-1", `${skill.type} -1`, () => runQuick({
				type: "skill", skill: skill.type, delta: -1,
			}), skill.level <= 0));
			const value = document.createElement("span");
			value.className = "bcma-quick-value";
			value.textContent = `${skill.type}:${skill.level}`;
			row.append(value);
			row.append(quickButton("+1", `${skill.type} +1`, () => runQuick({
				type: "skill", skill: skill.type, delta: 1,
			}), skill.level >= 10));
			row.append(quickButton("+10", `${skill.type} +10`, () => runQuick({
				type: "skill", skill: skill.type, delta: 10,
			}), skill.level >= 10));
			quickBody.appendChild(row);
		}

		const wardrobeRow = document.createElement("div");
		wardrobeRow.className = "bcma-quick-row bcma-quick-row-action";
		const wardrobe = document.createElement("span");
		wardrobe.className = "bcma-quick-value";
		wardrobe.textContent = state.hasWardrobe ? "衣柜:有衣柜" : "衣柜:无衣柜";
		wardrobeRow.append(wardrobe);
		const getWardrobe = quickButton("获取衣柜", "把当前外观保存到衣柜", () => runQuick({ type: "wardrobe" }));
		getWardrobe.classList.add("primary");
		getWardrobe.disabled = state.hasWardrobe;
		wardrobeRow.append(getWardrobe);
		quickBody.appendChild(wardrobeRow);

		const itemsRow = document.createElement("div");
		itemsRow.className = "bcma-quick-row bcma-quick-row-action";
		const items = document.createElement("span");
		items.className = "bcma-quick-value";
		items.dataset.quickItems = "1";
		items.textContent = `物品:${state.ownedItems}/${state.totalItems}`;
		itemsRow.append(items);
		const getItems = quickButton("获取所有物品", "获取全部物品（每件间隔 100ms）", () => runQuick({
			type: "items",
			onProgress: ({ owned, total }) => {
				items.textContent = `物品:${owned}/${total}`;
			},
		}));
		getItems.classList.add("primary");
		getItems.disabled = state.ownedItems >= state.totalItems;
		itemsRow.append(getItems);
		quickBody.appendChild(itemsRow);

		const note = document.createElement("div");
		note.className = "bcma-quick-note";
		note.textContent = "（可获取的物品数量应当远小于总数量，功能停止即为获取完毕）";
		quickBody.appendChild(note);
	}

	async function runQuick(action) {
		if (quickBusy || !quickKey || !quick) return;
		quickBusy = true;
		if (quickSelect) quickSelect.disabled = true;
		quickBody?.querySelectorAll("button").forEach((button) => { button.disabled = true; });
		setQuickStatus("处理中…");
		let rendered = false;
		try {
			const state = await Promise.resolve(quick.action(quickKey, action));
			if (state) {
				renderQuickState(state);
				rendered = true;
			} else {
				setQuickStatus("操作失败：窗格尚未登录。", true);
			}
		} catch (err) {
			console.error("[BC Multi] quick action failed", err);
			setQuickStatus("操作失败，请查看控制台。", true);
		} finally {
			quickBusy = false;
			if (quickSelect) quickSelect.disabled = false;
			if (!rendered && activeTab === "quick") refreshQuick();
		}
	}

	function refreshQuick() {
		if (!overlay || overlay.hidden || activeTab !== "quick" || quickBusy) return;
		populateQuickSelect();
		const state = quickKey && quick ? quick.getState(quickKey) : null;
		renderQuickState(state);
	}

	function buildQuickPane() {
		quickPane.replaceChildren();

		const picker = document.createElement("label");
		picker.className = "bcma-quick-picker";
		picker.appendChild(document.createTextNode("窗格 "));
		quickSelect = document.createElement("select");
		quickSelect.className = "bcma-quick-select";
		quickSelect.addEventListener("change", () => {
			quickKey = Number(quickSelect.value) || null;
			refreshQuick();
		});
		picker.appendChild(quickSelect);
		quickStatus = document.createElement("div");
		quickStatus.className = "bcma-quick-status";
		quickBody = document.createElement("div");
		quickBody.className = "bcma-quick-body";
		quickPane.append(picker, quickStatus, quickBody);
		refreshQuick();
	}

	function mount() {
		overlay = document.createElement("div");
		overlay.id = "bcma-settings-overlay";
		overlay.hidden = true;

		panel = document.createElement("section");
		panel.id = "bcma-settings-panel";
		panel.setAttribute("role", "dialog");
		panel.setAttribute("aria-modal", "true");
		panel.setAttribute("aria-label", "设置");

		const header = document.createElement("div");
		header.className = "bcma-settings-header";
		const title = document.createElement("h2");
		title.className = "bcma-settings-title";
		title.textContent = "[设置]";
		const close = document.createElement("button");
		close.type = "button";
		close.id = "bcma-settings-close";
		close.textContent = "×";
		close.title = "关闭设置";
		close.addEventListener("click", () => closeDialog());
		header.appendChild(title);
		header.appendChild(close);
		panel.appendChild(header);

		tabBar = document.createElement("div");
		tabBar.className = "bcma-settings-tabs";
		tabBar.setAttribute("role", "tablist");
		for (const [tab, label] of [["general", "[常规]"], ["broadcast", "[广播]"], ["quick", "[快捷]"]]) {
			const button = document.createElement("button");
			button.type = "button";
			button.className = "bcma-settings-tab";
			button.dataset.tab = tab;
			button.textContent = label;
			button.setAttribute("role", "tab");
			button.setAttribute("aria-selected", tab === activeTab ? "true" : "false");
			button.addEventListener("click", () => setTab(tab));
			tabBar.appendChild(button);
		}
		panel.appendChild(tabBar);

		generalPane = document.createElement("div");
		generalPane.className = "bcma-settings-page";
		broadcastPane = document.createElement("div");
		broadcastPane.className = "bcma-settings-page";
		broadcastPane.hidden = true;
		quickPane = document.createElement("div");
		quickPane.className = "bcma-settings-page bcma-quick-pane";
		quickPane.hidden = true;
		panel.append(generalPane, broadcastPane, quickPane);

		const autoLabel = document.createElement("label");
		autoLabel.className = "bcma-settings-check";
		autoInput = document.createElement("input");
		autoInput.type = "checkbox";
		autoInput.addEventListener("change", () => {
			settings.autoReconnect = autoInput.checked;
			emit();
		});
		autoLabel.appendChild(autoInput);
		autoLabel.appendChild(document.createTextNode("自动重新连接"));
		generalPane.appendChild(autoLabel);

		const soundTitle = document.createElement("h3");
		soundTitle.className = "bcma-settings-section-title";
		soundTitle.textContent = "声音";
		generalPane.appendChild(soundTitle);

		const activeSection = document.createElement("div");
		activeSection.className = "bcma-settings-sound";
		const activeTitle = document.createElement("div");
		activeTitle.className = "bcma-settings-sound-title";
		activeTitle.textContent = "当前账号";
		activeSection.appendChild(activeTitle);
		for (const option of SOUND_OPTIONS) {
			const radio = addRadio(
				() => {
					settings.sounds.active = option.value;
					emit();
				},
				"bcma-sound-active",
				option.value,
				option.label,
				settings.sounds.active === option.value,
			);
			activeRadios.push(radio);
			activeSection.appendChild(radio.label);
		}
		generalPane.appendChild(activeSection);

		const backgroundSection = document.createElement("div");
		backgroundSection.className = "bcma-settings-sound";
		const backgroundTitle = document.createElement("div");
		backgroundTitle.className = "bcma-settings-sound-title";
		backgroundTitle.textContent = "后台账号";
		backgroundSection.appendChild(backgroundTitle);
		for (const option of SOUND_OPTIONS) {
			const radio = addRadio(
				() => {
					settings.sounds.background = option.value;
					emit();
				},
				"bcma-sound-background",
				option.value,
				option.label,
				settings.sounds.background === option.value,
			);
			backgroundRadios.push(radio);
			backgroundSection.appendChild(radio.label);
		}
		generalPane.appendChild(backgroundSection);

		const logTitle = document.createElement("h3");
		logTitle.className = "bcma-settings-section-title";
		logTitle.textContent = "消息缓存和导出";
		generalPane.appendChild(logTitle);

		const logLabel = document.createElement("label");
		logLabel.className = "bcma-settings-check";
		logEnabledInput = document.createElement("input");
		logEnabledInput.type = "checkbox";
		logEnabledInput.addEventListener("change", () => {
			settings.log = settings.log || {};
			settings.log.enabled = logEnabledInput.checked;
			emit();
			refreshCacheInfo();
		});
		logLabel.appendChild(logEnabledInput);
		logLabel.appendChild(document.createTextNode("缓存聊天消息（默认开启，保留 30 天）"));
		generalPane.appendChild(logLabel);

		const info = document.createElement("div");
		info.className = "bcma-settings-log-info";
		const startRow = document.createElement("div");
		startRow.className = "bcma-settings-log-row";
		const startLabel = document.createElement("span");
		startLabel.textContent = "缓存起始：";
		cacheStart = document.createElement("span");
		cacheStart.className = "bcma-settings-log-value";
		cacheStart.textContent = "读取中…";
		startRow.append(startLabel, cacheStart);
		const sizeRow = document.createElement("div");
		sizeRow.className = "bcma-settings-log-row";
		const sizeLabel = document.createElement("span");
		sizeLabel.textContent = "缓存大小：";
		cacheSize = document.createElement("span");
		cacheSize.className = "bcma-settings-log-value";
		cacheSize.textContent = "读取中…";
		sizeRow.append(sizeLabel, cacheSize);
		info.append(startRow, sizeRow);
		generalPane.appendChild(info);

		const actions = document.createElement("div");
		actions.className = "bcma-settings-actions";
		actions.appendChild(addButton("清除缓存", "", async () => {
			if (!window.confirm("确认清除所有本地消息缓存？当前会话消息不受影响。")) return;
			try {
				await logger.clearCache();
			} catch (err) {
				window.alert(`清除失败：${err?.message || err}`);
			}
			await refreshCacheInfo();
		}));
		actions.appendChild(addButton("导出当前消息记录", "", () => logDialog?.open("current")));
		actions.appendChild(addButton("导出缓存", "primary", () => logDialog?.open("cache")));
		generalPane.appendChild(actions);
		buildBroadcastPane();
		buildQuickPane();
		setTab("general");

		overlay.appendChild(panel);
		overlay.addEventListener("click", (event) => {
			if (event.target === overlay) closeDialog();
		});
		document.body.appendChild(overlay);
		setupDrag(header);
		sync();
	}

	function openDialog() {
		if (!overlay) return;
		setTab("general");
		sync();
		overlay.hidden = false;
		restorePosition();
		refreshCacheInfo();
	}

	function closeDialog() {
		if (!overlay) return;
		overlay.hidden = true;
	}

	return {
		mount,
		open: openDialog,
		close: closeDialog,
		refresh: () => {
			refreshBroadcast();
			refreshQuick();
		},
		pruneAccount,
	};
}
