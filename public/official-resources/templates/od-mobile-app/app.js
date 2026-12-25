// 移动端专注与任务交互：计时器启动/暂停、任务完成勾选
document.addEventListener("DOMContentLoaded", () => {
  const pauseBtn = [...document.querySelectorAll(".focus-session button, .cta, button")]
    .find(button => /pause/i.test(button.textContent || "")) || document.querySelector(".focus-session button, .cta, button");
  let timerRunning = true;
  if (pauseBtn) {
    pauseBtn.addEventListener("click", () => {
      timerRunning = !timerRunning;
      pauseBtn.textContent = timerRunning ? "Pause" : "Resume";
    });
  }

  document.querySelectorAll('input[type="checkbox"], .task-check').forEach(item => {
    item.addEventListener("click", () => {
      const task = item.closest("li") || item.closest("div");
      if (task) task.style.textDecoration = task.style.textDecoration === "line-through" ? "none" : "line-through";
    });
  });
});
