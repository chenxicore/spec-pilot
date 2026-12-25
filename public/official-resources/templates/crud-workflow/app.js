/**
 * EQUIPFLOW - Enterprise Asset & Resource Management CRUD Platform
 * Clean B2B ERP Style Interactive Script
 */

(function () {
  "use strict";

  const ASSETS = [
    {
      id: "EQ-2026-0812",
      name: "Dell PowerEdge R750 2U机架式服务器",
      model: "Xeon Gold 6330 / 128GB ECC / 8x 3.84TB NVMe SSD",
      category: "服务器与存储",
      location: "主数据中心 A座机房 Rack-04 (U12-U14)",
      status: "running",
      statusLabel: "正常运行",
      purchaseDate: "2024-03-15",
      price: "¥ 86,500.00",
      supplier: "戴尔中国 (企业大客户部)",
      owner: "系统架构组 · 陈子昂",
      ownerPhone: "138-0000-8801",
      sn: "CN-0824-R750-X889",
      logs: [
        { time: "2026-09-12 10:30", text: "例行固件与 BMC 安全补丁热升级成功 (运维组)" },
        { time: "2026-03-15 14:00", text: "初次上架验收、双路冗余电源与万兆光纤打通" }
      ]
    },
    {
      id: "EQ-2026-0745",
      name: "Cisco Nexus 9300 48口万兆三层核心交换机",
      model: "N9K-C93180YC-FX3 / 48x 25G SFP28 + 6x 100G QSFP28",
      category: "网络设备",
      location: "B座弱电核心机房 主汇聚柜 Net-01",
      status: "running",
      statusLabel: "正常运行",
      purchaseDate: "2024-05-20",
      price: "¥ 124,000.00",
      supplier: "神州数码集成服务部",
      owner: "网络安全中心 · 孙工",
      ownerPhone: "138-0000-8802",
      sn: "FOC241908LK",
      logs: [
        { time: "2026-08-01 02:00", text: "BGP 多线链路割接演练通过，链路无丢包" }
      ]
    },
    {
      id: "EQ-2026-0690",
      name: "Apple MacBook Pro 16\" 工作站终端",
      model: "Apple M3 Max 16核CPU / 40核GPU / 64GB / 2TB SSD",
      category: "办公终端",
      location: "软件研发中心 · 核心算法研发部 3F-C12",
      status: "running",
      statusLabel: "正常运行",
      purchaseDate: "2024-07-02",
      price: "¥ 27,999.00",
      supplier: "Apple 商务企业直销",
      owner: "算法负责人 · 顾博士",
      ownerPhone: "138-0000-8803",
      sn: "C02G99XZMD6R",
      logs: [
        { time: "2024-07-02 11:00", text: "新员工入职领用登记，已安装企业 MDM 合规证书" }
      ]
    },
    {
      id: "EQ-2026-0518",
      name: "Synology RS3618xs 集中网络存储阵列 (NAS)",
      model: "12盘位 3.5\" Enterprise SAS 16TB x12 RAID6",
      category: "服务器与存储",
      location: "主数据中心 A座机房 Rack-02 (U20-U22)",
      status: "maintenance",
      statusLabel: "维保检修中",
      purchaseDate: "2023-11-18",
      price: "¥ 68,000.00",
      supplier: "群晖企业方案服务商",
      owner: "基础架构运维 · 赵工",
      ownerPhone: "138-0000-8804",
      sn: "1980Q9NAS881",
      logs: [
        { time: "2026-10-18 09:15", text: "Slot 4 硬盘报 S.M.A.R.T. 坏道预警，已申请备件热插拔更换" }
      ]
    },
    {
      id: "EQ-2026-0422",
      name: "Fortinet FortiGate 200F 企业级下一代防火墙",
      model: "FG-200F 双冗余千兆/万兆 NGFW / UTM 威胁防御包",
      category: "网络设备",
      location: "网络出入口机房 安全网关柜 Sec-01",
      status: "running",
      statusLabel: "正常运行",
      purchaseDate: "2024-01-10",
      price: "¥ 52,000.00",
      supplier: "联想网御安全服务",
      owner: "网络安全中心 · 孙工",
      ownerPhone: "138-0000-8802",
      sn: "FGT200FT190082",
      logs: [
        { time: "2026-10-01 00:00", text: "年度 IPS 与 AV 威胁库特征码规则订阅续期完成" }
      ]
    },
    {
      id: "EQ-2026-0311",
      name: "Keysight Infiniium 高性能数字示波分析仪",
      model: "4通道 4GHz带宽 20GSa/s 实时采样 / 协议解码包",
      category: "测试仪器",
      location: "硬件工程实验室 204室 专用防静电工台",
      status: "running",
      statusLabel: "正常运行",
      purchaseDate: "2023-09-15",
      price: "¥ 195,000.00",
      supplier: "是德科技中国有限公司",
      owner: "硬件总工 · 刘立新",
      ownerPhone: "138-0000-8805",
      sn: "MY59200192",
      logs: [
        { time: "2026-09-10 16:00", text: "计量院校准证书更新完成，有效期至 2027-09" }
      ]
    },
    {
      id: "EQ-2026-0105",
      name: "HP ProLiant DL380 Gen9 历史冗余节点",
      model: "Xeon E5-2650v4 / 64GB DDR4 / 300GB 10K SAS x4",
      category: "服务器与存储",
      location: "B座老机房 离线设备暂存区",
      status: "retired",
      statusLabel: "报废待审",
      purchaseDate: "2021-04-22",
      price: "¥ 42,000.00",
      supplier: "新华三集团",
      owner: "资产管理处 · 待退库",
      ownerPhone: "138-0000-8800",
      sn: "SGH618X99A",
      logs: [
        { time: "2026-10-10 14:00", text: "硬件已下线并完成硬盘消磁处理，提交财务折旧清册" }
      ]
    }
  ];

  // State
  let selectedIds = new Set();
  let currentSearch = "";
  let currentCategory = "all";
  let currentStatus = "all";
  let activeDrawerAsset = null;
  let activeDrawerTab = "specs";

  // Elements
  const assetTableBody = document.getElementById("assetTableBody");
  const selectAllCheckbox = document.getElementById("selectAllCheckbox");
  const assetSearchInput = document.getElementById("assetSearchInput");
  const assetCategoryFilter = document.getElementById("assetCategoryFilter");
  const assetStatusFilter = document.getElementById("assetStatusFilter");
  const filterMatchCount = document.getElementById("filterMatchCount");

  const floatingBatchBar = document.getElementById("floatingBatchBar");
  const selectedCountBadge = document.getElementById("selectedCountBadge");
  const batchTransferBtn = document.getElementById("batchTransferBtn");
  const batchExportBtn = document.getElementById("batchExportBtn");
  const batchRepairBtn = document.getElementById("batchRepairBtn");
  const batchClearBtn = document.getElementById("batchClearBtn");

  const assetDrawer = document.getElementById("assetDrawer");
  const drawerBackdrop = document.getElementById("drawerBackdrop");
  const drawerCloseBtn = document.getElementById("drawerCloseBtn");
  const drawerAssetTitle = document.getElementById("drawerAssetTitle");
  const drawerAssetSubtitle = document.getElementById("drawerAssetSubtitle");
  const drawerBody = document.getElementById("drawerBody");
  const drawerEditBtn = document.getElementById("drawerEditBtn");
  const drawerActionBtn = document.getElementById("drawerActionBtn");

  const btnExportAll = document.getElementById("btnExportAll");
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

  function getFilteredAssets() {
    return ASSETS.filter(function (item) {
      const q = currentSearch.trim().toLowerCase();
      const matchSearch = !q || item.id.toLowerCase().includes(q) || item.name.toLowerCase().includes(q) || item.location.toLowerCase().includes(q) || item.sn.toLowerCase().includes(q);
      const matchCategory = currentCategory === "all" || item.category === currentCategory;
      const matchStatus = currentStatus === "all" || item.status === currentStatus;
      return matchSearch && matchCategory && matchStatus;
    });
  }

  function renderTable() {
    if (!assetTableBody) return;
    const list = getFilteredAssets();

    if (filterMatchCount) filterMatchCount.textContent = list.length;

    if (list.length === 0) {
      assetTableBody.innerHTML = `
        <tr>
          <td colspan="8" style="text-align: center; padding: 48px; color: var(--text-muted);">
            🔍 没有检索到符合条件的设备资产，请调整检索词或筛选维度。
          </td>
        </tr>`;
      return;
    }

    assetTableBody.innerHTML = list.map(function (item) {
      const isSelected = selectedIds.has(item.id);
      return `
        <tr class="${isSelected ? "selected" : ""}" data-asset-id="${item.id}">
          <td style="text-align: center;">
            <input type="checkbox" class="table-checkbox row-select-checkbox" data-checkbox-id="${item.id}" ${isSelected ? "checked" : ""} />
          </td>
          <td>
            <span class="asset-code">${item.id}</span>
          </td>
          <td>
            <div class="asset-name">${item.name}</div>
            <div class="asset-model">${item.model}</div>
          </td>
          <td>
            <span style="font-size: 12px; color: var(--text-sub);">${item.category}</span>
          </td>
          <td>
            <span style="font-size: 12px; color: var(--text-sub);">${item.location}</span>
          </td>
          <td>
            <span class="status-pill ${item.status}">
              ● ${item.statusLabel}
            </span>
          </td>
          <td style="font-size: 12px; color: var(--text-muted); font-family: ui-monospace, monospace;">
            ${item.purchaseDate}
          </td>
          <td style="text-align: right;">
            <button type="button" class="row-action-btn" data-action="view" data-asset-id="${item.id}">查看详情 ➔</button>
          </td>
        </tr>
      `;
    }).join("");

    // Bind checkboxes
    assetTableBody.querySelectorAll(".row-select-checkbox").forEach(function (cb) {
      cb.addEventListener("click", function (e) {
        e.stopPropagation();
        const id = cb.getAttribute("data-checkbox-id");
        if (cb.checked) {
          selectedIds.add(id);
        } else {
          selectedIds.delete(id);
        }
        updateBatchBar();
        renderTable();
      });
    });

    // Bind row click to open drawer
    assetTableBody.querySelectorAll("tr[data-asset-id]").forEach(function (row) {
      row.addEventListener("click", function () {
        const id = row.getAttribute("data-asset-id");
        openDrawer(id);
      });
    });

    // Update select-all checkbox
    if (selectAllCheckbox) {
      const allChecked = list.length > 0 && list.every(function (item) { return selectedIds.has(item.id); });
      selectAllCheckbox.checked = allChecked;
    }
  }

  function updateBatchBar() {
    const count = selectedIds.size;
    if (selectedCountBadge) selectedCountBadge.textContent = count;
    if (floatingBatchBar) {
      floatingBatchBar.classList.toggle("active", count > 0);
    }
  }

  function openDrawer(assetId) {
    const item = ASSETS.find(function (a) { return a.id === assetId; });
    if (!item) return;
    activeDrawerAsset = item;

    if (drawerAssetTitle) drawerAssetTitle.textContent = item.id;
    if (drawerAssetSubtitle) drawerAssetSubtitle.textContent = item.name;

    renderDrawerTabContent();

    if (assetDrawer) assetDrawer.classList.add("active");
    if (drawerBackdrop) drawerBackdrop.classList.add("active");
  }

  function closeDrawer() {
    if (assetDrawer) assetDrawer.classList.remove("active");
    if (drawerBackdrop) drawerBackdrop.classList.remove("active");
    activeDrawerAsset = null;
  }

  function renderDrawerTabContent() {
    if (!drawerBody || !activeDrawerAsset) return;
    const a = activeDrawerAsset;

    if (activeDrawerTab === "specs") {
      drawerBody.innerHTML = `
        <div class="drawer-info-grid">
          <span class="drawer-label">硬件型号</span>
          <span class="drawer-val">${a.model}</span>

          <span class="drawer-label">出厂序列号 SN</span>
          <span class="drawer-val" style="font-family: monospace;">${a.sn}</span>

          <span class="drawer-label">设备分类</span>
          <span class="drawer-val">${a.category}</span>

          <span class="drawer-label">购置价格</span>
          <span class="drawer-val">${a.price}</span>

          <span class="drawer-label">合同供应商</span>
          <span class="drawer-val">${a.supplier}</span>

          <span class="drawer-label">运行健康状态</span>
          <span class="drawer-val">
            <span class="status-pill ${a.status}">● ${a.statusLabel}</span>
          </span>
        </div>
      `;
    } else if (activeDrawerTab === "logs") {
      drawerBody.innerHTML = `
        <div style="display: flex; flex-direction: column; gap: 12px;">
          ${a.logs.map(function (log) {
            return `
              <div style="padding: 12px; background: var(--bg-subtle); border-radius: var(--radius-sm); border: 1px solid var(--border-light); font-size: 13px;">
                <div style="color: var(--text-muted); font-size: 11px; margin-bottom: 4px;">${log.time}</div>
                <div>${log.text}</div>
              </div>
            `;
          }).join("")}
          <button type="button" class="btn-secondary" style="width: 100%; justify-content: center;" id="drawerAddLogBtn">+ 追加维保日志记录</button>
        </div>
      `;
      const btn = document.getElementById("drawerAddLogBtn");
      if (btn) {
        btn.addEventListener("click", function () {
          a.logs.unshift({
            time: "刚刚",
            text: "例行现场巡检与温湿度读数正常 (责任人在线登记)"
          });
          renderDrawerTabContent();
          showToast("已追加最新的维保与巡检日志", "📝");
        });
      }
    } else if (activeDrawerTab === "owner") {
      drawerBody.innerHTML = `
        <div class="drawer-info-grid">
          <span class="drawer-label">责任负责人</span>
          <span class="drawer-val">${a.owner}</span>

          <span class="drawer-label">联络电话</span>
          <span class="drawer-val">${a.ownerPhone}</span>

          <span class="drawer-label">部署机房</span>
          <span class="drawer-val">${a.location}</span>

          <span class="drawer-label">归属账簿</span>
          <span class="drawer-val">企业 IT 固定资产科目 (02-881)</span>
        </div>
      `;
    }
  }

  function initEvents() {
    // Search input
    if (assetSearchInput) {
      assetSearchInput.addEventListener("input", function () {
        currentSearch = assetSearchInput.value;
        renderTable();
      });
    }

    // Category filter
    if (assetCategoryFilter) {
      assetCategoryFilter.addEventListener("change", function () {
        currentCategory = assetCategoryFilter.value;
        renderTable();
      });
    }

    // Status filter
    if (assetStatusFilter) {
      assetStatusFilter.addEventListener("change", function () {
        currentStatus = assetStatusFilter.value;
        renderTable();
      });
    }

    // Select all
    if (selectAllCheckbox) {
      selectAllCheckbox.addEventListener("change", function () {
        const list = getFilteredAssets();
        if (selectAllCheckbox.checked) {
          list.forEach(function (item) { selectedIds.add(item.id); });
        } else {
          list.forEach(function (item) { selectedIds.delete(item.id); });
        }
        updateBatchBar();
        renderTable();
      });
    }

    // Batch actions
    if (batchClearBtn) {
      batchClearBtn.addEventListener("click", function () {
        selectedIds.clear();
        updateBatchBar();
        renderTable();
      });
    }
    if (batchTransferBtn) {
      batchTransferBtn.addEventListener("click", function () {
        showToast(`已发起 ${selectedIds.size} 项资产的跨机房物理转移工作流`, "🏷️");
        selectedIds.clear();
        updateBatchBar();
        renderTable();
      });
    }
    if (batchExportBtn) {
      batchExportBtn.addEventListener("click", function () {
        showToast(`已成功导出 ${selectedIds.size} 项资产数据台账清单 (Excel)`, "📊");
      });
    }
    if (batchRepairBtn) {
      batchRepairBtn.addEventListener("click", function () {
        showToast(`已为选中的 ${selectedIds.size} 项资产批量创建售后工单`, "🔧");
      });
    }

    // Drawer Tabs
    document.querySelectorAll(".drawer-tab").forEach(function (tab) {
      tab.addEventListener("click", function () {
        document.querySelectorAll(".drawer-tab").forEach(function (t) { t.classList.remove("active"); });
        tab.classList.add("active");
        activeDrawerTab = tab.getAttribute("data-drawer-tab");
        renderDrawerTabContent();
      });
    });

    if (drawerCloseBtn) drawerCloseBtn.addEventListener("click", closeDrawer);
    if (drawerBackdrop) drawerBackdrop.addEventListener("click", closeDrawer);

    if (drawerEditBtn) {
      drawerEditBtn.addEventListener("click", function () {
        showToast("进入资产属性编辑态（支持修改机房位置与维保参数）", "✏️");
      });
    }
    if (drawerActionBtn) {
      drawerActionBtn.addEventListener("click", function () {
        showToast("已成功提交维保申请，工单编号：WO-20261022-81", "🛠️");
        closeDrawer();
      });
    }

    if (btnExportAll) {
      btnExportAll.addEventListener("click", function () {
        showToast("正在生成 1,428 台设备的完整生命周期财务审计台账...", "📥");
      });
    }
  }

  // Boot
  renderTable();
  initEvents();
})();
