(() => {
  try {
    /* dsh-token-saver client half — 输入框上方的小条：原文 → 压缩后 字数 + 节省比例 */
    window.__ModuleLoader__.load({
      id: "dsh-token-saver",
      factory: (require) => {
        var module = { exports: {} };
        var exports = module.exports;
        Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

        var react = require("react");

        var inject = ["slots"];

        var FLASH_CSS = "@keyframes tokenSaverFlash{0%{transform:scale(1);opacity:.7}40%{transform:scale(1.04)}100%{transform:scale(1);opacity:1}}";
        // 轮询周期；以及「多久没有任何用户操作就算没人看」的阈值
        var POLL_MS = 2000;
        var IDLE_MS = 10000;
        var FLASH_MS = 1400;

        var PILL_STYLE = {
          display: "inline-flex",
          alignItems: "center",
          gap: "6px",
          width: "fit-content",
          margin: "0 auto",
          padding: "3px 10px",
          borderRadius: "6px",
          border: "1px solid rgba(100, 116, 139, 0.4)",
          background: "rgba(100, 116, 139, 0.10)",
          color: "inherit",
          fontSize: "11px",
          lineHeight: "16px",
          fontFamily: "inherit",
          whiteSpace: "nowrap",
          cursor: "pointer",
          userSelect: "none"
        };
        var DOT_STYLE = {
          width: "6px",
          height: "6px",
          borderRadius: "50%",
          background: "rgba(56, 189, 248, 0.95)",
          flex: "0 0 auto"
        };
        var NUM_STYLE = {
          fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
          fontVariantNumeric: "tabular-nums"
        };
        var MUTED_STYLE = { opacity: 0.7 };
        // 点开后的明细面板：深底浮层，钉在小条正上方，不改变输入框高度
        var PANEL_STYLE = {
          position: "absolute",
          bottom: "calc(100% + 6px)",
          left: "50%",
          transform: "translateX(-50%)",
          width: "min(92vw, 430px)",
          padding: "8px 10px",
          borderRadius: "8px",
          border: "1px solid rgba(100, 116, 139, 0.45)",
          background: "rgba(30, 41, 59, 0.96)",
          color: "#e2e8f0",
          boxShadow: "0 10px 26px rgba(0, 0, 0, 0.38)",
          fontSize: "11px",
          lineHeight: "16px",
          zIndex: 60,
          cursor: "default",
          userSelect: "text"
        };
        var ROW_STYLE = {
          display: "flex",
          alignItems: "baseline",
          gap: "6px",
          padding: "2px 0",
          whiteSpace: "nowrap",
          overflow: "hidden"
        };
        var ROW_NAME_STYLE = {
          flex: "1 1 auto",
          minWidth: "0",
          overflow: "hidden",
          textOverflow: "ellipsis"
        };
        var HINT_STYLE = { marginTop: "6px", fontSize: "10px", opacity: 0.55 };
        // 右侧那个小开关：独立点击区，不跟「点开明细」抢手势
        var SWITCH_STYLE = {
          display: "inline-flex",
          alignItems: "center",
          gap: "4px",
          marginLeft: "2px",
          padding: "1px 6px",
          borderRadius: "4px",
          border: "1px solid rgba(100, 116, 139, 0.45)",
          background: "transparent",
          color: "inherit",
          font: "inherit",
          fontSize: "10px",
          lineHeight: "14px",
          cursor: "pointer"
        };
        var DIVIDER_STYLE = {
          width: "1px",
          height: "10px",
          margin: "0 2px",
          background: "rgba(100, 116, 139, 0.4)",
          flex: "0 0 auto"
        };

        var BRIDGE_PATH = "api/token-saver";

        function bridgeUrl(endpoint) {
          try {
            return new URL(BRIDGE_PATH + "/" + endpoint, document.baseURI).toString();
          } catch (err) {
            return "/" + BRIDGE_PATH + "/" + endpoint;
          }
        }

        function fmt(n) {
          var v = Number(n) || 0;
          if (v < 1000) return String(v);
          if (v < 10000) return (v / 1000).toFixed(1) + "k";
          if (v < 1000000) return Math.round(v / 1000) + "k";
          return (v / 1000000).toFixed(1) + "M";
        }

        function readState() {
          return fetch(bridgeUrl("state"), {
            method: "GET",
            headers: { accept: "application/json" },
            cache: "no-store",
            credentials: "same-origin"
          }).then(function (response) {
            if (!response.ok) throw new Error("state " + response.status);
            return response.json();
          });
        }

        function callSwitch(op) {
          return fetch(bridgeUrl("switch"), {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json" },
            body: JSON.stringify({ op: op }),
            credentials: "same-origin"
          }).then(function (response) {
            return response.json().catch(function () { return null; }).then(function (body) {
              if (!response.ok) throw new Error((body && body.error) || "switch " + response.status);
              if (!body || body.ok !== true) throw new Error((body && body.error) || "switch rejected");
              return body;
            });
          });
        }

        function TokenSaverDock() {
          var stateHook = react.useState(null);
          var runtime = stateHook[0];
          var setRuntime = stateHook[1];
          var errHook = react.useState("");
          var bridgeError = errHook[0];
          var setBridgeError = errHook[1];
          var pendingHook = react.useState(false);
          var pending = pendingHook[0];
          var setPending = pendingHook[1];
          var flashHook = react.useState(0);
          var flashAt = flashHook[0];
          var setFlashAt = flashHook[1];
          var openHook = react.useState(false);
          var open = openHook[0];
          var setOpen = openHook[1];
          var boxRef = react.useRef(null);
          var lastSaved = react.useRef(-1);

          react.useEffect(function () {
            var styleEl = document.getElementById("token-saver-css");
            if (!styleEl) {
              styleEl = document.createElement("style");
              styleEl.id = "token-saver-css";
              styleEl.textContent = FLASH_CSS;
              document.head.appendChild(styleEl);
            }
            return function () { if (styleEl) styleEl.remove(); };
          }, []);

          react.useEffect(function () {
            var alive = true;
            var timer = null;
            var delay = POLL_MS;
            // 手机上 App 退到后台主线程照样跑，document.hidden 也常是 false，
            // 所以不能靠它判断「没人在看」：改成看最后一次用户操作（输入、点按、滚动）距今多久，
            // 超过 IDLE_MS 就暂停轮询，有任何交互再立刻恢复。
            var lastActive = Date.now();
            var EVENTS = ["pointerdown", "pointerup", "keydown", "input", "wheel",
              "touchstart", "touchmove", "scroll", "focusin"];
            function markActive() {
              var wasIdle = Date.now() - lastActive >= IDLE_MS;
              lastActive = Date.now();
              // 从闲到忙：立刻拉一次，别等下一个 2 秒周期
              if (wasIdle && alive) {
                delay = POLL_MS;
                if (timer) { clearTimeout(timer); timer = null; }
                load();
              }
            }
            function idle() {
              return Date.now() - lastActive >= IDLE_MS;
            }
            function schedule() {
              if (!alive || timer) return;
              timer = setTimeout(load, delay);
            }
            function load() {
              timer = null;
              if (!alive) return;
              if (idle()) return; // 没人操作：停在这里，等工具/按键把它叫醒
              readState().then(function (body) {
                if (!alive) return;
                setRuntime(body);
                setBridgeError("");
                delay = POLL_MS;
              }).catch(function (err) {
                if (!alive) return;
                setBridgeError(String((err && err.message) || err));
                // 桥挂了别每 2 秒撞一次：退避到最多 15 秒
                delay = Math.min(15000, Math.round(delay * 1.5));
              }).then(schedule);
            }
            function onPageHide() {
              // 页面被收走：直接熄火，等 pageshow 重新点火
              if (timer) { clearTimeout(timer); timer = null; }
            }
            function onPageShow() {
              if (!alive) return;
              lastActive = Date.now();
              delay = POLL_MS;
              if (timer) { clearTimeout(timer); timer = null; }
              load();
            }
            EVENTS.forEach(function (name) {
              window.addEventListener(name, markActive, { passive: true, capture: true });
            });
            window.addEventListener("pageshow", onPageShow);
            window.addEventListener("pagehide", onPageHide);
            load();
            // 兜底心跳：idle 时 timer 链是断的，没人碰屏幕也得知道啥时候恢复
            var heartbeat = setInterval(function () {
              if (!alive) return;
              if (!idle() && !timer) load();
              else if (idle() && timer) { clearTimeout(timer); timer = null; }
            }, 15000);
            return function () {
              alive = false;
              if (timer) clearTimeout(timer);
              clearInterval(heartbeat);
              EVENTS.forEach(function (name) {
                window.removeEventListener(name, markActive, { passive: true, capture: true });
              });
              window.removeEventListener("pageshow", onPageShow);
              window.removeEventListener("pagehide", onPageHide);
            };
          }, []);

          react.useEffect(function () {
            var saved = runtime ? Number(runtime.savedChars) || 0 : 0;
            if (lastSaved.current >= 0 && saved > lastSaved.current) setFlashAt(Date.now());
            lastSaved.current = saved;
          }, [runtime]);

          function onToggle() {
            if (pending) return;
            var enabled = runtime ? runtime.enabled !== false : true;
            setPending(true);
            callSwitch(enabled ? "off" : "on").then(function (body) {
              setRuntime(body);
              setBridgeError("");
            }).catch(function (err) {
              setBridgeError(String((err && err.message) || err));
            }).then(function () { setPending(false); });
          }

          // 主体点击 = 看明细；右侧小开关 = 开关（各管各的，不靠长按，不会误触）
          function onClickPill() {
            setOpen(function (value) { return !value; });
          }

          function onToggleClick(event) {
            if (event && typeof event.stopPropagation === "function") event.stopPropagation();
            onToggle();
          }

          react.useEffect(function () {
            if (!open) return undefined;
            function onDocDown(event) {
              var box = boxRef.current;
              if (box && event.target instanceof Node && box.contains(event.target)) return;
              setOpen(false);
            }
            document.addEventListener("pointerdown", onDocDown, true);
            return function () { document.removeEventListener("pointerdown", onDocDown, true); };
          }, [open]);

          var enabled = runtime ? runtime.enabled !== false : true;
          // 口径统一：主数字永远是「累计」，本会话只作为增量副标（两边不再各说一套）
          var life = runtime && runtime.lifetime ? runtime.lifetime : null;
          function num(obj, key) {
            if (!obj) return 0;
            var v = Number(obj[key]);
            return Number.isFinite(v) && v > 0 ? v : 0;
          }
          var sesRaw = num(runtime, "rawChars");
          var sesOut = num(runtime, "outChars");
          var sesSaved = num(runtime, "savedChars");
          var sesTokens = num(runtime, "savedTokens");
          var sesCompressed = num(runtime, "compressed");
          var lifeRaw = num(life, "rawChars");
          var lifeOut = num(life, "outChars");
          var lifeSaved = num(life, "savedChars");
          var lifeTokens = num(life, "savedTokens");
          var lifeCompressed = num(life, "compressed");
          var errorLines = num(runtime, "errorLines");
          var percent = lifeRaw > 0 ? Math.round((1 - lifeOut / lifeRaw) * 100) : 0;
          var sesPercent = sesRaw > 0 ? Math.round((1 - sesOut / sesRaw) * 100) : 0;
          var sessionTitle = runtime && runtime.sessionTitle ? String(runtime.sessionTitle) : "";
          var sessionCount = runtime ? Number(runtime.sessionCount) || 0 : 0;

          var pillStyle = Object.assign({}, PILL_STYLE);
          var dotStyle = Object.assign({}, DOT_STYLE);
          if (!enabled) {
            pillStyle.borderColor = "rgba(127, 127, 127, 0.35)";
            pillStyle.background = "rgba(127, 127, 127, 0.10)";
            dotStyle.background = "rgba(127, 127, 127, 0.7)";
          }
          if (flashAt && Date.now() - flashAt < FLASH_MS) {
            pillStyle.animation = "tokenSaverFlash 1.2s ease";
          }

          var children = [react.createElement("span", { key: "dot", style: dotStyle })];

          if (!enabled) {
            children.push(react.createElement("span", { key: "t", style: MUTED_STYLE }, "token-saver 已关"));
          } else if (lifeSaved > 0 && lifeRaw > 0) {
            children.push(
              react.createElement("span", { key: "l", style: MUTED_STYLE }, "累计 "),
              react.createElement("span", { key: "a", style: MUTED_STYLE }, "原文 "),
              react.createElement("span", { key: "b", style: NUM_STYLE }, fmt(lifeRaw)),
              react.createElement("span", { key: "c", style: MUTED_STYLE }, " → "),
              react.createElement("span", { key: "d", style: NUM_STYLE }, fmt(lifeOut)),
              react.createElement("span", { key: "e", style: MUTED_STYLE }, " 字 · 省 "),
              react.createElement("span", { key: "f", style: NUM_STYLE }, percent + "%")
            );
            if (sesSaved > 0) {
              children.push(
                react.createElement("span", { key: "g", style: { color: "rgba(127, 127, 127, 0.55)" } }, " ｜本会话 +"),
                react.createElement("span", { key: "h", style: { color: "rgba(120, 120, 120, 0.9)", fontVariantNumeric: "tabular-nums" } }, fmt(sesSaved))
              );
            }
          } else if (lifeSaved > 0) {
            children.push(
              react.createElement("span", { key: "l", style: MUTED_STYLE }, "累计省 "),
              react.createElement("span", { key: "b", style: NUM_STYLE }, fmt(lifeSaved)),
              react.createElement("span", { key: "c", style: MUTED_STYLE }, " 字")
            );
            if (sesSaved > 0) {
              children.push(
                react.createElement("span", { key: "g", style: { color: "rgba(127, 127, 127, 0.55)" } }, " ｜本会话 +"),
                react.createElement("span", { key: "h", style: { color: "rgba(120, 120, 120, 0.9)", fontVariantNumeric: "tabular-nums" } }, fmt(sesSaved))
              );
            }
          } else if (sesSaved > 0) {
            children.push(
              react.createElement("span", { key: "l", style: MUTED_STYLE }, "本会话 省 "),
              react.createElement("span", { key: "b", style: NUM_STYLE }, fmt(sesSaved)),
              react.createElement("span", { key: "c", style: MUTED_STYLE }, " 字")
            );
          } else {
            children.push(react.createElement("span", { key: "t", style: MUTED_STYLE }, "token-saver 待命中"));
          }

          if (bridgeError) {
            children.push(react.createElement("span", { key: "err", style: { color: "#ef4444", maxWidth: "180px", overflow: "hidden", textOverflow: "ellipsis" } }, "桥未就绪"));
          }

          var title = enabled
            ? "token-saver v" + (runtime ? runtime.version : "") +
              "：累计压缩 " + lifeCompressed + " 次，省 " + lifeSaved + " 字 ≈ " + lifeTokens +
              " token（原文 " + lifeRaw + " → " + lifeOut + " 字，省 " + percent + "%），共 " +
              sessionCount + " 个会话" +
              "；本会话压缩 " + sesCompressed + " 次，省 " + sesSaved + " 字 ≈ " + sesTokens +
              " token（省 " + sesPercent + "%）" +
              (sessionTitle ? "，会话「" + sessionTitle + "」" : "") +
              (errorLines > 0 ? "；本会话回捞错误行 " + errorLines + " 条" : "") +
              "。点开看明细，右侧小开关切换。"
            : "token-saver 已关闭。点开看明细，右侧小开关开启。";

          var rows = (runtime && Array.isArray(runtime.sessions) ? runtime.sessions : []).map(function (rec) {
            var raw = Number(rec.rawChars) || 0;
            var out = Number(rec.outChars) || 0;
            var saved = Number(rec.savedChars) || 0;
            var pct = raw > 0 ? Math.round((saved / raw) * 100) : 0;
            var name = rec.title || rec.label || String(rec.id || "");
            var mine = rec.id === (runtime && runtime.sessionId);
            return react.createElement(
              "div",
              { key: String(rec.id || name), style: ROW_STYLE },
              react.createElement("span", { style: Object.assign({}, ROW_NAME_STYLE, mine ? { fontWeight: 600 } : MUTED_STYLE) }, (mine ? "▸ " : "") + name),
              react.createElement("span", { style: NUM_STYLE }, fmt(saved) + " 字"),
              react.createElement("span", { style: MUTED_STYLE }, pct + "%"),
              react.createElement("span", { style: MUTED_STYLE }, rec.compressed + " 次")
            );
          });

          var panel = open
            ? react.createElement(
                "div",
                { style: PANEL_STYLE, "data-panel": "dsh-token-saver" },
                react.createElement(
                  "div",
                  { style: { display: "flex", justifyContent: "space-between", gap: "8px", marginBottom: "4px" } },
                  react.createElement("span", { style: { fontWeight: 600 } }, "累计省 " + fmt(lifeSaved) + " 字 ≈ " + fmt(lifeTokens) + " token"),
                  react.createElement("span", { style: MUTED_STYLE }, sessionCount + " 个会话" + (sesSaved > 0 ? " · 本会话 +" + fmt(sesSaved) : ""))
                ),
                rows.length > 0
                  ? rows
                  : react.createElement("div", { style: MUTED_STYLE }, "还没有压缩记录。跑一条长命令就有了。"),
                react.createElement("div", { style: HINT_STYLE }, "右侧小开关：现在" + (enabled ? "开启，点一下关闭" : "关闭，点一下开启"))
              )
            : null;

          return react.createElement(
            "div",
            {
              ref: boxRef,
              style: { position: "relative", display: "flex", justifyContent: "center", width: "100%" },
            },
            panel,
            react.createElement(
              "div",
              {
                style: pillStyle,
                onClick: onClickPill,
                onKeyDown: function (event) {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  onClickPill(event);
                },
                role: "button",
                tabIndex: 0,
                "aria-expanded": open ? "true" : "false",
                "aria-label": (enabled ? "token-saver 已开启" : "token-saver 已关闭") + "，回车展开明细",
                title: title,
                "data-plugin": "dsh-token-saver",
                "data-state": enabled ? "on" : "off"
              },
              children,
              react.createElement("span", { key: "sep", style: DIVIDER_STYLE }),
              react.createElement(
                "button",
                {
                  key: "sw",
                  type: "button",
                  style: SWITCH_STYLE,
                  onClick: onToggleClick,
                  title: enabled ? "压缩已开启，点这里关闭" : "压缩已关闭，点这里开启",
                  "aria-label": enabled ? "关闭 token-saver 压缩" : "开启 token-saver 压缩",
                  "aria-pressed": enabled ? "true" : "false",
                  "data-switch": enabled ? "on" : "off",
                  disabled: pending
                },
                react.createElement("span", {
                  style: { width: "6px", height: "6px", borderRadius: "2px", background: enabled ? "rgba(56, 189, 248, 0.95)" : "rgba(127, 127, 127, 0.7)" }
                }),
                enabled ? "开" : "关"
              )
            )
          );
        }

        function apply(ctx) {
          ctx.slots.inject("conversation.input.dock", () =>
            ctx.slots.register({
              name: "conversation.input.dock",
              id: "dsh-token-saver:pill",
              order: 28
            }, TokenSaverDock)
          );
        }

        exports.name = "dsh-token-saver";
        exports.inject = inject;
        exports.apply = apply;
        return module.exports;
      }
    });
  } catch (err) {
    console.warn('[AI Client Sandbox] dsh-token-saver runtime error:', err);
  }
})();
