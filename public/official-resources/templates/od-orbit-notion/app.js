// Notion 风格协作空间交互：可勾选待办、内联行编辑提示与折叠展开
document.addEventListener("DOMContentLoaded", () => {
  document.querySelectorAll('input[type="checkbox"]').forEach(cb => {
    cb.addEventListener("change", () => {
      const parent = cb.closest("li") || cb.parentElement;
      if (parent) parent.style.opacity = cb.checked ? "0.5" : "1";
    });
  });
});
