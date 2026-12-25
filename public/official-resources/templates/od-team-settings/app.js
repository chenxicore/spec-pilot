/**
 * Acme Enterprise - SaaS Organization & Team Settings Hub
 * Open Design Interactive Architecture
 */

(function () {
  "use strict";

  // Initial Data
  let members = [
    { id: "m1", name: "王思齐 (Sigi Wang)", email: "sigi.wang@acme.com", role: "Owner", is2FA: true, joined: "2024-01-15", isCurrent: true },
    { id: "m2", name: "陈子昂 (Leon Chen)", email: "leon.chen@acme.com", role: "Admin", is2FA: true, joined: "2024-03-20", isCurrent: false },
    { id: "m3", name: "林雨菲 (Sophie Lin)", email: "sophie.lin@acme.com", role: "Member", is2FA: true, joined: "2024-06-11", isCurrent: false },
    { id: "m4", name: "周启航 (Kevin Zhou)", email: "kevin.zhou@acme.com", role: "Member", is2FA: false, joined: "2024-08-04", isCurrent: false },
    { id: "m5", name: "钱浩博 (Bill Qian)", email: "bill.qian@acme.com", role: "Billing", is2FA: true, joined: "2024-09-02", isCurrent: false }
  ];

  let pendingInvites = [
    { id: "inv1", email: "dev-intern@acme.com", role: "Member", sent: "2 天前" }
  ];

  let apiKeys = [
    { id: "k1", name: "Production CI/CD Automation", env: "live", prefix: "sp_live_9f8a", keyMasked: "sp_live_9f8a••••••••••••d71e", created: "2026-03-10", lastUsed: "2 分钟前" },
    { id: "k2", name: "Staging Sandbox Key", env: "test", prefix: "sp_test_3b11", keyMasked: "sp_test_3b11••••••••••••99b0", created: "2026-08-01", lastUsed: "4 小时前" }
  ];

  let auditEvents = [
    { id: "a1", action: "update", badge: "修改配置", text: "王思齐 启用了「强制全员开启双因素认证 (2FA)」策略", ip: "114.248.88.102 (北京)", time: "10 分钟前" },
    { id: "a2", action: "create", badge: "创建密钥", text: "陈子昂 创建了 API 访问密钥「Production CI/CD Automation」", ip: "114.248.88.105 (北京)", time: "昨天 16:42" },
    { id: "a3", action: "update", badge: "变更角色", text: "王思齐 将 林雨菲 的组织角色调整为「Member (开发者)」", ip: "114.248.88.102 (北京)", time: "3 天前" },
    { id: "a4", action: "delete", badge: "移除席位", text: "陈子昂 移除了前实习生账号 test-temp@acme.com", ip: "114.248.88.105 (北京)", time: "5 天前" },
    { id: "a5", action: "create", badge: "绑定 SSO", text: "王思齐 完成了 Okta SAML 2.0 企业单点登录配置绑定", ip: "114.248.88.102 (北京)", time: "2 周前" }
  ];

  // DOM references
  const subnav = document.getElementById("settingsSubnav");
  const tabPanes = {
    members: document.getElementById("pane-members"),
    apikeys: document.getElementById("pane-apikeys"),
    billing: document.getElementById("pane-billing"),
    general: document.getElementById("pane-general"),
    audit: document.getElementById("pane-audit")
  };

  const memberCountText = document.getElementById("memberCountText");
  const membersTableBody = document.getElementById("membersTableBody");
  const memberSearchInput = document.getElementById("memberSearchInput");
  const memberRoleFilter = document.getElementById("memberRoleFilter");
  const pendingInvitationsList = document.getElementById("pendingInvitationsList");

  const openInviteModalBtn = document.getElementById("openInviteModalBtn");
  const inviteModalBackdrop = document.getElementById("inviteModalBackdrop");
  const closeInviteModalBtn = document.getElementById("closeInviteModalBtn");
  const cancelInviteBtn = document.getElementById("cancelInviteBtn");
  const confirmSendInviteBtn = document.getElementById("confirmSendInviteBtn");
  const inviteEmailInput = document.getElementById("inviteEmailInput");
  const inviteRoleSelect = document.getElementById("inviteRoleSelect");

  const apiKeysList = document.getElementById("apiKeysList");
  const openApiKeyModalBtn = document.getElementById("openApiKeyModalBtn");
  const apiKeyModalBackdrop = document.getElementById("apiKeyModalBackdrop");
  const closeApiKeyModalBtn = document.getElementById("closeApiKeyModalBtn");
  const cancelApiKeyBtn = document.getElementById("cancelApiKeyBtn");
  const confirmCreateApiKeyBtn = document.getElementById("confirmCreateApiKeyBtn");
  const newKeyNameInput = document.getElementById("newKeyNameInput");
  const newKeyEnvSelect = document.getElementById("newKeyEnvSelect");

  const testWebhookBtn = document.getElementById("testWebhookBtn");
  const copyWebhookSecretBtn = document.getElementById("copyWebhookSecretBtn");

  const saveOrgInfoBtn = document.getElementById("saveOrgInfoBtn");
  const force2faToggle = document.getElementById("force2faToggle");
  const force2faStatusText = document.getElementById("force2faStatusText");
  const ssoToggle = document.getElementById("ssoToggle");
  const ssoStatusText = document.getElementById("ssoStatusText");

  const auditList = document.getElementById("auditList");
  const exportAuditBtn = document.getElementById("exportAuditBtn");
  const toastContainer = document.getElementById("toastContainer");

  // Helper: Toast notification
  function showToast(msg, icon) {
    if (!toastContainer) return;
    const toast = document.createElement("div");
    toast.className = "toast";
    toast.innerHTML = `<span>${icon || "ℹ️"}</span><span>${msg}</span>`;
    toastContainer.appendChild(toast);
    setTimeout(function () { toast.classList.add("active"); }, 15);
    setTimeout(function () {
      toast.classList.remove("active");
      setTimeout(function () { toast.remove(); }, 250);
    }, 2800);
  }

  // TAB SWITCHING
  function switchTab(tabId) {
    if (!tabPanes[tabId]) return;

    // Update nav buttons
    subnav.querySelectorAll(".nav-tab-btn").forEach(function (btn) {
      const match = btn.getAttribute("data-tab") === tabId;
      btn.classList.toggle("active", match);
      btn.setAttribute("aria-selected", match ? "true" : "false");
    });

    // Update panes
    Object.keys(tabPanes).forEach(function (k) {
      if (tabPanes[k]) {
        tabPanes[k].style.display = k === tabId ? "block" : "none";
      }
    });

    // Render corresponding contents if needed
    if (tabId === "members") renderMembers();
    if (tabId === "apikeys") renderApiKeys();
    if (tabId === "audit") renderAuditLogs();
  }

  // MEMBERS MANAGEMENT
  function getFilteredMembers() {
    const q = (memberSearchInput ? memberSearchInput.value : "").trim().toLowerCase();
    const roleFilter = memberRoleFilter ? memberRoleFilter.value : "all";

    return members.filter(function (m) {
      const matchQuery = !q || m.name.toLowerCase().includes(q) || m.email.toLowerCase().includes(q);
      const matchRole = roleFilter === "all" || m.role === roleFilter;
      return matchQuery && matchRole;
    });
  }

  function renderMembers() {
    if (!membersTableBody) return;
    const list = getFilteredMembers();

    if (memberCountText) memberCountText.textContent = members.length;

    if (list.length === 0) {
      membersTableBody.innerHTML = `
        <tr>
          <td colspan="5" style="text-align: center; padding: 40px 20px; color: var(--text-muted);">
            🔍 没有找到符合筛选条件的团队协作者
          </td>
        </tr>`;
      return;
    }

    membersTableBody.innerHTML = list.map(function (m) {
      const isOwner = m.role === "Owner";
      const initial = m.name.slice(0, 1);
      const avatarClass = isOwner ? "member-avatar owner" : "member-avatar";
      const twoFaHtml = m.is2FA
        ? `<span class="two-factor-badge enabled">● 已开启</span>`
        : `<span class="two-factor-badge disabled">○ 未开启</span>`;

      const roleSelectHtml = isOwner
        ? `<span class="role-badge owner">所有者 (Owner)</span>`
        : `
          <select class="role-select" data-member-id="${m.id}">
            <option value="Admin" ${m.role === "Admin" ? "selected" : ""}>管理员 (Admin)</option>
            <option value="Member" ${m.role === "Member" ? "selected" : ""}>开发者 (Member)</option>
            <option value="Billing" ${m.role === "Billing" ? "selected" : ""}>财务 (Billing)</option>
          </select>
        `;

      const actionHtml = isOwner
        ? `<span style="font-size: 11px; color: var(--text-muted);">-</span>`
        : `<button type="button" class="action-icon-btn" data-remove-id="${m.id}" title="移除成员">✕ 移除</button>`;

      return `
        <tr>
          <td>
            <div class="member-cell">
              <div class="${avatarClass}">${initial}</div>
              <div class="member-meta">
                <span class="member-name">${m.name} ${m.isCurrent ? "<small style='font-size:11px;color:var(--color-brand);'>(当前用户)</small>" : ""}</span>
                <span class="member-email">${m.email}</span>
              </div>
            </div>
          </td>
          <td>${roleSelectHtml}</td>
          <td>${twoFaHtml}</td>
          <td style="color: var(--text-muted); font-size: 12px;">${m.joined}</td>
          <td style="text-align: right;">${actionHtml}</td>
        </tr>
      `;
    }).join("");

    // Attach role change listeners
    membersTableBody.querySelectorAll(".role-select").forEach(function (sel) {
      sel.addEventListener("change", function () {
        const id = sel.getAttribute("data-member-id");
        const newRole = sel.value;
        const target = members.find(function (item) { return item.id === id; });
        if (target) {
          const oldRole = target.role;
          target.role = newRole;
          auditEvents.unshift({
            id: "a_" + Date.now(),
            action: "update",
            badge: "变更角色",
            text: `王思齐 将 ${target.name} 的权限从「${oldRole}」调整为「${newRole}」`,
            ip: "114.248.88.102 (北京)",
            time: "刚刚"
          });
          showToast(`已成功将 ${target.name} 的权限变更为「${newRole}」`, "🛡️");
        }
      });
    });

    // Attach remove listeners
    membersTableBody.querySelectorAll("[data-remove-id]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        const id = btn.getAttribute("data-remove-id");
        const target = members.find(function (item) { return item.id === id; });
        if (target) {
          members = members.filter(function (item) { return item.id !== id; });
          auditEvents.unshift({
            id: "a_" + Date.now(),
            action: "delete",
            badge: "移除席位",
            text: `王思齐 移除了协作者账号 ${target.name} (${target.email})`,
            ip: "114.248.88.102 (北京)",
            time: "刚刚"
          });
          renderMembers();
          showToast(`已从组织中移除协作者：${target.name}`, "🗑️");
        }
      });
    });
  }

  // Pending Invites
  function renderPendingInvites() {
    if (!pendingInvitationsList) return;
    if (pendingInvites.length === 0) {
      pendingInvitationsList.innerHTML = `<div style="color: var(--text-muted); font-size: 13px; padding: 12px 0;">当前没有待确认的加入邀请。</div>`;
      return;
    }

    pendingInvitationsList.innerHTML = pendingInvites.map(function (inv) {
      return `
        <div class="pending-invite-row">
          <div class="pending-meta">
            <span style="font-size: 18px;">✉️</span>
            <div>
              <div class="pending-email">${inv.email}</div>
              <div class="pending-time">邀请角色：<strong>${inv.role}</strong> · ${inv.sent} 发出</div>
            </div>
          </div>
          <div style="display: flex; gap: 8px;">
            <button type="button" class="btn-secondary" data-resend-id="${inv.id}">重新发送邮件</button>
            <button type="button" class="action-icon-btn" data-revoke-id="${inv.id}" title="撤回邀请">撤回</button>
          </div>
        </div>
      `;
    }).join("");

    pendingInvitationsList.querySelectorAll("[data-resend-id]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        showToast("已重新发送邀请认证邮件至目标邮箱", "📨");
      });
    });

    pendingInvitationsList.querySelectorAll("[data-revoke-id]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        const id = btn.getAttribute("data-revoke-id");
        pendingInvites = pendingInvites.filter(function (item) { return item.id !== id; });
        renderPendingInvites();
        showToast("已成功撤回该待处理邀请", "ℹ️");
      });
    });
  }

  function handleSendInvite() {
    const email = (inviteEmailInput ? inviteEmailInput.value : "").trim();
    const role = inviteRoleSelect ? inviteRoleSelect.value : "Member";

    if (!email || !email.includes("@")) {
      showToast("请输入有效的企业邮箱地址", "⚠️");
      return;
    }

    pendingInvites.push({
      id: "inv_" + Date.now(),
      email: email,
      role: role,
      sent: "刚刚"
    });

    auditEvents.unshift({
      id: "a_" + Date.now(),
      action: "create",
      badge: "发出邀请",
      text: `王思齐 邀请 ${email} 作为「${role}」加入企业租户`,
      ip: "114.248.88.102 (北京)",
      time: "刚刚"
    });

    if (inviteEmailInput) inviteEmailInput.value = "";
    closeInviteModal();
    renderPendingInvites();
    showToast(`邀请邮件已成功发送至 ${email}`, "🎉");
  }

  function openInviteModal() {
    if (inviteModalBackdrop) inviteModalBackdrop.classList.add("active");
    if (inviteEmailInput) inviteEmailInput.focus();
  }
  function closeInviteModal() {
    if (inviteModalBackdrop) inviteModalBackdrop.classList.remove("active");
  }

  // API KEYS MANAGEMENT
  function renderApiKeys() {
    if (!apiKeysList) return;

    if (apiKeys.length === 0) {
      apiKeysList.innerHTML = `<div style="padding: 24px; text-align: center; color: var(--text-muted);">暂无活跃的 API 密钥，点击右上角创建。</div>`;
      return;
    }

    apiKeysList.innerHTML = apiKeys.map(function (k) {
      return `
        <div class="api-key-item" data-key-id="${k.id}">
          <div class="key-details">
            <div class="key-name-row">
              <span class="key-name">${k.name}</span>
              <span class="key-env-badge ${k.env}">${k.env === "live" ? "Live 生产" : "Test 沙盒"}</span>
            </div>
            <div style="display: flex; align-items: center; gap: 8px; margin-top: 4px;">
              <code class="key-snippet">${k.keyMasked}</code>
              <button type="button" class="header-btn" data-copy-key="${k.keyMasked}" style="padding: 2px 8px; font-size: 11px;">📋 复制</button>
            </div>
            <div style="font-size: 11px; color: var(--text-muted); margin-top: 2px;">
              创建于 ${k.created} · 最后调用：<strong style="color: var(--text-sub);">${k.lastUsed}</strong>
            </div>
          </div>
          <div class="key-actions">
            <button type="button" class="action-icon-btn" data-revoke-key="${k.id}" style="color: var(--color-danger);">吊销此密钥</button>
          </div>
        </div>
      `;
    }).join("");

    apiKeysList.querySelectorAll("[data-copy-key]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        const val = btn.getAttribute("data-copy-key");
        if (navigator.clipboard) {
          navigator.clipboard.writeText(val).catch(function () {});
        }
        showToast("密钥已复制到剪贴板（请妥善保管）", "📋");
      });
    });

    apiKeysList.querySelectorAll("[data-revoke-key]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        const id = btn.getAttribute("data-revoke-key");
        const target = apiKeys.find(function (k) { return k.id === id; });
        if (target) {
          apiKeys = apiKeys.filter(function (k) { return k.id !== id; });
          auditEvents.unshift({
            id: "a_" + Date.now(),
            action: "delete",
            badge: "吊销密钥",
            text: `王思齐 吊销了 API 密钥「${target.name}」`,
            ip: "114.248.88.102 (北京)",
            time: "刚刚"
          });
          renderApiKeys();
          showToast(`已成功吊销密钥「${target.name}」`, "🚫");
        }
      });
    });
  }

  function handleCreateApiKey() {
    const name = (newKeyNameInput ? newKeyNameInput.value : "").trim();
    const env = newKeyEnvSelect ? newKeyEnvSelect.value : "live";

    if (!name) {
      showToast("请输入密钥名称", "⚠️");
      return;
    }

    const randomStr = Math.random().toString(36).substring(2, 10);
    const prefix = env === "live" ? "sp_live_" + randomStr.slice(0, 4) : "sp_test_" + randomStr.slice(0, 4);
    const keyMasked = `${prefix}••••••••••••${randomStr.slice(4, 8)}`;

    apiKeys.unshift({
      id: "k_" + Date.now(),
      name: name,
      env: env,
      prefix: prefix,
      keyMasked: keyMasked,
      created: "刚刚",
      lastUsed: "从未调用"
    });

    auditEvents.unshift({
      id: "a_" + Date.now(),
      action: "create",
      badge: "创建密钥",
      text: `王思齐 生成了新的 ${env.toUpperCase()} 密钥「${name}」`,
      ip: "114.248.88.102 (北京)",
      time: "刚刚"
    });

    if (newKeyNameInput) newKeyNameInput.value = "";
    closeApiKeyModal();
    renderApiKeys();
    showToast(`新 API 密钥「${name}」创建成功！`, "🔑");
  }

  function openApiKeyModal() {
    if (apiKeyModalBackdrop) apiKeyModalBackdrop.classList.add("active");
    if (newKeyNameInput) newKeyNameInput.focus();
  }
  function closeApiKeyModal() {
    if (apiKeyModalBackdrop) apiKeyModalBackdrop.classList.remove("active");
  }

  // AUDIT LOGS
  function renderAuditLogs() {
    if (!auditList) return;
    auditList.innerHTML = auditEvents.map(function (ev) {
      return `
        <div class="audit-item">
          <div class="audit-main">
            <span class="audit-badge ${ev.action}">${ev.badge}</span>
            <span>${ev.text}</span>
          </div>
          <div class="audit-meta">
            <span>${ev.ip}</span> · <span>${ev.time}</span>
          </div>
        </div>
      `;
    }).join("");
  }

  // EVENT LISTENERS
  function initEvents() {
    // Nav Tabs
    if (subnav) {
      subnav.addEventListener("click", function (e) {
        const btn = e.target.closest(".nav-tab-btn");
        if (!btn) return;
        const tab = btn.getAttribute("data-tab");
        switchTab(tab);
      });
    }

    // Member search and role filter
    if (memberSearchInput) {
      memberSearchInput.addEventListener("input", renderMembers);
    }
    if (memberRoleFilter) {
      memberRoleFilter.addEventListener("change", renderMembers);
    }

    // Invite Modal
    if (openInviteModalBtn) openInviteModalBtn.addEventListener("click", openInviteModal);
    if (closeInviteModalBtn) closeInviteModalBtn.addEventListener("click", closeInviteModal);
    if (cancelInviteBtn) cancelInviteBtn.addEventListener("click", closeInviteModal);
    if (confirmSendInviteBtn) confirmSendInviteBtn.addEventListener("click", handleSendInvite);
    if (inviteModalBackdrop) {
      inviteModalBackdrop.addEventListener("click", function (e) {
        if (e.target === inviteModalBackdrop) closeInviteModal();
      });
    }

    // API Key Modal
    if (openApiKeyModalBtn) openApiKeyModalBtn.addEventListener("click", openApiKeyModal);
    if (closeApiKeyModalBtn) closeApiKeyModalBtn.addEventListener("click", closeApiKeyModal);
    if (cancelApiKeyBtn) cancelApiKeyBtn.addEventListener("click", closeApiKeyModal);
    if (confirmCreateApiKeyBtn) confirmCreateApiKeyBtn.addEventListener("click", handleCreateApiKey);
    if (apiKeyModalBackdrop) {
      apiKeyModalBackdrop.addEventListener("click", function (e) {
        if (e.target === apiKeyModalBackdrop) closeApiKeyModal();
      });
    }

    // Webhooks
    if (testWebhookBtn) {
      testWebhookBtn.addEventListener("click", function () {
        showToast("正在向订阅终端触发 ping 事件...", "⚡️");
        setTimeout(function () {
          showToast("✅ Webhook 响应成功 (HTTP 200 OK · 耗时 124ms)", "🚀");
        }, 400);
      });
    }
    if (copyWebhookSecretBtn) {
      copyWebhookSecretBtn.addEventListener("click", function () {
        showToast("Webhook 签名验证秘钥已复制", "📋");
      });
    }

    // General & Security
    if (saveOrgInfoBtn) {
      saveOrgInfoBtn.addEventListener("click", function () {
        showToast("组织基本资料已更新生效", "✅");
      });
    }
    if (force2faToggle) {
      force2faToggle.addEventListener("change", function () {
        if (force2faStatusText) {
          force2faStatusText.textContent = force2faToggle.checked ? "已强制要求全员开启" : "未强制（允许密码单因素）";
        }
        showToast(force2faToggle.checked ? "已开启全员 2FA 强制策略" : "已关闭 2FA 强制策略", "🔐");
      });
    }
    if (ssoToggle) {
      ssoToggle.addEventListener("change", function () {
        if (ssoStatusText) {
          ssoStatusText.textContent = ssoToggle.checked ? "已启用企业 SSO 验证" : "已停用 SSO 单点集成";
        }
        showToast(ssoToggle.checked ? "企业 SSO 登录已生效" : "企业 SSO 登录已暂停", "🏢");
      });
    }

    // Danger Zone buttons
    const transferOwnershipBtn = document.getElementById("transferOwnershipBtn");
    if (transferOwnershipBtn) {
      transferOwnershipBtn.addEventListener("click", function () {
        showToast("转让所有权需提供安全密码与二次短信认证确认", "⚠️");
      });
    }
    const deleteOrgBtn = document.getElementById("deleteOrgBtn");
    if (deleteOrgBtn) {
      deleteOrgBtn.addEventListener("click", function () {
        showToast("无法注销：当前组织存在有效的年付订阅与 42 个生产原型项目", "🚫");
      });
    }

    // Invoices download
    document.querySelectorAll(".invoice-download-btn").forEach(function (btn) {
      btn.addEventListener("click", function () {
        showToast("正在下载合规税务发票电子 PDF 凭证...", "📥");
      });
    });

    // Audit export
    if (exportAuditBtn) {
      exportAuditBtn.addEventListener("click", function () {
        showToast("安全审计日志已打包为 CSV 报告并开始下载", "📊");
      });
    }

    // Header Links
    const docsLink = document.getElementById("docsLink");
    if (docsLink) {
      docsLink.addEventListener("click", function (e) {
        e.preventDefault();
        showToast("正在打开 SpecPilot 开发者中心与 RBAC 权限规范手册...", "📖");
      });
    }
    const notificationsBtn = document.getElementById("notificationsBtn");
    if (notificationsBtn) {
      notificationsBtn.addEventListener("click", function () {
        showToast("暂无新的未读安全警报，系统运行平稳", "🔔");
      });
    }
  }

  // Boot
  renderMembers();
  renderPendingInvites();
  renderApiKeys();
  renderAuditLogs();
  initEvents();
})();
