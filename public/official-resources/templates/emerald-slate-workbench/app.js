/**
 * EMERALD SLATE - Cloud Platform Microservices Workbench
 * Deep Slate + Vivid Emerald Architecture
 */

(function () {
  "use strict";

  const SERVICES = [
    {
      id: "srv-gw",
      name: "api-gateway",
      desc: "Envoy API 入口流量网关与认证聚合",
      image: "envoyproxy/gateway:v2.14.0",
      namespace: "ingress-gateway",
      replicas: 12,
      latency: "14ms",
      qps: "18,400",
      status: "ready",
      statusLabel: "正常就绪"
    },
    {
      id: "srv-auth",
      name: "auth-session-service",
      desc: "用户鉴权、OAuth2 与 JWT 令牌下发",
      image: "acme/auth-service:v1.8.2-alpine",
      namespace: "core-services",
      replicas: 6,
      latency: "8ms",
      qps: "4,200",
      status: "ready",
      statusLabel: "正常就绪"
    },
    {
      id: "srv-order",
      name: "order-settlement-engine",
      desc: "高吞吐订单事务与库存悲观锁处理",
      image: "acme/order-engine:v3.4.1",
      namespace: "core-services",
      replicas: 16,
      latency: "22ms",
      qps: "2,150",
      status: "ready",
      statusLabel: "正常就绪"
    },
    {
      id: "srv-ai",
      name: "ai-inference-proxy",
      desc: "大模型推理调度与 Token 流式透传",
      image: "acme/ai-proxy:v0.9.4-cuda",
      namespace: "core-services",
      replicas: 8,
      latency: "142ms",
      qps: "420",
      status: "scaling",
      statusLabel: "自动扩容中"
    },
    {
      id: "srv-notify",
      name: "notification-dispatcher",
      desc: "短信/邮件/Webhook 事件异步推送",
      image: "acme/notify-agent:v1.2.0",
      namespace: "core-services",
      replicas: 4,
      latency: "12ms",
      qps: "980",
      status: "ready",
      statusLabel: "正常就绪"
    },
    {
      id: "srv-event",
      name: "event-stream-kafka",
      desc: "分布式事件总线与审计日志聚合",
      image: "confluentinc/cp-kafka:7.5.0",
      namespace: "infra-data",
      replicas: 3,
      latency: "4ms",
      qps: "12,400",
      status: "ready",
      statusLabel: "正常就绪"
    }
  ];

  let currentSearch = "";
  let currentNamespace = "all";
  let activeService = null;

  const serviceTableBody = document.getElementById("serviceTableBody");
  const serviceSearchInput = document.getElementById("serviceSearchInput");
  const serviceEnvSelect = document.getElementById("serviceEnvSelect");
  const serviceCount = document.getElementById("serviceCount");

  const serviceDrawer = document.getElementById("serviceDrawer");
  const serviceDrawerBackdrop = document.getElementById("serviceDrawerBackdrop");
  const closeDrawerBtn = document.getElementById("closeDrawerBtn");
  const drawerServiceName = document.getElementById("drawerServiceName");
  const drawerServiceImage = document.getElementById("drawerServiceImage");
  const replicasSlider = document.getElementById("replicasSlider");
  const replicasValue = document.getElementById("replicasValue");
  const btnCancelDrawer = document.getElementById("btnCancelDrawer");
  const btnSaveDrawer = document.getElementById("btnSaveDrawer");

  const btnSyncMesh = document.getElementById("btnSyncMesh");
  const btnDeployConfig = document.getElementById("btnDeployConfig");
  const toastContainer = document.getElementById("toastContainer");

  function showToast(msg, icon) {
    if (!toastContainer) return;
    const toast = document.createElement("div");
    toast.className = "toast";
    toast.innerHTML = `<span>${icon || "ℹ️"}</span><span>${msg}</span>`;
    toastContainer.appendChild(toast);
    setTimeout(function () { toast.classList.add("active"); }, 20);
    setTimeout(function () {
      toast.classList.remove("active");
      setTimeout(function () { toast.remove(); }, 300);
    }, 2800);
  }

  function getFilteredServices() {
    return SERVICES.filter(function (s) {
      const q = currentSearch.trim().toLowerCase();
      const matchSearch = !q || s.name.toLowerCase().includes(q) || s.desc.toLowerCase().includes(q) || s.image.toLowerCase().includes(q);
      const matchNamespace = currentNamespace === "all" || s.namespace.includes(currentNamespace);
      return matchSearch && matchNamespace;
    });
  }

  function renderTable() {
    if (!serviceTableBody) return;
    const list = getFilteredServices();

    if (serviceCount) serviceCount.textContent = list.length;

    if (list.length === 0) {
      serviceTableBody.innerHTML = `
        <tr>
          <td colspan="7" style="text-align: center; padding: 40px; color: var(--text-muted);">
            🔍 没有检索到匹配的微服务实例，请重置筛选条件。
          </td>
        </tr>`;
      return;
    }

    serviceTableBody.innerHTML = list.map(function (s) {
      const badgeClass = s.status === "ready" ? "badge-emerald" : "badge-amber";
      const dotStyle = s.status === "ready" ? "background: #10b981;" : "background: #f59e0b;";

      return `
        <tr data-srv-id="${s.id}">
          <td>
            <div class="service-name">${s.name}</div>
            <div class="service-desc">${s.desc}</div>
          </td>
          <td>
            <code style="font-size: 11px; color: var(--text-sub);">${s.image}</code>
          </td>
          <td>
            <span style="font-size: 12px; color: var(--text-muted);">${s.namespace}</span>
          </td>
          <td>
            <strong style="color: #fff; font-family: monospace;">${s.replicas} Pods</strong>
          </td>
          <td>
            <span style="color: var(--color-cyan); font-family: monospace;">${s.latency}</span>
          </td>
          <td>
            <span class="${badgeClass}">
              <span style="width: 6px; height: 6px; border-radius: 50%; ${dotStyle}"></span>
              ${s.statusLabel}
            </span>
          </td>
          <td style="text-align: right;">
            <button type="button" class="btn-ghost-dark" data-action="config" data-id="${s.id}" style="padding: 4px 10px; font-size: 12px;">配置编排 ➔</button>
          </td>
        </tr>
      `;
    }).join("");

    serviceTableBody.querySelectorAll("[data-action='config']").forEach(function (btn) {
      btn.addEventListener("click", function (e) {
        e.stopPropagation();
        const id = btn.getAttribute("data-id");
        openDrawer(id);
      });
    });

    serviceTableBody.querySelectorAll("tr[data-srv-id]").forEach(function (row) {
      row.addEventListener("click", function () {
        const id = row.getAttribute("data-srv-id");
        openDrawer(id);
      });
    });
  }

  function openDrawer(srvId) {
    const target = SERVICES.find(function (s) { return s.id === srvId; });
    if (!target) return;
    activeService = target;

    if (drawerServiceName) drawerServiceName.textContent = target.name;
    if (drawerServiceImage) drawerServiceImage.textContent = target.image;
    if (replicasSlider) replicasSlider.value = target.replicas;
    if (replicasValue) replicasValue.textContent = target.replicas;

    if (serviceDrawer) serviceDrawer.classList.add("active");
    if (serviceDrawerBackdrop) serviceDrawerBackdrop.classList.add("active");
  }

  function closeDrawer() {
    if (serviceDrawer) serviceDrawer.classList.remove("active");
    if (serviceDrawerBackdrop) serviceDrawerBackdrop.classList.remove("active");
    activeService = null;
  }

  function initEvents() {
    if (serviceSearchInput) {
      serviceSearchInput.addEventListener("input", function () {
        currentSearch = serviceSearchInput.value;
        renderTable();
      });
    }

    if (serviceEnvSelect) {
      serviceEnvSelect.addEventListener("change", function () {
        currentNamespace = serviceEnvSelect.value;
        renderTable();
      });
    }

    if (replicasSlider && replicasValue) {
      replicasSlider.addEventListener("input", function () {
        replicasValue.textContent = replicasSlider.value;
      });
    }

    if (closeDrawerBtn) closeDrawerBtn.addEventListener("click", closeDrawer);
    if (btnCancelDrawer) btnCancelDrawer.addEventListener("click", closeDrawer);
    if (serviceDrawerBackdrop) serviceDrawerBackdrop.addEventListener("click", closeDrawer);

    if (btnSaveDrawer) {
      btnSaveDrawer.addEventListener("click", function () {
        if (activeService && replicasSlider) {
          activeService.replicas = parseInt(replicasSlider.value, 10);
          showToast(`已更新服务 ${activeService.name} 期望副本数为 ${activeService.replicas}`, "⚡️");
        }
        closeDrawer();
        renderTable();
      });
    }

    if (btnSyncMesh) {
      btnSyncMesh.addEventListener("click", function () {
        showToast("服务网格拓扑探针与 Istio Envoy Sidecar 同步完成 (耗时 42ms)", "🔄");
      });
    }

    if (btnDeployConfig) {
      btnDeployConfig.addEventListener("click", function () {
        showToast("已向生产集群 k8s-prod-us-east-1 提交金丝雀发布计划！", "🚀");
      });
    }

    // Sidebar navigation tabs
    document.querySelectorAll(".nav-link").forEach(function (link) {
      link.addEventListener("click", function (e) {
        e.preventDefault();
        document.querySelectorAll(".nav-link").forEach(function (l) { l.classList.remove("active"); });
        link.classList.add("active");
        const title = link.querySelector("span:last-child") ? link.querySelector("span:last-child").textContent : "";
        showToast(`切换工作区视图：${title}`, "🧭");
      });
    });
  }

  // Boot
  renderTable();
  initEvents();
})();
