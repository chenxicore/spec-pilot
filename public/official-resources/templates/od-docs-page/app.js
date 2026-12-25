// 技术文档手册交互逻辑：侧栏导航、搜索过滤、代码复制与目录高亮
document.addEventListener("DOMContentLoaded", () => {
  const links = document.querySelectorAll(".sidebar a");
  links.forEach(link => {
    link.addEventListener("click", (e) => {
      links.forEach(l => l.classList.remove("active"));
      link.classList.add("active");
    });
  });

  const searchInput = document.querySelector(".topbar input");
  if (searchInput) {
    searchInput.addEventListener("input", (e) => {
      const q = e.target.value.toLowerCase().trim();
      document.querySelectorAll(".sidebar a").forEach(a => {
        const match = a.textContent.toLowerCase().includes(q);
        a.style.display = match ? "block" : "none";
      });
    });
  }

  // 代码块一键复制
  document.querySelectorAll("pre").forEach(pre => {
    pre.style.position = "relative";
    const copyBtn = document.createElement("button");
    copyBtn.textContent = "复制";
    copyBtn.style.position = "absolute";
    copyBtn.style.top = "8px";
    copyBtn.style.right = "8px";
    copyBtn.style.padding = "4px 8px";
    copyBtn.style.fontSize = "12px";
    copyBtn.style.borderRadius = "4px";
    copyBtn.style.border = "1px solid var(--border)";
    copyBtn.style.background = "var(--surface)";
    copyBtn.style.cursor = "pointer";
    copyBtn.addEventListener("click", () => {
      const code = pre.querySelector("code") ? pre.querySelector("code").innerText : pre.innerText;
      navigator.clipboard.writeText(code).then(() => {
        copyBtn.textContent = "已复制";
        setTimeout(() => copyBtn.textContent = "复制", 1500);
      });
    });
    pre.appendChild(copyBtn);
  });
});
