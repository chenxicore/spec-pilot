// Pulse 风格大盘交互：侧边导航高亮切换与图表时段选择
document.addEventListener("DOMContentLoaded", () => {
  document.querySelectorAll(".nav-item, nav a").forEach(link => {
    link.addEventListener("click", () => {
      document.querySelectorAll(".nav-item, nav a").forEach(l => l.classList.remove("active"));
      link.classList.add("active");
    });
  });
});
