// 瑞士网格台账交互：表格排序、数字高亮与行筛选
document.addEventListener("DOMContentLoaded", () => {
  const search = document.querySelector('input[type="search"], input[placeholder*="Filter"]');
  if (search) {
    search.addEventListener("input", (e) => {
      const q = e.target.value.toLowerCase().trim();
      document.querySelectorAll("tbody tr").forEach(row => {
        row.style.display = row.textContent.toLowerCase().includes(q) ? "" : "none";
      });
    });
  }
});
