// ==UserScript==
// @name         BC Multi-Account Switcher
// @namespace    bc-multi-account
// @version      1.5.1
// @description  One BC window, multiple accounts, unread feed, Emote support, room follow/swap, collapsible account bar, cross-room broadcast, quick tools, editable-field-aware Chinese account-setting sync including shared settings, lists and extensions, auto-reconnect, and 30-day filtered message-log export.
// @author       Feylua
// @match        https://*.bondageprojects.elementfx.com/R*/*
// @match        https://*.bondage-europe.com/R*/*
// @match        https://*.bondageeurope.com/R*/*
// @match        https://*.bondageprojects.com/R*/*
// @match        https://*.bondage-asia.com/club/R*
// @match        http://localhost:*/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(() => {
  // src/constants.js
  var CHANNEL = "bc-multi-account";
  var HASH_KEY = "bcmulti";
  var MAX_ACCOUNTS = 8;
  var FEED_MAX_LINES = 14;
  var SETTINGS_KEY = "bcma.settings";
  var VERSION = "1.5.1";

  // src/core/input.js
  function readChildId() {
    const match = new RegExp(HASH_KEY + "=(\\d+)").exec(location.hash);
    return match ? Number(match[1]) : null;
  }
  function digitFromEvent(event) {
    const match = /^(?:Digit|Numpad)([1-9])$/.exec(event.code || "");
    if (match) return Number(match[1]);
    const n = Number(event.key);
    return Number.isInteger(n) && n >= 1 && n <= 9 ? n : null;
  }

  // src/protocol.js
  var MSG = Object.freeze({
    READY: "ready",
    ACCOUNT: "account",
    UNREAD: "unread",
    SET_ACTIVE: "set-active",
    SCROLL_BOTTOM: "scroll-chat-bottom",
    SWITCH_REQUEST: "switch-request",
    ALIVE: "alive",
    ERROR: "error",
    NAME: "name",
    CONFIG: "config",
    CREDENTIAL_REQUEST: "credential-request",
    CREDENTIAL_SAVE: "credential-save",
    CREDENTIAL: "credential",
    AUTH: "auth",
    RATE_LIMITED: "rate-limited",
    RECONNECT_NOW: "reconnect-now",
    LOG_BATCH: "log-batch",
    LOG_FLUSH: "log-flush",
    ROOM_STATE_REQUEST: "room-state-request",
    ROOM_STATE: "room-state",
    ROOM_JOIN: "room-join",
    ROOM_JOIN_RESULT: "room-join-result",
    ROOM_LEAVE: "room-leave",
    ROOM_LEAVE_RESULT: "room-leave-result",
    BROADCAST_SOURCE: "broadcast-source",
    BROADCAST_FORWARD: "broadcast-forward",
    RESTORE_HISTORY: "restore-history"
  });

  // src/core/account-info.js
  function isLoggedInNow() {
    if (typeof window.ServerIsLoggedIn === "function" && window.ServerIsLoggedIn()) return true;
    const p = window.Player;
    return !!(p && p.CharacterID && typeof p.MemberNumber === "number" && p.MemberNumber > 0);
  }
  function getAccountInfo() {
    const loggedIn = isLoggedInNow();
    const p = window.Player;
    const authPending = window.CurrentScreen === "Relog" || window.CurrentScreen === "Login";
    const online = loggedIn && !authPending && window.ServerIsConnected === true;
    const name = loggedIn && p && typeof p.Name === "string" ? p.Name : "";
    const account = loggedIn && p && typeof p.AccountName === "string" ? p.AccountName : "";
    const memberNumber = loggedIn && p && typeof p.MemberNumber === "number" ? p.MemberNumber : null;
    let room = "";
    let roomSpace = "";
    let roomMemberCount = 0;
    const inRoom = typeof window.ServerPlayerIsInChatRoom === "function" ? window.ServerPlayerIsInChatRoom() : false;
    if (loggedIn && inRoom && window.ChatRoomData && typeof window.ChatRoomData.Name === "string") {
      room = window.ChatRoomData.Name.trim();
      roomSpace = typeof window.ChatRoomData.Space === "string" ? window.ChatRoomData.Space : "";
      roomMemberCount = Array.isArray(window.ChatRoomData.Character) ? window.ChatRoomData.Character.length : Array.isArray(window.ChatRoomCharacter) ? window.ChatRoomCharacter.length : 0;
    }
    return { loggedIn, online, name, account, memberNumber, inRoom, room, roomSpace, roomMemberCount };
  }

  // src/core/audio.js
  function isNotificationSound(src) {
    return /(?:^|\/)BeepAlarm\.mp3(?:\?|$)/i.test(String(src || ""));
  }
  function installAudioPolicy(mod, initialMode = "all") {
    let mode = initialMode;
    function setMode(nextMode) {
      mode = nextMode === "notification" || nextMode === "mute" ? nextMode : "all";
      if (mode !== "all") {
        try {
          window.AudioBackgroundMusicStop?.();
          window.AudioDialogStop?.();
        } catch {
        }
      }
    }
    function hook(name, callback) {
      if (typeof window[name] !== "function") return;
      mod.hookFunction(name, 5, callback);
    }
    hook("AudioPlayInstantSound", (args, next) => {
      if (mode === "mute") return;
      if (mode === "notification" && !isNotificationSound(args[0])) return;
      return next(args);
    });
    hook("AudioDialogStart", (args, next) => {
      if (mode !== "all") return;
      return next(args);
    });
    hook("AudioBackgroundMusicPlay", (args, next) => {
      if (mode !== "all") return;
      return next(args);
    });
    hook("AudioBackgroundMusicSetVolume", (args, next) => {
      if (mode !== "all") {
        try {
          window.AudioBackgroundMusicStop?.();
        } catch {
        }
        return;
      }
      return next(args);
    });
    return { setMode, get mode() {
      return mode;
    } };
  }

  // src/core/reconnect.js
  var RC = Object.freeze({
    MAX_ATTEMPTS: 5,
    BACKOFF_MS: [2e3, 5e3, 15e3, 45e3],
    ATTEMPT_TIMEOUT_MS: 15e3,
    CREDENTIAL_TIMEOUT_MS: 2e3,
    GLOBAL_PAUSE_MS: 3e4,
    GLOBAL_PAUSE_JITTER_MS: 15e3
  });
  function normalizeAccountName(name) {
    return typeof name === "string" ? name.trim().toUpperCase().slice(0, 40) : "";
  }
  function installReconnect(mod, transport) {
    const rc = {
      enabled: true,
      remember: true,
      authedOnce: false,
      blocked: false,
      busy: false,
      attempts: 0,
      timerId: null,
      seq: 0,
      reqSeq: 0,
      phase: "idle",
      pending: null,
      lastAttempt: null
    };
    function say(phase, reason = "") {
      if (rc.phase === phase && !reason) return;
      rc.phase = phase;
      transport.notifyAuth(phase, reason, rc.attempts);
    }
    function clearTimer() {
      if (rc.timerId !== null) {
        clearTimeout(rc.timerId);
        rc.timerId = null;
      }
    }
    function schedule(delay2) {
      clearTimer();
      const id = ++rc.seq;
      rc.timerId = setTimeout(() => {
        if (id !== rc.seq) return;
        rc.timerId = null;
        tryRelog();
      }, Math.max(0, delay2));
    }
    function halt(phase, reason) {
      rc.blocked = true;
      rc.busy = false;
      clearTimer();
      say(phase, reason);
    }
    async function requestCredential(account) {
      rc.busy = true;
      say("asking");
      const reqId = ++rc.reqSeq;
      const reply = await new Promise((resolve) => {
        rc.pending = { reqId, resolve };
        transport.requestCredential(account, reqId);
        setTimeout(() => {
          if (rc.pending && rc.pending.reqId === reqId) {
            rc.pending = null;
            resolve({ password: null, reason: "timeout" });
          }
        }, RC.CREDENTIAL_TIMEOUT_MS);
      });
      rc.busy = false;
      return reply || { password: null, reason: "missing" };
    }
    async function tryRelog() {
      if (!rc.enabled || rc.blocked || rc.busy || !rc.authedOnce) return;
      if (window.CurrentScreen !== "Relog") {
        say("idle");
        return;
      }
      const socket = window.ServerSocket;
      if (!window.ServerIsConnected || !socket || !socket.connected || window.LoginSubmitted) {
        say("waiting");
        return;
      }
      if (rc.attempts >= RC.MAX_ATTEMPTS) {
        halt("manual", "exhausted");
        return;
      }
      const account = normalizeAccountName(window.Player?.AccountName);
      if (!account) {
        say("waiting");
        return;
      }
      rc.attempts += 1;
      const reply = await requestCredential(account);
      if (!rc.enabled || rc.blocked) return;
      if (reply.reason === "paused") {
        say("waiting", "global-pause");
        schedule(reply.retryIn || RC.GLOBAL_PAUSE_MS);
        return;
      }
      if (typeof reply.password !== "string" || !reply.password) {
        halt("manual", reply.reason || "no-credential");
        return;
      }
      if (typeof window.ServerAccountPasswordRegex !== "undefined" && !window.ServerAccountPasswordRegex.test(reply.password)) {
        halt("manual", "invalid-credential");
        return;
      }
      say("logging-in");
      rc.lastAttempt = { account, password: reply.password };
      window.LoginDoLogin(account, reply.password);
      schedule(RC.ATTEMPT_TIMEOUT_MS);
    }
    function hook(name, priority, fn) {
      if (typeof window[name] !== "function") {
        console.warn(`[BC Multi] reconnect: ${name} not found, skipped`);
        return;
      }
      mod.hookFunction(name, priority, fn);
    }
    hook("LoginDoLogin", 11, (args, next) => {
      rc.lastAttempt = {
        account: normalizeAccountName(args[0]),
        password: typeof args[1] === "string" ? args[1] : ""
      };
      return next(args);
    });
    hook("LoginResponse", 11, (args, next) => {
      const result = next(args);
      const payload = args[0];
      if (typeof payload === "string") {
        clearTimer();
        if (payload === "ErrorDuplicatedLogin") {
          halt("duplicate", payload);
        } else if (payload === "ErrorRateLimited") {
          transport.notifyRateLimited();
          halt("manual", "rate-limited");
        } else if (rc.attempts >= 2) {
          halt("manual", payload);
        } else if (rc.authedOnce && !rc.blocked) {
          const i = Math.min(rc.attempts, RC.BACKOFF_MS.length - 1);
          schedule(RC.BACKOFF_MS[i] + Math.random() * 1e3);
        }
        rc.lastAttempt = null;
        return result;
      }
      const wasRelog = rc.phase === "logging-in";
      const attempt = rc.lastAttempt;
      rc.lastAttempt = null;
      rc.authedOnce = true;
      rc.blocked = false;
      rc.busy = false;
      rc.attempts = 0;
      clearTimer();
      say("idle");
      if (!wasRelog && rc.remember && attempt && attempt.account && attempt.password) {
        transport.saveCredential(attempt.account, attempt.password);
      }
      return result;
    });
    hook("ServerConnect", 5, (args, next) => {
      const result = next(args);
      if (rc.authedOnce && !rc.blocked && rc.timerId === null) schedule(300);
      return result;
    });
    hook("ServerDisconnect", 11, (args, next) => {
      const [err, force] = args;
      const result = next(args);
      if (!rc.authedOnce) return result;
      rc.attempts = 0;
      if (!rc.blocked) say("waiting");
      if (force && err !== "ErrorDuplicatedLogin" && err !== "ErrorRateLimited") {
        setTimeout(() => {
          if (rc.authedOnce && !rc.blocked && !window.ServerIsConnected && typeof window.ServerInit === "function") {
            window.ServerInit();
          }
        }, 5e3);
      }
      return result;
    });
    hook("RelogRun", 5, (args, next) => {
      if (rc.authedOnce && !rc.blocked && !rc.busy && rc.timerId === null) schedule(0);
      return next(args);
    });
    hook("RelogExit", 11, (args, next) => {
      halt("off", "user-left");
      rc.authedOnce = false;
      return next(args);
    });
    return {
      configure(options) {
        if (typeof options.reconnect === "boolean") {
          rc.enabled = options.reconnect;
          if (rc.enabled) {
            rc.blocked = false;
            if (rc.phase === "off") rc.phase = "idle";
          } else {
            halt("off", "config");
          }
        }
        if (typeof options.remember === "boolean") rc.remember = options.remember;
      },
      retryNow() {
        rc.blocked = false;
        rc.attempts = 0;
        say("waiting", "manual-retry");
        schedule(0);
      },
      resolveCredential(reqId, reply) {
        if (!rc.pending || rc.pending.reqId !== reqId) return;
        const pending = rc.pending;
        rc.pending = null;
        pending.resolve(reply);
      },
      get phase() {
        return rc.phase;
      }
    };
  }

  // src/parent/state.js
  function emptyUnread() {
    return { whisper: 0, chat: 0, action: 0, activity: 0, emote: 0 };
  }
  function createParentState() {
    return {
      accounts: [],
      activeKey: 1,
      nextKey: 2,
      topActive: true,
      toolbar: null,
      topSeen: /* @__PURE__ */ new Set(),
      topInfoKey: "",
      mod: null,
      renderTimer: null,
      started: false,
      feed: null,
      feedToggle: null,
      feedMessages: [],
      feedSeen: /* @__PURE__ */ new Set(),
      feedRecent: /* @__PURE__ */ new Map(),
      feedOpen: false,
      roomBusy: false,
      credentials: /* @__PURE__ */ new Map(),
      pausedUntil: 0,
      topAudio: null,
      topReconnect: null,
      settings: null,
      sessionRecords: [],
      logger: null,
      logDialog: null
    };
  }

  // src/parent/feed.js
  function createFeed(state) {
    let feedElement = null;
    let toggleElement = null;
    function setOpen(open) {
      state.feedOpen = !!open;
      if (feedElement) feedElement.hidden = !state.feedOpen;
      if (toggleElement) {
        toggleElement.textContent = state.feedOpen ? "\u25BE" : "\u25B8";
        toggleElement.title = state.feedOpen ? "\u6536\u8D77\u540E\u53F0\u6D88\u606F" : "\u5C55\u5F00\u540E\u53F0\u6D88\u606F";
        toggleElement.setAttribute("aria-expanded", state.feedOpen ? "true" : "false");
      }
      try {
        localStorage.setItem("bcma.feedOpen", state.feedOpen ? "1" : "0");
      } catch {
      }
    }
    function visibleEntries() {
      return state.feedMessages.filter((entry) => {
        if (!entry || typeof entry === "string") return true;
        if (entry.accountKey === state.activeKey) return false;
        return true;
      });
    }
    function render() {
      if (!feedElement) return;
      const frag = document.createDocumentFragment();
      for (const entry of visibleEntries()) {
        const line = typeof entry === "string" ? entry : entry.line;
        const elem = document.createElement("div");
        elem.className = "bcma-feed-line";
        elem.textContent = line;
        elem.title = line;
        frag.appendChild(elem);
      }
      feedElement.replaceChildren(frag);
    }
    function push(room, text, meta = {}) {
      const id = typeof meta.id === "string" && meta.id ? meta.id : "";
      if (id) {
        const key = `${meta.kind || ""}|${id}`;
        if (state.feedSeen.has(key)) return false;
        state.feedSeen.add(key);
        if (state.feedSeen.size > 2e3) state.feedSeen.clear();
      }
      const cleanRoom = String(room || "\u5927\u5385").trim() || "\u5927\u5385";
      const cleanText = String(text || "(\u7A7A\u6D88\u606F)").replace(/\s+/g, " ").trim() || "(\u7A7A\u6D88\u606F)";
      const kind = typeof meta.kind === "string" ? meta.kind : "";
      if (!id && (kind === "chat" || kind === "action" || kind === "activity" || kind === "emote")) {
        const sender = Number(meta.sender) || 0;
        const recentKey = `${kind}|${cleanRoom}|${sender}|${cleanText}`;
        const now = Date.now();
        const last = state.feedRecent.get(recentKey);
        if (last !== void 0 && now - last <= 2e3) return false;
        state.feedRecent.set(recentKey, now);
        if (state.feedRecent.size > 1e3) {
          const oldest = state.feedRecent.keys().next().value;
          if (oldest !== void 0) state.feedRecent.delete(oldest);
        }
      }
      state.feedMessages.push({
        line: `[${cleanRoom}] ${cleanText}`,
        kind: typeof meta.kind === "string" ? meta.kind : "",
        accountKey: Number.isInteger(meta.accountKey) ? meta.accountKey : null,
        room: cleanRoom
      });
      if (state.feedMessages.length > FEED_MAX_LINES) {
        state.feedMessages.splice(0, state.feedMessages.length - FEED_MAX_LINES);
      }
      render();
      return true;
    }
    function clearRoom(room) {
      const cleanRoom = String(room || "").trim();
      if (!cleanRoom) return;
      state.feedMessages = state.feedMessages.filter((entry) => {
        if (typeof entry === "string") return true;
        return entry.room !== cleanRoom;
      });
      render();
    }
    function bind(feed, toggle) {
      feedElement = feed;
      toggleElement = toggle;
      state.feed = feed;
      state.feedToggle = toggle;
      toggleElement.addEventListener("click", (event) => {
        event.stopPropagation();
        setOpen(!state.feedOpen);
      });
      try {
        state.feedOpen = localStorage.getItem("bcma.feedOpen") === "1";
      } catch {
        state.feedOpen = false;
      }
      setOpen(state.feedOpen);
    }
    return { bind, setOpen, render, push, clearRoom };
  }

  // src/parent/styles.css
  var styles_default = '\n				#bcma-bar {\n					position: fixed;\n					top: 8px;\n					left: 50%;\n					transform: translateX(-50%);\n					z-index: 2147483647;\n					display: flex;\n					align-items: flex-start;\n					gap: 6px;\n					padding: 5px 7px;\n					box-sizing: border-box;\n					max-width: calc(100vw - 16px);\n					border: 1px solid rgba(255,255,255,0.14);\n					border-radius: 12px;\n					background: rgba(18,19,24,0.88);\n					box-shadow: 0 6px 24px rgba(0,0,0,0.35);\n					backdrop-filter: blur(8px);\n					font: 13px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;\n					color: #fff;\n					user-select: none;\n					pointer-events: auto;\n				}\n				#bcma-drag {\n					cursor: grab;\n					opacity: 0.55;\n					padding: 0 2px;\n					font-size: 16px;\n					line-height: 1;\n				}\n				#bcma-drag:active { cursor: grabbing; }\n				#bcma-list {\n					display: flex;\n					align-items: flex-start;\n					gap: 8px;\n					max-width: calc(100vw - 70px);\n					overflow-x: auto;\n					overflow-y: hidden;\n					scrollbar-width: thin;\n				}\n				.bcma-account {\n					display: flex;\n					flex-direction: column;\n					align-items: center;\n					gap: 3px;\n					min-width: 48px;\n					max-width: 76px;\n					flex: 0 0 auto;\n				}\n				.bcma-acc, .bcma-add {\n					appearance: none;\n					-webkit-appearance: none;\n					box-sizing: border-box;\n					margin: 0;\n					padding: 0;\n					border: 1px solid rgba(255,255,255,0.18);\n					border-radius: 10px;\n					background: #2a2d34;\n					color: #fff;\n					cursor: pointer;\n					font: inherit;\n					outline: none;\n				}\n				.bcma-acc {\n					position: relative;\n					width: 40px;\n					height: 40px;\n					display: grid;\n					place-items: center;\n					transition: opacity 120ms ease, filter 120ms ease, background 120ms ease;\n				}\n				.bcma-acc:hover, .bcma-add:hover {\n					background: #3a3f49;\n					border-color: rgba(255,255,255,0.35);\n				}\n				.bcma-acc.active {\n					background: #1e3a5f;\n					border-color: #93c5fd;\n					box-shadow: 0 0 0 2px rgba(59,130,246,0.75);\n				}\n				.bcma-acc.online {\n					background: #2f3d33;\n					border-color: rgba(74,222,128,0.55);\n					box-shadow: 0 0 10px rgba(74,222,128,0.16);\n				}\n				.bcma-acc.active.online {\n					background: #1e3a5f;\n					border-color: #93c5fd;\n					box-shadow: 0 0 0 2px rgba(59,130,246,0.75), 0 0 12px rgba(74,222,128,0.2);\n				}\n				.bcma-acc.offline {\n					opacity: 0.38;\n					filter: grayscale(0.75);\n				}\n				.bcma-name, .bcma-room {\n					max-width: 76px;\n					overflow: hidden;\n					text-overflow: ellipsis;\n					white-space: nowrap;\n					text-align: center;\n					line-height: 1.2;\n				}\n				.bcma-name {\n					font-size: 11px;\n					font-weight: 600;\n					color: #e5e7eb;\n				}\n				.bcma-room {\n					font-size: 10px;\n					color: #93c5fd;\n				}\n				.bcma-name:empty, .bcma-room:empty {\n					display: none;\n				}\n				.bcma-account.offline .bcma-name,\n				.bcma-account.offline .bcma-room {\n					opacity: 0.55;\n				}\n				.bcma-add {\n					width: 32px;\n					height: 40px;\n					font-size: 20px;\n					line-height: 1;\n					color: #cbd5e1;\n					flex: 0 0 auto;\n				}\n				.bcma-frame {\n					position: fixed;\n					inset: 0;\n					width: 100%;\n					height: 100%;\n					border: 0;\n					background: #000;\n					z-index: 2147483000;\n				}\n\n				/* ===== v1.0.3 compact square tiles ===== */\n				#bcma-bar {\n					width: auto;\n					max-width: calc(100vw - 16px);\n					flex-direction: row;\n					align-items: flex-start;\n					gap: 6px;\n					padding: 5px 7px;\n				}\n				#bcma-drag {\n					text-align: left;\n					align-self: center;\n					padding: 0 2px;\n					font-size: 16px;\n				}\n				#bcma-list {\n					max-width: calc(100vw - 70px);\n					max-height: none;\n					flex-direction: row;\n					align-items: flex-start;\n					gap: 8px;\n					overflow-x: auto;\n					overflow-y: hidden;\n				}\n				.bcma-account {\n					position: relative;\n					width: 88px;\n					min-width: 88px;\n					max-width: 88px;\n					flex-direction: column;\n					align-items: center;\n					gap: 2px;\n					padding: 8px 0 0;\n					flex: 0 0 auto;\n				}\n				.bcma-close {\n					appearance: none;\n					-webkit-appearance: none;\n					box-sizing: border-box;\n					position: absolute;\n					left: 0;\n					top: 16px;\n					z-index: 3;\n					width: 24px;\n					min-width: 24px;\n					height: 24px;\n					margin: 0;\n					padding: 0;\n					border: 1px solid transparent;\n					border-radius: 6px;\n					background: transparent;\n					color: #9ca3af;\n					cursor: pointer;\n					font: 700 15px/1 system-ui, -apple-system, "Segoe UI", sans-serif;\n					outline: none;\n				}\n				/* Enlarge the touch target without enlarging the visible X. */\n				.bcma-close::before {\n					content: "";\n					position: absolute;\n					inset: -5px;\n					border-radius: 9px;\n				}\n				.bcma-close:hover {\n					background: rgba(220, 38, 38, 0.18);\n					border-color: rgba(220, 38, 38, 0.55);\n					color: #fecaca;\n				}\n				.bcma-close.disabled {\n					opacity: 0.28;\n					cursor: not-allowed;\n				}\n				.bcma-close.disabled:hover {\n					background: transparent;\n					border-color: transparent;\n					color: #9ca3af;\n				}\n				.bcma-icon {\n					position: relative;\n					width: 40px;\n					height: 40px;\n					flex: 0 0 auto;\n					margin: 0 auto;\n				}\n				.bcma-acc {\n					width: 40px;\n					height: 40px;\n					min-width: 0;\n					flex: none;\n					display: grid;\n					place-items: center;\n					padding: 0;\n					overflow: visible;\n				}\n				.bcma-avatar {\n					font-weight: 700;\n					font-size: 14px;\n					line-height: 1;\n				}\n				.bcma-name {\n					width: 84px;\n					max-width: 84px;\n					font-size: 11px;\n					font-weight: 600;\n					line-height: 1.2;\n					text-align: center;\n					color: #e5e7eb;\n				}\n				.bcma-room {\n					width: 84px;\n					max-width: 84px;\n					font-size: 9px;\n					line-height: 1.2;\n					text-align: center;\n					color: #93c5fd;\n				}\n				.bcma-unread {\n					position: absolute;\n					top: -6px;\n					right: -6px;\n					min-width: 16px;\n					height: 16px;\n					padding: 0 4px;\n					box-sizing: content-box;\n					border-radius: 8px;\n					background: #6b7280;\n					color: #fff;\n					font: 700 10px/16px system-ui, -apple-system, "Segoe UI", sans-serif;\n					text-align: center;\n					white-space: nowrap;\n					box-shadow: 0 0 0 2px #141418;\n					pointer-events: none;\n				}\n				.bcma-unread.chat { background: #2563eb; }\n				.bcma-unread.whisper { background: #dc2626; }\n				.bcma-unread.muted { background: #6b7280; }\n				.bcma-unread.empty {\n					visibility: hidden;\n				}\n				.bcma-add {\n					width: 32px;\n					height: 32px;\n					margin: 12px 0 0;\n					font-size: 20px;\n					align-self: flex-start;\n					flex: 0 0 auto;\n				}\n\n				/* ===== v1.0.4 background-message feed ===== */\n				#bcma-feed-toggle {\n					appearance: none;\n					-webkit-appearance: none;\n					position: absolute;\n					left: 50%;\n					bottom: -15px;\n					transform: translateX(-50%);\n					z-index: 5;\n					width: 52px;\n					height: 16px;\n					margin: 0;\n					padding: 0;\n					border: 1px solid rgba(255,255,255,0.18);\n					border-top: 0;\n					border-radius: 0 0 8px 8px;\n					background: rgba(0,0,0,0.72);\n					color: #e5e7eb;\n					cursor: pointer;\n					font: 700 10px/12px system-ui, -apple-system, "Segoe UI", sans-serif;\n					outline: none;\n				}\n				#bcma-feed-toggle:hover {\n					background: rgba(20,20,24,0.9);\n					color: #fff;\n				}\n				#bcma-feed {\n					position: absolute;\n					top: calc(100% + 17px);\n					left: 0;\n					z-index: 4;\n					width: 22em;\n					height: 19.6em; /* 14 lines at line-height 1.4 */\n					padding: 4px 6px;\n					box-sizing: content-box;\n					overflow: hidden;\n					border: 1px solid rgba(255,255,255,0.16);\n					border-radius: 10px;\n					background: rgba(0,0,0,0.72);\n					backdrop-filter: blur(5px);\n					color: #fff;\n					font-size: 11px;\n					line-height: 1.4;\n					text-align: left;\n					pointer-events: auto;\n				}\n				#bcma-feed[hidden] {\n					display: none;\n				}\n				.bcma-feed-line {\n					height: 1.4em;\n					line-height: 1.4;\n					white-space: nowrap;\n					overflow: hidden;\n					text-overflow: ellipsis;\n				}\n			\n\n				/* ===== v1.1.1 settings ===== */\n				#bcma-settings {\n					appearance: none;\n					-webkit-appearance: none;\n					position: absolute;\n					right: 4px;\n					bottom: 0;\n					z-index: 6;\n					width: 18px;\n					height: 18px;\n					margin: 0;\n					padding: 0;\n					border: 1px solid transparent;\n					border-radius: 6px;\n					background: transparent;\n					color: #9ca3af;\n					cursor: pointer;\n					font: 14px/1 system-ui, -apple-system, "Segoe UI", sans-serif;\n					outline: none;\n				}\n				#bcma-settings:hover {\n					background: rgba(255,255,255,0.1);\n					border-color: rgba(255,255,255,0.25);\n					color: #fff;\n				}\n				#bcma-settings-overlay {\n					position: fixed;\n					inset: 0;\n					z-index: 2147483647;\n					display: grid;\n					place-items: center;\n					background: rgba(0,0,0,0.45);\n					pointer-events: auto;\n				}\n				#bcma-settings-overlay[hidden] {\n					display: none;\n				}\n				#bcma-settings-panel {\n					width: 310px;\n					max-width: calc(100vw - 24px);\n					max-height: calc(100vh - 24px);\n					overflow-y: auto;\n					box-sizing: border-box;\n					padding: 10px 12px 12px;\n					border: 1px solid rgba(255,255,255,0.18);\n					border-radius: 12px;\n					background: rgba(0,0,0,0.86);\n					box-shadow: 0 10px 40px rgba(0,0,0,0.5);\n					backdrop-filter: blur(8px);\n					color: #fff;\n					font: 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;\n				}\n				.bcma-settings-header {\n					display: flex;\n					align-items: center;\n					justify-content: space-between;\n					gap: 8px;\n					margin-bottom: 10px;\n				}\n				.bcma-settings-title {\n					margin: 0;\n					font-size: 16px;\n					font-weight: 700;\n					color: #fff;\n				}\n				#bcma-settings-close {\n					appearance: none;\n					-webkit-appearance: none;\n					width: 26px;\n					height: 26px;\n					margin: 0;\n					padding: 0;\n					border: 1px solid transparent;\n					border-radius: 6px;\n					background: transparent;\n					color: #d1d5db;\n					cursor: pointer;\n					font: 700 18px/1 system-ui, -apple-system, "Segoe UI", sans-serif;\n					outline: none;\n				}\n				#bcma-settings-close:hover {\n					background: rgba(220,38,38,0.2);\n					border-color: rgba(220,38,38,0.55);\n					color: #fecaca;\n				}\n				.bcma-settings-check {\n					display: flex;\n					align-items: center;\n					gap: 7px;\n					margin-bottom: 12px;\n					cursor: pointer;\n				}\n				.bcma-settings-check input {\n					accent-color: #3b82f6;\n				}\n				.bcma-settings-section-title {\n					margin: 0 0 7px;\n					padding-top: 9px;\n					border-top: 1px solid rgba(255,255,255,0.14);\n					font-size: 13px;\n					font-weight: 700;\n					color: #e5e7eb;\n				}\n				.bcma-settings-sound {\n					margin-bottom: 9px;\n				}\n				.bcma-settings-sound-title {\n					margin-bottom: 5px;\n					color: #93c5fd;\n					font-size: 12px;\n					font-weight: 600;\n				}\n				.bcma-settings-radio {\n					display: flex;\n					align-items: center;\n					gap: 6px;\n					margin: 3px 0;\n					cursor: pointer;\n				}\n				.bcma-settings-radio input {\n					accent-color: #3b82f6;\n				}\n\n				/* ===== v1.1.2 draggable settings + log export ===== */\n				#bcma-settings-panel {\n					position: absolute;\n					left: 50%;\n					top: 50%;\n					transform: translate(-50%, -50%);\n					margin: 0;\n				}\n				.bcma-settings-header {\n					cursor: grab;\n					user-select: none;\n					touch-action: none;\n				}\n				.bcma-settings-header:active {\n					cursor: grabbing;\n				}\n				.bcma-settings-log-info {\n					margin: 2px 0 8px;\n					padding: 6px 8px;\n					border: 1px solid rgba(255,255,255,0.1);\n					border-radius: 8px;\n					background: rgba(255,255,255,0.035);\n					font-size: 12px;\n					color: #cbd5e1;\n				}\n				.bcma-settings-log-row {\n					display: flex;\n					justify-content: space-between;\n					gap: 10px;\n					line-height: 1.6;\n				}\n				.bcma-settings-log-value {\n					color: #93c5fd;\n					text-align: right;\n					overflow: hidden;\n					text-overflow: ellipsis;\n					white-space: nowrap;\n				}\n				.bcma-settings-actions {\n					display: flex;\n					flex-wrap: wrap;\n					gap: 6px;\n					margin-top: 2px;\n				}\n				.bcma-settings-button,\n				.bcma-log-btn {\n					appearance: none;\n					-webkit-appearance: none;\n					margin: 0;\n					padding: 6px 9px;\n					border: 1px solid rgba(255,255,255,0.2);\n					border-radius: 7px;\n					background: #2a2d34;\n					color: #e5e7eb;\n					cursor: pointer;\n					font: 12px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;\n				}\n				.bcma-settings-button:hover,\n				.bcma-log-btn:hover {\n					background: #3a3f49;\n					border-color: rgba(255,255,255,0.35);\n				}\n				.bcma-settings-button.primary,\n				.bcma-log-btn.primary {\n					background: #1e3a5f;\n					border-color: #60a5fa;\n					color: #fff;\n				}\n				#bcma-log-overlay {\n					position: fixed;\n					inset: 0;\n					z-index: 2147483647;\n					display: grid;\n					place-items: center;\n					background: rgba(0,0,0,0.45);\n					pointer-events: auto;\n				}\n				#bcma-log-overlay[hidden] {\n					display: none;\n				}\n				#bcma-log-panel {\n					width: 340px;\n					max-width: calc(100vw - 24px);\n					max-height: calc(100vh - 24px);\n					overflow-y: auto;\n					box-sizing: border-box;\n					padding: 10px 12px 12px;\n					border: 1px solid rgba(255,255,255,0.18);\n					border-radius: 12px;\n					background: rgba(0,0,0,0.88);\n					box-shadow: 0 10px 40px rgba(0,0,0,0.5);\n					backdrop-filter: blur(8px);\n					color: #fff;\n					font: 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;\n				}\n				.bcma-log-header {\n					display: flex;\n					align-items: center;\n					justify-content: space-between;\n					gap: 8px;\n					margin-bottom: 6px;\n				}\n				.bcma-log-title {\n					margin: 0;\n					font-size: 16px;\n					font-weight: 700;\n				}\n				#bcma-log-close {\n					appearance: none;\n					-webkit-appearance: none;\n					width: 26px;\n					height: 26px;\n					padding: 0;\n					border: 1px solid transparent;\n					border-radius: 6px;\n					background: transparent;\n					color: #d1d5db;\n					cursor: pointer;\n					font: 700 18px/1 system-ui, -apple-system, "Segoe UI", sans-serif;\n				}\n				#bcma-log-close:hover {\n					background: rgba(220,38,38,0.2);\n					border-color: rgba(220,38,38,0.55);\n					color: #fecaca;\n				}\n				.bcma-log-source {\n					margin-bottom: 10px;\n					color: #93c5fd;\n					font-size: 12px;\n				}\n				.bcma-log-field {\n					margin-bottom: 8px;\n				}\n				.bcma-log-field[hidden] {\n					display: none;\n				}\n				.bcma-log-field-title {\n					margin: 8px 0 4px;\n					color: #e5e7eb;\n					font-size: 12px;\n					font-weight: 700;\n				}\n				.bcma-log-inline {\n					display: flex;\n					flex-wrap: wrap;\n					gap: 10px;\n				}\n				.bcma-log-check {\n					display: flex;\n					align-items: center;\n					gap: 6px;\n					margin: 4px 0;\n					cursor: pointer;\n				}\n				.bcma-log-check input {\n					accent-color: #3b82f6;\n				}\n				.bcma-log-footer {\n					display: flex;\n					justify-content: flex-end;\n					gap: 7px;\n					margin-top: 12px;\n				}\n\n				#bcma-settings-overlay:not([hidden]) {\n					display: block;\n				}\n\n				/* ===== v1.2.0 room actions ===== */\n				.bcma-room-actions {\n					position: absolute;\n					bottom: 1px;\n					left: 50%;\n					z-index: 6;\n					display: flex;\n					gap: 3px;\n					padding: 2px;\n					border: 1px solid rgba(255,255,255,0.18);\n					border-radius: 6px;\n					background: rgba(0,0,0,0.86);\n					box-shadow: 0 2px 10px rgba(0,0,0,0.45);\n					transform: translateX(-50%) translateY(3px);\n					opacity: 0;\n					visibility: hidden;\n					pointer-events: none;\n					transition: opacity 120ms ease, transform 120ms ease, visibility 120ms ease;\n				}\n				.bcma-account:hover .bcma-room-actions,\n				.bcma-account:focus-within .bcma-room-actions {\n					opacity: 1;\n					visibility: visible;\n					pointer-events: auto;\n					transform: translateX(-50%) translateY(0);\n				}\n				.bcma-room-action {\n					appearance: none;\n					-webkit-appearance: none;\n					width: 20px;\n					height: 20px;\n					margin: 0;\n					padding: 0;\n					border: 1px solid rgba(255,255,255,0.18);\n					border-radius: 5px;\n					background: #2a2d34;\n					color: #e5e7eb;\n					cursor: pointer;\n					font: 14px/1 system-ui, -apple-system, "Segoe UI", sans-serif;\n					outline: none;\n				}\n				.bcma-room-action:hover {\n					background: #3b82f6;\n					border-color: #93c5fd;\n					color: #fff;\n				}\n				.bcma-room-action:disabled {\n					opacity: 0.45;\n					cursor: wait;\n				}\n				@media (hover: none) {\n					.bcma-room-actions {\n						opacity: 1;\n						visibility: visible;\n						pointer-events: auto;\n						transform: translateX(-50%) translateY(0);\n					}\n				}\n\n				/* ===== v1.2.2 collapsible account bar ===== */\n				#bcma-bar-toggle {\n					appearance: none;\n					-webkit-appearance: none;\n					width: 16px;\n					height: 16px;\n					margin: 0;\n					padding: 0;\n					border: 1px solid transparent;\n					border-radius: 5px;\n					background: transparent;\n					color: #9ca3af;\n					cursor: pointer;\n					font: 700 14px/1 system-ui, -apple-system, "Segoe UI", sans-serif;\n					align-self: center;\n					flex: 0 0 auto;\n					outline: none;\n				}\n				#bcma-bar-toggle:hover {\n					background: rgba(255,255,255,0.1);\n					border-color: rgba(255,255,255,0.22);\n					color: #fff;\n				}\n				#bcma-bar.collapsed {\n					width: 52px;\n					min-width: 52px;\n					max-width: 52px;\n					padding: 3px 0 0;\n					gap: 0;\n					flex-direction: column;\n					align-items: center;\n				}\n				#bcma-bar.collapsed #bcma-bar-toggle {\n					width: 100%;\n					height: 24px;\n					border-radius: 9px;\n					background: rgba(255,255,255,0.07);\n					color: #e5e7eb;\n					font-size: 16px;\n				}\n				#bcma-bar.collapsed #bcma-drag,\n				#bcma-bar.collapsed #bcma-list,\n				#bcma-bar.collapsed #bcma-settings {\n					display: none;\n				}\n\n				#bcma-bar-toggle {\n					position: relative;\n				}\n				#bcma-bar-toggle::before {\n					content: "";\n					position: absolute;\n					left: -3px;\n					right: -3px;\n					top: 50%;\n					height: 40px;\n					transform: translateY(-50%);\n					border-radius: 8px;\n				}\n				#bcma-bar-toggle:hover::before {\n					background: rgba(255,255,255,0.08);\n				}\n				#bcma-bar.collapsed #bcma-bar-toggle::before {\n					display: none;\n				}\n\n				/* ===== v1.3.0 settings tabs + broadcast UI ===== */\n				#bcma-settings-panel {\n					width: 380px;\n				}\n				.bcma-settings-tabs {\n					display: flex;\n					gap: 4px;\n					margin: 2px 0 10px;\n					padding-bottom: 6px;\n					border-bottom: 1px solid rgba(255,255,255,0.14);\n				}\n				.bcma-settings-tab {\n					appearance: none;\n					-webkit-appearance: none;\n					flex: 1 1 0;\n					margin: 0;\n					padding: 6px 8px;\n					border: 1px solid rgba(255,255,255,0.16);\n					border-radius: 7px;\n					background: #242830;\n					color: #cbd5e1;\n					cursor: pointer;\n					font: 12px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;\n					outline: none;\n				}\n				.bcma-settings-tab:hover {\n					background: #303641;\n					color: #fff;\n				}\n				.bcma-settings-tab.active {\n					background: #1e3a5f;\n					border-color: #60a5fa;\n					color: #fff;\n				}\n				.bcma-settings-page[hidden] {\n					display: none;\n				}\n				.bcma-broadcast-intro {\n					margin: 0 0 8px;\n					color: #9ca3af;\n					font-size: 11px;\n					line-height: 1.4;\n				}\n				.bcma-broadcast-toolbar {\n					display: flex;\n					justify-content: flex-end;\n					margin-bottom: 6px;\n				}\n				.bcma-broadcast-list {\n					max-height: 270px;\n					overflow-y: auto;\n					overflow-x: hidden;\n				}\n				.bcma-broadcast-empty {\n					padding: 12px 4px;\n					color: #6b7280;\n					font-size: 12px;\n					text-align: center;\n				}\n				.bcma-broadcast-head,\n				.bcma-broadcast-row {\n					display: grid;\n					grid-template-columns: 24px minmax(0,1fr) minmax(0,1fr) 72px 20px;\n					gap: 4px;\n					align-items: center;\n				}\n				.bcma-broadcast-head {\n					padding: 3px 0 4px;\n					color: #9ca3af;\n					font-size: 10px;\n					text-align: center;\n				}\n				.bcma-broadcast-row {\n					padding: 4px 0;\n					border-top: 1px solid rgba(255,255,255,0.07);\n				}\n				.bcma-broadcast-number {\n					color: #93c5fd;\n					font-size: 11px;\n					text-align: center;\n				}\n				.bcma-broadcast-endpoint {\n					display: flex;\n					align-items: center;\n					gap: 2px;\n					min-width: 0;\n					color: #9ca3af;\n					font-size: 10px;\n				}\n				.bcma-broadcast-select {\n					width: 100%;\n					min-width: 0;\n					margin: 0;\n					padding: 3px 3px;\n					border: 1px solid #374151;\n					border-radius: 5px;\n					background: #1f232b;\n					color: #e5e7eb;\n					font: 10px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;\n					outline: none;\n				}\n				.bcma-broadcast-select:focus {\n					border-color: #60a5fa;\n				}\n				.bcma-broadcast-visibility {\n					width: 100%;\n					min-width: 0;\n				}\n				.bcma-broadcast-remove {\n					appearance: none;\n					-webkit-appearance: none;\n					width: 20px;\n					height: 20px;\n					margin: 0;\n					padding: 0;\n					border: 1px solid transparent;\n					border-radius: 5px;\n					background: transparent;\n					color: #9ca3af;\n					cursor: pointer;\n					font: 700 14px/1 system-ui, -apple-system, "Segoe UI", sans-serif;\n					outline: none;\n				}\n				.bcma-broadcast-remove:hover {\n					background: rgba(220,38,38,0.18);\n					border-color: rgba(220,38,38,0.55);\n					color: #fecaca;\n				}\n\n				/* ===== v1.4.0 quick pane ===== */\n				.bcma-quick-picker {\n					display: flex;\n					align-items: center;\n					gap: 6px;\n					margin-bottom: 7px;\n					color: #9ca3af;\n					font-size: 11px;\n				}\n				.bcma-quick-select {\n					flex: 1 1 auto;\n					min-width: 0;\n					margin: 0;\n					padding: 4px 5px;\n					border: 1px solid #374151;\n					border-radius: 5px;\n					background: #1f232b;\n					color: #e5e7eb;\n					font: 11px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;\n					outline: none;\n				}\n				.bcma-quick-select:focus {\n					border-color: #60a5fa;\n				}\n				.bcma-quick-status {\n					min-height: 15px;\n					margin-bottom: 3px;\n					color: #93c5fd;\n					font-size: 11px;\n				}\n				.bcma-quick-status.error {\n					color: #fca5a5;\n				}\n				.bcma-quick-body {\n					display: flex;\n					flex-direction: column;\n					gap: 1px;\n				}\n				.bcma-quick-row {\n					display: grid;\n					grid-template-columns: 48px 40px minmax(0,1fr) 40px 48px;\n					gap: 3px;\n					align-items: center;\n					padding: 4px 0;\n					border-top: 1px solid rgba(255,255,255,0.07);\n				}\n				.bcma-quick-row-action {\n					grid-template-columns: minmax(0,1fr) auto;\n				}\n				.bcma-quick-value {\n					min-width: 0;\n					overflow: hidden;\n					color: #e5e7eb;\n					font-size: 11px;\n					text-align: center;\n					text-overflow: ellipsis;\n					white-space: nowrap;\n				}\n				.bcma-quick-row-action .bcma-quick-value {\n					text-align: left;\n				}\n				.bcma-quick-btn {\n					appearance: none;\n					-webkit-appearance: none;\n					box-sizing: border-box;\n					width: 100%;\n					height: 22px;\n					margin: 0;\n					padding: 0 3px;\n					border: 1px solid #374151;\n					border-radius: 5px;\n					background: #242830;\n					color: #cbd5e1;\n					cursor: pointer;\n					font: 10px/1 system-ui, -apple-system, "Segoe UI", sans-serif;\n					outline: none;\n				}\n				.bcma-quick-btn:hover {\n					background: #303641;\n					border-color: #60a5fa;\n					color: #fff;\n				}\n				.bcma-quick-btn.primary {\n					padding: 0 8px;\n					background: #1e3a5f;\n					border-color: #60a5fa;\n					color: #fff;\n				}\n				.bcma-quick-btn:disabled {\n					opacity: 0.35;\n					cursor: not-allowed;\n				}\n				.bcma-quick-note {\n					padding: 5px 0 2px;\n					color: #9ca3af;\n					font-size: 10px;\n					line-height: 1.4;\n				}\n\n				/* ===== v1.4.1 settings sync ===== */\n				.bcma-sync-picker {\n					display: flex;\n					align-items: center;\n					gap: 6px;\n					margin-bottom: 7px;\n					color: #9ca3af;\n					font-size: 11px;\n				}\n				.bcma-sync-select {\n					flex: 1 1 auto;\n					min-width: 0;\n					margin: 0;\n					padding: 4px 5px;\n					border: 1px solid #374151;\n					border-radius: 5px;\n					background: #1f232b;\n					color: #e5e7eb;\n					font: 11px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;\n					outline: none;\n				}\n				.bcma-sync-select:focus {\n					border-color: #60a5fa;\n				}\n				.bcma-sync-open {\n					appearance: none;\n					-webkit-appearance: none;\n					width: 100%;\n					margin: 4px 0 8px;\n					padding: 7px 9px;\n					border: 1px solid #60a5fa;\n					border-radius: 7px;\n					background: #1e3a5f;\n					color: #fff;\n					cursor: pointer;\n					font: 12px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;\n				}\n				.bcma-sync-open:hover {\n					background: #264b78;\n				}\n				.bcma-sync-open:disabled {\n					opacity: 0.4;\n					cursor: not-allowed;\n				}\n				.bcma-sync-status {\n					min-height: 15px;\n					margin-bottom: 6px;\n					color: #93c5fd;\n					font-size: 11px;\n				}\n				.bcma-sync-status.error {\n					color: #fca5a5;\n				}\n				.bcma-sync-note {\n					padding-top: 8px;\n					border-top: 1px solid rgba(255,255,255,0.1);\n					color: #fca5a5;\n					font-size: 11px;\n					line-height: 1.4;\n				}\n				#bcma-sync-overlay {\n					position: fixed;\n					inset: 0;\n					z-index: 2147483647;\n					display: grid;\n					place-items: center;\n					background: rgba(0,0,0,0.55);\n					pointer-events: auto;\n				}\n				#bcma-sync-overlay[hidden] {\n					display: none;\n				}\n				#bcma-sync-panel {\n					width: 660px;\n					max-width: calc(100vw - 24px);\n					max-height: calc(100vh - 24px);\n					display: flex;\n					flex-direction: column;\n					box-sizing: border-box;\n					padding: 10px 12px 12px;\n					border: 1px solid rgba(255,255,255,0.18);\n					border-radius: 12px;\n					background: rgba(0,0,0,0.92);\n					box-shadow: 0 10px 40px rgba(0,0,0,0.55);\n					backdrop-filter: blur(8px);\n					color: #fff;\n					font: 12px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;\n				}\n				.bcma-sync-header {\n					display: flex;\n					align-items: center;\n					justify-content: space-between;\n					gap: 8px;\n					margin-bottom: 7px;\n				}\n				.bcma-sync-title {\n					margin: 0;\n					font-size: 16px;\n					font-weight: 700;\n				}\n				.bcma-sync-body {\n					flex: 1 1 auto;\n					min-height: 40px;\n					max-height: calc(100vh - 170px);\n					overflow-y: auto;\n					padding-right: 3px;\n				}\n				.bcma-sync-setting-title {\n					margin: 9px 0 3px;\n					padding-top: 5px;\n					border-top: 1px solid rgba(255,255,255,0.12);\n					color: #93c5fd;\n					font-size: 12px;\n					font-weight: 700;\n				}\n				.bcma-sync-diff {\n					display: grid;\n					grid-template-columns: minmax(120px,0.7fr) minmax(0,1.6fr) 48px;\n					gap: 6px;\n					align-items: start;\n					padding: 4px 0;\n					border-bottom: 1px solid rgba(255,255,255,0.06);\n				}\n				.bcma-sync-field {\n					color: #e5e7eb;\n					font-weight: 600;\n					overflow-wrap: anywhere;\n				}\n				.bcma-sync-field.editable {\n					color: #4ade80;\n				}\n				.bcma-sync-field.readonly {\n					color: #f87171;\n				}\n				.bcma-sync-legend {\n					margin: 4px 0 7px;\n					padding: 5px 6px;\n					border: 1px solid rgba(255,255,255,0.08);\n					border-radius: 6px;\n					background: rgba(255,255,255,0.025);\n					color: #9ca3af;\n					font-size: 10px;\n					line-height: 1.4;\n				}\n				.bcma-sync-values {\n					display: flex;\n					flex-direction: column;\n					gap: 2px;\n					min-width: 0;\n					color: #9ca3af;\n					font-size: 10px;\n				}\n				.bcma-sync-values span {\n					overflow-wrap: anywhere;\n				}\n				.bcma-sync-row-btn {\n					appearance: none;\n					-webkit-appearance: none;\n					height: 22px;\n					padding: 0 5px;\n					border: 1px solid #374151;\n					border-radius: 5px;\n					background: #242830;\n					color: #cbd5e1;\n					cursor: pointer;\n					font: 10px/1 system-ui, -apple-system, "Segoe UI", sans-serif;\n				}\n				.bcma-sync-row-btn:hover {\n					background: #303641;\n					border-color: #60a5fa;\n					color: #fff;\n				}\n				.bcma-sync-row-btn:disabled {\n					opacity: 0.3;\n					cursor: not-allowed;\n				}\n				.bcma-sync-empty {\n					padding: 20px 4px;\n					color: #9ca3af;\n					text-align: center;\n				}\n				.bcma-sync-footer {\n					display: flex;\n					justify-content: flex-end;\n					gap: 7px;\n					margin-top: 10px;\n					padding-top: 8px;\n					border-top: 1px solid rgba(255,255,255,0.12);\n				}\n				.bcma-sync-action {\n					appearance: none;\n					-webkit-appearance: none;\n					padding: 7px 12px;\n					border: 1px solid rgba(255,255,255,0.2);\n					border-radius: 7px;\n					background: #2a2d34;\n					color: #e5e7eb;\n					cursor: pointer;\n					font: 12px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;\n				}\n				.bcma-sync-action:hover {\n					background: #3a3f49;\n				}\n				.bcma-sync-action.primary {\n					background: #1e3a5f;\n					border-color: #60a5fa;\n					color: #fff;\n				}\n				.bcma-sync-action.green {\n					color: #4ade80;\n					border-color: #4ade80;\n					background: #143324;\n				}\n				.bcma-sync-action:disabled {\n					opacity: 0.4;\n					cursor: not-allowed;\n				}\n\n				/* ===== v1.4.5 list sync ===== */\n				.bcma-sync-lists {\n					display: flex;\n					gap: 5px;\n					margin: 0 0 8px;\n				}\n				.bcma-sync-list-open {\n					appearance: none;\n					-webkit-appearance: none;\n					flex: 1 1 0;\n					min-width: 0;\n					padding: 6px 4px;\n					border: 1px solid rgba(255,255,255,0.2);\n					border-radius: 6px;\n					background: #242830;\n					color: #cbd5e1;\n					cursor: pointer;\n					font: 10px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;\n				}\n				.bcma-sync-list-open:hover {\n					background: #303641;\n					border-color: #60a5fa;\n					color: #fff;\n				}\n				.bcma-sync-list-open:disabled {\n					opacity: 0.4;\n					cursor: not-allowed;\n				}\n				#bcma-list-sync-overlay {\n					position: fixed;\n					inset: 0;\n					z-index: 2147483647;\n					display: grid;\n					place-items: center;\n					background: rgba(0,0,0,0.55);\n					pointer-events: auto;\n				}\n				#bcma-list-sync-overlay[hidden] {\n					display: none;\n				}\n				#bcma-list-sync-panel {\n					width: 560px;\n					max-width: calc(100vw - 24px);\n					max-height: calc(100vh - 24px);\n					display: flex;\n					flex-direction: column;\n					box-sizing: border-box;\n					padding: 10px 12px 12px;\n					border: 1px solid rgba(255,255,255,0.18);\n					border-radius: 12px;\n					background: rgba(0,0,0,0.92);\n					box-shadow: 0 10px 40px rgba(0,0,0,0.55);\n					backdrop-filter: blur(8px);\n					color: #fff;\n					font: 12px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;\n				}\n				.bcma-list-body {\n					max-height: calc(100vh - 150px);\n				}\n				.bcma-list-section {\n					padding: 7px 0;\n					border-bottom: 1px solid rgba(255,255,255,0.08);\n				}\n				.bcma-list-title {\n					margin: 0 0 5px;\n					font-size: 13px;\n					font-weight: 700;\n				}\n				.bcma-list-title.added,\n				.bcma-list-ids.added {\n					color: #4ade80;\n				}\n				.bcma-list-title.removed,\n				.bcma-list-ids.removed {\n					color: #f87171;\n				}\n				.bcma-list-ids {\n					display: flex;\n					flex-wrap: wrap;\n					gap: 5px;\n					margin-bottom: 7px;\n					font-size: 12px;\n				}\n				.bcma-list-ids span {\n					padding: 1px 5px;\n					border: 1px solid currentColor;\n					border-radius: 4px;\n					opacity: 0.9;\n				}\n				.bcma-list-sync-btn {\n					appearance: none;\n					-webkit-appearance: none;\n					padding: 5px 9px;\n					border: 1px solid currentColor;\n					border-radius: 6px;\n					background: transparent;\n					cursor: pointer;\n					font: 11px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;\n				}\n				.bcma-list-sync-btn.added {\n					color: #4ade80;\n				}\n				.bcma-list-sync-btn.removed {\n					color: #f87171;\n				}\n				.bcma-list-sync-btn:hover {\n					background: rgba(255,255,255,0.08);\n				}\n				.bcma-list-sync-btn:disabled {\n					opacity: 0.35;\n					cursor: not-allowed;\n				}\n\n				/* ===== v1.4.6 extension settings sync ===== */\n				.bcma-sync-extension-open {\n					appearance: none;\n					-webkit-appearance: none;\n					width: 100%;\n					margin: 0 0 8px;\n					padding: 7px 9px;\n					border: 1px solid #f87171;\n					border-radius: 7px;\n					background: #3a1d20;\n					color: #f87171;\n					cursor: pointer;\n					font: 12px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;\n				}\n				.bcma-sync-extension-open:hover {\n					background: #4a2428;\n					color: #fecaca;\n				}\n				.bcma-sync-extension-open:disabled {\n					opacity: 0.4;\n					cursor: not-allowed;\n				}\n				#bcma-extension-confirm-overlay,\n				#bcma-extension-sync-overlay {\n					position: fixed;\n					inset: 0;\n					z-index: 2147483647;\n					display: grid;\n					place-items: center;\n					background: rgba(0,0,0,0.6);\n					pointer-events: auto;\n				}\n				#bcma-extension-confirm-overlay[hidden],\n				#bcma-extension-sync-overlay[hidden] {\n					display: none;\n				}\n				#bcma-extension-confirm-panel {\n					width: 480px;\n					max-width: calc(100vw - 24px);\n					box-sizing: border-box;\n					padding: 16px;\n					border: 1px solid rgba(248,113,113,0.7);\n					border-radius: 12px;\n					background: rgba(20,0,0,0.95);\n					box-shadow: 0 10px 40px rgba(0,0,0,0.6);\n					color: #fff;\n					font: 13px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif;\n				}\n				.bcma-extension-confirm-text {\n					margin: 0 0 4px;\n					color: #fca5a5;\n				}\n				#bcma-extension-sync-panel {\n					width: 660px;\n					max-width: calc(100vw - 24px);\n					max-height: calc(100vh - 24px);\n					display: flex;\n					flex-direction: column;\n					box-sizing: border-box;\n					padding: 10px 12px 12px;\n					border: 1px solid rgba(248,113,113,0.7);\n					border-radius: 12px;\n					background: rgba(0,0,0,0.94);\n					box-shadow: 0 10px 40px rgba(0,0,0,0.6);\n					backdrop-filter: blur(8px);\n					color: #fff;\n					font: 12px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;\n				}\n				.bcma-extension-warning {\n					margin: 2px 0 8px;\n					padding: 6px 8px;\n					border: 1px solid rgba(248,113,113,0.45);\n					border-radius: 6px;\n					background: rgba(248,113,113,0.08);\n					color: #fca5a5;\n					font-size: 11px;\n					line-height: 1.4;\n				}\n				.bcma-sync-action.danger {\n					border-color: #f87171;\n					background: #3a1d20;\n					color: #fca5a5;\n				}\n\n				/* ===== v1.4.7 toolbar sizing ===== */\n				.bcma-add {\n					margin: 8px 0 0;\n					align-self: flex-start;\n				}\n				#bcma-settings {\n					display: grid;\n					place-items: center;\n					width: 32px;\n					height: 20px;\n					font-size: 16px;\n					line-height: 1;\n				}\n\n				/* ===== v1.5.0 history restore ===== */\n				.bcma-settings-check-row {\n					display: flex;\n					align-items: center;\n					flex-wrap: wrap;\n					gap: 6px 14px;\n					margin-bottom: 12px;\n				}\n				.bcma-settings-check-row .bcma-settings-check {\n					margin-bottom: 0;\n				}\n				.bcma-broadcast-privacy {\n					margin-top: 10px;\n					padding-top: 8px;\n					border-top: 1px solid rgba(255,255,255,0.1);\n					color: #f87171;\n					font-size: 11px;\n					line-height: 1.4;\n				}\n				#bcma-history-overlay {\n					position: fixed;\n					inset: 0;\n					z-index: 2147483647;\n					display: grid;\n					place-items: center;\n					background: rgba(0,0,0,0.55);\n					pointer-events: auto;\n				}\n				#bcma-history-overlay[hidden] {\n					display: none;\n				}\n				#bcma-history-panel {\n					width: 360px;\n					max-width: calc(100vw - 24px);\n					box-sizing: border-box;\n					padding: 14px 16px 16px;\n					border: 1px solid rgba(255,255,255,0.18);\n					border-radius: 12px;\n					background: rgba(0,0,0,0.94);\n					box-shadow: 0 10px 40px rgba(0,0,0,0.6);\n					backdrop-filter: blur(8px);\n					color: #fff;\n					font: 13px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;\n				}\n				.bcma-history-title {\n					margin: 0 0 4px;\n					font-size: 16px;\n					font-weight: 700;\n				}\n				.bcma-history-account {\n					margin-bottom: 8px;\n					color: #93c5fd;\n					font-size: 12px;\n				}\n				.bcma-history-text {\n					margin: 0 0 12px;\n					color: #e5e7eb;\n				}\n				.bcma-history-actions {\n					display: flex;\n					justify-content: flex-end;\n					flex-wrap: wrap;\n					gap: 7px;\n				}\n				.bcma-history-btn {\n					appearance: none;\n					-webkit-appearance: none;\n					padding: 7px 12px;\n					border: 1px solid #60a5fa;\n					border-radius: 7px;\n					background: #1e3a5f;\n					color: #fff;\n					cursor: pointer;\n					font: 12px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;\n				}\n				.bcma-history-btn:hover {\n					background: #264b78;\n				}\n				.bcma-history-btn.cancel {\n					border-color: rgba(255,255,255,0.2);\n					background: #2a2d34;\n					color: #e5e7eb;\n				}\n				.bcma-history-btn.cancel:hover {\n					background: #3a3f49;\n				}\n';

  // src/parent/toolbar.js
  function createToolbar({ state, feed, handlers }) {
    function injectStyles() {
      if (document.getElementById("bcma-style")) return;
      const style = document.createElement("style");
      style.id = "bcma-style";
      style.textContent = styles_default;
      (document.head || document.documentElement).appendChild(style);
    }
    function setupDrag(bar) {
      const handle = bar.querySelector("#bcma-drag");
      let drag = null;
      handle.addEventListener("pointerdown", (event) => {
        event.preventDefault();
        const rect = bar.getBoundingClientRect();
        drag = {
          dx: event.clientX - rect.left,
          dy: event.clientY - rect.top,
          pointerId: event.pointerId
        };
        handle.setPointerCapture(event.pointerId);
      });
      handle.addEventListener("pointermove", (event) => {
        if (!drag) return;
        const maxLeft = Math.max(0, window.innerWidth - bar.offsetWidth);
        const maxTop = Math.max(0, window.innerHeight - bar.offsetHeight);
        const left = Math.max(0, Math.min(maxLeft, event.clientX - drag.dx));
        const top = Math.max(0, Math.min(maxTop, event.clientY - drag.dy));
        bar.style.left = `${left}px`;
        bar.style.top = `${top}px`;
        bar.style.transform = "none";
      });
      handle.addEventListener("pointercancel", () => {
        drag = null;
      });
      handle.addEventListener("pointerup", (event) => {
        if (!drag) return;
        drag = null;
        try {
          handle.releasePointerCapture(event.pointerId);
        } catch {
        }
        try {
          localStorage.setItem("bcma.pos", JSON.stringify({ left: bar.style.left, top: bar.style.top }));
        } catch {
        }
      });
    }
    function updateBarToggle() {
      const bar = state.toolbar;
      if (!bar) return;
      const toggle = bar.querySelector("#bcma-bar-toggle");
      if (!toggle) return;
      const collapsed = bar.classList.contains("collapsed");
      const count = state.accounts?.length || 0;
      toggle.textContent = collapsed ? `\u203A ${count}` : "\u2039";
      toggle.title = collapsed ? `\u5C55\u5F00\u8D26\u53F7\u680F\uFF08${count} \u4E2A\u8D26\u53F7\uFF09` : "\u6536\u8D77\u8D26\u53F7\u680F";
      toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
    }
    function setCollapsed(collapsed, persist = true) {
      const bar = state.toolbar;
      if (!bar) return;
      bar.classList.toggle("collapsed", !!collapsed);
      updateBarToggle();
      if (!collapsed) {
        const rect = bar.getBoundingClientRect();
        if (rect.right > window.innerWidth) {
          bar.style.transform = "none";
          bar.style.left = `${Math.max(0, window.innerWidth - bar.offsetWidth)}px`;
        }
        if (rect.bottom > window.innerHeight) {
          bar.style.top = `${Math.max(0, window.innerHeight - bar.offsetHeight)}px`;
        }
      }
      if (persist) {
        try {
          localStorage.setItem("bcma.barCollapsed", collapsed ? "1" : "0");
        } catch {
        }
      }
    }
    function mount() {
      injectStyles();
      const old = document.getElementById("bcma-bar");
      if (old) old.remove();
      const bar = document.createElement("div");
      bar.id = "bcma-bar";
      bar.innerHTML = '<button id="bcma-bar-toggle" type="button" title="\u6536\u8D77\u8D26\u53F7\u680F" aria-controls="bcma-list" aria-expanded="true">\u2039</button><div id="bcma-drag" title="\u62D6\u52A8\u5DE5\u5177\u680F">\u283F</div><div id="bcma-list"></div><button id="bcma-feed-toggle" type="button" title="\u540E\u53F0\u6D88\u606F" aria-controls="bcma-feed" aria-expanded="false">\u25B8</button><div id="bcma-feed" hidden></div><button id="bcma-settings" type="button" title="\u8BBE\u7F6E">\u2699</button>';
      document.body.appendChild(bar);
      state.toolbar = bar;
      feed.bind(bar.querySelector("#bcma-feed"), bar.querySelector("#bcma-feed-toggle"));
      bar.querySelector("#bcma-settings").addEventListener("click", handlers.onSettings);
      const barToggle = bar.querySelector("#bcma-bar-toggle");
      barToggle.addEventListener("click", (event) => {
        event.stopPropagation();
        setCollapsed(!bar.classList.contains("collapsed"));
      });
      try {
        setCollapsed(localStorage.getItem("bcma.barCollapsed") === "1", false);
      } catch {
      }
      try {
        const saved = JSON.parse(localStorage.getItem("bcma.pos") || "null");
        if (saved && saved.left && saved.top) {
          bar.style.left = saved.left;
          bar.style.top = saved.top;
          bar.style.transform = "none";
          const rect = bar.getBoundingClientRect();
          bar.style.left = `${Math.max(0, Math.min(rect.left, window.innerWidth - rect.width))}px`;
          bar.style.top = `${Math.max(0, Math.min(rect.top, window.innerHeight - rect.height))}px`;
        }
      } catch {
      }
      setupDrag(bar);
    }
    function accountLabel(acc, index) {
      return acc.name || `\u8D26\u53F7 ${index + 1}`;
    }
    function badgeOf(acc) {
      const { whisper, chat, action, activity, emote } = acc.unread;
      const total = whisper + chat + action + activity + emote;
      let cls = "muted";
      if (whisper > 0) cls = "whisper";
      else if (chat > 0 || emote > 0) cls = "chat";
      return {
        total,
        cls,
        title: `\u79C1\u804A/Beep ${whisper} \xB7 \u804A\u5929 ${chat} \xB7 \u8868\u60C5 ${emote} \xB7 \u52A8\u4F5C ${action} \xB7 \u4E92\u52A8 ${activity}`
      };
    }
    function buildAccountEntry(acc, index) {
      const wrap = document.createElement("div");
      wrap.className = "bcma-account " + (acc.online ? "online" : "offline");
      const label = accountLabel(acc, index);
      const close = document.createElement("button");
      close.type = "button";
      close.className = "bcma-close" + (acc.top ? " disabled" : "");
      close.textContent = "\xD7";
      close.title = acc.top ? "\u4E3B\u8D26\u53F7\u662F\u5F53\u524D\u9875\u9762\uFF0C\u65E0\u6CD5\u5355\u72EC\u5173\u95ED" : `\u5173\u95ED ${label} \u7A97\u683C`;
      close.addEventListener("click", (event) => {
        event.stopPropagation();
        if (acc.top) {
          window.alert("\u4E3B\u8D26\u53F7\u662F\u5F53\u524D\u9875\u9762\uFF0C\u65E0\u6CD5\u5355\u72EC\u5173\u95ED\u3002\u8BF7\u5173\u95ED\u6574\u4E2A\u6807\u7B7E\u9875\u3002");
          return;
        }
        handlers.onRemove(acc.key);
      });
      wrap.appendChild(close);
      const icon = document.createElement("div");
      icon.className = "bcma-icon";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "bcma-acc " + (acc.online ? "online" : "offline") + (acc.key === state.activeKey ? " active" : "");
      const status = acc.online ? "\u5728\u7EBF" : acc.loggedIn ? "\u8FDE\u63A5\u65AD\u5F00" : "\u672A\u767B\u5F55";
      button.title = `${label}${acc.member ? ` (#${acc.member})` : ""}
${status}` + (acc.room ? `
\u623F\u95F4\uFF1A${acc.room}` : "") + `
\u5DE6\u952E\u5207\u6362`;
      const avatar = document.createElement("span");
      avatar.className = "bcma-avatar";
      avatar.textContent = String(index + 1);
      button.appendChild(avatar);
      button.addEventListener("click", () => handlers.onSwitch(acc.key));
      icon.appendChild(button);
      const badge = badgeOf(acc);
      const unread = document.createElement("span");
      unread.className = `bcma-unread ${badge.total > 0 ? badge.cls : "empty"}`;
      unread.textContent = badge.total > 99 ? "99+" : String(badge.total);
      unread.title = badge.title;
      icon.appendChild(unread);
      wrap.appendChild(icon);
      const name = document.createElement("span");
      name.className = "bcma-name";
      name.textContent = acc.loggedIn && acc.name ? acc.name : "Empty";
      wrap.appendChild(name);
      if (acc.loggedIn && acc.name && acc.room) {
        const room = document.createElement("span");
        room.className = "bcma-room";
        room.textContent = acc.room;
        wrap.appendChild(room);
      }
      const canFollow = acc.key !== state.activeKey && handlers.canFollow?.(acc);
      const canSwap = acc.key !== state.activeKey && handlers.canSwap?.(acc);
      if (canFollow) {
        const actions = document.createElement("div");
        actions.className = "bcma-room-actions";
        actions.addEventListener("click", (event) => event.stopPropagation());
        const follow = document.createElement("button");
        follow.type = "button";
        follow.className = "bcma-room-action";
        follow.textContent = "\u21AA";
        follow.title = `\u5F53\u524D\u8D26\u53F7\u8FDB\u5165 ${acc.room}`;
        follow.addEventListener("click", (event) => {
          event.stopPropagation();
          handlers.onFollow?.(acc);
        });
        actions.appendChild(follow);
        if (canSwap) {
          const swap = document.createElement("button");
          swap.type = "button";
          swap.className = "bcma-room-action";
          swap.textContent = "\u21C4";
          const active = state.accounts.find((a) => a.key === state.activeKey);
          swap.title = active && !active.inRoom ? `\u524D\u53F0\u8FDB\u5165\u8BE5\u623F\u95F4\uFF0C\u5E76\u8BA9 ${label} \u79BB\u5F00\uFF08\u5F53\u524D\u8D26\u53F7\u5728\u5927\u5385\uFF09` : `\u4EA4\u6362\u4E24\u4E2A\u8D26\u53F7\u7684\u623F\u95F4\uFF1A${acc.room}`;
          swap.addEventListener("click", (event) => {
            event.stopPropagation();
            handlers.onSwap?.(acc);
          });
          actions.appendChild(swap);
        }
        wrap.appendChild(actions);
      }
      return wrap;
    }
    function buildAddButton() {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "bcma-add";
      button.textContent = "+";
      button.title = `\u6DFB\u52A0\u8D26\u53F7\uFF08\u6700\u591A ${MAX_ACCOUNTS} \u4E2A\uFF09`;
      button.addEventListener("click", handlers.onAdd);
      return button;
    }
    function render() {
      if (!state.toolbar) return;
      const list = state.toolbar.querySelector("#bcma-list");
      if (!list) return;
      const frag = document.createDocumentFragment();
      state.accounts.forEach((acc, index) => frag.appendChild(buildAccountEntry(acc, index)));
      frag.appendChild(buildAddButton());
      list.replaceChildren(frag);
      updateBarToggle();
    }
    return { mount, render };
  }

  // src/core/fullscreen.js
  function leaveFullscreen() {
    try {
      const result = document.exitFullscreen && document.exitFullscreen();
      if (result && typeof result.catch === "function") result.catch(() => {
      });
    } catch {
    }
  }

  // src/core/chat.js
  function messageRoom() {
    const info = getAccountInfo();
    return info.room || "\u5927\u5385";
  }
  function currentRoomName() {
    return getAccountInfo().room || "";
  }
  function scrollChatToBottom() {
    if (typeof window.ServerPlayerIsInChatRoom === "function" && !window.ServerPlayerIsInChatRoom()) return;
    const log = document.getElementById("TextAreaChatLog");
    if (!log) return;
    log.scrollTop = log.scrollHeight;
  }

  // src/parent/accounts.js
  function createAccounts({ state, render, configureAccount, afterSwitch, onAccountRemoved, onAccountUpdated }) {
    function createFrame(key) {
      const url = new URL(location.href);
      if (!url.pathname.endsWith("/") && !/\.[^/]+$/.test(url.pathname)) url.pathname += "/";
      url.hash = `${HASH_KEY}=${key}`;
      const frame = document.createElement("iframe");
      frame.className = "bcma-frame";
      frame.title = `BC account ${key}`;
      frame.src = url.href;
      frame.allow = "clipboard-read; clipboard-write; fullscreen";
      frame.setAttribute("allowfullscreen", "");
      frame.style.display = "none";
      document.body.appendChild(frame);
      return frame;
    }
    function postTo(acc, message) {
      if (!acc || !acc.frame) return;
      try {
        acc.frame.contentWindow.postMessage({ channel: CHANNEL, ...message }, "*");
      } catch (err) {
        console.warn("[BC Multi] postTo failed", err);
      }
    }
    function accountLabel(acc, index) {
      return acc.name || `\u8D26\u53F7 ${index + 1}`;
    }
    function applyInfo(acc, info) {
      if (!acc || !info || typeof info !== "object") return;
      if (typeof info.loggedIn === "boolean") acc.loggedIn = info.loggedIn;
      if (typeof info.online === "boolean") acc.online = info.online;
      if (typeof info.name === "string") acc.name = info.name;
      if (typeof info.account === "string") acc.account = info.account;
      if (typeof info.memberNumber === "number") acc.member = info.memberNumber;
      else if (info.memberNumber === null) acc.member = null;
      if (typeof info.inRoom === "boolean") acc.inRoom = info.inRoom;
      if (typeof info.room === "string") acc.room = info.room;
      if (typeof info.roomSpace === "string") acc.roomSpace = info.roomSpace;
      if (typeof info.roomMemberCount === "number") acc.roomMemberCount = info.roomMemberCount;
      onAccountUpdated?.(acc);
    }
    function clearUnread(acc) {
      if (!acc) return;
      acc.unread = emptyUnread();
    }
    function focus(acc) {
      if (!acc) return;
      if (acc.top) {
        const canvas = document.getElementById("MainCanvas");
        if (canvas) canvas.focus();
      } else {
        const win = acc.frame && acc.frame.contentWindow;
        if (win) {
          setTimeout(() => {
            try {
              win.focus();
            } catch {
            }
          }, 0);
        }
      }
    }
    function requestScrollBottom(acc) {
      if (!acc) return;
      setTimeout(() => {
        if (acc.top) {
          scrollChatToBottom();
        } else {
          postTo(acc, { type: MSG.SCROLL_BOTTOM });
        }
      }, 120);
    }
    function switchTo(key) {
      const acc = state.accounts.find((a) => a.key === key);
      if (!acc) return;
      if (state.activeKey === key) {
        clearUnread(acc);
        render();
        focus(acc);
        requestScrollBottom(acc);
        afterSwitch?.();
        return;
      }
      if (!acc.top && document.fullscreenElement) {
        leaveFullscreen();
      }
      state.activeKey = key;
      state.topActive = !!acc.top;
      for (const other of state.accounts) {
        if (other.top) continue;
        other.frame.style.display = other.key === key ? "block" : "none";
        postTo(other, { type: MSG.SET_ACTIVE, active: other.key === key });
      }
      for (const other of state.accounts) configureAccount?.(other);
      clearUnread(acc);
      render();
      focus(acc);
      requestScrollBottom(acc);
      afterSwitch?.();
    }
    function add() {
      if (state.accounts.length >= MAX_ACCOUNTS) {
        window.alert(`\u6700\u591A\u540C\u65F6\u6253\u5F00 ${MAX_ACCOUNTS} \u4E2A\u8D26\u53F7\u3002`);
        return;
      }
      const key = state.nextKey++;
      const frame = createFrame(key);
      const acc = {
        key,
        top: false,
        frame,
        name: "",
        account: "",
        auth: null,
        member: null,
        loggedIn: false,
        online: false,
        inRoom: false,
        room: "",
        roomSpace: "",
        roomMemberCount: 0,
        ready: false,
        unread: emptyUnread()
      };
      state.accounts.push(acc);
      render();
      switchTo(key);
      setTimeout(() => {
        if (!acc.ready && state.accounts.includes(acc)) {
          console.warn(
            `[BC Multi] ${accountLabel(acc, state.accounts.indexOf(acc))} did not report ready after 20s. Check whether the game is blocked from being framed (X-Frame-Options / CSP frame-ancestors).`
          );
        }
      }, 2e4);
    }
    function remove(key) {
      const index = state.accounts.findIndex((a) => a.key === key);
      if (index < 0) return;
      const acc = state.accounts[index];
      if (acc.top) return;
      if (!window.confirm(`\u786E\u8BA4\u5173\u95ED\u300C${accountLabel(acc, index)}\u300D\u7A97\u683C\uFF1F`)) return;
      postTo(acc, { type: MSG.LOG_FLUSH });
      setTimeout(() => {
        try {
          acc.frame.remove();
        } catch {
        }
        state.accounts.splice(index, 1);
        onAccountRemoved?.(key);
        if (state.activeKey === key) {
          switchTo(state.accounts[0].key);
        } else {
          render();
        }
      }, 150);
    }
    function addTop() {
      state.accounts.push({
        key: 1,
        top: true,
        frame: null,
        name: "",
        account: "",
        auth: null,
        member: null,
        loggedIn: false,
        online: false,
        inRoom: false,
        room: "",
        roomSpace: "",
        roomMemberCount: 0,
        ready: true,
        unread: emptyUnread()
      });
    }
    return {
      createFrame,
      postTo,
      applyInfo,
      clearUnread,
      focus,
      requestScrollBottom,
      switchTo,
      add,
      remove,
      addTop
    };
  }

  // src/core/restore-history.js
  var KINDS = /* @__PURE__ */ new Set(["chat", "whisper", "emote", "action", "activity", "system"]);
  var TYPE_BY_KIND = Object.freeze({
    chat: "Chat",
    whisper: "Whisper",
    emote: "Emote",
    action: "Action",
    activity: "Activity",
    system: "ServerMessage"
  });
  var NON_DIALOGUE = /* @__PURE__ */ new Set(["action", "activity", "system"]);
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
      record.text || ""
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
      collapse.textContent = "\u02C5";
      const header2 = doc.createElement("button");
      header2.type = "button";
      header2.className = "chat-room-sep-header";
      holder.append(collapse, header2);
      sep.appendChild(holder);
      collapse.addEventListener("click", () => {
        const collapsed = collapse.getAttribute("aria-expanded") === "false";
        const next = collapsed ? "true" : "false";
        collapse.setAttribute("aria-expanded", next);
        collapse.textContent = collapsed ? "\u02C5" : "\u02C3";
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
      name.textContent = record.name || "\u672A\u77E5";
      if (record.color) name.style.color = record.color;
      if (kind === "whisper") {
        const tag = doc.createElement("span");
        tag.className = "bcma-restored-whisper";
        tag.textContent = "\u6084\u6084\u8BDD ";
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
  function restoreHistory(win, records) {
    const doc = win?.document;
    const chatLog = doc?.getElementById("TextAreaChatLog");
    if (!chatLog || !Array.isArray(records)) return 0;
    const existing = /* @__PURE__ */ new Set();
    for (const node of chatLog.querySelectorAll("[data-bcma-uid]")) {
      if (node.dataset?.bcmaUid) existing.add(node.dataset.bcmaUid);
    }
    const rows = records.filter((record) => record && typeof record === "object").map((record) => ({ ...record, _uid: uidOf(record) })).filter((record) => KINDS.has(record.kind) && !existing.has(record._uid)).sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0));
    if (!rows.length) return 0;
    const groups = [];
    for (const record of rows) {
      const room = String(record.room || "\u672A\u77E5\u623F\u95F4");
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
  function restoreHistoryWhenReady(win, records, attempts = 20) {
    if (restoreHistory(win, records) > 0) return true;
    if (attempts <= 0) return false;
    if (win?.document?.getElementById("TextAreaChatLog")) return false;
    win.setTimeout(() => restoreHistoryWhenReady(win, records, attempts - 1), 250);
    return true;
  }

  // src/parent/history-restore.js
  var KINDS2 = /* @__PURE__ */ new Set(["chat", "whisper", "emote", "action", "activity", "system"]);
  function createHistoryRestore({ state, settings, accounts, logger }) {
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
      panel.setAttribute("aria-label", "\u56DE\u586B\u5386\u53F2\u6D88\u606F");
      const title = document.createElement("h2");
      title.className = "bcma-history-title";
      title.textContent = "\u56DE\u586B\u5386\u53F2\u6D88\u606F";
      accountLabel = document.createElement("div");
      accountLabel.className = "bcma-history-account";
      const text = document.createElement("p");
      text.className = "bcma-history-text";
      text.textContent = "\u662F\u5426\u56DE\u586B\u8BE5\u5E10\u53F7\u7684\u5386\u53F2\u6D88\u606F\uFF1F";
      const actions = document.createElement("div");
      actions.className = "bcma-history-actions";
      const options = [
        ["2\u5C0F\u65F6", 2],
        ["24\u5C0F\u65F6", 24],
        ["\u53D6\u6D88", null]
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
      return `[${index || "?"}-${acc.name || "\u672A\u767B\u5F55"}]`;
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
      const seen = /* @__PURE__ */ new Set();
      for (const record of records) {
        if (!record || typeof record !== "object") continue;
        const uid = typeof record.uid === "string" && record.uid ? record.uid : [record.playerId, record.member, record.ts, record.kind, record.text].join("|");
        if (seen.has(uid)) continue;
        seen.add(uid);
        result.push(record);
      }
      return result.sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0));
    }
    async function restore(acc, hours) {
      if (!acc || !state.accounts.includes(acc)) return;
      const now = Date.now();
      const from = now - hours * 60 * 60 * 1e3;
      const cached = await logger.queryCache(from, now).catch(() => []);
      const records = mergeRecords([...logger.currentRecords(), ...Array.isArray(cached) ? cached : []]).filter((record) => Number(record.playerId) === Number(acc.member)).filter((record) => KINDS2.has(record.kind)).filter((record) => {
        const ts = Number(record.ts);
        return !Number.isFinite(ts) || ts >= from && ts <= now;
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

  // src/core/messages.js
  function classifyMessage(data) {
    if (!data || typeof data.Type !== "string") return null;
    switch (data.Type) {
      case "Whisper":
        return "whisper";
      case "Chat":
        return "chat";
      case "Action":
        return "action";
      case "Activity":
        return "activity";
      case "Emote":
        return "emote";
      case "ServerMessage":
        return "system";
      default:
        return null;
    }
  }
  function isUnreadKind(kind) {
    return kind === "whisper" || kind === "chat" || kind === "action" || kind === "activity" || kind === "emote";
  }
  function isIncoming(data, player) {
    if (!data || typeof data !== "object") return false;
    const self = player && player.MemberNumber;
    const sender = typeof data.Sender === "number" ? data.Sender : Number(data.Sender);
    const target = typeof data.Target === "number" ? data.Target : null;
    if (Number.isFinite(sender) && typeof self === "number" && sender === self) {
      return false;
    }
    if (data.Type === "Whisper" && target !== null && typeof self === "number" && target !== self) {
      return false;
    }
    return true;
  }
  function messageId(data) {
    if (!Array.isArray(data.Dictionary)) return null;
    for (const entry of data.Dictionary) {
      if (entry && typeof entry === "object" && typeof entry.MsgId === "string") {
        return entry.MsgId;
      }
    }
    return null;
  }
  function stripFeedNoise(text) {
    let result = String(text ?? "").trim();
    while (true) {
      const before = result;
      result = result.replace(
        /^\s*[\[(]?\d{4}[-/]\d{1,2}[-/]\d{1,2}[ T]\d{1,2}:\d{2}(?::\d{2})?[\])]?\s*[-–—:·]?\s*/,
        ""
      ).replace(
        /^\s*[\[(]?\d{1,2}:\d{2}(?::\d{2})?[\])]?\s*[-–—:·]?\s*/,
        ""
      ).replace(
        /^\s*(?:#\s*\d+|ID\s*[:：]?\s*\d+|\[\s*#?\d+\s*\]|\(\s*#?\d+\s*\))\s*[-–—:·]?\s*/i,
        ""
      ).trim();
      if (result === before) break;
    }
    return result;
  }
  function formatDisplayMessage(kind, msg, wrapAction = true) {
    let text = String(msg ?? "");
    if (typeof window.CommonCensor === "function") {
      try {
        text = window.CommonCensor(text);
      } catch {
      }
    }
    if (text === "\xB6\xB6\xB6") return null;
    text = stripFeedNoise(text);
    if (!text) return null;
    if (wrapAction && (kind === "action" || kind === "activity")) text = `(${text})`;
    return text;
  }
  function formatEmoteBody(msg) {
    let text = String(msg ?? "");
    if (text.startsWith("*")) text = text.slice(1);
    text = formatDisplayMessage("chat", text, false);
    return text ? `*${text}*` : null;
  }
  function formatEmoteMessage(msg) {
    return formatEmoteBody(msg);
  }
  function extractOriginalMessage(data, metadata, kind, msg, sender) {
    let raw = typeof metadata?.OriginalMsg === "string" && metadata.OriginalMsg.trim() ? metadata.OriginalMsg : "";
    if (!raw && Array.isArray(data?.Dictionary)) {
      const entry = data.Dictionary.find((item) => item && Array.isArray(item.Effects) && typeof item.Original === "string" && item.Original.trim() !== "");
      raw = entry?.Original || "";
    }
    if (!raw) return "";
    if (raw !== metadata?.OriginalMsg) {
      try {
        const extracted = window.ChatRoomMessageRunExtractors?.(data, sender);
        const substitutions = extracted?.substitutions;
        if (Array.isArray(substitutions) && typeof window.CommonStringSubstitute === "function") {
          raw = window.CommonStringSubstitute(raw, substitutions);
        }
      } catch {
      }
    }
    const original = formatDisplayMessage(kind, raw);
    if (!original) return "";
    const current = formatDisplayMessage(kind, msg);
    if (!current || original === current) return "";
    return original;
  }
  function displayNameOf(sender) {
    if (!sender) return "";
    try {
      if (typeof window.CharacterNickname === "function") {
        const nick = window.CharacterNickname(sender);
        if (typeof nick === "string" && nick.trim()) return nick.trim();
      }
    } catch {
    }
    if (typeof sender.Nickname === "string" && sender.Nickname.trim()) return sender.Nickname.trim();
    if (typeof sender.Name === "string" && sender.Name.trim()) return sender.Name.trim();
    if (typeof sender.MemberNumber === "number") return `#${sender.MemberNumber}`;
    return "";
  }
  function handleDisplayMessage(data, sender, msg, metadata, seen, report) {
    const kind = classifyMessage(data);
    if (!kind || !isUnreadKind(kind)) return;
    if (!isIncoming(data, window.Player)) return;
    const id = metadata && typeof metadata.MsgId === "string" && metadata.MsgId || messageId(data);
    if (id) {
      if (seen.has(id)) return;
      seen.add(id);
      if (seen.size > 2e3) seen.clear();
    }
    let text = kind === "emote" ? formatEmoteMessage(msg, sender) : formatDisplayMessage(kind, msg);
    if (!text) return;
    if (kind === "chat" || kind === "whisper") {
      const speaker = displayNameOf(sender);
      if (speaker) text = `${speaker}: ${text}`;
    }
    report(kind, text, messageRoom(), id, Number(data?.Sender) || 0);
  }

  // src/core/room.js
  function sameRoom(a, b) {
    const left = String(a || "").trim();
    const right = String(b || "").trim();
    return left !== "" && right !== "" && left === right;
  }
  function isSameRoomChatOrAction(kind, room, activeRoom) {
    return (kind === "chat" || kind === "emote" || kind === "action" || kind === "activity") && sameRoom(room, activeRoom);
  }

  // src/parent/bridge.js
  function createParentBridge({ state, accounts, feed, scheduleRender, configureAccount, logger, roomCoordinator, broadcastController }) {
    function listen() {
      window.addEventListener("message", (event) => {
        const data = event.data;
        if (!data || data.channel !== CHANNEL) return;
        const acc = state.accounts.find((a) => a.frame && a.frame.contentWindow === event.source);
        if (!acc) return;
        if (roomCoordinator?.handleMessage(acc, data)) return;
        switch (data.type) {
          case MSG.READY: {
            acc.ready = true;
            accounts.applyInfo(acc, data);
            accounts.clearUnread(acc);
            configureAccount?.(acc);
            accounts.postTo(acc, { type: MSG.SET_ACTIVE, active: acc.key === state.activeKey });
            if (acc.key === state.activeKey) {
              accounts.requestScrollBottom(acc);
              feed.render();
            }
            scheduleRender();
            break;
          }
          case MSG.ACCOUNT: {
            accounts.applyInfo(acc, data);
            if (acc.key === state.activeKey) feed.render();
            scheduleRender();
            break;
          }
          case MSG.NAME: {
            accounts.applyInfo(acc, data);
            scheduleRender();
            break;
          }
          case MSG.BROADCAST_SOURCE: {
            broadcastController?.handleSource(acc.key, data);
            break;
          }
          case MSG.UNREAD: {
            if (acc.key === state.activeKey) break;
            if (!isUnreadKind(data.kind)) break;
            const active = state.accounts.find((a) => a.key === state.activeKey);
            if (isSameRoomChatOrAction(data.kind, data.room, active?.room)) break;
            acc.unread[data.kind] += 1;
            feed.push(data.room, data.text, {
              kind: data.kind,
              accountKey: acc.key,
              id: data.id,
              sender: data.sender
            });
            scheduleRender();
            break;
          }
          case MSG.SWITCH_REQUEST: {
            if (!Number.isInteger(data.index)) break;
            const target = state.accounts[data.index - 1];
            if (target) accounts.switchTo(target.key);
            break;
          }
          case MSG.CREDENTIAL_REQUEST: {
            const account = normalizeAccountName(data.account);
            if (!account || acc.account && account !== normalizeAccountName(acc.account)) {
              accounts.postTo(acc, {
                type: MSG.CREDENTIAL,
                reqId: data.reqId,
                password: null,
                reason: "mismatch"
              });
              break;
            }
            if (Date.now() < state.pausedUntil) {
              accounts.postTo(acc, {
                type: MSG.CREDENTIAL,
                reqId: data.reqId,
                password: null,
                reason: "paused",
                retryIn: state.pausedUntil - Date.now() + 1e3
              });
              break;
            }
            const password = state.credentials.get(account) || null;
            accounts.postTo(acc, {
              type: MSG.CREDENTIAL,
              reqId: data.reqId,
              password,
              reason: password ? void 0 : "missing"
            });
            break;
          }
          case MSG.CREDENTIAL_SAVE: {
            const account = normalizeAccountName(data.account);
            const password = typeof data.password === "string" ? data.password : "";
            if (!account || !password) break;
            state.credentials.set(account, password);
            acc.account = account;
            scheduleRender();
            break;
          }
          case MSG.AUTH: {
            acc.auth = {
              phase: typeof data.phase === "string" ? data.phase : "idle",
              reason: typeof data.reason === "string" ? data.reason : "",
              attempts: Number(data.attempts) || 0
            };
            if (acc.auth.phase === "idle") state.pausedUntil = 0;
            scheduleRender();
            break;
          }
          case MSG.RATE_LIMITED: {
            state.pausedUntil = Date.now() + RC.GLOBAL_PAUSE_MS + Math.random() * RC.GLOBAL_PAUSE_JITTER_MS;
            break;
          }
          case MSG.LOG_BATCH: {
            logger?.ingest(data.records, acc.account, acc.member, acc.name);
            break;
          }
          case MSG.ALIVE: {
            acc.lastAlive = Date.now();
            break;
          }
          case MSG.ERROR: {
            console.warn(`[BC Multi] ${acc.name}:`, data.message);
            break;
          }
          default:
            break;
        }
      });
    }
    return { listen };
  }

  // src/core/async.js
  function waitFor(getter, timeout = 3e4) {
    return new Promise((resolve, reject) => {
      const started = Date.now();
      (function poll() {
        try {
          const value = getter();
          if (value) return resolve(value);
        } catch {
        }
        if (Date.now() - started > timeout) return reject(new Error("waitFor timeout"));
        setTimeout(poll, 100);
      })();
    });
  }

  // src/core/beep.js
  function parseBeepMessage(raw) {
    try {
      return typeof window.FriendListBeepParseMessage === "function" ? window.FriendListBeepParseMessage(raw ?? "") : null;
    } catch {
      return null;
    }
  }
  function isChatBeep(data) {
    if (!data || typeof data !== "object") return false;
    if (data.BeepType) return false;
    if (typeof data.Message !== "string" || data.Message.trim() === "") return false;
    const member = Number(data.MemberNumber);
    return Number.isFinite(member) && member > 0;
  }
  function isReactionBeep(data) {
    const parsed = parseBeepMessage(data && data.Message);
    return !!parsed && parsed.metadata?.messageType === "Reaction";
  }
  function isRecordableBeep(data) {
    return isChatBeep(data) && !isReactionBeep(data);
  }
  function countBeep(data, seen, report) {
    if (!isRecordableBeep(data)) return;
    const parsed = parseBeepMessage(data.Message);
    const id = parsed && parsed.metadata && parsed.metadata.messageId;
    if (typeof id === "string" && id) {
      if (seen.has(id)) return;
      seen.add(id);
      if (seen.size > 2e3) seen.clear();
    }
    report("whisper", data);
  }
  function beepText(data) {
    const parsed = parseBeepMessage(data && data.Message);
    const text = parsed && typeof parsed.text === "string" ? parsed.text.trim() : data && typeof data.Message === "string" ? data.Message.trim() : "";
    return stripFeedNoise(text) || "(Beep)";
  }
  function beepSpeaker(data) {
    const name = typeof data?.MemberName === "string" ? data.MemberName.trim() : "";
    const member = Number(data?.MemberNumber) || 0;
    if (name && member) return `${name} #${member}`;
    if (name) return name;
    if (member) return `#${member}`;
    return "";
  }
  function beepPreviewText(data) {
    const speaker = beepSpeaker(data);
    const text = beepText(data);
    return speaker ? `${speaker}: ${text}` : text;
  }

  // src/core/display-hook.js
  function installMessageDisplayHook(handler) {
    if (typeof window.ChatRoomRegisterMessageHandler !== "function") return false;
    window.__BCMultiDisplayHandler = handler;
    if (!window.__BCMultiDisplayHandlerInstalled) {
      window.__BCMultiDisplayHandlerInstalled = true;
      window.ChatRoomRegisterMessageHandler({
        Description: "BC Multi-Account background feed",
        Priority: 499,
        Callback: (data, sender, msg, metadata) => {
          try {
            window.__BCMultiDisplayHandler?.(data, sender, msg, metadata);
          } catch (err) {
            console.warn("[BC Multi] display handler failed", err);
          }
          return false;
        }
      });
    }
    return true;
  }

  // src/core/mod-sdk.js
  function hookPresence(mod, publish) {
    for (const name of ["ServerConnect", "ServerDisconnect"]) {
      if (typeof window[name] !== "function") continue;
      mod.hookFunction(name, 5, (args, next) => {
        const result = next(args);
        setTimeout(() => {
          try {
            publish();
          } catch {
          }
        }, 0);
        return result;
      });
    }
  }
  function hookAuthInfo(mod, publish) {
    if (typeof window.LoginResponse !== "function") return;
    mod.hookFunction("LoginResponse", 5, (args, next) => {
      const result = next(args);
      setTimeout(() => {
        try {
          publish();
        } catch {
        }
      }, 300);
      return result;
    });
  }
  function hookRoomInfo(mod, publish) {
    if (typeof window.ChatRoomSync === "function") {
      mod.hookFunction("ChatRoomSync", 5, (args, next) => {
        const result = next(args);
        Promise.resolve(result).then(
          () => {
            try {
              publish();
            } catch {
            }
          },
          () => {
            try {
              publish();
            } catch {
            }
          }
        );
        return result;
      });
    }
    if (typeof window.ChatRoomLeave === "function") {
      mod.hookFunction("ChatRoomLeave", 5, (args, next) => {
        const result = next(args);
        setTimeout(() => {
          try {
            publish();
          } catch {
          }
        }, 0);
        return result;
      });
    }
  }

  // src/core/log-batcher.js
  function createLogBatcher(sendBatch, { batchSize = 32, interval = 250, maxQueue = 512 } = {}) {
    let queue = [];
    let timer = null;
    function flush() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (queue.length === 0) return;
      const batch = queue;
      queue = [];
      try {
        sendBatch(batch);
      } catch (err) {
        console.warn("[BC Multi] log batch failed", err);
      }
    }
    function push(record) {
      if (!record) return;
      queue.push(record);
      if (queue.length > maxQueue) queue.splice(0, queue.length - maxQueue);
      if (queue.length >= batchSize) {
        flush();
        return;
      }
      if (timer === null) {
        timer = setTimeout(() => {
          timer = null;
          flush();
        }, interval);
      }
    }
    return { push, flush };
  }

  // src/core/log-record.js
  function dayKey(ts) {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
  function fnv1a(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h.toString(36);
  }
  function makeRecord({ data, sender, msg, metadata, room, player, maxChars = 8e3, now = Date.now() }) {
    const kind = classifyMessage(data);
    if (!kind) return null;
    const text = kind === "emote" ? formatEmoteMessage(msg, sender) : formatDisplayMessage(kind, msg);
    if (!text) return null;
    const member = Number(sender?.MemberNumber) || 0;
    const playerId = Number(player?.MemberNumber) || 0;
    const self = playerId === member && member !== 0;
    const msgid = metadata?.MsgId || messageId(data);
    const body = text.slice(0, maxChars);
    const original = extractOriginalMessage(data, metadata, kind, msg, sender);
    return {
      // Include the receiving PlayerID so the same room message is stored once
      // per account instead of being overwritten by another recipient.
      uid: msgid ? `${playerId}|${member}|${msgid}` : `${playerId}|${member}|${fnv1a(body)}|${Math.floor(now / 1e3)}`,
      member,
      name: displayNameOf(sender),
      self,
      account: "",
      playerId,
      playerName: typeof player?.Name === "string" ? player.Name : "",
      color: typeof sender?.LabelColor === "string" ? sender.LabelColor : "",
      kind,
      // New in v1.1.3: whispers keep the room the receiving player was in.
      room: room || "",
      target: typeof data?.Target === "number" ? data.Target : null,
      text: body,
      ...original ? { original: original.slice(0, maxChars) } : {},
      ts: now,
      day: dayKey(now),
      direction: self ? "out" : "in"
    };
  }
  function makeBeepRecord({ data, player, maxChars = 8e3, now = Date.now() }) {
    if (!data || typeof data !== "object") return null;
    const text = beepText(data).slice(0, maxChars);
    if (!text) return null;
    const member = Number(data.MemberNumber) || 0;
    const playerId = Number(player?.MemberNumber) || 0;
    const parsed = parseBeepMessage(data.Message);
    const msgid = parsed?.metadata?.messageId;
    return {
      uid: msgid ? `${playerId}|${member}|${msgid}` : `${playerId}|${member}|${fnv1a(text)}|${Math.floor(now / 1e3)}`,
      member,
      name: typeof data.MemberName === "string" ? data.MemberName : "",
      self: false,
      account: "",
      playerId,
      playerName: typeof player?.Name === "string" ? player.Name : "",
      color: "",
      kind: "beep",
      room: "",
      target: null,
      text,
      ts: now,
      day: dayKey(now),
      direction: "in"
    };
  }
  function makeOutgoingBeepRecord({ target, msg, player, maxChars = 8e3, now = Date.now() }) {
    const member = Number(target) || 0;
    if (member <= 0) return null;
    if (typeof msg !== "string" || msg.trim() === "") return null;
    const text = beepText({ Message: msg }).slice(0, maxChars);
    if (!text) return null;
    const playerId = Number(player?.MemberNumber) || 0;
    const parsed = parseBeepMessage(msg);
    const msgid = parsed?.metadata?.messageId;
    const friendName = player?.FriendNames && typeof player.FriendNames.get === "function" ? player.FriendNames.get(member) : "";
    return {
      uid: msgid ? `${playerId}|${member}|${msgid}` : `${playerId}|${member}|${fnv1a(text)}|${Math.floor(now / 1e3)}`,
      member,
      name: typeof friendName === "string" && friendName ? friendName : `#${member}`,
      self: true,
      account: "",
      playerId,
      playerName: typeof player?.Name === "string" ? player.Name : "",
      color: typeof player?.LabelColor === "string" ? player.LabelColor : "",
      kind: "beep",
      room: "",
      target: member,
      text,
      ts: now,
      day: dayKey(now),
      direction: "out"
    };
  }

  // src/core/broadcast.js
  var BROADCAST_TAG = "BCMBroadcast";
  var MAX_FORWARD_CHARS = 2e3;
  var TARGETED_SEND_TTL = 8e3;
  var targetedSends = [];
  var debugEvents = [];
  var DEBUG_EVENT_LIMIT = 100;
  function debugData(data) {
    if (!data || typeof data !== "object") return null;
    return {
      type: data.Type,
      sender: data.Sender,
      target: data.Target,
      targetPresent: Object.prototype.hasOwnProperty.call(data, "Target"),
      content: typeof data.Content === "string" ? data.Content.slice(0, 300) : data.Content,
      dictionary: Array.isArray(data.Dictionary) ? data.Dictionary.slice(0, 8).map((entry) => {
        if (!entry || typeof entry !== "object") return entry;
        const copy = { ...entry };
        if (typeof copy.Text === "string") copy.Text = copy.Text.slice(0, 300);
        return copy;
      }) : void 0
    };
  }
  function pushDebug(entry) {
    debugEvents.push({ at: Date.now(), ...entry });
    while (debugEvents.length > DEBUG_EVENT_LIMIT) debugEvents.shift();
  }
  function rememberTargetedSend(message, data) {
    if (message !== "ChatRoomChat" || !data || typeof data.Content !== "string") return;
    if (data.Target === null || data.Target === void 0) return;
    const now = Date.now();
    targetedSends.push({
      type: data.Type,
      content: data.Content,
      at: now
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
      target: data.Target
    });
  }
  function isTargetedEcho(data) {
    if (!data || typeof data.Content !== "string") return false;
    const self = Number(window.Player?.MemberNumber) || 0;
    if (self === 0 || Number(data.Sender) !== self) return false;
    const now = Date.now();
    return targetedSends.some((entry) => entry.type === data.Type && entry.content === data.Content && now - entry.at <= TARGETED_SEND_TTL);
  }
  function hasBroadcastMarker(data) {
    return Array.isArray(data?.Dictionary) && data.Dictionary.some((entry) => entry && entry.Tag === BROADCAST_TAG);
  }
  function broadcastDictionary(text) {
    return [
      // BC special-cases the literal "Beep" action as a mod placeholder and
      // substitutes its text before Action translation, avoiding Interface.csv.
      { Tag: "Beep", Text: text },
      { Tag: BROADCAST_TAG, Version: 1 }
    ];
  }
  function makeBroadcastSource(data, sender, msg, room, metadata) {
    let source = null;
    let reason = "";
    const targetPresent = Object.prototype.hasOwnProperty.call(data || {}, "Target");
    const target = data?.Target;
    const marker = hasBroadcastMarker(data);
    const targetedEcho = isTargetedEcho(data);
    const kind = classifyMessage(data);
    const self = Number(window.Player?.MemberNumber) || 0;
    const fromSelf = self !== 0 && Number(data?.Sender) === self;
    const ownTargeted = fromSelf && targetPresent && target !== null && target !== void 0;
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
        senderName: displayNameOf(sender)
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
      source
    });
    return source;
  }
  function broadcastDebugSnapshot() {
    return {
      now: Date.now(),
      player: Number(window.Player?.MemberNumber) || 0,
      targetedSends: targetedSends.map((entry) => ({ ...entry })),
      events: debugEvents.map((entry) => ({ ...entry }))
    };
  }
  function installBroadcastDebug() {
    if (typeof window === "undefined") return;
    window.__BCMA_BROADCAST_DEBUG__ = {
      snapshot: () => JSON.parse(JSON.stringify(broadcastDebugSnapshot())),
      clear: () => {
        debugEvents.length = 0;
        targetedSends.length = 0;
      }
    };
  }
  function buildBroadcastText(payload) {
    if (!payload || payload.kind !== "chat" && payload.kind !== "action" && payload.kind !== "activity" && payload.kind !== "emote") {
      return "";
    }
    const room = String(payload.room || "").trim() || "\u672A\u77E5\u623F\u95F4";
    if (payload.kind === "emote") {
      const body2 = formatEmoteBody(payload.msg);
      if (!body2) return "";
      const sender = String(payload.senderName || "").trim() || "\u672A\u77E5";
      return `[${room}] ${sender}: ${body2}`.slice(0, MAX_FORWARD_CHARS);
    }
    const body = formatDisplayMessage(payload.kind, payload.msg, false);
    if (!body) return "";
    let text;
    if (payload.kind === "chat") {
      const sender = String(payload.senderName || "").trim() || "\u672A\u77E5";
      const original = String(payload.original || "").trim();
      text = `[${room}] ${sender}: ${body}`;
      if (original && original !== body) text += ` [${original}]`;
    } else {
      text = `[${room}] ${body}`;
    }
    return text.slice(0, MAX_FORWARD_CHARS);
  }
  function sendBroadcastAction(text, target = null) {
    if (!text || typeof window.ServerSend !== "function" || !window.ChatRoomData) return false;
    try {
      const data = {
        Type: "Action",
        Content: "Beep",
        Dictionary: broadcastDictionary(text)
      };
      if (target !== null && target !== void 0) data.Target = target;
      window.ServerSend("ChatRoomChat", data);
      return true;
    } catch (err) {
      console.warn("[BC Multi] broadcast send failed", err);
      return false;
    }
  }

  // src/parent/top-hooks.js
  async function installTopHooks({ state, feed, scheduleRender, updateInfo, logger, broadcastController }) {
    const topBatcher = createLogBatcher((records) => {
      const top = state.accounts.find((a) => a.top);
      logger?.ingest(records, top?.account, top?.member, top?.name);
    });
    window.addEventListener("beforeunload", () => topBatcher.flush());
    const sdk = await waitFor(() => window.bcModSdk, 2e4).catch(() => null);
    if (!sdk) {
      console.warn("[BC Multi] bcModSdk not found; unread counting for account 1 is disabled");
      return;
    }
    const mod = sdk.registerMod({
      name: "BCMultiAccount",
      fullName: "BC Multi-Account Switcher",
      version: VERSION
    }, { allowReplace: true });
    state.mod = mod;
    hookPresence(mod, () => updateInfo(true));
    hookAuthInfo(mod, () => updateInfo(true));
    hookRoomInfo(mod, () => updateInfo(true));
    function installDisplayCapture() {
      installMessageDisplayHook((data, sender, msg, metadata) => {
        const top = state.accounts.find((a) => a.top);
        const record = makeRecord({
          data,
          sender,
          msg,
          metadata,
          room: currentRoomName(),
          player: window.Player
        });
        if (record) topBatcher.push(record);
        const broadcastSource = makeBroadcastSource(data, sender, msg, currentRoomName(), metadata);
        if (broadcastSource) broadcastController?.handleSource(1, broadcastSource);
        if (state.topActive) return;
        handleDisplayMessage(data, sender, msg, metadata, state.topSeen, (kind, text, room, id, senderId) => {
          if (!top) return;
          const active = state.accounts.find((a) => a.key === state.activeKey);
          if (isSameRoomChatOrAction(kind, room, active?.room)) return;
          top.unread[kind] += 1;
          feed.push(room, text, { kind, accountKey: 1, id, sender: senderId });
          scheduleRender();
        });
      });
    }
    const registerHandler = await waitFor(
      () => typeof window.ChatRoomRegisterMessageHandler === "function" ? window.ChatRoomRegisterMessageHandler : null,
      3e4
    ).catch(() => null);
    if (registerHandler) {
      installDisplayCapture();
    } else {
      console.warn("[BC Multi] ChatRoomRegisterMessageHandler not found; chat unread capture disabled");
    }
    const serverAccountBeep = await waitFor(
      () => typeof window.ServerAccountBeep === "function" ? window.ServerAccountBeep : null,
      3e4
    ).catch(() => null);
    if (serverAccountBeep) {
      mod.hookFunction("ServerAccountBeep", 5, (args, next) => {
        const data = args[0];
        const top = state.accounts.find((a) => a.top);
        if (isRecordableBeep(data)) {
          const record = makeBeepRecord({ data, player: window.Player });
          if (record) topBatcher.push(record);
          if (!state.topActive) {
            countBeep(data, state.topSeen, (kind, beep) => {
              if (!top) return;
              top.unread[kind] += 1;
              feed.push(messageRoom(), beepPreviewText(beep), { kind: "beep", accountKey: 1 });
              scheduleRender();
            });
          }
        }
        return next(args);
      });
    }
    const serverSend = await waitFor(
      () => typeof window.ServerSend === "function" ? window.ServerSend : null,
      3e4
    ).catch(() => null);
    if (serverSend) {
      mod.hookFunction("ServerSend", 5, (args, next) => {
        const [message, data] = args;
        rememberTargetedSend(message, data);
        if (message === "AccountBeep" && isRecordableBeep(data)) {
          const record = makeOutgoingBeepRecord({
            target: data.MemberNumber,
            msg: data.Message,
            player: window.Player
          });
          if (record) topBatcher.push(record);
        }
        return next(args);
      });
    }
    const drawProcess = await waitFor(
      () => typeof window.DrawProcess === "function" ? window.DrawProcess : null,
      3e4
    ).catch(() => null);
    if (drawProcess) {
      mod.hookFunction("DrawProcess", 5, (args, next) => {
        if (!state.topActive) return;
        return next(args);
      });
    }
    return mod;
  }

  // src/parent/settings.js
  var SOUND_MODES = Object.freeze(["all", "notification", "mute"]);
  function defaultSettings() {
    return {
      autoReconnect: true,
      restoreHistory: false,
      sounds: {
        active: "all",
        background: "mute"
      },
      log: {
        enabled: true
      },
      broadcastChannels: []
    };
  }
  function normalizePaneKey(value) {
    const key = Number(value);
    return Number.isInteger(key) && key > 0 ? key : null;
  }
  function normalizeVisibility(item) {
    if (item.visibility === "self" || item.visibility === "public" || item.visibility === "off") {
      return item.visibility;
    }
    return item.enabled === true ? "public" : "off";
  }
  function normalizeBroadcastChannels(value) {
    if (!Array.isArray(value)) return [];
    const channels = [];
    for (const item of value) {
      if (!item || typeof item !== "object") continue;
      const receiveKey = normalizePaneKey(item.receiveKey);
      let sendKey = normalizePaneKey(item.sendKey);
      if (receiveKey && receiveKey === sendKey) sendKey = null;
      channels.push({
        receiveKey,
        sendKey,
        visibility: normalizeVisibility(item)
      });
    }
    return channels;
  }
  function normalizeSoundMode(value, fallback) {
    return SOUND_MODES.includes(value) ? value : fallback;
  }
  function normalizeSettings(raw) {
    const fallback = defaultSettings();
    const data = raw && typeof raw === "object" ? raw : {};
    const sounds = data.sounds && typeof data.sounds === "object" ? data.sounds : {};
    const log = data.log && typeof data.log === "object" ? data.log : {};
    return {
      autoReconnect: typeof data.autoReconnect === "boolean" ? data.autoReconnect : fallback.autoReconnect,
      restoreHistory: typeof data.restoreHistory === "boolean" ? data.restoreHistory : fallback.restoreHistory,
      sounds: {
        active: normalizeSoundMode(sounds.active, fallback.sounds.active),
        background: normalizeSoundMode(sounds.background, fallback.sounds.background)
      },
      log: {
        enabled: typeof log.enabled === "boolean" ? log.enabled : fallback.log.enabled
      },
      broadcastChannels: normalizeBroadcastChannels(data.broadcastChannels)
    };
  }
  function loadSettings() {
    try {
      return normalizeSettings(JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null"));
    } catch {
      return normalizeSettings(null);
    }
  }
  function saveSettings(settings) {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(normalizeSettings(settings)));
    } catch {
    }
  }

  // src/core/settings-sync-i18n.js
  var SETTING_LABELS = Object.freeze({
    ChatSettings: "\u804A\u5929\u8BBE\u7F6E",
    VisualSettings: "\u89C6\u89C9\u8BBE\u7F6E",
    AudioSettings: "\u97F3\u9891\u8BBE\u7F6E",
    GameplaySettings: "\u73A9\u6CD5\u8BBE\u7F6E",
    ArousalSettings: "\u6027\u594B\u8BBE\u7F6E",
    ImmersionSettings: "\u6C89\u6D78\u8BBE\u7F6E",
    RestrictionSettings: "\u675F\u7F1A\u8BBE\u7F6E",
    OnlineSettings: "\u5728\u7EBF\u8BBE\u7F6E",
    GraphicsSettings: "\u663E\u793A\u8BBE\u7F6E",
    NotificationSettings: "\u901A\u77E5\u8BBE\u7F6E",
    GenderSettings: "\u6027\u522B\u8BBE\u7F6E",
    OnlineSharedSettings: "\u5171\u4EAB\u8BBE\u7F6E",
    Other: "\u5176\u4ED6"
  });
  var FIELD_LABELS = Object.freeze({
    ChatSettings: {
      ColorActions: "\u52A8\u4F5C\u67D3\u8272",
      ColorActivities: "\u884C\u52A8\u67D3\u8272",
      ColorEmotes: "\u8868\u60C5\u67D3\u8272",
      ColorNames: "\u59D3\u540D\u67D3\u8272",
      ColorTheme: "\u4E3B\u9898",
      DisplayTimestamps: "\u663E\u793A\u65F6\u95F4\u6233",
      EnterLeave: "\u8FDB\u5165/\u79BB\u5F00\u6D88\u606F\u98CE\u683C",
      FontSize: "\u5B57\u4F53\u5927\u5C0F",
      MemberNumbers: "\u663E\u793A\u6210\u5458\u7F16\u53F7",
      MuStylePoses: "\u4F7F\u7528 : \u4F5C\u4E3A /me \u548C * \u7684\u540C\u4E49\u8BCD",
      ShowActivities: "\u663E\u793A\u4EA4\u4E92\u52A8\u4F5C&\u9AD8\u6F6E",
      ShowAutomaticMessages: "\u663E\u793A\u6240\u6709\u81EA\u52A8\u6D88\u606F",
      ShowBeepChat: "\u5728\u804A\u5929\u4E2D\u663E\u793A\u597D\u53CB\u79C1\u804A\u63D0\u793A",
      ShowChatHelp: "\u7B2C\u4E00\u6B21\u8FDB\u5165\u65F6\u663E\u793A\u5E2E\u52A9",
      ShrinkNonDialogue: "\u7F29\u5C0F\u9664\u5BF9\u8BDD\u5916\u6240\u6709\u4FE1\u606F",
      WhiteSpace: "\u5728\u6D88\u606F\u4E2D\u4FDD\u6301\u7A7A\u767D",
      CensoredWordsList: "\u5C4F\u853D\u8BCD\u5217\u8868",
      CensoredWordsLevel: "\u5C4F\u853D\u65B9\u5F0F",
      PreserveChat: "\u5728\u623F\u95F4\u4E4B\u95F4\u4FDD\u7559\u804A\u5929\u8BB0\u5F55",
      OOCAutoClose: "\u81EA\u52A8\u5173\u95EDOOC\u6D88\u606F",
      DisableReplies: "\u7981\u7528\u56DE\u590D\u529F\u80FD",
      ShowFriendRequestMessages: "\u663E\u793A\u597D\u53CB\u8BF7\u6C42\u6D88\u606F"
    },
    VisualSettings: {
      ForceFullHeight: "\u4EE5\u6700\u5927\u8EAB\u9AD8\u663E\u793A\u6240\u6709\u89D2\u8272",
      UseCharacterInPreviews: "\u5728\u9884\u89C8\u4E2D\u4F7F\u7528\u89D2\u8272\u5F62\u8C61",
      ShowCharactersInWardrobe: "\u8863\u67DC\u4E2D\u663E\u793A\u89D2\u8272\u9884\u89C8",
      MainHallBackground: "\u4E3B\u5927\u5385\u80CC\u666F",
      PrivateRoomBackground: "\u79C1\u4EBA\u623F\u95F4\u80CC\u666F"
    },
    AudioSettings: {
      Volume: "\u58F0\u97F3\u97F3\u91CF",
      MusicVolume: "\u97F3\u4E50\u97F3\u91CF",
      PlayItem: "\u64AD\u653E\u804A\u5929\u5BA4\u5185\u7684\u7269\u54C1\u58F0\u97F3",
      PlayItemPlayerOnly: "\u4EC5\u64AD\u653E\u4E0E\u4F60\u6709\u5173\u7684\u7269\u54C1\u58F0\u97F3",
      Notifications: "\u5141\u8BB8\u597D\u53CB\u79C1\u804A\u540C\u65F6\u53D1\u9001\u901A\u77E5"
    },
    GameplaySettings: {
      SensDepChatLog: "\u611F\u89C9\u5265\u593A\u8BBE\u7F6E",
      BlindDisableExamine: "\u5931\u660E\u65F6\u65E0\u6CD5\u68C0\u67E5",
      DisableAutoRemoveLogin: "\u91CD\u65B0\u767B\u5F55\u65F6\u4FDD\u6301\u6240\u6709\u675F\u7F1A",
      ImmersionLockSetting: "\u88AB\u675F\u7F1A\u65F6\u9501\u5B9A\u672C\u83DC\u5355",
      EnableSafeword: "\u5141\u8BB8\u4F7F\u7528\u5B89\u5168\u8BCD",
      DisableAutoMaid: "\u88AB\u675F\u7F1A\u65F6\u5973\u4EC6\u4F1A\u81EA\u52A8\u524D\u6765\u6551\u63F4",
      OfflineLockedRestrained: "\u88AB\u675F\u7F1A\u65F6\u65E0\u6CD5\u8FDB\u5165\u79C1\u4EBA\u623F\u95F4"
    },
    ArousalSettings: {
      Active: "\u542F\u7528",
      Visible: "\u91CF\u8868\u53EF\u89C1\u6027",
      ShowOtherMeter: "\u663E\u793A\u5176\u4ED6\u89D2\u8272\u91CF\u8868",
      AffectExpression: "\u5F71\u54CD\u4F60\u7684\u9762\u90E8\u8868\u60C5",
      AffectStutter: "\u8BED\u8A00\u6DF7\u6DC6",
      VFX: "\u6027\u594B\u91CF\u8868\u5916\u89C2",
      VFXVibrator: "\u632F\u52A8\u5C4F\u5E55\u8FC7\u6EE4",
      VFXFilter: "\u6027\u594B\u5C4F\u5E55\u8FC7\u6EE4",
      Progress: "\u6027\u594B\u8FDB\u5EA6",
      ProgressTimer: "\u8FDB\u5EA6\u8BA1\u65F6",
      VibratorLevel: "\u632F\u52A8\u7B49\u7EA7",
      ChangeTime: "\u53D8\u5316\u65F6\u95F4",
      Activity: "\u884C\u52A8\u8BBE\u7F6E",
      Zone: "\u654F\u611F\u533A\u57DF",
      Fetish: "\u7231\u597D\u8BBE\u7F6E",
      OrgasmTimer: "\u9AD8\u6F6E\u8BA1\u65F6",
      OrgasmStage: "\u9AD8\u6F6E\u9636\u6BB5",
      OrgasmCount: "\u9AD8\u6F6E\u6B21\u6570",
      DisableAdvancedVibes: "\u7981\u6B62\u9AD8\u7EA7\u632F\u52A8\u6A21\u5F0F",
      AffectErection: "\u5F71\u54CD\u52C3\u8D77"
    },
    ImmersionSettings: {
      StimulationEvents: "\u88AB\u63D2\u5165\u6216\u88AB\u632F\u52A8\u65F6\u7684\u4E8B\u4EF6",
      ReturnToChatRoom: "\u91CD\u65B0\u767B\u5F55\u65F6\u56DE\u5230\u804A\u5929\u5BA4",
      ReturnToChatRoomAdmin: "\u81EA\u52A8\u91CD\u5EFA\u623F\u95F4",
      ChatRoomMapLeaveOnExit: "\u53EA\u80FD\u5728\u5165\u53E3\u6216\u51FA\u53E3\u9644\u8FD1\u79BB\u5F00\u5730\u56FE",
      SenseDepMessages: "\u9690\u85CF\u4ED6\u4EBA\u6D88\u606F",
      ChatRoomMuffle: "\u5931\u660E\u65F6\u9690\u85CF\u804A\u5929\u5BA4\u540D\u548C\u63CF\u8FF0",
      BlindAdjacent: "\u90E8\u5206\u5931\u660E\u65F6\u9690\u85CF\u4E0D\u4E34\u8FD1\u7684\u89D2\u8272",
      AllowTints: "\u542F\u7528\u7269\u54C1\u67D3\u8272\u6548\u679C",
      ShowUngarbledMessages: "\u5982\u679C\u53EF\u7528\uFF0C\u663E\u793A\u672A\u6DF7\u6DC6\u7684\u6D88\u606F\u5185\u5BB9"
    },
    RestrictionSettings: {
      BypassStruggle: "\u65E0\u89C6\u6323\u624E\u5C0F\u6E38\u620F",
      SlowImmunity: "\u79BB\u5F00\u623F\u95F4\u65F6\u4E0D\u4F1A\u88AB\u51CF\u901F",
      BypassNPCPunishments: "\u4ECE\u804A\u5929\u5BA4\u53EC\u5524\u5973\u4EC6\u65F6\uFF0C\u65E0\u89C6\u60E9\u7F5A",
      NoSpeechGarble: "\u88AB\u585E\u4F4F\u5634\u65F6\uFF0C\u4E0D\u6DF7\u6DC6\u5728\u7EBF\u804A\u5929\u548C\u6084\u6084\u8BDD"
    },
    OnlineSettings: {
      AutoBanBlackList: "\u521B\u5EFA\u623F\u95F4\u65F6\u7981\u6B62\u9ED1\u540D\u5355\u6210\u5458\u8FDB\u5165",
      AutoBanGhostList: "\u521B\u5EFA\u623F\u95F4\u65F6\u7981\u6B62\u65E0\u89C6\u540D\u5355\u6210\u5458\u8FDB\u5165",
      RespondRemoteModListQueries: "\u56DE\u590D /mods remote \u7684 Mod \u5217\u8868\u67E5\u8BE2",
      DisableAnimations: "\u7981\u7528\u5176\u4ED6\u89D2\u8272\u7684\u811A\u672C\u5185\u5BB9",
      SearchFriendsFirst: "\u4EE5\u597D\u53CB\u6570\u91CF\u6392\u5E8F\u804A\u5929\u5BA4",
      SendStatus: "\u53D1\u9001\u4F60\u7684\u72B6\u6001",
      ShowStatus: "\u663E\u793A\u72B6\u6001\u6CE1\u6CE1",
      EnableAfkTimer: "\u95F2\u7F6E5\u5206\u949F\u540E\u663E\u793AAFK\u6C14\u6CE1",
      ShowRoomCustomization: "\u623F\u95F4\u81EA\u5B9A\u4E49",
      FriendListAutoRefresh: "\u81EA\u52A8\u5237\u65B0\u597D\u53CB\u5217\u8868",
      DefaultChatRoomBackground: "\u9ED8\u8BA4\u804A\u5929\u5BA4\u80CC\u666F",
      LockTimerLimit: "\u9501\u5B9A\u65F6\u9650"
    },
    GraphicsSettings: {
      Font: "\u6E38\u620F\u5B57\u4F53",
      InvertRoom: "\u5F53\u88AB\u5012\u540A\u8D77\u6765\u65F6\u5782\u76F4\u7FFB\u8F6C\u623F\u95F4",
      DoBlindFlash: "\u5931\u660E\u540E\u95EA\u5149",
      AnimationQuality: "\u52A8\u753B\u6548\u679C",
      StimulationFlash: "\u53D7\u5230\u7279\u5B9A\u6548\u679C\u65F6\u95EA\u70C1\u5C4F\u5E55",
      SmoothZoom: "\u5E73\u6ED1\u7F29\u653E\u804A\u5929\u5BA4",
      CenterChatrooms: "\u5C45\u4E2D\u804A\u5929\u5BA4\u5185\u89D2\u8272",
      AllowBlur: "\u542F\u7528\u7269\u54C1\u6A21\u7CCA\u6548\u679C",
      ShowFPS: "\u663E\u793A\u5E27\u7387",
      ShowFullscreenButton: "\u663E\u793A\u5168\u5C4F\u6309\u94AE",
      MaxFPS: "\u5E27\u7387\u9650\u5236",
      MaxUnfocusedFPS: "\u5931\u7126\u65F6\u5E27\u7387\u9650\u5236"
    },
    NotificationSettings: {
      Beeps: "\u597D\u53CB\u79C1\u804A",
      ChatMessage: "\u804A\u5929\u5BA4\u6D88\u606F",
      ChatJoin: "\u73A9\u5BB6\u8FDB\u5165\u804A\u5929\u5BA4",
      Disconnect: "\u5931\u53BB\u8FDE\u63A5",
      Larp: "\u4F53\u611F\u5BF9\u6218\u56DE\u5408",
      Test: "\u6D4B\u8BD5\u901A\u77E5"
    },
    GenderSettings: {
      HideShopItems: "\u9690\u85CF\u5546\u5E97\u7684\u6027\u522B\u4E13\u5C5E\u7269\u54C1",
      AutoJoinSearch: "\u81EA\u52A8\u52A0\u5165\u6B64\u7C7B\u578B\u804A\u5929\u5BA4\u533A\u57DF",
      HideTitles: "\u9690\u85CF\u8BBE\u7F6E\u4E2D\u7684\u8FD9\u4E9B\u6807\u9898"
    },
    OnlineSharedSettings: {
      AllowFullWardrobeAccess: "\u5141\u8BB8\u5176\u4ED6\u73A9\u5BB6\u4FEE\u6539\u4F60\u6240\u6709\u5916\u89C2",
      BlockBodyCosplay: "\u7981\u6B62\u5176\u4ED6\u73A9\u5BB6\u66F4\u6539Cosplay\u7269\u54C1",
      AllowPlayerLeashing: "\u88AB\u7275\u5F15\u65F6\u53EF\u4EE5\u88AB\u5E26\u5165\u623F\u95F4",
      AllowRename: "\u4F60\u7684\u4E3B\u4EBA\u53EF\u4EE5\u66F4\u6539\u6216\u9501\u5B9A\u4F60\u7684\u6635\u79F0",
      DisablePickingLocksOnSelf: "\u4F60\u8EAB\u4E0A\u7684\u9501\u65E0\u6CD5\u88AB\u5077\u5077\u6253\u5F00",
      GameVersion: "\u6E38\u620F\u7248\u672C",
      ItemsAffectExpressions: "\u7269\u54C1\u53EF\u4EE5\u5F71\u54CD\u4F60\u7684\u9762\u90E8\u8868\u60C5",
      ScriptPermissions: "\u811A\u672C\u6743\u9650",
      WheelFortune: "\u8F6C\u76D8\u8BBE\u7F6E",
      LockTimerLimit: "\u9501\u5B9A\u65F6\u9650"
    },
    Other: {
      AllowedInteractions: "\u5141\u8BB8\u4E92\u52A8",
      ChatSearchSettings: "\u804A\u5929\u5BA4\u641C\u7D22\u8BBE\u7F6E",
      KeybindingSettings: "\u952E\u4F4D\u914D\u7F6E",
      PermissionItems: "\u7269\u54C1\u6743\u9650"
    }
  });
  var READONLY_FIELDS = /* @__PURE__ */ new Set([
    "ArousalSettings.Progress",
    "ArousalSettings.ProgressTimer",
    "ArousalSettings.VibratorLevel",
    "ArousalSettings.ChangeTime",
    "ArousalSettings.Activity",
    "ArousalSettings.Zone",
    "ArousalSettings.Fetish",
    "ArousalSettings.OrgasmTimer",
    "ArousalSettings.OrgasmStage",
    "ArousalSettings.OrgasmCount",
    "OnlineSharedSettings.GameVersion",
    "Other.PermissionItems"
  ]);
  function settingLabel(setting) {
    return SETTING_LABELS[setting] || setting;
  }
  function fieldLabel(setting, field) {
    return FIELD_LABELS[setting]?.[field] || field;
  }
  function isEditableField(setting, field) {
    if (!FIELD_LABELS[setting]?.[field]) return false;
    return !READONLY_FIELDS.has(`${setting}.${field}`);
  }

  // src/core/list-sync.js
  var LIST_SYNC_FIELDS = Object.freeze([
    { key: "WhiteList", label: "\u767D\u540D\u5355" },
    { key: "BlackList", label: "\u9ED1\u540D\u5355" },
    { key: "GhostList", label: "\u5C4F\u853D\u540D\u5355" }
  ]);
  var LIST_KEYS = new Set(LIST_SYNC_FIELDS.map((item) => item.key));
  function normalizedIds(value) {
    if (!Array.isArray(value)) return [];
    return [...new Set(value.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))].sort((a, b) => a - b);
  }
  function readListSnapshot(win) {
    const player = win?.Player;
    if (!player) return null;
    const snapshot = {};
    for (const { key } of LIST_SYNC_FIELDS) snapshot[key] = normalizedIds(player[key]);
    return snapshot;
  }
  function diffList(reference, target, field) {
    if (!LIST_KEYS.has(field)) return { added: [], removed: [] };
    const left = new Set(normalizedIds(reference?.[field]));
    const right = new Set(normalizedIds(target?.[field]));
    return {
      added: [...left].filter((id) => !right.has(id)).sort((a, b) => a - b),
      removed: [...right].filter((id) => !left.has(id)).sort((a, b) => a - b)
    };
  }
  function applyListDelta(win, field, adding, ids) {
    const player = win?.Player;
    if (!player || !LIST_KEYS.has(field)) return null;
    if (!Array.isArray(player[field])) player[field] = [];
    const list = player[field];
    const self = Number(player.MemberNumber) || 0;
    const values = normalizedIds(ids).filter((id) => id !== self);
    if (!values.length) return readListSnapshot(win);
    let changed = false;
    if (typeof win.ChatRoomListUpdate === "function") {
      for (const id of values) {
        const before = list.length;
        win.ChatRoomListUpdate(list, adding, id, void 0, false);
        if (list.length !== before) changed = true;
      }
    } else {
      const set = new Set(list);
      for (const id of values) {
        if (adding && !set.has(id)) {
          set.add(id);
          changed = true;
        } else if (!adding && set.has(id)) {
          set.delete(id);
          changed = true;
        }
      }
      player[field] = [...set].sort((a, b) => a - b);
    }
    if (changed && typeof win.ServerPlayerRelationsSync === "function") {
      win.ServerPlayerRelationsSync();
    }
    return readListSnapshot(win);
  }

  // src/parent/settings-dialog.js
  var SOUND_OPTIONS = [
    { value: "all", label: "\u6240\u6709\u58F0\u97F3" },
    { value: "notification", label: "\u4EC5\u63D0\u793A\u97F3" },
    { value: "mute", label: "\u9759\u97F3" }
  ];
  var POS_KEY = "bcma.settingsPos";
  function formatBytes(bytes) {
    const value = Number(bytes) || 0;
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
    return `${(value / (1024 * 1024)).toFixed(2)} MB`;
  }
  function formatTime(ts) {
    if (!ts) return "\u6682\u65E0\u7F13\u5B58";
    return new Date(ts).toLocaleString();
  }
  function createSettingsDialog({ settings, onChange, logger, logDialog, getAccounts, quick, sync }) {
    let overlay;
    let panel;
    let generalPane;
    let broadcastPane;
    let quickPane;
    let syncPane;
    let tabBar;
    let channelsList;
    let activeTab = "general";
    let lastBroadcastSignature = "";
    let quickKey = null;
    let quickSelect;
    let quickBody;
    let quickStatus;
    let quickBusy = false;
    let syncRefKey = null;
    let syncTargetKey = null;
    let syncRefSelect;
    let syncTargetSelect;
    let syncOpenButton;
    let syncStatus;
    let syncOverlay;
    let syncBody;
    let syncFooter;
    let syncOneKey;
    let syncCurrent = null;
    const syncListButtons = [];
    let listSyncOverlay;
    let listSyncBody;
    let listSyncTitle;
    let listSyncField = null;
    let syncExtensionButton;
    let extensionConfirmOverlay;
    let extensionOverlay;
    let extensionBody;
    let extensionCurrent = null;
    let autoInput;
    let restoreInput;
    let logEnabledInput;
    let cacheStart;
    let cacheSize;
    const activeRadios = [];
    const backgroundRadios = [];
    const accounts = () => typeof getAccounts === "function" ? getAccounts() : [];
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
    function syncForm() {
      autoInput.checked = !!settings.autoReconnect;
      restoreInput.checked = !!settings.restoreHistory;
      logEnabledInput.checked = settings.log?.enabled !== false;
      for (const { input } of activeRadios) input.checked = input.value === settings.sounds.active;
      for (const { input } of backgroundRadios) input.checked = input.value === settings.sounds.background;
    }
    function emit() {
      syncForm();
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
        cacheSize.textContent = stats.count > 0 ? `${stats.count} \u6761 \xB7 ${formatBytes(stats.bytes)}` : "0 \u6761 \xB7 0 B";
      } catch {
        cacheStart.textContent = "\u8BFB\u53D6\u5931\u8D25";
        cacheSize.textContent = "\u2014";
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
        }
        try {
          localStorage.setItem(POS_KEY, JSON.stringify({ left: panel.style.left, top: panel.style.top }));
        } catch {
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
      return accounts().map((acc, index) => `${acc.key}:${index}:${acc.name || ""}:${acc.room || ""}`).join("|");
    }
    function endpointLabel(acc, index) {
      return `[${index + 1}-${acc.name || "\u7A7A"}-${acc.room || "\u7A7A"}]`;
    }
    function setTab(tab) {
      activeTab = tab === "broadcast" || tab === "quick" || tab === "sync" ? tab : "general";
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
      if (syncPane) syncPane.hidden = activeTab !== "sync";
      if (activeTab === "broadcast") renderChannels();
      if (activeTab === "quick") refreshQuick();
      if (activeTab === "sync") refreshSync();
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
      addOption("", "[\u7A7A]");
      accounts().forEach((acc, index) => {
        if (acc.key === other) return;
        addOption(String(acc.key), endpointLabel(acc, index));
      });
      if (channel[field] && channel[field] === other) channel[field] = null;
      const current = channel[field];
      select.value = current && accounts().some((acc) => acc.key === current) ? String(current) : "";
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
      channel[field] = next;
      emit();
    }
    function syncEndpointSelect(select, channel, side) {
      const field = endpointField(side);
      const other = side === "receive" ? channel.sendKey : channel.receiveKey;
      const list = accounts();
      const valid = /* @__PURE__ */ new Map();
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
      select.value = channel[field] && valid.has(String(channel[field])) ? String(channel[field]) : "";
    }
    function refreshEndpointLabels() {
      if (!channelsList) return;
      const channels = broadcastChannels();
      const rows = [...channelsList.querySelectorAll(".bcma-broadcast-row")];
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
        empty.textContent = "\u6682\u65E0\u901A\u9053";
        channelsList.appendChild(empty);
        return;
      }
      const head = document.createElement("div");
      head.className = "bcma-broadcast-head";
      for (const text of ["\u7F16\u53F7", "\u63A5\u6536", "\u53D1\u9001", "\u53EF\u89C1", ""]) {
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
        receive.append(document.createTextNode("\u4ECE "), endpointSelect(channel, "receive"));
        const send = document.createElement("label");
        send.className = "bcma-broadcast-endpoint";
        send.append(document.createTextNode("\u5230 "), endpointSelect(channel, "send"));
        const visibility = document.createElement("select");
        visibility.className = "bcma-broadcast-select bcma-broadcast-visibility";
        visibility.title = "\u5E7F\u64AD\u6D88\u606F\u7684\u53EF\u89C1\u8303\u56F4";
        for (const [value, label] of [
          ["off", "\u4E0D\u542F\u7528"],
          ["self", "\u81EA\u8EAB\u53EF\u89C1"],
          ["public", "\u516C\u5F00\u53EF\u89C1"]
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
        remove.textContent = "\xD7";
        remove.title = "\u5220\u9664\u8BE5\u901A\u9053";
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
      intro.textContent = "\u53EF\u89C1\u8303\u56F4\uFF1A\u4E0D\u542F\u7528 / \u81EA\u8EAB\u53EF\u89C1\uFF08\u4EC5\u53D1\u9001\u8D26\u53F7\u81EA\u5DF1\u770B\u5230\uFF09/ \u516C\u5F00\u53EF\u89C1\uFF08\u5168\u623F\u95F4\u53EF\u89C1\uFF09\u3002\u63A5\u6536\u4E0E\u53D1\u9001\u7A97\u683C\u4E0D\u80FD\u76F8\u540C\u3002";
      const add = addButton("\u65B0\u589E\u901A\u9053", "primary", () => {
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
      const privacy = document.createElement("div");
      privacy.className = "bcma-broadcast-privacy";
      privacy.textContent = "\u4F7F\u7528\u672C\u529F\u80FD\u65F6\uFF0C\u8BF7\u4E0E\u623F\u95F4\u4E2D\u7684\u5176\u4ED6\u73A9\u5BB6\u6C9F\u901A\uFF0C\u5C0A\u91CD\u4ED6\u4EBA\u9690\u79C1\u3002";
      broadcastPane.append(intro, toolbar, channelsList, privacy);
      renderChannels();
    }
    function refreshBroadcast() {
      if (!overlay || overlay.hidden || activeTab !== "broadcast") return;
      if (accountSignature() === lastBroadcastSignature) return;
      refreshEndpointLabels();
    }
    function pruneAccount(key) {
      const channels = broadcastChannels();
      const before = channels.length;
      settings.broadcastChannels = channels.filter((channel) => channel.receiveKey !== key && channel.sendKey !== key);
      if (settings.broadcastChannels.length !== before) {
        emit();
        if (activeTab === "broadcast") renderChannels();
      }
      if (quickKey === key) quickKey = null;
      if (syncRefKey === key) syncRefKey = null;
      if (syncTargetKey === key) syncTargetKey = null;
      if (syncRefKey == null || syncTargetKey == null) {
        if (syncOverlay && !syncOverlay.hidden) closeSyncDialog();
        if (listSyncOverlay && !listSyncOverlay.hidden) closeListSyncDialog();
        if (extensionOverlay && !extensionOverlay.hidden) closeExtensionSyncDialog();
        if (extensionConfirmOverlay && !extensionConfirmOverlay.hidden) closeExtensionConfirm();
      }
      if (activeTab === "quick") refreshQuick();
      if (activeTab === "sync") refreshSync();
    }
    function quickLabel(acc, index) {
      return `[${index + 1}-${acc.name || "\u7A7A"}]`;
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
        setQuickStatus("\u8BE5\u7A97\u683C\u5C1A\u672A\u767B\u5F55\u6216\u89D2\u8272\u6570\u636E\u4E0D\u53EF\u7528\u3002", true);
        return;
      }
      setQuickStatus(state.error || "", !!state.error);
      const moneyRow = document.createElement("div");
      moneyRow.className = "bcma-quick-row";
      moneyRow.append(quickButton("-10000", "\u91D1\u94B1 -10000", () => runQuick({ type: "money", delta: -1e4 })));
      moneyRow.append(quickButton("-100", "\u91D1\u94B1 -100", () => runQuick({ type: "money", delta: -100 })));
      const moneyValue = document.createElement("span");
      moneyValue.className = "bcma-quick-value";
      moneyValue.textContent = `\u91D1\u94B1:${state.money}`;
      moneyRow.append(moneyValue);
      moneyRow.append(quickButton("+100", "\u91D1\u94B1 +100", () => runQuick({ type: "money", delta: 100 })));
      moneyRow.append(quickButton("+10000", "\u91D1\u94B1 +10000", () => runQuick({ type: "money", delta: 1e4 })));
      quickBody.appendChild(moneyRow);
      for (const skill of state.skills) {
        const row = document.createElement("div");
        row.className = "bcma-quick-row";
        row.append(quickButton("-10", `${skill.type} -10`, () => runQuick({
          type: "skill",
          skill: skill.type,
          delta: -10
        }), skill.level <= 0));
        row.append(quickButton("-1", `${skill.type} -1`, () => runQuick({
          type: "skill",
          skill: skill.type,
          delta: -1
        }), skill.level <= 0));
        const value = document.createElement("span");
        value.className = "bcma-quick-value";
        value.textContent = `${skill.type}:${skill.level}`;
        row.append(value);
        row.append(quickButton("+1", `${skill.type} +1`, () => runQuick({
          type: "skill",
          skill: skill.type,
          delta: 1
        }), skill.level >= 10));
        row.append(quickButton("+10", `${skill.type} +10`, () => runQuick({
          type: "skill",
          skill: skill.type,
          delta: 10
        }), skill.level >= 10));
        quickBody.appendChild(row);
      }
      const wardrobeRow = document.createElement("div");
      wardrobeRow.className = "bcma-quick-row bcma-quick-row-action";
      const wardrobe = document.createElement("span");
      wardrobe.className = "bcma-quick-value";
      wardrobe.textContent = state.hasWardrobe ? "\u8863\u67DC:\u6709\u8863\u67DC" : "\u8863\u67DC:\u65E0\u8863\u67DC";
      wardrobeRow.append(wardrobe);
      const getWardrobe = quickButton("\u83B7\u53D6\u8863\u67DC", "\u628A\u5F53\u524D\u5916\u89C2\u4FDD\u5B58\u5230\u8863\u67DC", () => runQuick({ type: "wardrobe" }));
      getWardrobe.classList.add("primary");
      getWardrobe.disabled = state.hasWardrobe;
      wardrobeRow.append(getWardrobe);
      quickBody.appendChild(wardrobeRow);
      const itemsRow = document.createElement("div");
      itemsRow.className = "bcma-quick-row bcma-quick-row-action";
      const items = document.createElement("span");
      items.className = "bcma-quick-value";
      items.dataset.quickItems = "1";
      items.textContent = `\u7269\u54C1:${state.ownedItems}/${state.totalItems}`;
      itemsRow.append(items);
      const getItems = quickButton("\u83B7\u53D6\u6240\u6709\u7269\u54C1", "\u83B7\u53D6\u5168\u90E8\u7269\u54C1\uFF08\u6BCF\u4EF6\u95F4\u9694 100ms\uFF09", () => runQuick({
        type: "items",
        onProgress: ({ owned, total }) => {
          items.textContent = `\u7269\u54C1:${owned}/${total}`;
        }
      }));
      getItems.classList.add("primary");
      getItems.disabled = state.ownedItems >= state.totalItems;
      itemsRow.append(getItems);
      quickBody.appendChild(itemsRow);
      const note = document.createElement("div");
      note.className = "bcma-quick-note";
      note.textContent = "\uFF08\u53EF\u83B7\u53D6\u7684\u7269\u54C1\u6570\u91CF\u5E94\u5F53\u8FDC\u5C0F\u4E8E\u603B\u6570\u91CF\uFF0C\u529F\u80FD\u505C\u6B62\u5373\u4E3A\u83B7\u53D6\u5B8C\u6BD5\uFF09";
      quickBody.appendChild(note);
    }
    async function runQuick(action) {
      if (quickBusy || !quickKey || !quick) return;
      quickBusy = true;
      if (quickSelect) quickSelect.disabled = true;
      quickBody?.querySelectorAll("button").forEach((button) => {
        button.disabled = true;
      });
      setQuickStatus("\u5904\u7406\u4E2D\u2026");
      let rendered = false;
      try {
        const state = await Promise.resolve(quick.action(quickKey, action));
        if (state) {
          renderQuickState(state);
          rendered = true;
        } else {
          setQuickStatus("\u64CD\u4F5C\u5931\u8D25\uFF1A\u7A97\u683C\u5C1A\u672A\u767B\u5F55\u3002", true);
        }
      } catch (err) {
        console.error("[BC Multi] quick action failed", err);
        setQuickStatus("\u64CD\u4F5C\u5931\u8D25\uFF0C\u8BF7\u67E5\u770B\u63A7\u5236\u53F0\u3002", true);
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
      picker.appendChild(document.createTextNode("\u89D2\u8272 "));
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
    function syncLabel(acc, index) {
      return `[${index + 1}-${acc.name || "\u7A7A"}]`;
    }
    function fillSyncSelect(select, selectedKey) {
      if (!select) return;
      select.replaceChildren();
      const empty = document.createElement("option");
      empty.value = "";
      empty.textContent = "[\u7A7A]";
      select.appendChild(empty);
      accounts().forEach((acc, index) => {
        const option = document.createElement("option");
        option.value = String(acc.key);
        option.textContent = syncLabel(acc, index);
        select.appendChild(option);
      });
      select.value = selectedKey && accounts().some((acc) => acc.key === selectedKey) ? String(selectedKey) : "";
    }
    function updateSyncButton() {
      const disabled = !sync || !syncRefKey || !syncTargetKey || syncRefKey === syncTargetKey;
      if (syncOpenButton) syncOpenButton.disabled = disabled;
      for (const button of syncListButtons) button.disabled = disabled;
      if (syncExtensionButton) syncExtensionButton.disabled = disabled;
    }
    function refreshSync() {
      if (!overlay || overlay.hidden || activeTab !== "sync") return;
      const list = accounts();
      if (syncRefKey && !list.some((acc) => acc.key === syncRefKey)) syncRefKey = null;
      if (syncTargetKey && !list.some((acc) => acc.key === syncTargetKey)) syncTargetKey = null;
      fillSyncSelect(syncRefSelect, syncRefKey);
      fillSyncSelect(syncTargetSelect, syncTargetKey);
      updateSyncButton();
    }
    function syncValue(value) {
      if (value === void 0) return "\u2014";
      const text = typeof value === "string" ? value : JSON.stringify(value);
      return text.length > 100 ? `${text.slice(0, 100)}\u2026` : text;
    }
    function closeSyncDialog() {
      if (!syncOverlay) return;
      syncOverlay.hidden = true;
      syncCurrent = null;
    }
    function renderSyncBody() {
      if (!syncBody) return;
      syncBody.replaceChildren();
      const diffs = syncCurrent?.diffs || [];
      if (!diffs.length) {
        const empty = document.createElement("div");
        empty.className = "bcma-sync-empty";
        empty.textContent = "\u4E24\u8005\u8BBE\u7F6E\u4E00\u81F4\u3002";
        syncBody.appendChild(empty);
        if (syncOneKey) syncOneKey.disabled = true;
        return;
      }
      const editableDiffs = diffs.filter((diff) => isEditableField(diff.setting, diff.field));
      if (syncOneKey) syncOneKey.disabled = editableDiffs.length === 0;
      const legend = document.createElement("div");
      legend.className = "bcma-sync-legend";
      legend.textContent = "\u7EFF\u8272\uFF1A\u53EF\u76F4\u63A5\u8BBE\u7F6E\uFF1B\u7EA2\u8272\uFF1A\u8FD0\u884C\u72B6\u6001/\u65F6\u95F4\u6233/\u63D2\u4EF6\u5B57\u6BB5\uFF0C\u4E0D\u53C2\u4E0E\u4E00\u952E\u540C\u6B65\uFF0C\u4F46\u4ECD\u53EF\u9010\u9879\u624B\u52A8\u540C\u6B65\u3002";
      syncBody.appendChild(legend);
      let currentSetting = "";
      for (const diff of diffs) {
        const editable = isEditableField(diff.setting, diff.field);
        if (diff.setting !== currentSetting) {
          currentSetting = diff.setting;
          const title = document.createElement("div");
          title.className = "bcma-sync-setting-title";
          title.textContent = settingLabel(diff.setting);
          title.title = diff.setting;
          syncBody.appendChild(title);
        }
        const row = document.createElement("div");
        row.className = "bcma-sync-diff";
        const name = document.createElement("div");
        name.className = `bcma-sync-field ${editable ? "editable" : "readonly"}`;
        name.textContent = fieldLabel(diff.setting, diff.field);
        name.title = `${diff.setting}.${diff.field}${editable ? "" : "\uFF08\u4E0D\u53C2\u4E0E\u4E00\u952E\u540C\u6B65\uFF09"}`;
        const values = document.createElement("div");
        values.className = "bcma-sync-values";
        const reference = document.createElement("span");
        reference.textContent = `\u53C2\u8003: ${syncValue(diff.reference)}`;
        const target = document.createElement("span");
        target.textContent = `\u66F4\u65B0: ${syncValue(diff.target)}`;
        values.append(reference, target);
        const button = document.createElement("button");
        button.type = "button";
        button.className = "bcma-sync-row-btn";
        button.textContent = "\u540C\u6B65";
        button.title = editable ? "\u5C06\u8BE5\u5B57\u6BB5\u540C\u6B65\u4E3A\u53C2\u8003\u503C" : "\u8BE5\u5B57\u6BB5\u4E0D\u53C2\u4E0E\u4E00\u952E\u540C\u6B65\uFF0C\u4ECD\u53EF\u624B\u52A8\u540C\u6B65";
        button.addEventListener("click", () => {
          if (!syncCurrent) return;
          sync.applyField(
            syncCurrent.referenceKey,
            syncCurrent.targetKey,
            diff.setting,
            diff.field,
            syncCurrent.reference
          );
          syncCurrent = sync.compare(syncCurrent.referenceKey, syncCurrent.targetKey);
          renderSyncBody();
        });
        row.append(name, values, button);
        syncBody.appendChild(row);
      }
    }
    function openSyncDialog() {
      if (!sync) {
        syncStatus.textContent = "\u540C\u6B65\u529F\u80FD\u4E0D\u53EF\u7528\u3002";
        syncStatus.classList.add("error");
        return;
      }
      if (!syncRefKey || !syncTargetKey) {
        syncStatus.textContent = "\u8BF7\u5148\u9009\u62E9\u53C2\u8003\u89D2\u8272\u548C\u66F4\u65B0\u89D2\u8272\u3002";
        syncStatus.classList.add("error");
        return;
      }
      if (syncRefKey === syncTargetKey) {
        syncStatus.textContent = "\u53C2\u8003\u89D2\u8272\u548C\u66F4\u65B0\u89D2\u8272\u4E0D\u80FD\u76F8\u540C\u3002";
        syncStatus.classList.add("error");
        return;
      }
      const comparison = sync.compare(syncRefKey, syncTargetKey);
      if (!comparison) {
        syncStatus.textContent = "\u6240\u9009\u89D2\u8272\u5C1A\u672A\u767B\u5F55\u6216\u6570\u636E\u4E0D\u53EF\u7528\u3002";
        syncStatus.classList.add("error");
        return;
      }
      syncStatus.textContent = "";
      syncStatus.classList.remove("error");
      syncCurrent = comparison;
      if (!syncOverlay) {
        syncOverlay = document.createElement("div");
        syncOverlay.id = "bcma-sync-overlay";
        syncOverlay.hidden = true;
        const syncPanel = document.createElement("section");
        syncPanel.id = "bcma-sync-panel";
        syncPanel.setAttribute("role", "dialog");
        syncPanel.setAttribute("aria-modal", "true");
        syncPanel.setAttribute("aria-label", "\u8BBE\u7F6E\u540C\u6B65");
        const header = document.createElement("div");
        header.className = "bcma-sync-header";
        const title = document.createElement("h2");
        title.className = "bcma-sync-title";
        title.textContent = "[\u8BBE\u7F6E\u540C\u6B65]";
        header.appendChild(title);
        syncBody = document.createElement("div");
        syncBody.className = "bcma-sync-body";
        const footer = document.createElement("div");
        footer.className = "bcma-sync-footer";
        syncOneKey = document.createElement("button");
        syncOneKey.type = "button";
        syncOneKey.className = "bcma-sync-action primary green";
        syncOneKey.textContent = "\u4E00\u952E\u540C\u6B65";
        syncOneKey.addEventListener("click", () => {
          if (!syncCurrent) return;
          sync.applyAll(
            syncCurrent.referenceKey,
            syncCurrent.targetKey,
            syncCurrent.reference,
            true
          );
          syncCurrent = sync.compare(syncCurrent.referenceKey, syncCurrent.targetKey);
          renderSyncBody();
        });
        const close = document.createElement("button");
        close.type = "button";
        close.className = "bcma-sync-action";
        close.textContent = "\u5173\u95ED";
        close.addEventListener("click", closeSyncDialog);
        footer.append(syncOneKey, close);
        syncPanel.append(header, syncBody, footer);
        syncOverlay.appendChild(syncPanel);
        syncOverlay.addEventListener("click", (event) => {
          if (event.target === syncOverlay) closeSyncDialog();
        });
        document.body.appendChild(syncOverlay);
        syncFooter = footer;
      }
      renderSyncBody();
      syncOverlay.hidden = false;
    }
    function closeListSyncDialog() {
      if (!listSyncOverlay) return;
      listSyncOverlay.hidden = true;
      listSyncField = null;
    }
    function renderListSyncBody() {
      if (!listSyncBody || !listSyncField) return;
      const field = LIST_SYNC_FIELDS.find((item) => item.key === listSyncField);
      const diff = sync.listDiff(syncRefKey, syncTargetKey, listSyncField);
      listSyncBody.replaceChildren();
      if (!diff) {
        const error = document.createElement("div");
        error.className = "bcma-sync-empty";
        error.textContent = "\u6240\u9009\u89D2\u8272\u5C1A\u672A\u767B\u5F55\u6216\u540D\u5355\u6570\u636E\u4E0D\u53EF\u7528\u3002";
        listSyncBody.appendChild(error);
        return;
      }
      if (!diff.added.length && !diff.removed.length) {
        const empty = document.createElement("div");
        empty.className = "bcma-sync-empty";
        empty.textContent = `${field?.label || listSyncField}\u6CA1\u6709\u5DEE\u5F02\u3002`;
        listSyncBody.appendChild(empty);
        return;
      }
      const addSection = (label, className, ids, adding) => {
        const section = document.createElement("section");
        section.className = "bcma-list-section";
        const title = document.createElement("h3");
        title.className = `bcma-list-title ${className}`;
        title.textContent = `${label}\uFF08${ids.length}\uFF09`;
        section.appendChild(title);
        if (ids.length) {
          const list = document.createElement("div");
          list.className = `bcma-list-ids ${className}`;
          for (const id of ids) {
            const item = document.createElement("span");
            item.textContent = String(id);
            list.appendChild(item);
          }
          section.appendChild(list);
        }
        const button = document.createElement("button");
        button.type = "button";
        button.className = `bcma-list-sync-btn ${className}`;
        button.textContent = adding ? "\u540C\u6B65\u65B0\u589E" : "\u540C\u6B65\u5220\u9664";
        button.disabled = ids.length === 0;
        button.addEventListener("click", () => {
          sync.applyList(syncRefKey, syncTargetKey, listSyncField, adding);
          renderListSyncBody();
        });
        section.appendChild(button);
        listSyncBody.appendChild(section);
      };
      addSection("\u65B0\u589E", "added", diff.added, true);
      addSection("\u5220\u9664", "removed", diff.removed, false);
    }
    function openListSyncDialog(fieldKey) {
      if (!sync) {
        syncStatus.textContent = "\u540C\u6B65\u529F\u80FD\u4E0D\u53EF\u7528\u3002";
        syncStatus.classList.add("error");
        return;
      }
      if (!syncRefKey || !syncTargetKey || syncRefKey === syncTargetKey) {
        syncStatus.textContent = "\u8BF7\u5148\u9009\u62E9\u4E0D\u540C\u7684\u53C2\u8003\u89D2\u8272\u548C\u66F4\u65B0\u89D2\u8272\u3002";
        syncStatus.classList.add("error");
        return;
      }
      const field = LIST_SYNC_FIELDS.find((item) => item.key === fieldKey);
      if (!field) return;
      listSyncField = fieldKey;
      if (!listSyncOverlay) {
        listSyncOverlay = document.createElement("div");
        listSyncOverlay.id = "bcma-list-sync-overlay";
        listSyncOverlay.hidden = true;
        const listPanel = document.createElement("section");
        listPanel.id = "bcma-list-sync-panel";
        listPanel.setAttribute("role", "dialog");
        listPanel.setAttribute("aria-modal", "true");
        listPanel.setAttribute("aria-label", "\u540D\u5355\u540C\u6B65");
        const header = document.createElement("div");
        header.className = "bcma-sync-header";
        listSyncTitle = document.createElement("h2");
        listSyncTitle.className = "bcma-sync-title";
        header.appendChild(listSyncTitle);
        listSyncBody = document.createElement("div");
        listSyncBody.className = "bcma-sync-body bcma-list-body";
        const footer = document.createElement("div");
        footer.className = "bcma-sync-footer";
        const close = document.createElement("button");
        close.type = "button";
        close.className = "bcma-sync-action";
        close.textContent = "\u5173\u95ED";
        close.addEventListener("click", closeListSyncDialog);
        footer.appendChild(close);
        listPanel.append(header, listSyncBody, footer);
        listSyncOverlay.appendChild(listPanel);
        listSyncOverlay.addEventListener("click", (event) => {
          if (event.target === listSyncOverlay) closeListSyncDialog();
        });
        document.body.appendChild(listSyncOverlay);
      }
      listSyncTitle.textContent = `${field.label}\u540C\u6B65`;
      renderListSyncBody();
      listSyncOverlay.hidden = false;
    }
    function closeExtensionConfirm() {
      if (extensionConfirmOverlay) extensionConfirmOverlay.hidden = true;
    }
    function closeExtensionSyncDialog() {
      if (extensionOverlay) extensionOverlay.hidden = true;
      extensionCurrent = null;
    }
    function renderExtensionBody() {
      if (!extensionBody || !syncRefKey || !syncTargetKey) return;
      const diffs = sync.extensionDiff(syncRefKey, syncTargetKey);
      extensionBody.replaceChildren();
      const warning = document.createElement("div");
      warning.className = "bcma-extension-warning";
      warning.textContent = "\u70B9\u51FB[\u540C\u6B65]\u5C06\u4F1A\u8986\u76D6\u66F4\u65B0\u89D2\u8272\u5BF9\u5E94\u6269\u5C55\u7684\u6240\u6709\u6570\u636E\uFF0C\u8BF7\u8C28\u614E\u64CD\u4F5C";
      extensionBody.appendChild(warning);
      if (!diffs) {
        const error = document.createElement("div");
        error.className = "bcma-sync-empty";
        error.textContent = "\u6240\u9009\u89D2\u8272\u5C1A\u672A\u767B\u5F55\u6216\u6269\u5C55\u8BBE\u7F6E\u4E0D\u53EF\u7528\u3002";
        extensionBody.appendChild(error);
        return;
      }
      if (!diffs.length) {
        const empty = document.createElement("div");
        empty.className = "bcma-sync-empty";
        empty.textContent = "\u4E24\u8005\u6269\u5C55\u8BBE\u7F6E\u4E00\u81F4\u3002";
        extensionBody.appendChild(empty);
        return;
      }
      for (const diff of diffs) {
        const row = document.createElement("div");
        row.className = "bcma-sync-diff";
        const name = document.createElement("div");
        name.className = "bcma-sync-field readonly";
        name.textContent = diff.field;
        name.title = `ExtensionSettings.${diff.field}`;
        const values = document.createElement("div");
        values.className = "bcma-sync-values";
        const reference = document.createElement("span");
        reference.textContent = `\u53C2\u8003: ${syncValue(diff.reference)}`;
        const target = document.createElement("span");
        target.textContent = `\u66F4\u65B0: ${syncValue(diff.target)}`;
        values.append(reference, target);
        const button = document.createElement("button");
        button.type = "button";
        button.className = "bcma-sync-row-btn";
        button.textContent = "\u540C\u6B65";
        button.title = "\u8986\u76D6\u8BE5\u6269\u5C55\u4E00\u7EA7\u5B57\u6BB5\u7684\u5168\u90E8\u6570\u636E";
        button.addEventListener("click", () => {
          if (!extensionCurrent) return;
          sync.applyExtension(
            extensionCurrent.referenceKey,
            extensionCurrent.targetKey,
            diff.field,
            extensionCurrent.reference
          );
          renderExtensionBody();
        });
        row.append(name, values, button);
        extensionBody.appendChild(row);
      }
    }
    function openExtensionSyncDialog() {
      extensionCurrent = {
        referenceKey: syncRefKey,
        targetKey: syncTargetKey,
        reference: sync.extensionSnapshot(syncRefKey)
      };
      if (!extensionOverlay) {
        extensionOverlay = document.createElement("div");
        extensionOverlay.id = "bcma-extension-sync-overlay";
        extensionOverlay.hidden = true;
        const panel2 = document.createElement("section");
        panel2.id = "bcma-extension-sync-panel";
        panel2.setAttribute("role", "dialog");
        panel2.setAttribute("aria-modal", "true");
        panel2.setAttribute("aria-label", "\u6269\u5C55\u8BBE\u7F6E\u540C\u6B65");
        const header = document.createElement("div");
        header.className = "bcma-sync-header";
        const title = document.createElement("h2");
        title.className = "bcma-sync-title";
        title.textContent = "[\u6269\u5C55\u8BBE\u7F6E\u540C\u6B65]";
        header.appendChild(title);
        extensionBody = document.createElement("div");
        extensionBody.className = "bcma-sync-body";
        const footer = document.createElement("div");
        footer.className = "bcma-sync-footer";
        const close = document.createElement("button");
        close.type = "button";
        close.className = "bcma-sync-action";
        close.textContent = "\u5173\u95ED";
        close.addEventListener("click", closeExtensionSyncDialog);
        footer.appendChild(close);
        panel2.append(header, extensionBody, footer);
        extensionOverlay.appendChild(panel2);
        extensionOverlay.addEventListener("click", (event) => {
          if (event.target === extensionOverlay) closeExtensionSyncDialog();
        });
        document.body.appendChild(extensionOverlay);
      }
      renderExtensionBody();
      extensionOverlay.hidden = false;
    }
    function openExtensionConfirm() {
      if (!sync) {
        syncStatus.textContent = "\u540C\u6B65\u529F\u80FD\u4E0D\u53EF\u7528\u3002";
        syncStatus.classList.add("error");
        return;
      }
      if (!syncRefKey || !syncTargetKey || syncRefKey === syncTargetKey) {
        syncStatus.textContent = "\u8BF7\u5148\u9009\u62E9\u4E0D\u540C\u7684\u53C2\u8003\u89D2\u8272\u548C\u66F4\u65B0\u89D2\u8272\u3002";
        syncStatus.classList.add("error");
        return;
      }
      if (!extensionConfirmOverlay) {
        extensionConfirmOverlay = document.createElement("div");
        extensionConfirmOverlay.id = "bcma-extension-confirm-overlay";
        extensionConfirmOverlay.hidden = true;
        const panel2 = document.createElement("section");
        panel2.id = "bcma-extension-confirm-panel";
        panel2.setAttribute("role", "dialog");
        panel2.setAttribute("aria-modal", "true");
        panel2.setAttribute("aria-label", "\u5371\u9669\u64CD\u4F5C\u786E\u8BA4");
        const text = document.createElement("p");
        text.className = "bcma-extension-confirm-text";
        text.textContent = "\u8FD9\u662F\u4E00\u9879\u5371\u9669\u7684\u529F\u80FD\uFF0C\u8BF7\u786E\u8BA4\u4F60\u5BF9\u4F60\u6240\u4F7F\u7528\u7684\u7B2C\u4E09\u65B9\u6269\u5C55\u6709\u5145\u5206\u4E86\u89E3\u540E\u518D\u4F7F\u7528\uFF0C\u4E0D\u5F53\u7684\u64CD\u4F5C\u53EF\u80FD\u7834\u574F\u60A8\u7684\u6E38\u620F\u6570\u636E";
        const footer = document.createElement("div");
        footer.className = "bcma-sync-footer";
        const confirm = document.createElement("button");
        confirm.type = "button";
        confirm.className = "bcma-sync-action danger";
        confirm.textContent = "\u786E\u8BA4";
        confirm.addEventListener("click", () => {
          closeExtensionConfirm();
          openExtensionSyncDialog();
        });
        const exit = document.createElement("button");
        exit.type = "button";
        exit.className = "bcma-sync-action";
        exit.textContent = "\u9000\u51FA";
        exit.addEventListener("click", closeExtensionConfirm);
        footer.append(confirm, exit);
        panel2.append(text, footer);
        extensionConfirmOverlay.appendChild(panel2);
        extensionConfirmOverlay.addEventListener("click", (event) => {
          if (event.target === extensionConfirmOverlay) closeExtensionConfirm();
        });
        document.body.appendChild(extensionConfirmOverlay);
      }
      extensionConfirmOverlay.hidden = false;
    }
    function buildSyncPane() {
      syncPane.replaceChildren();
      const reference = document.createElement("label");
      reference.className = "bcma-sync-picker";
      reference.appendChild(document.createTextNode("\u53C2\u8003\u89D2\u8272 "));
      syncRefSelect = document.createElement("select");
      syncRefSelect.className = "bcma-sync-select";
      syncRefSelect.addEventListener("change", () => {
        syncRefKey = Number(syncRefSelect.value) || null;
        updateSyncButton();
        if (listSyncOverlay && !listSyncOverlay.hidden) closeListSyncDialog();
        if (extensionOverlay && !extensionOverlay.hidden) closeExtensionSyncDialog();
        if (extensionConfirmOverlay && !extensionConfirmOverlay.hidden) closeExtensionConfirm();
      });
      reference.appendChild(syncRefSelect);
      const update = document.createElement("label");
      update.className = "bcma-sync-picker";
      update.appendChild(document.createTextNode("\u66F4\u65B0\u89D2\u8272 "));
      syncTargetSelect = document.createElement("select");
      syncTargetSelect.className = "bcma-sync-select";
      syncTargetSelect.addEventListener("change", () => {
        syncTargetKey = Number(syncTargetSelect.value) || null;
        updateSyncButton();
        if (listSyncOverlay && !listSyncOverlay.hidden) closeListSyncDialog();
        if (extensionOverlay && !extensionOverlay.hidden) closeExtensionSyncDialog();
        if (extensionConfirmOverlay && !extensionConfirmOverlay.hidden) closeExtensionConfirm();
      });
      update.appendChild(syncTargetSelect);
      syncOpenButton = document.createElement("button");
      syncOpenButton.type = "button";
      syncOpenButton.className = "bcma-sync-open";
      syncOpenButton.textContent = "\u8BBE\u7F6E\u540C\u6B65";
      syncOpenButton.addEventListener("click", openSyncDialog);
      const listActions = document.createElement("div");
      listActions.className = "bcma-sync-lists";
      syncListButtons.length = 0;
      for (const field of LIST_SYNC_FIELDS) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "bcma-sync-list-open";
        button.textContent = `${field.label}\u540C\u6B65`;
        button.addEventListener("click", () => openListSyncDialog(field.key));
        syncListButtons.push(button);
        listActions.appendChild(button);
      }
      syncExtensionButton = document.createElement("button");
      syncExtensionButton.type = "button";
      syncExtensionButton.className = "bcma-sync-extension-open";
      syncExtensionButton.textContent = "\u6269\u5C55\u8BBE\u7F6E\u540C\u6B65";
      syncExtensionButton.addEventListener("click", openExtensionConfirm);
      syncStatus = document.createElement("div");
      syncStatus.className = "bcma-sync-status";
      const note = document.createElement("div");
      note.className = "bcma-sync-note";
      note.textContent = "\u8BE5\u529F\u80FD\u4F1A\u8986\u76D6[\u66F4\u65B0\u89D2\u8272]\u7684\u76F8\u5173\u8BBE\u7F6E\uFF0C\u8BF7\u8C28\u614E\u64CD\u4F5C\u3002";
      syncPane.append(
        reference,
        update,
        syncOpenButton,
        listActions,
        syncExtensionButton,
        syncStatus,
        note
      );
      refreshSync();
    }
    function mount() {
      overlay = document.createElement("div");
      overlay.id = "bcma-settings-overlay";
      overlay.hidden = true;
      panel = document.createElement("section");
      panel.id = "bcma-settings-panel";
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-modal", "true");
      panel.setAttribute("aria-label", "\u8BBE\u7F6E");
      const header = document.createElement("div");
      header.className = "bcma-settings-header";
      const title = document.createElement("h2");
      title.className = "bcma-settings-title";
      title.textContent = `BC-MultiAccount v${VERSION}`;
      const close = document.createElement("button");
      close.type = "button";
      close.id = "bcma-settings-close";
      close.textContent = "\xD7";
      close.title = "\u5173\u95ED\u8BBE\u7F6E";
      close.addEventListener("click", () => closeDialog());
      header.appendChild(title);
      header.appendChild(close);
      panel.appendChild(header);
      tabBar = document.createElement("div");
      tabBar.className = "bcma-settings-tabs";
      tabBar.setAttribute("role", "tablist");
      for (const [tab, label] of [["general", "\u5E38\u89C4"], ["broadcast", "\u5E7F\u64AD"], ["quick", "\u5FEB\u6377"], ["sync", "\u540C\u6B65"]]) {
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
      syncPane = document.createElement("div");
      syncPane.className = "bcma-settings-page bcma-sync-pane";
      syncPane.hidden = true;
      panel.append(generalPane, broadcastPane, quickPane, syncPane);
      const autoLabel = document.createElement("label");
      autoLabel.className = "bcma-settings-check";
      autoInput = document.createElement("input");
      autoInput.type = "checkbox";
      autoInput.addEventListener("change", () => {
        settings.autoReconnect = autoInput.checked;
        emit();
      });
      autoLabel.appendChild(autoInput);
      autoLabel.appendChild(document.createTextNode("\u81EA\u52A8\u91CD\u65B0\u8FDE\u63A5"));
      const restoreLabel = document.createElement("label");
      restoreLabel.className = "bcma-settings-check";
      restoreInput = document.createElement("input");
      restoreInput.type = "checkbox";
      restoreInput.addEventListener("change", () => {
        settings.restoreHistory = restoreInput.checked;
        emit();
      });
      restoreLabel.appendChild(restoreInput);
      restoreLabel.appendChild(document.createTextNode("\u56DE\u586B\u5386\u53F2\u6D88\u606F"));
      const reconnectRow = document.createElement("div");
      reconnectRow.className = "bcma-settings-check-row";
      reconnectRow.append(autoLabel, restoreLabel);
      generalPane.appendChild(reconnectRow);
      const soundTitle = document.createElement("h3");
      soundTitle.className = "bcma-settings-section-title";
      soundTitle.textContent = "\u58F0\u97F3";
      generalPane.appendChild(soundTitle);
      const activeSection = document.createElement("div");
      activeSection.className = "bcma-settings-sound";
      const activeTitle = document.createElement("div");
      activeTitle.className = "bcma-settings-sound-title";
      activeTitle.textContent = "\u5F53\u524D\u8D26\u53F7";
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
          settings.sounds.active === option.value
        );
        activeRadios.push(radio);
        activeSection.appendChild(radio.label);
      }
      generalPane.appendChild(activeSection);
      const backgroundSection = document.createElement("div");
      backgroundSection.className = "bcma-settings-sound";
      const backgroundTitle = document.createElement("div");
      backgroundTitle.className = "bcma-settings-sound-title";
      backgroundTitle.textContent = "\u540E\u53F0\u8D26\u53F7";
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
          settings.sounds.background === option.value
        );
        backgroundRadios.push(radio);
        backgroundSection.appendChild(radio.label);
      }
      generalPane.appendChild(backgroundSection);
      const logTitle = document.createElement("h3");
      logTitle.className = "bcma-settings-section-title";
      logTitle.textContent = "\u6D88\u606F\u7F13\u5B58\u548C\u5BFC\u51FA";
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
      logLabel.appendChild(document.createTextNode("\u7F13\u5B58\u804A\u5929\u6D88\u606F\uFF08\u9ED8\u8BA4\u5F00\u542F\uFF0C\u4FDD\u7559 30 \u5929\uFF09"));
      generalPane.appendChild(logLabel);
      const info = document.createElement("div");
      info.className = "bcma-settings-log-info";
      const startRow = document.createElement("div");
      startRow.className = "bcma-settings-log-row";
      const startLabel = document.createElement("span");
      startLabel.textContent = "\u7F13\u5B58\u8D77\u59CB\uFF1A";
      cacheStart = document.createElement("span");
      cacheStart.className = "bcma-settings-log-value";
      cacheStart.textContent = "\u8BFB\u53D6\u4E2D\u2026";
      startRow.append(startLabel, cacheStart);
      const sizeRow = document.createElement("div");
      sizeRow.className = "bcma-settings-log-row";
      const sizeLabel = document.createElement("span");
      sizeLabel.textContent = "\u7F13\u5B58\u5927\u5C0F\uFF1A";
      cacheSize = document.createElement("span");
      cacheSize.className = "bcma-settings-log-value";
      cacheSize.textContent = "\u8BFB\u53D6\u4E2D\u2026";
      sizeRow.append(sizeLabel, cacheSize);
      info.append(startRow, sizeRow);
      generalPane.appendChild(info);
      const actions = document.createElement("div");
      actions.className = "bcma-settings-actions";
      actions.appendChild(addButton("\u6E05\u9664\u7F13\u5B58", "", async () => {
        if (!window.confirm("\u786E\u8BA4\u6E05\u9664\u6240\u6709\u672C\u5730\u6D88\u606F\u7F13\u5B58\uFF1F\u5F53\u524D\u4F1A\u8BDD\u6D88\u606F\u4E0D\u53D7\u5F71\u54CD\u3002")) return;
        try {
          await logger.clearCache();
        } catch (err) {
          window.alert(`\u6E05\u9664\u5931\u8D25\uFF1A${err?.message || err}`);
        }
        await refreshCacheInfo();
      }));
      actions.appendChild(addButton("\u5BFC\u51FA\u5F53\u524D\u6D88\u606F\u8BB0\u5F55", "", () => logDialog?.open("current")));
      actions.appendChild(addButton("\u5BFC\u51FA\u7F13\u5B58", "primary", () => logDialog?.open("cache")));
      generalPane.appendChild(actions);
      buildBroadcastPane();
      buildQuickPane();
      buildSyncPane();
      setTab("general");
      overlay.appendChild(panel);
      overlay.addEventListener("click", (event) => {
        if (event.target === overlay) closeDialog();
      });
      document.body.appendChild(overlay);
      setupDrag(header);
      syncForm();
    }
    function openDialog() {
      if (!overlay) return;
      setTab("general");
      syncForm();
      overlay.hidden = false;
      restorePosition();
      refreshCacheInfo();
    }
    function closeDialog() {
      if (!overlay) return;
      overlay.hidden = true;
      if (syncOverlay && !syncOverlay.hidden) closeSyncDialog();
      if (listSyncOverlay && !listSyncOverlay.hidden) closeListSyncDialog();
      if (extensionOverlay && !extensionOverlay.hidden) closeExtensionSyncDialog();
      if (extensionConfirmOverlay && !extensionConfirmOverlay.hidden) closeExtensionConfirm();
    }
    return {
      mount,
      open: openDialog,
      close: closeDialog,
      refresh: () => {
        refreshBroadcast();
        refreshQuick();
        refreshSync();
      },
      pruneAccount
    };
  }

  // src/parent/log-store.js
  var DB_NAME = "bcma-log";
  var DB_VERSION = 1;
  var STORE_NAME = "messages";
  var TS_INDEX = "ts";
  var dbPromise = null;
  function requestToPromise(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  function openDb() {
    if (!("indexedDB" in window)) return Promise.resolve(null);
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      try {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            const store = db.createObjectStore(STORE_NAME, { keyPath: "uid" });
            store.createIndex(TS_INDEX, "ts", { unique: false });
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
        request.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return dbPromise;
  }
  async function withStore(mode, fn) {
    const db = await openDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, mode);
        const store = tx.objectStore(STORE_NAME);
        let result = null;
        try {
          result = fn(store, tx);
        } catch {
          resolve(null);
          return;
        }
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => resolve(null);
        tx.onabort = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  async function addRecords(records) {
    if (!Array.isArray(records) || records.length === 0) return;
    await withStore("readwrite", (store) => {
      for (const record of records) {
        if (record && typeof record.uid === "string") store.put(record);
      }
    });
  }
  async function getAllRecords() {
    const records = await withStore("readonly", (store) => {
      const request = store.index(TS_INDEX).getAll();
      return requestToPromise(request);
    });
    return Array.isArray(records) ? records : [];
  }
  async function queryRecords(from, to) {
    const records = await withStore("readonly", (store) => {
      const index = store.index(TS_INDEX);
      const range = IDBKeyRange.bound(from, to);
      return requestToPromise(index.getAll(range));
    });
    return Array.isArray(records) ? records : [];
  }
  async function clearRecords() {
    await withStore("readwrite", (store) => store.clear());
  }
  async function purgeRecords(cutoff) {
    await withStore("readwrite", (store) => {
      const index = store.index(TS_INDEX);
      const request = index.openCursor(IDBKeyRange.upperBound(cutoff));
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        cursor.delete();
        cursor.continue();
      };
    });
  }

  // src/parent/logger.js
  var RETENTION_MS = 30 * 24 * 60 * 60 * 1e3;
  var SESSION_MAX = 2e4;
  function createLogger({ state, settings }) {
    let lastPurgeDay = "";
    function normalizeRecords(records, account, playerId, playerName) {
      const out = [];
      for (const record of Array.isArray(records) ? records : []) {
        if (!record || typeof record !== "object") continue;
        if (!record.account && account) record.account = account;
        record.playerId = Number(record.playerId) || 0;
        if (!(record.playerId > 0) && Number(playerId) > 0) {
          record.playerId = Number(playerId);
        }
        if (!record.playerName && playerName) record.playerName = playerName;
        if (record.playerId > 0 && typeof record.uid === "string" && !record.uid.startsWith(`${record.playerId}|`)) {
          record.uid = `${record.playerId}|${record.uid}`;
        }
        out.push(record);
      }
      return out;
    }
    function ingest(records, account, playerId, playerName) {
      const added = normalizeRecords(records, account, playerId, playerName);
      if (added.length === 0) return;
      state.sessionRecords.push(...added);
      if (state.sessionRecords.length > SESSION_MAX) {
        state.sessionRecords.splice(0, state.sessionRecords.length - SESSION_MAX);
      }
      if (!settings.log.enabled) return;
      const today = (/* @__PURE__ */ new Date()).toDateString();
      if (today !== lastPurgeDay) {
        lastPurgeDay = today;
        purgeRecords(Date.now() - RETENTION_MS).catch(() => {
        });
      }
      addRecords(added).catch((err) => console.warn("[BC Multi] log write failed", err));
    }
    function currentRecords() {
      return state.sessionRecords.slice();
    }
    async function cacheStats() {
      const records = await getAllRecords();
      let bytes = 0;
      for (const record of records) {
        try {
          bytes += new TextEncoder().encode(JSON.stringify(record)).length;
        } catch {
          bytes += String(record.text || "").length;
        }
      }
      const earliest = records.reduce((min, r) => typeof r.ts === "number" && r.ts < min ? r.ts : min, Infinity);
      return {
        count: records.length,
        bytes,
        earliest: Number.isFinite(earliest) ? earliest : 0
      };
    }
    async function queryCache(from, to) {
      return queryRecords(from, to);
    }
    async function clearCache() {
      await clearRecords();
    }
    return {
      ingest,
      currentRecords,
      cacheStats,
      queryCache,
      clearCache
    };
  }

  // src/parent/export-html.js
  function escapeHtml(text) {
    return String(text ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  }
  function playerLabel(record) {
    const playerId = Number(record.playerId) || 0;
    if (!playerId) return "\u672A\u77E5\uFF08\u65E7\u8BB0\u5F55\uFF09";
    const name = record.playerName || "Player";
    return `${name} #${playerId}`;
  }
  function formatDateTime(date) {
    const pad = (value) => String(value).padStart(2, "0");
    return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }
  var PLAYER_COLORS = [
    "#60a5fa",
    "#34d399",
    "#f59e0b",
    "#f472b6",
    "#a78bfa",
    "#22d3ee",
    "#fb7185",
    "#84cc16",
    "#e879f9",
    "#facc15"
  ];
  function generateExportHtml(records, meta = {}) {
    const accounts = /* @__PURE__ */ new Map();
    for (const record of records) {
      const playerId = Number(record.playerId) || 0;
      if (!accounts.has(playerId)) accounts.set(playerId, playerLabel(record));
    }
    const accountList = [...accounts.entries()].map(([playerId, name]) => ({ playerId, name }));
    const total = records.length;
    const playerStats = accountList.map((account, index) => {
      const count = records.filter((record) => (Number(record.playerId) || 0) === account.playerId).length;
      return {
        ...account,
        count,
        color: PLAYER_COLORS[index % PLAYER_COLORS.length]
      };
    }).filter((account) => account.count > 0);
    const bars = playerStats.map((account) => {
      const percent = total > 0 ? account.count / total * 100 : 0;
      const title2 = `${account.name}: ${account.count} \u6761 (${percent.toFixed(1)}%)`;
      return `<span class="player-segment" style="flex:0 0 ${percent.toFixed(4)}%;background:${account.color}" title="${escapeHtml(title2)}"></span>`;
    }).join("");
    const legend = playerStats.map((account) => {
      const percent = total > 0 ? account.count / total * 100 : 0;
      return `<span class="player-legend-item" title="${escapeHtml(account.name)}: ${account.count} \u6761 (${percent.toFixed(1)}%)"><i style="background:${account.color}"></i>${escapeHtml(account.name)} <b>${account.count}</b></span>`;
    }).join("");
    const includeOriginal = meta.includeOriginal !== false;
    const exportRecords = includeOriginal ? records : records.map((record) => {
      const { original, ...rest } = record;
      return rest;
    });
    const payload = JSON.stringify(exportRecords).replaceAll("<", "\\u003c");
    const title = meta.title || "BC Multi-Account \u6D88\u606F\u8BB0\u5F55";
    const source = meta.source || "";
    const range = meta.range || "";
    const generated = formatDateTime(/* @__PURE__ */ new Date());
    return `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
:root { color-scheme: dark; }
* { box-sizing: border-box; }
body { margin: 0; background: #15171c; color: #e5e7eb; font: 14px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
header { position: sticky; top: 0; z-index: 10; padding: 14px 18px 10px; background: rgba(21,23,28,.95); border-bottom: 1px solid #2a2f3a; backdrop-filter: blur(8px); }
h1 { margin: 0 0 4px; font-size: 18px; }
.meta-line { display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; flex-wrap: wrap; }
.meta { color: #9ca3af; font-size: 12px; }
.player-chart { flex: 1 1 260px; max-width: 430px; min-width: 190px; }
.player-bars { display: flex; width: 100%; height: 9px; overflow: hidden; border-radius: 5px; background: #2a2f3a; }
.player-segment { height: 100%; }
.player-legend { display: flex; flex-wrap: wrap; gap: 3px 11px; margin-top: 5px; color: #9ca3af; font-size: 11px; }
.player-legend-item { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 180px; }
.player-legend-item i { display: inline-block; width: 8px; height: 8px; margin-right: 4px; border-radius: 50%; vertical-align: -1px; }
.player-legend-item b { color: #d1d5db; font-weight: 600; }
.search-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-top: 10px; }
#search { flex: 1 1 220px; min-width: 160px; padding: 7px 9px; border: 1px solid #374151; border-radius: 7px; background: #1f232b; color: #e5e7eb; outline: none; }
.select-row { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 8px; }
.select-label { display: flex; align-items: center; gap: 5px; color: #9ca3af; font-size: 12px; }
.select-label select {
  max-width: 180px;
  padding: 6px 8px;
  border: 1px solid #374151;
  border-radius: 7px;
  background: #1f232b;
  color: #e5e7eb;
  font: inherit;
  outline: none;
}
.select-label select:focus { border-color: #60a5fa; }
#kindFilters { display: flex; gap: 5px; flex-wrap: wrap; margin-top: 8px; }
.kind-filter { border: 1px solid #374151; border-radius: 7px; background: #1f232b; color: #cbd5e1; padding: 5px 9px; cursor: pointer; font: inherit; }
.kind-filter.active { background: #1e3a5f; border-color: #60a5fa; color: #fff; }
.kind-filter[aria-pressed="false"] { opacity: 0.48; text-decoration: line-through; }
#tabs { display: flex; gap: 5px; flex-wrap: wrap; margin-top: 8px; }
.tab { border: 1px solid #374151; border-radius: 7px; background: #1f232b; color: #cbd5e1; padding: 5px 9px; cursor: pointer; font: inherit; }
.tab.active { background: #1e3a5f; border-color: #60a5fa; color: #fff; }
main { padding: 10px 18px 30px; }
.count { color: #9ca3af; font-size: 12px; margin: 4px 0 8px; }
.row { display: grid; grid-template-columns: 100px 110px 150px 64px minmax(0,1fr); gap: 8px; padding: 7px 8px; border-bottom: 1px solid #262b35; align-items: start; }
.row:hover { background: #1b1f27; }
.time { color: #9ca3af; font-variant-numeric: tabular-nums; }
.room { color: #93c5fd; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.name {
  color: #f3f4f6;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 700;
}
.name.outlined {
  text-shadow: -1px -1px 0 #fff, 1px -1px 0 #fff, -1px 1px 0 #fff, 1px 1px 0 #fff;
}
.kind { color: #c4b5fd; font-size: 12px; }
.text { white-space: pre-wrap; overflow-wrap: anywhere; }
.text-original {
  margin-top: 3px;
  padding-left: 7px;
  border-left: 2px solid #34d399;
  color: #a7f3d0;
  font-size: 12px;
  line-height: 1.45;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
@media (max-width: 760px) {
  .row { grid-template-columns: 96px minmax(0,1fr); }
  .room, .name, .kind { grid-column: 2; }
  .text { grid-column: 2; }
}
</style>
</head>
<body>
<header>
  <h1>${escapeHtml(title)}</h1>
  <div class="meta-line">
    <div class="meta">${escapeHtml(source)}${range ? ` \xB7 ${escapeHtml(range)}` : ""} \xB7 \u751F\u6210\u4E8E ${escapeHtml(generated)} \xB7 ${total} \u6761</div>
    <div class="player-chart" aria-label="\u6BCF\u4E2A\u6536\u4FE1 Player \u7684\u6D88\u606F\u6761\u6570\u6BD4\u4F8B">
      <div class="player-bars" role="img" title="\u6BCF\u4E2A\u6536\u4FE1 Player \u7684\u6D88\u606F\u6761\u6570\u6BD4\u4F8B">${bars}</div>
      <div class="player-legend">${legend || '<span class="meta">\u6682\u65E0\u7EDF\u8BA1\u6570\u636E</span>'}</div>
    </div>
  </div>
  <div class="search-row">
    <input id="search" type="search" placeholder="\u641C\u7D22\u6D88\u606F\u3001\u89D2\u8272\u6216\u623F\u95F4\u2026">
  </div>
  <div class="select-row">
    <label class="select-label">\u65E5\u671F
      <select id="dateFilter" aria-label="\u6309\u65E5\u671F\u7B5B\u9009"></select>
    </label>
    <label class="select-label">\u623F\u95F4
      <select id="roomFilter" aria-label="\u6309\u623F\u95F4\u7B5B\u9009"></select>
    </label>
  </div>
  <div id="kindFilters" aria-label="\u6D88\u606F\u7C7B\u578B\u7B5B\u9009"></div>
  <div id="tabs" aria-label="\u6536\u4FE1 Player \u7B5B\u9009"></div>
</header>
<main>
  <div class="count" id="count"></div>
  <div id="rows"></div>
</main>
<script id="payload" type="application/json">${payload}<\/script>
<script>
const DATA = JSON.parse(document.getElementById("payload").textContent);
const SHOW_ORIGINAL = ${includeOriginal ? "true" : "false"};
const ACCOUNTS = ${JSON.stringify(accountList).replaceAll("<", "\\u003c")};
const KIND_LABEL = ${JSON.stringify({
      chat: "\u804A\u5929",
      whisper: "\u79C1\u804A",
      emote: "\u8868\u60C5",
      action: "\u52A8\u4F5C",
      activity: "\u4E92\u52A8",
      beep: "Beep",
      system: "\u7CFB\u7EDF"
    })};
const KIND_FILTERS = [
  { id: "chat", label: "Chat", kinds: ["chat"] },
  { id: "emote", label: "Emote", kinds: ["emote"] },
  { id: "action", label: "Action", kinds: ["action", "activity"] },
  { id: "whisper", label: "Whisper", kinds: ["whisper"] },
  { id: "beep", label: "Beep", kinds: ["beep"] },
  { id: "system", label: "\u7CFB\u7EDF\u6D88\u606F", kinds: ["system"] },
];
const kindVisible = { chat: true, emote: true, action: true, whisper: true, beep: true, system: true };
let current = "all";
let query = "";
let selectedDate = "all";
let selectedRoom = "all";
const kindFilters = document.getElementById("kindFilters");
const tabs = document.getElementById("tabs");
const rows = document.getElementById("rows");
const count = document.getElementById("count");
const dateFilter = document.getElementById("dateFilter");
const roomFilter = document.getElementById("roomFilter");

function dateKey(ts) {
  const d = new Date(ts);
  const pad = (value) => String(value).padStart(2, "0");
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}

function addOption(select, value, label) {
  const option = document.createElement("option");
  option.value = value;
  option.textContent = label;
  select.appendChild(option);
}

function addKindFilter(filter) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "kind-filter" + (kindVisible[filter.id] ? " active" : "");
  button.textContent = filter.label;
  button.dataset.kind = filter.id;
  button.setAttribute("aria-pressed", kindVisible[filter.id] ? "true" : "false");
  button.addEventListener("click", () => {
    kindVisible[filter.id] = !kindVisible[filter.id];
    button.classList.toggle("active", kindVisible[filter.id]);
    button.setAttribute("aria-pressed", kindVisible[filter.id] ? "true" : "false");
    render();
  });
  kindFilters.appendChild(button);
}
for (const filter of KIND_FILTERS) addKindFilter(filter);

function addTab(value, label) {
  const button = document.createElement("button");
  button.className = "tab" + (value === current ? " active" : "");
  button.textContent = label;
  button.addEventListener("click", () => {
    current = value;
    for (const el of tabs.querySelectorAll(".tab")) el.classList.toggle("active", el.dataset.value === value);
    render();
  });
  button.dataset.value = value;
  tabs.appendChild(button);
}

addTab("all", "\u5168\u90E8");
for (const account of ACCOUNTS) addTab(String(account.playerId), account.name);

addOption(dateFilter, "all", "[\u5168\u90E8]");
const dates = [...new Set(DATA.map(record => dateKey(record.ts)))].sort().reverse();
for (const date of dates) addOption(dateFilter, date, date);
dateFilter.addEventListener("change", () => {
  selectedDate = dateFilter.value;
  render();
});

addOption(roomFilter, "all", "[\u5168\u90E8]");
const rooms = [...new Set(DATA.map(record => String(record.room || "")))].sort((a, b) => a.localeCompare(b));
for (const room of rooms) addOption(roomFilter, room, room || "[\u65E0\u623F\u95F4]");
roomFilter.addEventListener("change", () => {
  selectedRoom = roomFilter.value;
  render();
});

function formatTime(ts) {
  const d = new Date(ts);
  const pad = (value) => String(value).padStart(2, "0");
  return pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " +
    pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds());
}

function kindVisibleFor(record) {
  const filter = KIND_FILTERS.find((item) => item.kinds.includes(record.kind));
  if (!filter) return true;
  return kindVisible[filter.id];
}

function isDarkNameColor(value) {
  const text = String(value || "").trim();
  let red;
  let green;
  let blue;
  let match = /^#([0-9a-f]{3,4})$/i.exec(text);
  if (match) {
    const hex = match[1];
    red = parseInt(hex[0] + hex[0], 16);
    green = parseInt(hex[1] + hex[1], 16);
    blue = parseInt(hex[2] + hex[2], 16);
  } else if ((match = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(text))) {
    red = parseInt(match[1].slice(0, 2), 16);
    green = parseInt(match[1].slice(2, 4), 16);
    blue = parseInt(match[1].slice(4, 6), 16);
  } else if ((match = /^rgba?\\(\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)/i.exec(text))) {
    red = Number(match[1]);
    green = Number(match[2]);
    blue = Number(match[3]);
  } else {
    return false;
  }
  const channel = (part) => {
    const v = part / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue) < 0.18;
}

function render() {
  rows.replaceChildren();
  const q = query.trim().toLowerCase();
  const filtered = DATA.filter(record => {
    if (current !== "all" && String(record.playerId) !== current) return false;
    if (!kindVisibleFor(record)) return false;
    if (selectedDate !== "all" && dateKey(record.ts) !== selectedDate) return false;
    if (selectedRoom !== "all" && String(record.room || "") !== selectedRoom) return false;
    if (!q) return true;
    return [record.text, SHOW_ORIGINAL ? record.original : "", record.name, record.room, record.account, record.playerName]
      .some(value => String(value || "").toLowerCase().includes(q));
  });
  count.textContent = filtered.length + " \u6761" + (filtered.length === DATA.length ? "" : "\uFF08\u5171 " + DATA.length + " \u6761\uFF09");
  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "meta";
    empty.textContent = "\u6CA1\u6709\u5339\u914D\u7684\u6D88\u606F";
    rows.appendChild(empty);
    return;
  }
  for (const record of filtered) {
    const row = document.createElement("div");
    row.className = "row";
    const time = document.createElement("div");
    time.className = "time";
    time.textContent = formatTime(record.ts);
    const room = document.createElement("div");
    room.className = "room";
    room.textContent = record.room ? "[" + record.room + "]" : "";
    if (record.room) room.title = record.room;
    const name = document.createElement("div");
    name.className = "name" + (isDarkNameColor(record.color) ? " outlined" : "");
    name.style.color = record.color || "#f3f4f6";
    const suffix = record.kind === "beep" && record.direction === "out"
      ? "\uFF08\u6211\u53D1\u51FA\uFF09"
      : (record.self ? "\uFF08\u6211\uFF09" : "");
    name.textContent = (record.name || "\u672A\u77E5") + (record.member ? " #" + record.member : "") + suffix;
    name.title = name.textContent;
    const kind = document.createElement("div");
    kind.className = "kind";
    kind.textContent = KIND_LABEL[record.kind] || record.kind;
    const text = document.createElement("div");
    text.className = "text";
    text.textContent = record.text;
    if (SHOW_ORIGINAL && record.original) {
      const original = document.createElement("div");
      original.className = "text-original";
      original.textContent = "\u539F\u6587\uFF1A" + record.original;
      text.appendChild(original);
    }
    row.append(time, room, name, kind, text);
    rows.appendChild(row);
  }
}

document.getElementById("search").addEventListener("input", (event) => {
  query = event.target.value;
  render();
});
render();
<\/script>
</body>
</html>`;
  }
  function downloadExport(records, meta = {}) {
    const html = generateExportHtml(records, meta);
    const stamp = (/* @__PURE__ */ new Date()).toISOString().slice(0, 19).replaceAll(":", "-");
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `BCMA-chat-${stamp}.html`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2e3);
  }

  // src/parent/log-dialog.js
  var RANGES = [
    { value: "24h", label: "\u6700\u8FD1 24 \u5C0F\u65F6", ms: 24 * 60 * 60 * 1e3 },
    { value: "7d", label: "\u6700\u8FD1 7 \u5929", ms: 7 * 24 * 60 * 60 * 1e3 },
    { value: "30d", label: "\u6700\u8FD1 30 \u5929", ms: 30 * 24 * 60 * 60 * 1e3 }
  ];
  function createLogDialog({ logger }) {
    let overlay;
    let sourceLabel;
    let rangeField;
    let rangeName = "24h";
    let source = "current";
    function includes(record) {
      if (record.kind === "whisper") return privateInput.checked;
      if (record.kind === "beep") return beepInput.checked;
      if (record.kind === "system") return systemInput.checked;
      return true;
    }
    let privateInput;
    let beepInput;
    let systemInput;
    let originalInput;
    function makeCheck(labelText, checked = false) {
      const label = document.createElement("label");
      label.className = "bcma-log-check";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = checked;
      label.appendChild(input);
      label.appendChild(document.createTextNode(labelText));
      return { label, input };
    }
    function mount() {
      overlay = document.createElement("div");
      overlay.id = "bcma-log-overlay";
      overlay.hidden = true;
      const panel = document.createElement("section");
      panel.id = "bcma-log-panel";
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-modal", "true");
      panel.setAttribute("aria-label", "\u5BFC\u51FA\u6D88\u606F\u8BB0\u5F55");
      const header = document.createElement("div");
      header.className = "bcma-log-header";
      const title = document.createElement("h2");
      title.className = "bcma-log-title";
      title.textContent = "\u5BFC\u51FA\u6D88\u606F\u8BB0\u5F55";
      const close = document.createElement("button");
      close.type = "button";
      close.id = "bcma-log-close";
      close.textContent = "\xD7";
      close.title = "\u5173\u95ED";
      close.addEventListener("click", closeDialog);
      header.append(title, close);
      panel.appendChild(header);
      sourceLabel = document.createElement("div");
      sourceLabel.className = "bcma-log-source";
      panel.appendChild(sourceLabel);
      rangeField = document.createElement("div");
      rangeField.className = "bcma-log-field";
      const rangeTitle = document.createElement("div");
      rangeTitle.className = "bcma-log-field-title";
      rangeTitle.textContent = "\u65F6\u95F4\u8303\u56F4";
      rangeField.appendChild(rangeTitle);
      const rangeOptions = document.createElement("div");
      rangeOptions.className = "bcma-log-inline";
      for (const range of RANGES) {
        const label = document.createElement("label");
        label.className = "bcma-log-check";
        const input = document.createElement("input");
        input.type = "radio";
        input.name = "bcma-log-range";
        input.value = range.value;
        input.checked = range.value === rangeName;
        input.addEventListener("change", () => {
          rangeName = range.value;
        });
        label.append(input, document.createTextNode(range.label));
        rangeOptions.appendChild(label);
      }
      rangeField.appendChild(rangeOptions);
      panel.appendChild(rangeField);
      const includeTitle = document.createElement("div");
      includeTitle.className = "bcma-log-field-title";
      includeTitle.textContent = "\u5305\u542B\u5185\u5BB9";
      panel.appendChild(includeTitle);
      const privateCheck = makeCheck("\u6084\u6084\u8BDD", true);
      privateInput = privateCheck.input;
      const beepCheck = makeCheck("\u79C1\u804A", true);
      beepInput = beepCheck.input;
      const systemCheck = makeCheck("\u7CFB\u7EDF\u6D88\u606F", false);
      systemInput = systemCheck.input;
      const originalCheck = makeCheck("\u5305\u542B WCE \u53CD\u6DF7\u6DC6\u539F\u6587", true);
      originalInput = originalCheck.input;
      panel.append(privateCheck.label, beepCheck.label, systemCheck.label, originalCheck.label);
      const footer = document.createElement("div");
      footer.className = "bcma-log-footer";
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.className = "bcma-log-btn";
      cancel.textContent = "\u53D6\u6D88";
      cancel.addEventListener("click", closeDialog);
      const exportButton = document.createElement("button");
      exportButton.type = "button";
      exportButton.className = "bcma-log-btn primary";
      exportButton.textContent = "\u5BFC\u51FA HTML";
      exportButton.addEventListener("click", doExport);
      footer.append(cancel, exportButton);
      panel.appendChild(footer);
      overlay.appendChild(panel);
      overlay.addEventListener("click", (event) => {
        if (event.target === overlay) closeDialog();
      });
      document.body.appendChild(overlay);
    }
    function openDialog(nextSource) {
      source = nextSource === "cache" ? "cache" : "current";
      sourceLabel.textContent = source === "cache" ? "\u6765\u6E90\uFF1A\u672C\u5730\u6D88\u606F\u7F13\u5B58" : "\u6765\u6E90\uFF1A\u5F53\u524D\u4F1A\u8BDD\u6D88\u606F";
      rangeField.hidden = source !== "cache";
      privateInput.checked = true;
      beepInput.checked = true;
      systemInput.checked = false;
      originalInput.checked = true;
      overlay.hidden = false;
    }
    function closeDialog() {
      if (overlay) overlay.hidden = true;
    }
    async function doExport() {
      try {
        const now = Date.now();
        let records;
        let rangeText = "";
        if (source === "cache") {
          const range = RANGES.find((item) => item.value === rangeName) || RANGES[0];
          records = await logger.queryCache(now - range.ms, now);
          rangeText = range.label;
        } else {
          records = logger.currentRecords();
        }
        records = (records || []).filter(includes);
        if (records.length === 0) {
          window.alert("\u6240\u9009\u8303\u56F4\u5185\u6CA1\u6709\u53EF\u5BFC\u51FA\u7684\u6D88\u606F\u3002");
          return;
        }
        downloadExport(records, {
          title: "BC Multi-Account \u6D88\u606F\u8BB0\u5F55",
          source: source === "cache" ? "\u672C\u5730\u6D88\u606F\u7F13\u5B58" : "\u5F53\u524D\u4F1A\u8BDD\u6D88\u606F",
          range: rangeText,
          includeOriginal: originalInput.checked
        });
        closeDialog();
      } catch (err) {
        console.error("[BC Multi] export failed", err);
        window.alert(`\u5BFC\u51FA\u5931\u8D25\uFF1A${err?.message || err}`);
      }
    }
    return { mount, open: openDialog, close: closeDialog };
  }

  // src/core/room-nav.js
  function getRoomState() {
    const inRoom = typeof window.ServerPlayerIsInChatRoom === "function" ? window.ServerPlayerIsInChatRoom() : false;
    const characters = window.ChatRoomData?.Character;
    const roomCharacter = window.ChatRoomCharacter;
    return {
      inRoom,
      name: window.ChatRoomData?.Name ?? "",
      space: window.ChatRoomData?.Space ?? "",
      memberCount: Array.isArray(characters) ? characters.length : Array.isArray(roomCharacter) ? roomCharacter.length : 0,
      screen: window.CurrentScreen,
      loggedIn: typeof window.ServerIsLoggedIn === "function" ? window.ServerIsLoggedIn() : false
    };
  }
  async function leaveRoom() {
    const previousRoom = window.ChatRoomData?.Name ?? "";
    if (!window.ServerPlayerIsInChatRoom()) {
      return { ok: true, previousRoom, currentRoom: "" };
    }
    try {
      window.ChatRoomLeave();
      await window.CommonSetScreen("Online", "ChatSearch");
      await waitFor(
        () => !window.ServerPlayerIsInChatRoom() && window.CurrentScreen === "ChatSearch",
        5e3
      ).catch(() => false);
      return { ok: true, previousRoom, currentRoom: "" };
    } catch (err) {
      return { ok: false, error: err?.name || "LeaveFailed", previousRoom, currentRoom: previousRoom };
    }
  }
  async function joinRoomByName(roomName) {
    const previousRoom = window.ChatRoomData?.Name ?? "";
    if (typeof roomName !== "string" || roomName.trim() === "") {
      return { ok: false, error: "EmptyRoomName", previousRoom, currentRoom: previousRoom };
    }
    const target = roomName.trim();
    if (window.ServerPlayerIsInChatRoom() && previousRoom === target) {
      return { ok: true, roomName: target, previousRoom, currentRoom: target };
    }
    if (typeof window.ServerRoomJoin !== "function") {
      return { ok: false, error: "ServerRoomJoinUnavailable", previousRoom, currentRoom: previousRoom };
    }
    try {
      if (window.ServerPlayerIsInChatRoom()) window.ChatRoomLeave();
      await window.CommonSetScreen("Online", "ChatSearch");
      const result = await window.ServerRoomJoin(target);
      if (!result?.ok) {
        return {
          ok: false,
          error: result?.error?.name || "JoinFailed",
          previousRoom,
          currentRoom: window.ChatRoomData?.Name ?? ""
        };
      }
      const synced = await waitFor(
        () => window.CurrentScreen === "ChatRoom" && window.ChatRoomData?.Name === target,
        1e4
      ).catch(() => false);
      if (!synced && window.ChatRoomData?.Name !== target) {
        return {
          ok: false,
          error: "RoomSyncTimeout",
          previousRoom,
          currentRoom: window.ChatRoomData?.Name ?? ""
        };
      }
      return {
        ok: true,
        roomName: target,
        previousRoom,
        currentRoom: window.ChatRoomData?.Name ?? target
      };
    } catch (err) {
      return {
        ok: false,
        error: err?.name || "JoinFailed",
        previousRoom,
        currentRoom: window.ChatRoomData?.Name ?? ""
      };
    }
  }

  // src/core/room-rules.js
  function canFollowRooms(active, target, busy = false) {
    if (busy || !active || !target) return false;
    if (active.key === target.key) return false;
    if (!active.loggedIn || !active.online || !target.loggedIn || !target.online) return false;
    if (!target.inRoom || !target.room) return false;
    if (!active.inRoom || !active.room) return true;
    return active.room !== target.room;
  }
  function canSwapRooms(active, target, busy = false) {
    if (!canFollowRooms(active, target, busy)) return false;
    if (!active.inRoom || !active.room) return true;
    return Number(active.roomMemberCount) > 1;
  }

  // src/parent/room-coordinator.js
  function withTimeout(promise, ms, label) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        console.warn(`[BC Multi] room ${label} timeout`);
        resolve(null);
      }, ms);
      Promise.resolve(promise).then((value) => {
        clearTimeout(timer);
        resolve(value);
      }, (err) => {
        clearTimeout(timer);
        console.warn(`[BC Multi] room ${label} failed`, err);
        resolve(null);
      });
    });
  }
  function createRoomCoordinator({ state, accounts, feed, onChange }) {
    let seq = 0;
    const pending = /* @__PURE__ */ new Map();
    function activeAccount() {
      return state.accounts.find((a) => a.key === state.activeKey);
    }
    function notify(text, level = "warning") {
      try {
        const toast = window.ToastManager;
        if (toast && typeof toast[level] === "function") {
          toast[level](text, { category: "BCMultiAccount" });
          return;
        }
      } catch {
      }
      if (level === "error" || level === "warning") window.alert(text);
      else console.info(`[BC Multi] ${text}`);
    }
    function requestState(acc) {
      if (!acc) return Promise.resolve(null);
      if (acc.top) return Promise.resolve(getRoomState());
      const reqId = `room-state-${++seq}`;
      return withTimeout(new Promise((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(reqId);
          resolve(null);
        }, 4e3);
        pending.set(reqId, { accKey: acc.key, resolve, timer });
        accounts.postTo(acc, { type: MSG.ROOM_STATE_REQUEST, reqId });
      }), 4500, "state");
    }
    function requestJoin(acc, roomName) {
      if (!acc || !roomName) return Promise.resolve(null);
      if (acc.top) return withTimeout(joinRoomByName(roomName), 3e4, "join");
      const reqId = `room-join-${++seq}`;
      return withTimeout(new Promise((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(reqId);
          resolve(null);
        }, 3e4);
        pending.set(reqId, { accKey: acc.key, resolve, timer });
        accounts.postTo(acc, { type: MSG.ROOM_JOIN, reqId, roomName });
      }), 31e3, "join");
    }
    function requestLeave(acc) {
      if (!acc) return Promise.resolve(null);
      if (acc.top) return withTimeout(leaveRoom(), 15e3, "leave");
      const reqId = `room-leave-${++seq}`;
      return withTimeout(new Promise((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(reqId);
          resolve(null);
        }, 15e3);
        pending.set(reqId, { accKey: acc.key, resolve, timer });
        accounts.postTo(acc, { type: MSG.ROOM_LEAVE, reqId });
      }), 16e3, "leave");
    }
    function handleMessage(acc, data) {
      if (!data || data.type !== MSG.ROOM_STATE && data.type !== MSG.ROOM_JOIN_RESULT && data.type !== MSG.ROOM_LEAVE_RESULT) {
        return false;
      }
      const entry = pending.get(data.reqId);
      if (!entry || entry.accKey !== acc.key) return true;
      pending.delete(data.reqId);
      clearTimeout(entry.timer);
      entry.resolve(data);
      return true;
    }
    function canFollow(target) {
      return canFollowRooms(activeAccount(), target, state.roomBusy);
    }
    function canSwap(target) {
      return canSwapRooms(activeAccount(), target, state.roomBusy);
    }
    function applyState(acc, roomState) {
      if (!acc || !roomState) return;
      acc.inRoom = !!roomState.inRoom;
      acc.room = roomState.name || "";
      acc.roomSpace = roomState.space || "";
      acc.roomMemberCount = Number(roomState.memberCount) || 0;
    }
    async function applyRoom(acc, fallbackRoom) {
      const fresh = await requestState(acc);
      if (fresh) {
        applyState(acc, fresh);
      } else {
        acc.inRoom = !!fallbackRoom;
        acc.room = fallbackRoom || "";
        if (!fallbackRoom) {
          acc.roomSpace = "";
          acc.roomMemberCount = 0;
        }
      }
      onChange?.();
    }
    async function rollback(acc, roomName) {
      if (!acc || !roomName) return false;
      const result = await requestJoin(acc, roomName);
      if (!result || !result.ok) return false;
      await applyRoom(acc, result.currentRoom || roomName);
      return true;
    }
    async function follow(target) {
      const active = activeAccount();
      if (!canFollow(target)) return;
      state.roomBusy = true;
      onChange?.();
      try {
        const [a, b] = await Promise.all([requestState(active), requestState(target)]);
        if (!a || !b?.inRoom || !b.name || a.inRoom && (!a.name || a.name === b.name)) {
          notify("\u623F\u95F4\u72B6\u6001\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u8BD5\u3002", "warning");
          return;
        }
        const result = await requestJoin(active, b.name);
        if (!result || !result.ok) {
          if (a.inRoom) await rollback(active, a.name);
          notify(`\u8FDB\u5165\u623F\u95F4\u5931\u8D25\uFF1A${result?.error || "\u672A\u77E5\u9519\u8BEF"}`, "error");
          return;
        }
        await applyRoom(active, result.currentRoom || b.name);
        notify(`\u5DF2\u8FDB\u5165 ${b.name}\u3002`, "info");
      } finally {
        state.roomBusy = false;
        onChange?.();
      }
    }
    async function swap(target) {
      const active = activeAccount();
      if (!canSwap(target)) return;
      state.roomBusy = true;
      onChange?.();
      try {
        const [a, b] = await Promise.all([requestState(active), requestState(target)]);
        if (!a || !b?.inRoom || !b.name || a.inRoom && (!a.name || a.name === b.name)) {
          notify("\u623F\u95F4\u72B6\u6001\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u8BD5\u3002", "warning");
          return;
        }
        if (!a.inRoom) {
          const entered = await requestJoin(active, b.name);
          if (!entered || !entered.ok) {
            notify(`\u524D\u53F0\u8D26\u53F7\u8FDB\u5165 ${b.name} \u5931\u8D25\uFF1A${entered?.error || "\u672A\u77E5\u9519\u8BEF"}`, "error");
            return;
          }
          await applyRoom(active, entered.currentRoom || b.name);
          const left = await requestLeave(target);
          if (!left || !left.ok) {
            await requestLeave(active);
            await applyRoom(active, "");
            notify(`\u540E\u53F0\u8D26\u53F7\u79BB\u5F00\u623F\u95F4\u5931\u8D25\uFF1A${left?.error || "\u672A\u77E5\u9519\u8BEF"}`, "error");
            return;
          }
          await applyRoom(target, "");
          notify(`\u5DF2\u4EA4\u6362\uFF1A${b.name} \u7531\u524D\u53F0\u63A5\u7BA1\uFF0C${target.name} \u5DF2\u79BB\u5F00\u623F\u95F4\u3002`, "info");
          return;
        }
        if ((Number(a.memberCount) || 0) <= 1) {
          notify("\u524D\u53F0\u623F\u95F4\u53EA\u6709\u4F60\u4E00\u4E2A\u4EBA\uFF0C\u4EA4\u6362\u53EF\u80FD\u5BFC\u81F4\u623F\u95F4\u6D88\u5931\uFF0C\u5DF2\u53D6\u6D88\u3002", "warning");
          return;
        }
        const first = await requestJoin(active, b.name);
        if (!first || !first.ok) {
          await rollback(active, a.name);
          notify(`\u524D\u53F0\u8D26\u53F7\u8FDB\u5165 ${b.name} \u5931\u8D25\uFF1A${first?.error || "\u672A\u77E5\u9519\u8BEF"}`, "error");
          return;
        }
        await applyRoom(active, first.currentRoom || b.name);
        const second = await requestJoin(target, a.name);
        if (second && second.ok) {
          await applyRoom(target, second.currentRoom || a.name);
          notify(`\u5DF2\u4EA4\u6362\uFF1A${a.name} \u21C4 ${b.name}\u3002`, "info");
          return;
        }
        const backgroundBack = await rollback(target, b.name);
        const foregroundBack = await rollback(active, a.name);
        if (backgroundBack && foregroundBack) {
          notify(`\u4EA4\u6362\u5931\u8D25\uFF0C\u5DF2\u6062\u590D\u539F\u623F\u95F4\uFF1A${second?.error || "\u672A\u77E5\u9519\u8BEF"}`, "error");
        } else {
          notify(
            `\u4EA4\u6362\u90E8\u5206\u5931\u8D25\uFF1A\u540E\u53F0\u8D26\u53F7${backgroundBack ? "\u5DF2\u56DE\u5230" : "\u672A\u80FD\u56DE\u5230"} ${b.name}\uFF1B\u524D\u53F0\u8D26\u53F7${foregroundBack ? "\u5DF2\u56DE\u5230" : "\u672A\u80FD\u56DE\u5230"} ${a.name}\u3002\u8BF7\u624B\u52A8\u68C0\u67E5\u3002`,
            "error"
          );
        }
      } finally {
        state.roomBusy = false;
        onChange?.();
      }
    }
    return {
      handleMessage,
      canFollow,
      canSwap,
      follow,
      swap,
      requestState,
      requestJoin
    };
  }

  // src/parent/broadcast-controller.js
  function createBroadcastController({ state, settings, accounts }) {
    function handleSource(sourceKey, payload) {
      if (!payload || typeof sourceKey !== "number") return;
      const sourceRoom = String(payload.room || "").trim();
      if (!sourceRoom) return;
      const text = buildBroadcastText(payload);
      if (!text) return;
      const channels = Array.isArray(settings.broadcastChannels) ? settings.broadcastChannels : [];
      const deliveries = /* @__PURE__ */ new Map();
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
        const previous = deliveries.get(target.key);
        if (previous && previous.visibility === "public") continue;
        deliveries.set(target.key, {
          target,
          visibility,
          targetId: visibility === "self" ? member : null
        });
      }
      for (const { target, targetId } of deliveries.values()) {
        if (target.top) {
          sendBroadcastAction(text, targetId);
        } else {
          accounts.postTo(target, {
            type: MSG.BROADCAST_FORWARD,
            text,
            target: targetId
          });
        }
      }
    }
    return { handleSource };
  }

  // src/core/quick.js
  var QUICK_SKILLS = Object.freeze([
    "Bondage",
    "SelfBondage",
    "LockPicking",
    "Evasion",
    "Willpower",
    "Infiltration",
    "Dressage"
  ]);
  var QUICK_MONEY_STEPS = Object.freeze([-1e4, -100, 100, 1e4]);
  var QUICK_SKILL_STEPS = Object.freeze([-10, -1, 1, 10]);
  var QUICK_ITEM_DELAY_MS = 100;
  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }
  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
  function skillLevel(player, type) {
    const skill = Array.isArray(player?.Skill) ? player.Skill.find((entry) => entry && entry.Type === type) : null;
    return clamp(Number(skill?.Level) || 0, 0, 10);
  }
  function hasPrivateRoom(win) {
    if (!win) return false;
    if (typeof win.LogQuery === "function") return !!win.LogQuery("RentRoom", "PrivateRoom");
    return false;
  }
  function hasWardrobe(win) {
    if (!win) return false;
    if (typeof win.LogQuery === "function") return !!win.LogQuery("Wardrobe", "PrivateRoom");
    const player = win.Player;
    return Array.isArray(player?.Wardrobe) && player.Wardrobe.some(Boolean);
  }
  function collectItemAssets(win) {
    if (!win) return [];
    const groups = Array.isArray(win.AssetGroup) ? win.AssetGroup : [];
    const assets = [];
    const seen = /* @__PURE__ */ new Set();
    for (const group of groups) {
      if (!group || !group.Clothing && group.Category !== "Item") continue;
      if (!Array.isArray(group.Asset)) continue;
      for (const asset of group.Asset) {
        if (!asset || typeof asset.Name !== "string" || !asset.Name || asset.Enable === false) continue;
        const key = `${group.Name}/${asset.Name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        assets.push({ group: group.Name, name: asset.Name });
      }
    }
    return assets;
  }
  function readQuickState(win) {
    const player = win?.Player;
    if (!player) return null;
    return {
      money: Number(player.Money) || 0,
      skills: QUICK_SKILLS.map((type) => ({ type, level: skillLevel(player, type) })),
      hasWardrobe: hasWardrobe(win),
      ownedItems: Array.isArray(player.Inventory) ? player.Inventory.length : 0,
      totalItems: collectItemAssets(win).length
    };
  }
  function adjustMoney(win, delta) {
    const player = win?.Player;
    if (!player) return null;
    const amount = Number(delta) || 0;
    player.Money = Math.max(0, Math.floor((Number(player.Money) || 0) + amount));
    if (typeof win.ServerPlayerSync === "function") win.ServerPlayerSync();
    return readQuickState(win);
  }
  function adjustSkill(win, type, delta) {
    const player = win?.Player;
    if (!player || !QUICK_SKILLS.includes(type)) return null;
    const next = clamp(skillLevel(player, type) + (Number(delta) || 0), 0, 10);
    if (typeof win.SkillChange === "function") {
      win.SkillChange(player, type, next, 0);
    }
    return readQuickState(win);
  }
  function spendMoney(win, player, amount) {
    if (typeof win.CharacterChangeMoney === "function") {
      win.CharacterChangeMoney(player, -amount);
      return;
    }
    player.Money = Math.max(0, (Number(player.Money) || 0) - amount);
    if (typeof win.ServerPlayerSync === "function") win.ServerPlayerSync();
  }
  function addPrivateRoomLog(win, name) {
    if (typeof win.LogAdd === "function") {
      win.LogAdd(name, "PrivateRoom");
      return;
    }
    if (Array.isArray(win.Player?.Log)) {
      win.Player.Log.push({ Name: name, Group: "PrivateRoom" });
    }
  }
  function acquireWardrobe(win) {
    const player = win?.Player;
    if (!player) return null;
    const state = readQuickState(win);
    if (state.hasWardrobe) return state;
    const roomOwned = hasPrivateRoom(win);
    const cost = roomOwned ? 100 : 350;
    const money = Number(player.Money) || 0;
    if (money < cost) {
      state.error = roomOwned ? "\u91D1\u94B1\u4E0D\u8DB3\uFF1A\u8D2D\u4E70\u8863\u67DC\u9700\u8981 100\u3002" : "\u91D1\u94B1\u4E0D\u8DB3\uFF1A\u8D2D\u4E70\u79C1\u4EBA\u623F\u95F4\u548C\u8863\u67DC\u5171\u9700\u8981 350\u3002";
      return state;
    }
    if (!roomOwned) {
      spendMoney(win, player, 250);
      addPrivateRoomLog(win, "RentRoom");
    }
    spendMoney(win, player, 100);
    addPrivateRoomLog(win, "Wardrobe");
    return readQuickState(win);
  }
  async function acquireAllItems(win, onProgress) {
    const player = win?.Player;
    if (!player) return null;
    const assets = collectItemAssets(win);
    const total = assets.length;
    const available = typeof win.InventoryAvailable === "function" ? (name, group) => win.InventoryAvailable(player, name, group) : (name, group) => Array.isArray(player.Inventory) && player.Inventory.some((item) => item?.Name === name && item?.Group === group);
    for (let index = 0; index < assets.length; index++) {
      const asset = assets[index];
      if (!available(asset.name, asset.group) && typeof win.InventoryAdd === "function") {
        try {
          win.InventoryAdd(player, asset.name, asset.group, false);
          onProgress?.({
            owned: Array.isArray(player.Inventory) ? player.Inventory.length : 0,
            total
          });
          if (index < assets.length - 1) await delay(QUICK_ITEM_DELAY_MS);
        } catch (err) {
          console.warn("[BC Multi] inventory add failed", asset, err);
        }
      }
    }
    if (typeof win.ServerPlayerInventorySync === "function") win.ServerPlayerInventorySync();
    return readQuickState(win);
  }

  // src/parent/quick-controller.js
  function createQuickController({ state }) {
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
    function action(key, action2) {
      const win = windowFor(key);
      if (!win || !action2) return null;
      switch (action2.type) {
        case "money":
          return adjustMoney(win, action2.delta);
        case "skill":
          return adjustSkill(win, action2.skill, action2.delta);
        case "wardrobe":
          return acquireWardrobe(win);
        case "items":
          return acquireAllItems(win, action2.onProgress);
        default:
          return null;
      }
    }
    return { getState, action };
  }

  // src/core/settings-sync.js
  var SYNC_SETTING_KEYS = Object.freeze([
    "ChatSettings",
    "VisualSettings",
    "AudioSettings",
    "GameplaySettings",
    "ArousalSettings",
    "ImmersionSettings",
    "RestrictionSettings",
    "OnlineSettings",
    "GraphicsSettings",
    "NotificationSettings",
    "GenderSettings",
    "OnlineSharedSettings"
  ]);
  var OTHER_SETTING = "Other";
  var OTHER_FIELDS = Object.freeze([
    "AllowedInteractions",
    "ChatSearchSettings",
    "KeybindingSettings",
    "PermissionItems"
  ]);
  var SYNC_SECTIONS = [...SYNC_SETTING_KEYS, OTHER_SETTING];
  function clone(value) {
    if (value === void 0) return void 0;
    try {
      return JSON.parse(JSON.stringify(value));
    } catch {
      return value;
    }
  }
  function objectOf(value) {
    return value && typeof value === "object" ? value : {};
  }
  function readSettingsSnapshot(win) {
    const player = win?.Player;
    if (!player) return null;
    const snapshot = {};
    for (const key of SYNC_SETTING_KEYS) {
      snapshot[key] = clone(player[key]);
    }
    const other = {};
    for (const field of OTHER_FIELDS) other[field] = clone(player[field]);
    snapshot[OTHER_SETTING] = other;
    return snapshot;
  }
  function diffSettings(reference, target) {
    if (!reference || !target) return [];
    const diffs = [];
    for (const setting of SYNC_SECTIONS) {
      const left = objectOf(reference[setting]);
      const right = objectOf(target[setting]);
      const fields = [.../* @__PURE__ */ new Set([...Object.keys(left), ...Object.keys(right)])].sort();
      for (const field of fields) {
        if (JSON.stringify(left[field]) === JSON.stringify(right[field])) continue;
        diffs.push({
          setting,
          field,
          reference: clone(left[field]),
          target: clone(right[field])
        });
      }
    }
    return diffs;
  }
  function syncSetting(win, setting) {
    if (!win?.Player) return;
    if (typeof win.ServerAccountUpdate?.QueueData === "function") {
      win.ServerAccountUpdate.QueueData({ [setting]: win.Player[setting] });
    } else if (typeof win.ServerPlayerSync === "function") {
      win.ServerPlayerSync();
    }
  }
  function syncOtherField(win, field) {
    if (!win?.Player) return;
    if (field === "PermissionItems") {
      if (typeof win.ServerAccountUpdate?.QueueData === "function" && typeof win.ServerPackItemPermissions === "function") {
        win.ServerAccountUpdate.QueueData(win.ServerPackItemPermissions(win.Player.PermissionItems));
        return;
      }
    }
    if (typeof win.ServerAccountUpdate?.QueueData === "function") {
      win.ServerAccountUpdate.QueueData({ [field]: win.Player[field] });
    } else if (typeof win.ServerPlayerSync === "function") {
      win.ServerPlayerSync();
    }
  }
  function applySettingsField(win, reference, setting, field) {
    if (!win?.Player || typeof field !== "string") return false;
    if (setting === OTHER_SETTING) {
      if (!OTHER_FIELDS.includes(field)) return false;
      const source2 = objectOf(reference?.[OTHER_SETTING]);
      if (source2[field] === void 0) delete win.Player[field];
      else win.Player[field] = clone(source2[field]);
      syncOtherField(win, field);
      return true;
    }
    if (!SYNC_SETTING_KEYS.includes(setting)) return false;
    const source = objectOf(reference?.[setting]);
    const player = win.Player;
    const target = objectOf(player[setting]);
    if (source[field] === void 0) delete target[field];
    else target[field] = clone(source[field]);
    player[setting] = target;
    syncSetting(win, setting);
    return true;
  }
  function applyAllSettings(win, reference, editableOnly = false) {
    if (!win?.Player || !reference) return 0;
    const target = readSettingsSnapshot(win);
    const diffs = diffSettings(reference, target).filter((diff) => !editableOnly || isEditableField(diff.setting, diff.field));
    const bySetting = /* @__PURE__ */ new Map();
    for (const diff of diffs) {
      if (!bySetting.has(diff.setting)) bySetting.set(diff.setting, /* @__PURE__ */ new Set());
      bySetting.get(diff.setting).add(diff.field);
    }
    for (const [setting, fields] of bySetting) {
      if (setting === OTHER_SETTING) {
        const source2 = objectOf(reference[OTHER_SETTING]);
        for (const field of fields) {
          if (source2[field] === void 0) delete win.Player[field];
          else win.Player[field] = clone(source2[field]);
        }
        for (const field of fields) syncOtherField(win, field);
        continue;
      }
      const source = objectOf(reference[setting]);
      const player = win.Player;
      const targetSetting = objectOf(player[setting]);
      for (const field of fields) {
        if (source[field] === void 0) delete targetSetting[field];
        else targetSetting[field] = clone(source[field]);
      }
      player[setting] = targetSetting;
      syncSetting(win, setting);
    }
    return diffs.length;
  }

  // src/core/extension-sync.js
  function clone2(value) {
    if (value === void 0) return void 0;
    try {
      return JSON.parse(JSON.stringify(value));
    } catch {
      return value;
    }
  }
  function readExtensionSnapshot(win) {
    const settings = win?.Player?.ExtensionSettings;
    if (!settings || typeof settings !== "object") return {};
    return clone2(settings);
  }
  function diffExtensions(reference, target) {
    const left = reference && typeof reference === "object" ? reference : {};
    const right = target && typeof target === "object" ? target : {};
    const fields = [.../* @__PURE__ */ new Set([...Object.keys(left), ...Object.keys(right)])].sort();
    const diffs = [];
    for (const field of fields) {
      if (JSON.stringify(left[field]) === JSON.stringify(right[field])) continue;
      diffs.push({
        setting: "ExtensionSettings",
        field,
        reference: clone2(left[field]),
        target: clone2(right[field])
      });
    }
    return diffs;
  }
  function applyExtensionField(win, reference, field) {
    const player = win?.Player;
    if (!player || typeof field !== "string") return false;
    if (!player.ExtensionSettings || typeof player.ExtensionSettings !== "object") {
      player.ExtensionSettings = {};
    }
    const source = reference && typeof reference === "object" ? reference : {};
    const removing = source[field] === void 0;
    player.ExtensionSettings[field] = removing ? null : clone2(source[field]);
    try {
      if (typeof win.ServerPlayerExtensionSettingsSync === "function") {
        win.ServerPlayerExtensionSettingsSync(field);
      } else if (typeof win.ServerAccountUpdate?.QueueData === "function") {
        win.ServerAccountUpdate.QueueData({ ExtensionSettings: player.ExtensionSettings });
      } else if (typeof win.ServerPlayerSync === "function") {
        win.ServerPlayerSync();
      }
    } finally {
      if (removing) delete player.ExtensionSettings[field];
    }
    return true;
  }

  // src/parent/sync-controller.js
  function createSyncController({ state }) {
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
        diffs: diffSettings(reference, target)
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
      applyExtension
    };
  }

  // src/parent/index.js
  function initParent() {
    installBroadcastDebug();
    const state = createParentState();
    const settings = loadSettings();
    state.settings = settings;
    const feed = createFeed(state);
    const logger = createLogger({ state, settings });
    state.logger = logger;
    const logDialog = createLogDialog({ logger });
    state.logDialog = logDialog;
    let accounts;
    let historyRestore;
    let settingsDialog;
    let roomCoordinator;
    let broadcastChannelsCleared = false;
    function clearBroadcastChannelsOnPageHide(event) {
      if (window.top !== window) return;
      if (event?.persisted) return;
      if (broadcastChannelsCleared) return;
      broadcastChannelsCleared = true;
      settings.broadcastChannels = [];
      saveSettings(settings);
    }
    function configureAccount(acc) {
      const sound = acc.key === state.activeKey ? settings.sounds.active : settings.sounds.background;
      if (acc.top) {
        state.topAudio?.setMode(sound);
        state.topReconnect?.configure({
          reconnect: settings.autoReconnect,
          remember: true
        });
      } else if (acc.frame) {
        accounts?.postTo(acc, {
          type: MSG.CONFIG,
          reconnect: settings.autoReconnect,
          remember: true,
          sound
        });
      }
    }
    function configureAllAccounts() {
      for (const account of state.accounts) configureAccount(account);
    }
    function applySettings() {
      saveSettings(settings);
      configureAllAccounts();
      historyRestore?.refresh();
    }
    const quickController = createQuickController({ state });
    const syncController = createSyncController({ state });
    settingsDialog = createSettingsDialog({
      settings,
      onChange: applySettings,
      logger,
      logDialog,
      getAccounts: () => state.accounts,
      quick: quickController,
      sync: syncController
    });
    const toolbar = createToolbar({
      state,
      feed,
      handlers: {
        onSwitch: (key) => accounts.switchTo(key),
        onAdd: () => accounts.add(),
        onRemove: (key) => accounts.remove(key),
        onSettings: () => settingsDialog.open(),
        canFollow: (acc) => roomCoordinator?.canFollow(acc) ?? false,
        canSwap: (acc) => roomCoordinator?.canSwap(acc) ?? false,
        onFollow: (acc) => roomCoordinator?.follow(acc),
        onSwap: (acc) => roomCoordinator?.swap(acc)
      }
    });
    accounts = createAccounts({
      state,
      render: () => toolbar.render(),
      configureAccount,
      afterSwitch: () => {
        feed.render();
        settingsDialog?.refresh();
      },
      onAccountRemoved: (key) => {
        settingsDialog?.pruneAccount(key);
        historyRestore?.remove(key);
      },
      onAccountUpdated: (acc) => historyRestore?.onAccount(acc)
    });
    historyRestore = createHistoryRestore({ state, settings, accounts, logger });
    roomCoordinator = createRoomCoordinator({
      state,
      accounts,
      feed,
      onChange: () => scheduleRender()
    });
    const broadcastController = createBroadcastController({ state, settings, accounts });
    function scheduleRender() {
      if (state.renderTimer) return;
      state.renderTimer = setTimeout(() => {
        state.renderTimer = null;
        toolbar.render();
        settingsDialog?.refresh();
      }, 80);
    }
    function topTransport() {
      return {
        requestCredential(account, reqId) {
          if (Date.now() < state.pausedUntil) {
            state.topReconnect?.resolveCredential(reqId, {
              password: null,
              reason: "paused",
              retryIn: state.pausedUntil - Date.now() + 1e3
            });
            return;
          }
          const password = state.credentials.get(normalizeAccountName(account)) || null;
          state.topReconnect?.resolveCredential(reqId, {
            password,
            reason: password ? void 0 : "missing"
          });
        },
        saveCredential(account, password) {
          const key = normalizeAccountName(account);
          if (key && typeof password === "string" && password) {
            state.credentials.set(key, password);
          }
        },
        notifyAuth(phase, reason, attempts) {
          const top = state.accounts.find((a) => a.top);
          if (top) {
            top.auth = {
              phase: typeof phase === "string" ? phase : "idle",
              reason: typeof reason === "string" ? reason : "",
              attempts: Number(attempts) || 0
            };
          }
          if (phase === "idle") state.pausedUntil = 0;
          scheduleRender();
        },
        notifyRateLimited() {
          state.pausedUntil = Date.now() + RC.GLOBAL_PAUSE_MS + Math.random() * RC.GLOBAL_PAUSE_JITTER_MS;
        }
      };
    }
    const bridge = createParentBridge({
      state,
      accounts,
      feed,
      scheduleRender,
      configureAccount,
      logger,
      roomCoordinator,
      broadcastController
    });
    function updateTopInfo(force = false) {
      const top = state.accounts.find((a) => a.top);
      if (!top) return;
      const info = getAccountInfo();
      const key = [
        info.loggedIn,
        info.online,
        info.name,
        info.account,
        info.memberNumber,
        info.inRoom,
        info.room,
        info.roomSpace,
        info.roomMemberCount
      ].join("");
      if (!force && key === state.topInfoKey) return;
      state.topInfoKey = key;
      accounts.applyInfo(top, info);
      if (state.topActive) feed.render();
      scheduleRender();
    }
    function installKeyboard() {
      window.addEventListener("keydown", (event) => {
        if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const n = digitFromEvent(event);
        if (n === null) return;
        const target = state.accounts[n - 1];
        if (!target) return;
        event.preventDefault();
        event.stopPropagation();
        accounts.switchTo(target.key);
      }, true);
    }
    function startInfoPoll() {
      updateTopInfo(true);
      setInterval(() => updateTopInfo(), 2e3);
    }
    function start() {
      if (state.started) return;
      state.started = true;
      try {
        if (location.hash.includes(HASH_KEY + "=")) {
          history.replaceState(null, "", location.pathname + location.search);
        }
      } catch {
      }
      toolbar.mount();
      accounts.addTop();
      settingsDialog.mount();
      logDialog.mount();
      toolbar.render();
      installTopHooks({ state, feed, scheduleRender, updateInfo: updateTopInfo, logger, broadcastController }).then((mod) => {
        if (!mod) return;
        state.topAudio = installAudioPolicy(mod, state.topActive ? settings.sounds.active : settings.sounds.background);
        state.topReconnect = installReconnect(mod, topTransport());
        configureAllAccounts();
      }).catch((err) => console.error("[BC Multi] top hooks failed", err));
      bridge.listen();
      startInfoPoll();
      installKeyboard();
      console.info("[BC Multi] loaded. Click + to add an account, Alt+1..9 to switch.");
    }
    window.addEventListener("pagehide", clearBroadcastChannelsOnPageHide);
    if (document.body) {
      start();
    } else {
      document.addEventListener("DOMContentLoaded", start, { once: true });
    }
  }

  // src/child/bridge.js
  function createChildBridge(id) {
    function post(type, payload = {}) {
      try {
        window.parent.postMessage({
          channel: CHANNEL,
          type,
          id,
          ...payload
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

  // src/child/index.js
  function initChild(id) {
    installBroadcastDebug();
    const state = {
      id,
      active: false,
      seen: /* @__PURE__ */ new Set(),
      lastInfoKey: "",
      mod: null,
      reconnect: null,
      audio: null,
      soundMode: "mute",
      pendingConfig: null,
      logBatcher: null
    };
    const bridge = createChildBridge(id);
    const post = bridge.post;
    const logBatcher = createLogBatcher((records) => post(MSG.LOG_BATCH, { records }));
    state.logBatcher = logBatcher;
    window.addEventListener("beforeunload", () => logBatcher.flush());
    function publishInfo(force = false) {
      const info = getAccountInfo();
      const key = [
        info.loggedIn,
        info.online,
        info.name,
        info.account,
        info.memberNumber,
        info.inRoom,
        info.room,
        info.roomSpace,
        info.roomMemberCount
      ].join("");
      if (!force && key === state.lastInfoKey) return;
      state.lastInfoKey = key;
      post(MSG.ACCOUNT, info);
    }
    function installDisplayCapture() {
      installMessageDisplayHook((data, sender, msg, metadata) => {
        const record = makeRecord({
          data,
          sender,
          msg,
          metadata,
          room: currentRoomName(),
          player: window.Player
        });
        if (record) state.logBatcher?.push(record);
        const broadcastSource = makeBroadcastSource(data, sender, msg, currentRoomName(), metadata);
        if (broadcastSource) post(MSG.BROADCAST_SOURCE, broadcastSource);
        if (state.active) return;
        handleDisplayMessage(data, sender, msg, metadata, state.seen, (kind, text, room, id2, senderId) => {
          post(MSG.UNREAD, { kind, text, room, id: id2, sender: senderId });
        });
      });
    }
    function applyConfig(data) {
      state.pendingConfig = data;
      state.reconnect?.configure({
        reconnect: data.reconnect !== false,
        remember: data.remember !== false
      });
      state.soundMode = data.sound === "all" || data.sound === "notification" ? data.sound : "mute";
      state.audio?.setMode(state.soundMode);
    }
    const reconnectTransport = {
      requestCredential(account, reqId) {
        post(MSG.CREDENTIAL_REQUEST, { account, reqId });
      },
      saveCredential(account, password) {
        post(MSG.CREDENTIAL_SAVE, { account, password });
      },
      notifyAuth(phase, reason, attempts) {
        post(MSG.AUTH, { phase, reason, attempts });
      },
      notifyRateLimited() {
        post(MSG.RATE_LIMITED);
      }
    };
    bridge.listen((data) => {
      if (data.type === MSG.ROOM_STATE_REQUEST) {
        post(MSG.ROOM_STATE, { reqId: data.reqId, ...getRoomState() });
        return;
      }
      if (data.type === MSG.ROOM_JOIN) {
        const reqId = data.reqId;
        joinRoomByName(data.roomName).then((result) => {
          post(MSG.ROOM_JOIN_RESULT, { reqId, ...result });
          publishInfo(true);
        }).catch((err) => {
          post(MSG.ROOM_JOIN_RESULT, {
            reqId,
            ok: false,
            error: err?.name || "JoinFailed"
          });
          publishInfo(true);
        });
        return;
      }
      if (data.type === MSG.ROOM_LEAVE) {
        const reqId = data.reqId;
        leaveRoom().then((result) => {
          post(MSG.ROOM_LEAVE_RESULT, { reqId, ...result });
          publishInfo(true);
        }).catch((err) => {
          post(MSG.ROOM_LEAVE_RESULT, {
            reqId,
            ok: false,
            error: err?.name || "LeaveFailed"
          });
          publishInfo(true);
        });
        return;
      }
      if (data.type === MSG.SET_ACTIVE) {
        state.active = !!data.active;
        if (state.active) {
          state.seen.clear();
        } else if (document.fullscreenElement) {
          leaveFullscreen();
        }
      } else if (data.type === MSG.SCROLL_BOTTOM) {
        setTimeout(scrollChatToBottom, 80);
      } else if (data.type === MSG.RESTORE_HISTORY) {
        restoreHistoryWhenReady(window, data.records);
      } else if (data.type === MSG.CONFIG) {
        applyConfig(data);
      } else if (data.type === MSG.CREDENTIAL) {
        state.reconnect?.resolveCredential(data.reqId, {
          password: data.password,
          reason: data.reason,
          retryIn: data.retryIn
        });
      } else if (data.type === MSG.RECONNECT_NOW) {
        state.reconnect?.retryNow();
      } else if (data.type === MSG.LOG_FLUSH) {
        state.logBatcher?.flush();
      }
    });
    window.addEventListener("keydown", (event) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const n = digitFromEvent(event);
      if (n === null) return;
      event.preventDefault();
      event.stopPropagation();
      post(MSG.SWITCH_REQUEST, { index: n });
    }, true);
    (async () => {
      const sdk = await waitFor(() => window.bcModSdk, 2e4).catch(() => null);
      if (!sdk) {
        post(MSG.READY, getAccountInfo());
        post(MSG.ERROR, { message: "bcModSdk not found" });
        setInterval(() => post(MSG.ACCOUNT, getAccountInfo()), 2e3);
        return;
      }
      const mod = sdk.registerMod({
        name: "BCMultiAccount",
        fullName: "BC Multi-Account Switcher",
        version: VERSION
      }, { allowReplace: true });
      state.mod = mod;
      state.audio = installAudioPolicy(mod, state.soundMode);
      state.reconnect = installReconnect(mod, reconnectTransport);
      if (state.pendingConfig) applyConfig(state.pendingConfig);
      hookPresence(mod, () => publishInfo(true));
      hookAuthInfo(mod, () => publishInfo(true));
      hookRoomInfo(mod, () => publishInfo(true));
      const registerHandler = await waitFor(
        () => typeof window.ChatRoomRegisterMessageHandler === "function" ? window.ChatRoomRegisterMessageHandler : null,
        3e4
      ).catch(() => null);
      if (registerHandler) {
        installDisplayCapture();
      } else {
        console.warn("[BC Multi] ChatRoomRegisterMessageHandler not found; chat unread capture disabled");
      }
      const serverAccountBeep = await waitFor(
        () => typeof window.ServerAccountBeep === "function" ? window.ServerAccountBeep : null,
        3e4
      ).catch(() => null);
      if (serverAccountBeep) {
        mod.hookFunction("ServerAccountBeep", 5, (args, next) => {
          const data = args[0];
          if (isRecordableBeep(data)) {
            const record = makeBeepRecord({ data, player: window.Player });
            if (record) state.logBatcher?.push(record);
            if (!state.active) {
              countBeep(data, state.seen, (kind, beep) => {
                post(MSG.UNREAD, { kind, text: beepPreviewText(beep), room: messageRoom() });
              });
            }
          }
          return next(args);
        });
      }
      const serverSend = await waitFor(
        () => typeof window.ServerSend === "function" ? window.ServerSend : null,
        3e4
      ).catch(() => null);
      if (serverSend) {
        mod.hookFunction("ServerSend", 5, (args, next) => {
          const [message, data] = args;
          rememberTargetedSend(message, data);
          if (message === "AccountBeep" && isRecordableBeep(data)) {
            const record = makeOutgoingBeepRecord({
              target: data.MemberNumber,
              msg: data.Message,
              player: window.Player
            });
            if (record) state.logBatcher?.push(record);
          }
          return next(args);
        });
      }
      const drawProcess = await waitFor(
        () => typeof window.DrawProcess === "function" ? window.DrawProcess : null,
        3e4
      ).catch(() => null);
      if (drawProcess) {
        mod.hookFunction("DrawProcess", 5, (args, next) => {
          if (!state.active) return;
          return next(args);
        });
      }
      post(MSG.READY, getAccountInfo());
      publishInfo(true);
      setInterval(() => {
        publishInfo();
        post(MSG.ALIVE);
      }, 2e3);
    })();
  }

  // src/main.js
  if (window.self !== window.top) {
    const id = readChildId();
    if (id) initChild(id);
  } else {
    initParent();
  }
})();
