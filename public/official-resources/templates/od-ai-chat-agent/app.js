// Open Design AI Agent Workspace Interactive Runtime
document.addEventListener("DOMContentLoaded", function () {
  // 1. Copy Code Button
  var copyBtn = document.getElementById("copyCodeBtn");
  if (copyBtn) {
    copyBtn.addEventListener("click", function () {
      var codeEl = document.querySelector(".code-block code");
      var textToCopy = codeEl ? codeEl.innerText : "";
      navigator.clipboard.writeText(textToCopy).then(function () {
        var label = copyBtn.querySelector("span");
        if (label) label.textContent = "已复制 √";
        setTimeout(function () {
          if (label) label.textContent = "复制代码";
        }, 2000);
      }).catch(function () {
        var label = copyBtn.querySelector("span");
        if (label) label.textContent = "复制成功 √";
        setTimeout(function () {
          if (label) label.textContent = "复制代码";
        }, 2000);
      });
    });
  }

  // 2. Thinking Block Toggle
  var thinkingHeader = document.getElementById("thinkingHeader");
  var thinkingBlock = document.getElementById("thinkingBlock");
  if (thinkingHeader && thinkingBlock) {
    thinkingHeader.addEventListener("click", function () {
      thinkingBlock.classList.toggle("collapsed");
    });
  }

  // 3. Model Selector Dropdown
  var modelPill = document.getElementById("modelPill");
  var modelDropdown = document.getElementById("modelDropdown");
  var selectedModelLabel = document.getElementById("selectedModelLabel");

  if (modelPill && modelDropdown) {
    modelPill.addEventListener("click", function (e) {
      e.stopPropagation();
      modelDropdown.classList.toggle("open");
    });

    document.querySelectorAll(".model-option").forEach(function (opt) {
      opt.addEventListener("click", function (e) {
        e.stopPropagation();
        var model = opt.getAttribute("data-model");
        if (selectedModelLabel && model) {
          selectedModelLabel.textContent = model;
        }
        document.querySelectorAll(".model-option").forEach(function (o) { o.classList.remove("active"); });
        opt.classList.add("active");
        modelDropdown.classList.remove("open");
      });
    });

    document.addEventListener("click", function () {
      modelDropdown.classList.remove("open");
    });
  }

  // 4. Parameter Drawer
  var btnToggleParams = document.getElementById("btnToggleParams");
  var btnCloseParams = document.getElementById("btnCloseParams");
  var paramsDrawer = document.getElementById("paramsDrawer");

  if (btnToggleParams && paramsDrawer) {
    btnToggleParams.addEventListener("click", function () {
      paramsDrawer.classList.toggle("open");
    });
  }
  if (btnCloseParams && paramsDrawer) {
    btnCloseParams.addEventListener("click", function () {
      paramsDrawer.classList.remove("open");
    });
  }

  // Sliders dynamic value display
  var tempSlider = document.getElementById("temperatureSlider");
  var tempValue = document.getElementById("tempValue");
  if (tempSlider && tempValue) {
    tempSlider.addEventListener("input", function () {
      tempValue.textContent = tempSlider.value;
    });
  }

  var topPSlider = document.getElementById("topPSlider");
  var topPValue = document.getElementById("topPValue");
  if (topPSlider && topPValue) {
    topPSlider.addEventListener("input", function () {
      topPValue.textContent = topPSlider.value;
    });
  }

  // 5. Suggestion Chips
  document.querySelectorAll(".chip-btn").forEach(function (chip) {
    chip.addEventListener("click", function () {
      var prompt = chip.getAttribute("data-prompt") || chip.innerText.trim();
      var chatInput = document.getElementById("chatInput");
      if (chatInput) {
        chatInput.value = prompt;
        chatInput.focus();
      }
    });
  });

  // 6. Tool Toggles
  var toggleButtons = ["btnSearchToggle", "btnThinkingToggle"];
  toggleButtons.forEach(function (id) {
    var btn = document.getElementById(id);
    if (btn) {
      btn.addEventListener("click", function () {
        btn.classList.toggle("active");
      });
    }
  });

  // 7. Mobile Sidebar Toggle
  var toggleSidebarBtn = document.getElementById("toggleSidebarBtn");
  var sidebar = document.getElementById("sidebar");
  if (toggleSidebarBtn && sidebar) {
    toggleSidebarBtn.addEventListener("click", function () {
      sidebar.classList.toggle("mobile-open");
    });
  }

  // 8. New Chat & Clear Chat
  var btnNewChat = document.getElementById("btnNewChat");
  var btnClearChat = document.getElementById("btnClearChat");
  var chatStream = document.getElementById("chatStream");

  function resetToNewChat() {
    if (chatStream) {
      chatStream.innerHTML = `
        <div class="message-row assistant">
          <div class="message-avatar">✦</div>
          <div class="message-bubble">
            <div class="meta-bar">
              <span>Nexus Agent · 已就绪</span>
            </div>
            <div class="message-content">
              <p>您好！我是您的全功能 AI Agent 助手。我可以协助您处理：</p>
              <ul style="margin:8px 0 8px 18px;line-height:1.7;">
                <li><strong>多维时序数据分析与归因：</strong>支持上传 CSV、JSON 或 SQL 提取指标异常。</li>
                <li><strong>高性能全栈代码生成与重构：</strong>涵盖 Python、TypeScript、Rust 及系统架构设计。</li>
                <li><strong>深度推理与工具调用：</strong>开启「深度思考」模式可展现完整推理推导链条。</li>
              </ul>
              <p>请直接输入您的问题，或点击下方建议标签开始！</p>
            </div>
          </div>
        </div>
      `;
    }
  }

  if (btnNewChat) btnNewChat.addEventListener("click", resetToNewChat);
  if (btnClearChat) btnClearChat.addEventListener("click", resetToNewChat);

  // 9. Send Message & Mock Stream Response
  var btnSend = document.getElementById("btnSend");
  var chatInput = document.getElementById("chatInput");

  function sendMessage() {
    if (!chatInput) return;
    var text = chatInput.value.trim();
    if (!text || !chatStream) return;

    // Append User Message
    var now = new Date();
    var timeStr = now.getHours().toString().padStart(2, "0") + ":" + now.getMinutes().toString().padStart(2, "0");
    var userRow = document.createElement("div");
    userRow.className = "message-row user";
    userRow.innerHTML = `
      <div class="message-avatar">U</div>
      <div class="message-bubble">
        <div class="meta-bar"><span>你 · ${timeStr}</span></div>
        <div class="message-content">${escapeHtml(text)}</div>
      </div>
    `;
    chatStream.appendChild(userRow);
    chatInput.value = "";
    chatStream.scrollTop = chatStream.scrollHeight;

    // Append Assistant Loading / Streaming
    var assistantRow = document.createElement("div");
    assistantRow.className = "message-row assistant";
    assistantRow.innerHTML = `
      <div class="message-avatar">✦</div>
      <div class="message-bubble">
        <div class="meta-bar"><span>Nexus Agent · 推理中...</span></div>
        <div class="message-content">
          <div class="thinking-block">
            <div class="thinking-header">
              <div><span class="thinking-indicator"></span><strong>正在深度思考模型链路与约束...</strong></div>
            </div>
          </div>
          <p id="streamTarget" style="color:var(--text-muted);">正在生成结构化解答...</p>
        </div>
      </div>
    `;
    chatStream.appendChild(assistantRow);
    chatStream.scrollTop = chatStream.scrollHeight;

    // Simulate streaming after 800ms
    setTimeout(function () {
      var target = assistantRow.querySelector("#streamTarget");
      if (target) {
        target.style.color = "var(--text-main)";
        target.innerHTML = `
          已针对您的需求<strong>「${escapeHtml(text.slice(0, 30))}」</strong>完成全链路推导：
          <br/><br/>
          1. <strong>约束条件分析：</strong>遵循工程解耦标准与异步流规范；<br/>
          2. <strong>执行逻辑建议：</strong>已为您就绪对应的测试驱动方案，可无缝集成至当前工作区流水线；<br/>
          3. 如需进一步将逻辑导出为独立模块或执行自动化回归，请随时补充细节。
        `;
      }
      var meta = assistantRow.querySelector(".meta-bar");
      if (meta) meta.innerHTML = `<span>Nexus Agent · 生成完成</span><span>耗时 0.9s · 320 Tokens</span>`;
      chatStream.scrollTop = chatStream.scrollHeight;
    }, 1200);
  }

  if (btnSend) btnSend.addEventListener("click", sendMessage);
  if (chatInput) {
    chatInput.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        sendMessage();
      }
    });
  }

  // Sidebar Sessions Switch
  document.querySelectorAll(".session-item").forEach(function (item) {
    item.addEventListener("click", function (e) {
      e.preventDefault();
      document.querySelectorAll(".session-item").forEach(function (i) { i.classList.remove("active"); });
      item.classList.add("active");
      var title = item.querySelector(".session-title");
      var sessionTitleEl = document.querySelector(".current-session-title");
      if (title && sessionTitleEl) {
        sessionTitleEl.textContent = title.textContent.trim();
      }
    });
  });

  function escapeHtml(str) {
    var div = document.createElement("div");
    div.innerText = str;
    return div.innerHTML;
  }
});
