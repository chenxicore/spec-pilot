// GitHub 风格研发工作台交互：状态筛选、列表过滤与工单标签切换
document.addEventListener("DOMContentLoaded", () => {
  const filterInputs = document.querySelectorAll('input[type="search"], input[placeholder*="Filter"], input[placeholder*="搜索"]');
  filterInputs.forEach(input => {
    input.addEventListener("input", (e) => {
      const q = e.target.value.toLowerCase().trim();
      document.querySelectorAll("li, tr, .item").forEach(item => {
        item.style.display = item.textContent.toLowerCase().includes(q) ? "" : "none";
      });
    });
  });
});
