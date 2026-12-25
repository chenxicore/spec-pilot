// Linear 风格实时监控台交互：脉冲指示灯刷新、视图过滤
document.addEventListener("DOMContentLoaded", () => {
  const filterBtns = document.querySelectorAll("[data-filter], .filter-btn");
  filterBtns.forEach(btn => {
    btn.addEventListener("click", () => {
      filterBtns.forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
    });
  });
});
