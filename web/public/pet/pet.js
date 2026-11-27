(function () {
  "use strict";

  var tauri = window.__TAURI__ || {};
  var invoke = tauri.core && tauri.core.invoke;
  var listen = tauri.event && tauri.event.listen;
  var windowApi = tauri.window;

  var CLIPS = {
    idle: "assets/idle.webm",
    look: "assets/look.webm",
    drag: "assets/drag.webm",
    happy: "assets/click-happy.webm",
    shy: "assets/click-shy.webm",
    wave: "assets/click-wave.webm",
    sleep: "assets/sleep.webm",
    walk: "assets/walk.webm",
  };

  var video = document.getElementById("anim");
  var stage = document.getElementById("stage");
  var bubble = document.getElementById("bubble");
  var bubbleText = document.getElementById("bubble-text");
  var menu = document.getElementById("menu");

  var current = "";
  var returnTo = null;
  var bubbleTimer = null;
  var idleTimer = null;
  var menuOpen = false;
  var drag = null;

  function play(name, options) {
    var once = !!(options && options.once);
    returnTo = once ? (options && options.then) || "idle" : null;
    video.loop = !once;
    if (current !== name) {
      var src = CLIPS[name] || CLIPS.idle;
      video.src = src;
      current = name;
    }
    var started = video.play();
    if (started && started.catch) started.catch(function () {});
  }

  video.addEventListener("ended", function () {
    if (!video.loop && returnTo) {
      var next = returnTo;
      returnTo = null;
      play(next, { once: false });
    }
  });

  function say(text, durationMs) {
    if (!text) return;
    bubbleText.textContent = text;
    bubble.hidden = false;
    window.clearTimeout(bubbleTimer);
    window.requestAnimationFrame(function () {
      bubble.classList.add("show");
    });
    bubbleTimer = window.setTimeout(hideBubble, durationMs || 6000);
  }

  function hideBubble() {
    bubble.classList.remove("show");
    window.setTimeout(function () {
      if (!bubble.classList.contains("show")) bubble.hidden = true;
    }, 220);
  }

  var MENU_ITEMS = [
    { id: "qq", label: "连接 QQ" },
    { sep: true },
    { id: "pause", label: "暂停采集" },
    { id: "resume", label: "恢复采集" },
    { sep: true },
    { id: "main", label: "打开主界面" },
    { id: "hide", label: "隐藏桌宠" },
  ];

  function buildMenu() {
    menu.textContent = "";
    MENU_ITEMS.forEach(function (item) {
      if (item.sep) {
        var line = document.createElement("div");
        line.className = "menu-sep";
        menu.appendChild(line);
        return;
      }
      var button = document.createElement("button");
      button.type = "button";
      button.className = "menu-item";
      button.textContent = item.label;
      button.addEventListener("click", function (event) {
        event.stopPropagation();
        runAction(item.id);
      });
      menu.appendChild(button);
    });
  }

  function showMenu() {
    buildMenu();
    menuOpen = true;
    menu.hidden = false;
  }

  function hideMenu() {
    menuOpen = false;
    menu.hidden = true;
  }

  function request(method, payload) {
    if (!invoke) return Promise.resolve(null);
    return invoke("kotana_request", { method: method, payload: payload || {} });
  }

  function runAction(id) {
    hideMenu();
    if (id === "qq") {
      say("正在生成 QQ 绑定二维码…", 4000);
      request("qq.bind.start")
        .then(function (result) {
          if (result && result.url) {
            showQrPanel(result.url);
          } else {
            say("二维码没拿到，稍后再试。", 5000);
          }
        })
        .catch(function (error) {
          say("QQ 绑定没成功：" + String((error && error.message) || error), 6000);
        });
      return;
    }
    if (id === "pause") {
      request("collector.pause")
        .then(function () {
          say("采集已暂停，先歇一会儿。", 4000);
        })
        .catch(function (error) {
          say("暂停失败：" + String((error && error.message) || error), 5000);
        });
      return;
    }
    if (id === "resume") {
      request("collector.resume")
        .then(function () {
          say("采集恢复了，继续记着。", 4000);
        })
        .catch(function (error) {
          say("恢复失败：" + String((error && error.message) || error), 5000);
        });
      return;
    }
    if (id === "main") {
      if (invoke) invoke("kotana_focus_main").catch(function () {});
      return;
    }
    if (id === "hide") {
      if (invoke) invoke("pet_hide").catch(function () {});
    }
  }

  var qrPanel = null;

  function showQrPanel(url) {
    hideQrPanel();
    qrPanel = document.createElement("div");
    qrPanel.className = "menu qr-panel";
    qrPanel.style.top = "8px";
    qrPanel.style.right = "8px";
    var title = document.createElement("div");
    title.className = "qr-title";
    title.textContent = "手机 QQ 扫码绑定";
    var image = document.createElement("img");
    image.className = "qr-image";
    image.alt = "QQ 绑定二维码";
    image.src = qrImageUrl(url);
    var hint = document.createElement("div");
    hint.className = "qr-hint";
    hint.textContent = "扫完自动连接，完成后气泡会提示。";
    qrPanel.appendChild(title);
    qrPanel.appendChild(image);
    qrPanel.appendChild(hint);
    document.getElementById("app").appendChild(qrPanel);
    pollQrBind();
  }

  function hideQrPanel() {
    if (qrPanel && qrPanel.parentNode) qrPanel.parentNode.removeChild(qrPanel);
    qrPanel = null;
  }

  function qrImageUrl(url) {
    // 后端返回 data URL（qrcode 生成）；不是图片地址时按普通 URL 处理。
    return url;
  }

  function pollQrBind() {
    request("qq.bind.status")
      .then(function (status) {
        if (!qrPanel) return;
        if (status && status.state === "bound") {
          hideQrPanel();
          say("QQ 连上了，有事在 QQ 里说。", 6000);
          return;
        }
        if (status && status.state === "failed") {
          hideQrPanel();
          say("QQ 绑定失败：" + (status.error || "未知原因"), 6000);
          return;
        }
        window.setTimeout(pollQrBind, 2000);
      })
      .catch(function () {
        if (qrPanel) window.setTimeout(pollQrBind, 3000);
      });
  }

  stage.addEventListener("contextmenu", function (event) {
    event.preventDefault();
    showMenu();
  });

  document.addEventListener("click", function (event) {
    if (menuOpen && !menu.contains(event.target)) hideMenu();
    if (qrPanel && !qrPanel.contains(event.target) && event.target !== stage && event.target !== video) {
      if (event.button !== 2) hideQrPanel();
    }
  });

  function startDrag(event) {
    if (event.button !== 0) return;
    if (!windowApi || !windowApi.getCurrentWindow) return;
    var win = windowApi.getCurrentWindow();
    var startX = event.screenX;
    var startY = event.screenY;
    drag = { pending: true, moved: false, startX: startX, startY: startY, originX: 0, originY: 0, scale: 1 };
    Promise.all([win.outerPosition(), win.scaleFactor()])
      .then(function (values) {
        if (!drag || drag.moved) return;
        drag.originX = values[0].x;
        drag.originY = values[0].y;
        drag.scale = values[1] || 1;
        drag.pending = false;
      })
      .catch(function () {
        drag = null;
      });
    play("drag", { once: false });
    if (event.pointerId !== undefined && stage.setPointerCapture) {
      try {
        stage.setPointerCapture(event.pointerId);
      } catch (ignored) {}
    }
  }

  function moveDrag(event) {
    if (!drag || drag.pending || !windowApi || !windowApi.getCurrentWindow) return;
    var dx = event.screenX - drag.startX;
    var dy = event.screenY - drag.startY;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
    if (!drag.moved) return;
    var Position = windowApi.PhysicalPosition;
    var win = windowApi.getCurrentWindow();
    var next = new Position(drag.originX + dx * drag.scale, drag.originY + dy * drag.scale);
    win.setPosition(next).catch(function () {});
  }

  function endDrag() {
    if (!drag) return;
    var moved = drag.moved;
    drag = null;
    if (!moved) {
      var picks = ["happy", "shy", "wave"];
      play(picks[Math.floor(Math.random() * picks.length)], { once: true, then: "idle" });
      scheduleIdleAction();
      return;
    }
    play("idle", { once: false });
    scheduleIdleAction();
  }

  stage.addEventListener("pointerdown", startDrag);
  window.addEventListener("pointermove", moveDrag);
  window.addEventListener("pointerup", endDrag);

  function scheduleIdleAction() {
    window.clearTimeout(idleTimer);
    var delay = 25000 + Math.random() * 20000;
    idleTimer = window.setTimeout(function () {
      if (current === "idle" && !menuOpen && !drag) {
        var pick = Math.random() < 0.5 ? "look" : "walk";
        play(pick, { once: true, then: "idle" });
      }
      scheduleIdleAction();
    }, delay);
  }

  // 碎碎念：闲下来每隔几分钟说一句，纯本地台词，不花 token。
  var CHATTER_LINES = [
    "今天也想吃点好的。",
    "你忙你的，我在这儿待着。",
    "有点困，但还能再撑一会儿。",
    "要不要歇一会儿？",
    "这事儿不急，慢慢来。",
    "喝口水吧。",
    "我在想晚上吃什么。",
    "安静一会儿也挺好。",
    "你好像很久没动了。",
    "我是不是有点话多？",
    "今天过得还行吧。",
    "别熬太晚。",
    "我在这儿，不走。",
    "这个点，该吃点东西了。",
    "慢慢来，不着急。",
    "记得伸个懒腰。",
  ];

  function scheduleChatter() {
    var delay = 180000 + Math.random() * 300000;
    window.setTimeout(function () {
      if (!menuOpen && !drag && !bubble.classList.contains("show")) {
        say(CHATTER_LINES[Math.floor(Math.random() * CHATTER_LINES.length)], 6000);
      }
      scheduleChatter();
    }, delay);
  }

  if (listen) {
    listen("pet:say", function (event) {
      var payload = event && event.payload ? event.payload : {};
      say(payload.text, payload.durationMs);
    }).catch(function () {});
  }

  play("idle", { once: false });
  scheduleIdleAction();
  scheduleChatter();

  if (invoke) {
    invoke("pet_ready").catch(function () {});
    request("collector.status")
      .then(function (status) {
        if (status && status.running === false) {
          say("采集好像没在跑，右键我可以启动它。", 6000);
        }
      })
      .catch(function () {});
  }
})();
