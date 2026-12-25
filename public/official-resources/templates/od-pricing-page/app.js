// 定价页交互：月付/年付切换折扣、CTA 点击反馈
document.addEventListener("DOMContentLoaded", () => {
  const toggleBtns = document.querySelectorAll(".toggle button");
  const prices = [
    { sel: ".tier:nth-child(1) .price", monthly: "$8", yearly: "$6.6" },
    { sel: ".tier:nth-child(2) .price", monthly: "$14", yearly: "$11.6" }
  ];

  toggleBtns.forEach((btn, index) => {
    btn.addEventListener("click", () => {
      toggleBtns.forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      const isYearly = index === 1;
      prices.forEach(p => {
        const el = document.querySelector(p.sel);
        if (el) {
          const small = el.querySelector("small");
          el.childNodes[0].nodeValue = isYearly ? p.yearly : p.monthly;
        }
      });
    });
  });

  document.querySelectorAll("button.cta").forEach(cta => {
    cta.addEventListener("click", () => {
      const tierName = cta.closest(".tier")?.querySelector("h2")?.textContent || "套餐";
      alert("已选择 " + tierName + "，正在前往结算...");
    });
  });
});
