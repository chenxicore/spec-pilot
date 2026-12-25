/* SpecPilot Open Design Interactive Runtime (app.js) */
(function () {
  var toastTimer = null;
  function showToast(message) {
    var toast = document.getElementById("toast") || document.getElementById("toast-banner");
    if (!toast) {
      toast = document.createElement("div");
      toast.id = "toast";
      toast.className = "toast";
      toast.setAttribute("role", "status");
      document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.classList.add("show", "is-open");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toast.classList.remove("show", "is-open");
    }, 3200);
  }

  function openDrawer(row) {
    var drawer = document.getElementById("drawer") || document.getElementById("detail-drawer");
    var backdrop = document.getElementById("drawerBackdrop");
    if (!drawer) return;
    if (row) {
      var id = row.getAttribute("data-id") || (row.querySelector(".mono-id") ? row.querySelector(".mono-id").textContent.trim() : "REC-01");
      var titleEl = row.querySelector(".bug-title, .row-title, strong");
      var idEl = document.getElementById("drawerIssueId");
      var drawerTitle = document.getElementById("drawerTitle");
      if (idEl) idEl.textContent = id;
      if (drawerTitle && titleEl) drawerTitle.textContent = titleEl.textContent.trim();
    }
    if (backdrop) {
      backdrop.hidden = false;
      backdrop.classList.add("is-open", "open");
    }
    drawer.setAttribute("aria-hidden", "false");
    drawer.classList.add("is-open", "open");
  }

  function closeDrawer() {
    var drawer = document.getElementById("drawer") || document.getElementById("detail-drawer");
    var backdrop = document.getElementById("drawerBackdrop");
    if (drawer) {
      drawer.setAttribute("aria-hidden", "true");
      drawer.classList.remove("is-open", "open");
    }
    if (backdrop) {
      backdrop.classList.remove("is-open", "open");
      backdrop.hidden = true;
    }
  }

  function filterRows() {
    var searchInput = document.getElementById("globalSearch") || document.getElementById("search-input");
    var severitySelect = document.getElementById("severityFilter") || document.getElementById("status-filter");
    var tbody = document.getElementById("issueRows") || document.querySelector(".table tbody");
    if (!tbody) return;
    var query = (searchInput ? searchInput.value : "").trim().toLowerCase();
    var sev = severitySelect ? severitySelect.value : "all";
    var activeProductBtn = document.querySelector(".seg-pill.active[data-product]");
    var prod = activeProductBtn ? activeProductBtn.getAttribute("data-product") : "all";
    var rows = Array.prototype.slice.call(tbody.querySelectorAll("tr"));
    var visibleCount = 0;

    rows.forEach(function (row) {
      var text = (row.textContent || "").toLowerCase();
      var rowProd = row.getAttribute("data-product") || "";
      var rowSev = row.getAttribute("data-severity") || "";
      var matchQuery = !query || text.indexOf(query) !== -1;
      var matchProd = !prod || prod === "all" || rowProd === prod || text.indexOf(prod.toLowerCase()) !== -1;
      var matchSev = !sev || sev === "all" || rowSev === sev || text.indexOf(sev.toLowerCase()) !== -1;
      var show = matchQuery && matchProd && matchSev;
      row.hidden = !show;
      if (show) visibleCount += 1;
    });

    var emptyBox = document.getElementById("emptyStateBox");
    var populatedBox = document.getElementById("populatedStateBox");
    if (emptyBox && populatedBox) {
      if (visibleCount === 0) {
        emptyBox.hidden = false;
        populatedBox.hidden = true;
      } else {
        emptyBox.hidden = true;
        populatedBox.hidden = false;
      }
    }
  }

  document.addEventListener("DOMContentLoaded", function () {
    // Authentication controls come from the declared pages, not the shell.
    var searchInput = document.getElementById("globalSearch") || document.getElementById("search-input");
    if (searchInput) {
      searchInput.addEventListener("input", filterRows);
    }
    var severitySelect = document.getElementById("severityFilter") || document.getElementById("status-filter");
    if (severitySelect) {
      severitySelect.addEventListener("change", filterRows);
    }
    var resetBtn = document.getElementById("resetSearchBtn");
    if (resetBtn) {
      resetBtn.addEventListener("click", function () {
        if (searchInput) searchInput.value = "";
        if (severitySelect) severitySelect.value = "all";
        filterRows();
        showToast("已恢复全部记录列表");
      });
    }

    document.querySelectorAll(".seg-pill[data-product]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        document.querySelectorAll(".seg-pill[data-product]").forEach(function (b) { b.classList.remove("active"); });
        btn.classList.add("active");
        filterRows();
      });
    });

    document.querySelectorAll("#issueRows tr, .kanban-card").forEach(function (item) {
      item.addEventListener("click", function () {
        openDrawer(item);
      });
    });

    var closeBtn = document.getElementById("closeDrawer");
    if (closeBtn) closeBtn.addEventListener("click", closeDrawer);
    var backdrop = document.getElementById("drawerBackdrop");
    if (backdrop) backdrop.addEventListener("click", closeDrawer);

    var saveNoteBtn = document.getElementById("saveNote");
    if (saveNoteBtn) {
      saveNoteBtn.addEventListener("click", function () {
        var noteInput = document.getElementById("noteInput");
        var text = noteInput && noteInput.value.trim() ? noteInput.value.trim() : "已确认当前状态并同步审计记录";
        var list = document.getElementById("drawerNotesList");
        if (list) {
          var div = document.createElement("div");
          div.className = "act";
          div.innerHTML = '<span class="av-sm">管</span><div><strong>系统管理员</strong> <span style="color:var(--ink-muted);font-size:11px;">刚刚</span><div style="color:var(--ink-soft);margin-top:2px;"></div></div>';
          div.querySelector("div > div").textContent = text;
          list.insertBefore(div, list.firstChild);
        }
        if (noteInput) noteInput.value = "";
        showToast("跟进记录已保存");
      });
    }

    var viewToggle = document.getElementById("viewToggle");
    if (viewToggle) {
      viewToggle.querySelectorAll("[data-view]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var view = btn.getAttribute("data-view");
          viewToggle.querySelectorAll("[data-view]").forEach(function (b) { b.classList.remove("active"); });
          btn.classList.add("active");
          var tableView = document.getElementById("tableView");
          var kanbanView = document.getElementById("kanbanView");
          if (view === "kanban") {
            if (tableView) tableView.hidden = true;
            if (kanbanView) kanbanView.hidden = false;
            showToast("已切换至阶段看板视图");
          } else {
            if (tableView) tableView.hidden = false;
            if (kanbanView) kanbanView.hidden = true;
            showToast("已切换至表格视图");
          }
        });
      });
    }

    document.querySelectorAll('[data-action="export"]').forEach(function (btn) {
      btn.addEventListener("click", function () {
        showToast("报表导出任务已创建");
      });
    });

    document.querySelectorAll('[data-action="sync"]').forEach(function (btn) {
      btn.addEventListener("click", function () {
        var syncStatus = document.getElementById("syncStatusText");
        if (syncStatus) syncStatus.textContent = "数据实时同步正常 · 刚刚同步";
        showToast("数据同步已完成");
      });
    });

    document.querySelectorAll('[data-action="save"]').forEach(function (btn) {
      btn.addEventListener("click", function () {
        showToast("配置已保存");
      });
    });

    document.querySelectorAll('[data-action="logout"]').forEach(function (btn) {
      btn.addEventListener("click", function (e) {
        var href = btn.getAttribute("href") || "login.html";
        showToast("已安全退出当前会话");
        if (btn.tagName.toLowerCase() !== "a") {
          e.preventDefault();
          window.location.href = href;
        }
      });
    });

    document.querySelectorAll('[data-action="login"]').forEach(function (btn) {
      btn.addEventListener("click", function (e) {
        var href = btn.getAttribute("href") || "index.html";
        showToast("身份验证通过，正在进入工作台...");
        if (btn.tagName.toLowerCase() !== "a") {
          e.preventDefault();
          window.location.href = href;
        }
      });
    });

    document.querySelectorAll(".nav-item.has-sub").forEach(function (sub) {
      sub.addEventListener("click", function (e) {
        e.preventDefault();
        e.stopPropagation();
        var group = sub.closest(".nav-group");
        if (group) group.classList.toggle("expanded");
      });
    });

    document.querySelectorAll(".nav-item:not(.has-sub)").forEach(function (item) {
      item.addEventListener("click", function (e) {
        var href = item.getAttribute("href") || "";
        if (href.startsWith("#") || href === "" || href === "index.html") {
          e.preventDefault();
          document.querySelectorAll(".nav-item").forEach(function (el) { el.classList.remove("active"); });
          item.classList.add("active");
          var pageTitle = item.querySelector("span:not(.nav-dot)") ? item.querySelector("span:not(.nav-dot)").textContent.trim() : "";
          if (pageTitle) {
            var crumbEl = document.querySelector(".crumbs span:last-child");
            if (crumbEl) crumbEl.textContent = pageTitle;
            showToast("已切换视图：" + pageTitle);
          }
        }
      });
    });

    var sidebarToggle = document.getElementById("sidebarToggleBtn");
    if (sidebarToggle) {
      sidebarToggle.addEventListener("click", function () {
        var app = document.querySelector(".app");
        if (app) {
          app.classList.toggle("sidebar-collapsed");
          try {
            localStorage.setItem("specpilot_sidebar_collapsed", app.classList.contains("sidebar-collapsed") ? "1" : "0");
          } catch (err) {}
        }
      });
      try {
        if (localStorage.getItem("specpilot_sidebar_collapsed") === "1") {
          var app = document.querySelector(".app");
          if (app) app.classList.add("sidebar-collapsed");
        }
      } catch (err) {}
    }

    document.addEventListener("keydown", function (e) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (searchInput) searchInput.focus();
      } else if (e.key === "Escape") {
        closeDrawer();
      }
    });
  });
})();
