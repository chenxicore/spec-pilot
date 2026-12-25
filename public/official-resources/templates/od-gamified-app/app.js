// 游戏化打卡交互：任务完成、XP 增加反馈与卡片点选
document.addEventListener("DOMContentLoaded", () => {
  let xp = 1648;
  const xpEl = document.querySelector('.level-xp, [class*="xp"]');

  document.querySelectorAll("button, [data-quest], .start, .step").forEach(btn => {
    btn.addEventListener("click", () => {
      xp += 25;
      if (xpEl) xpEl.textContent = xp + " / 2480 XP";
      if (btn.classList.contains("step")) {
        btn.classList.toggle("done");
      }
    });
  });
});
