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
            function load() {
              readState().then(function (body) {
                if (!alive) return;
                setRuntime(body);
                setBridgeError("");
              }).catch(function (err) {
                if (!alive) return;
                setBridgeError(String((err && err.message) || err));
              });
            }
            load();
            var timer = setInterval(load, 2000);
            return function () {
              alive = false;
              clearInterval(timer);
            };
          }, []);

          react.useEffect(function () {
            var lifeNow = runtime && runtime.lifetime ? runtime.lifetime : null;
            var saved = lifeNow
              ? Number(lifeNow.savedChars) || 0
              : runtime ? Number(runtime.savedChars) || 0 : 0;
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

          var enabled = runtime ? runtime.enabled !== false : true;
          // 口径：优先用累计（lifetime），没有累计数据才退回本会话
          var life = runtime && runtime.lifetime ? runtime.lifetime : null;
          function pick(key) {
            if (life) {
              var lv = Number(life[key]);
              if (Number.isFinite(lv) && lv > 0) return lv;
            }
            if (runtime) {
              var sv = Number(runtime[key]);
              if (Number.isFinite(sv) && sv > 0) return sv;
            }
            return 0;
          }
          var rawChars = pick("rawChars");
          var outChars = pick("outChars");
          var compressed = pick("compressed");
          var savedTokens = pick("savedTokens");
          var savedChars = pick("savedChars");
          var errorLines = pick("errorLines");
          var percent = rawChars > 0 ? Math.round((1 - outChars / rawChars) * 100) : 0;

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
          } else if (rawChars > 0) {
            children.push(
              react.createElement("span", { key: "l", style: MUTED_STYLE }, "累计 "),
              react.createElement("span", { key: "a", style: MUTED_STYLE }, "原文 "),
              react.createElement("span", { key: "b", style: NUM_STYLE }, fmt(rawChars)),
              react.createElement("span", { key: "c", style: MUTED_STYLE }, " → "),
              react.createElement("span", { key: "d", style: NUM_STYLE }, fmt(outChars)),
              react.createElement("span", { key: "e", style: MUTED_STYLE }, " 字 · 省 "),
              react.createElement("span", { key: "f", style: NUM_STYLE }, percent + "%")
            );
          } else {
            children.push(react.createElement("span", { key: "t", style: MUTED_STYLE }, "token-saver 待命中"));
          }

          if (bridgeError) {
            children.push(react.createElement("span", { key: "err", style: { color: "#ef4444", maxWidth: "180px", overflow: "hidden", textOverflow: "ellipsis" } }, "桥未就绪"));
          }

          var title = enabled
            ? "token-saver v" + (runtime ? runtime.version : "") +
              "：累计压缩 " + compressed + " 次，省 " + savedChars + " 字 ≈ " + savedTokens +
              " token（原文 " + rawChars + " → " + outChars + " 字）" +
              (errorLines > 0 ? "，回捞错误行 " + errorLines + " 条" : "") +
              "。点击关闭压缩。"
            : "token-saver 已关闭。点击开启。";

          return react.createElement(
            "div",
            {
              style: { display: "flex", justifyContent: "center", width: "100%" },
            },
            react.createElement(
              "div",
              {
                style: pillStyle,
                onClick: onToggle,
                title: title,
                "data-plugin": "dsh-token-saver",
                "data-state": enabled ? "on" : "off"
              },
              children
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
