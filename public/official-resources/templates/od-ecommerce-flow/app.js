/**
 * NEXUS CRAFT - Modern E-Commerce Catalog & Checkout Flow
 * Open Design Interactive Architecture
 */

(function () {
  "use strict";

  // Product Database with Inline Vector Illustrations
  const PRODUCTS = [
    {
      id: "p1",
      name: "ErgoPro 铝合金双轴升降笔记本支架",
      category: "数码桌面",
      price: 299,
      origPrice: 399,
      badge: "热销",
      badgeType: "hot",
      rating: "4.9",
      reviews: 142,
      svg: `<svg viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="25" y="85" width="70" height="8" rx="4" fill="#71717a"/>
        <path d="M40 85L50 50H70L60 85" fill="#a1a1aa"/>
        <rect x="20" y="38" width="80" height="14" rx="3" transform="rotate(-12 60 45)" fill="#e4e4e7" stroke="#71717a" stroke-width="2"/>
        <circle cx="50" cy="50" r="3" fill="#27272a"/>
        <circle cx="70" cy="50" r="3" fill="#27272a"/>
        <rect x="35" y="45" width="50" height="2" rx="1" fill="#d4d4d8"/>
      </svg>`
    },
    {
      id: "p2",
      name: "Orbit 75% 无线三模客制化机械键盘",
      category: "数码桌面",
      price: 589,
      origPrice: 699,
      badge: "新品",
      badgeType: "new",
      rating: "5.0",
      reviews: 86,
      svg: `<svg viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="15" y="40" width="90" height="46" rx="6" fill="#27272a" stroke="#52525b" stroke-width="2"/>
        <rect x="20" y="45" width="80" height="8" rx="2" fill="#3f3f46"/>
        <rect x="20" y="56" width="80" height="8" rx="2" fill="#3f3f46"/>
        <rect x="20" y="67" width="80" height="8" rx="2" fill="#3f3f46"/>
        <rect x="42" y="77" width="36" height="6" rx="2" fill="#d97706"/>
        <circle cx="92" cy="48" r="2" fill="#10b981"/>
      </svg>`
    },
    {
      id: "p3",
      name: "Halo 桌面三合一磁吸无线充电底座",
      category: "数码桌面",
      price: 219,
      origPrice: 269,
      badge: "立减 ¥50",
      badgeType: "sale",
      rating: "4.8",
      reviews: 64,
      svg: `<svg viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg">
        <ellipse cx="60" cy="90" rx="36" ry="12" fill="#e4e4e7" stroke="#71717a" stroke-width="2"/>
        <rect x="57" y="45" width="6" height="45" rx="3" fill="#a1a1aa"/>
        <circle cx="60" cy="45" r="22" fill="#ffffff" stroke="#52525b" stroke-width="3"/>
        <circle cx="60" cy="45" r="14" stroke="#d97706" stroke-width="2" stroke-dasharray="4 2"/>
        <circle cx="60" cy="45" r="4" fill="#d97706"/>
      </svg>`
    },
    {
      id: "p4",
      name: "Aero 3D 仿生人体工学护腰减压靠垫",
      category: "人体工学",
      price: 189,
      origPrice: 229,
      badge: "推荐",
      badgeType: "hot",
      rating: "4.9",
      reviews: 210,
      svg: `<svg viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M30 45C30 35 45 30 60 30C75 30 90 35 90 45C90 70 82 92 60 92C38 92 30 70 30 45Z" fill="#3b82f6" fill-opacity="0.15" stroke="#2563eb" stroke-width="2.5"/>
        <path d="M42 50C42 42 50 38 60 38C70 38 78 42 78 50C78 68 70 80 60 80C50 80 42 68 42 50Z" fill="#2563eb" fill-opacity="0.25"/>
        <line x1="60" y1="35" x2="60" y2="85" stroke="#1d4ed8" stroke-width="2" stroke-dasharray="3 3"/>
      </svg>`
    },
    {
      id: "p5",
      name: "Balance 摇摆减压天然实木工效脚踏板",
      category: "人体工学",
      price: 159,
      origPrice: 199,
      badge: "",
      badgeType: "",
      rating: "4.7",
      reviews: 95,
      svg: `<svg viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M22 68C45 62 75 62 98 68L92 78C72 73 48 73 28 78L22 68Z" fill="#b45309" stroke="#78350f" stroke-width="2"/>
        <rect x="26" y="58" width="68" height="10" rx="3" fill="#d97706"/>
        <circle cx="40" cy="63" r="2" fill="#78350f"/>
        <circle cx="60" cy="63" r="2" fill="#78350f"/>
        <circle cx="80" cy="63" r="2" fill="#78350f"/>
      </svg>`
    },
    {
      id: "p6",
      name: "Aura 纯钛双层真空保温随行杯 450ml",
      category: "生活器物",
      price: 268,
      origPrice: 320,
      badge: "限时",
      badgeType: "sale",
      rating: "4.9",
      reviews: 142,
      svg: `<svg viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="42" y="32" width="36" height="10" rx="3" fill="#52525b"/>
        <path d="M40 42L45 92C45 95 48 98 52 98H68C72 98 75 95 75 92L80 42H40Z" fill="#e4e4e7" stroke="#71717a" stroke-width="2"/>
        <line x1="45" y1="60" x2="75" y2="60" stroke="#a1a1aa" stroke-width="1.5"/>
        <rect x="52" y="27" width="16" height="5" rx="2" fill="#d97706"/>
      </svg>`
    },
    {
      id: "p7",
      name: "Craftsman 美利奴羊毛毡大号桌垫 90x40",
      category: "生活器物",
      price: 129,
      origPrice: 159,
      badge: "畅销",
      badgeType: "hot",
      rating: "4.8",
      reviews: 310,
      svg: `<svg viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="20" y="45" width="80" height="38" rx="4" fill="#3f3f46" stroke="#27272a" stroke-width="2"/>
        <rect x="80" y="45" width="12" height="38" fill="#52525b"/>
        <rect x="25" y="50" width="22" height="14" rx="2" fill="#71717a"/>
        <circle cx="60" cy="64" r="5" fill="#a1a1aa"/>
      </svg>`
    },
    {
      id: "p8",
      name: "Nordic 桌面实木磁吸收纳排线器 3件套",
      category: "数码桌面",
      price: 79,
      origPrice: 99,
      badge: "",
      badgeType: "",
      rating: "4.6",
      reviews: 88,
      svg: `<svg viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="25" y="55" width="70" height="18" rx="4" fill="#92400e" stroke="#78350f" stroke-width="2"/>
        <circle cx="40" cy="64" r="5" fill="#27272a"/>
        <circle cx="60" cy="64" r="5" fill="#27272a"/>
        <circle cx="80" cy="64" r="5" fill="#27272a"/>
        <path d="M40 50L40 78M60 50L60 78M80 50L80 78" stroke="#fef3c7" stroke-width="1.5"/>
      </svg>`
    }
  ];

  // State Management
  let cart = [
    { product: PRODUCTS[0], quantity: 1 }, // ErgoPro stand (299)
    { product: PRODUCTS[6], quantity: 1 }  // Craftsman desk mat (129)
  ];
  let couponApplied = false;
  const COUPON_DISCOUNT = 50;
  const FREE_SHIPPING_THRESHOLD = 299;
  const SHIPPING_COST = 15;

  let currentCategory = "all";
  let currentSort = "featured";
  let searchQuery = "";

  // DOM Elements
  const productGrid = document.getElementById("productGrid");
  const categoryTabs = document.getElementById("categoryTabs");
  const sortSelect = document.getElementById("sortSelect");
  const searchInput = document.getElementById("searchInput");

  const cartTriggerBtn = document.getElementById("cartTriggerBtn");
  const cartDrawer = document.getElementById("cartDrawer");
  const cartBackdrop = document.getElementById("cartBackdrop");
  const drawerCloseBtn = document.getElementById("drawerCloseBtn");

  const cartCountBadge = document.getElementById("cartCountBadge");
  const drawerCartCount = document.getElementById("drawerCartCount");
  const cartItemsContainer = document.getElementById("cartItemsContainer");

  const shippingMessage = document.getElementById("shippingMessage");
  const shippingStatusText = document.getElementById("shippingStatusText");
  const shippingProgressFill = document.getElementById("shippingProgressFill");

  const couponCodeInput = document.getElementById("couponCodeInput");
  const applyCouponBtn = document.getElementById("applyCouponBtn");
  const couponInputBox = document.getElementById("couponInputBox");
  const couponAppliedBox = document.getElementById("couponAppliedBox");
  const removeCouponBtn = document.getElementById("removeCouponBtn");

  const summarySubtotal = document.getElementById("summarySubtotal");
  const summaryShipping = document.getElementById("summaryShipping");
  const summaryDiscountRow = document.getElementById("summaryDiscountRow");
  const summaryDiscount = document.getElementById("summaryDiscount");
  const summaryTotal = document.getElementById("summaryTotal");
  const proceedCheckoutBtn = document.getElementById("proceedCheckoutBtn");

  // Checkout Modal Elements
  const checkoutBackdrop = document.getElementById("checkoutBackdrop");
  const checkoutModal = document.getElementById("checkoutModal");
  const checkoutModalCloseBtn = document.getElementById("checkoutModalCloseBtn");

  const stepNode1 = document.getElementById("stepNode1");
  const stepNode2 = document.getElementById("stepNode2");
  const stepNode3 = document.getElementById("stepNode3");

  const stepBody1 = document.getElementById("stepBody1");
  const stepBody2 = document.getElementById("stepBody2");
  const stepBody3 = document.getElementById("stepBody3");

  const cancelStep1Btn = document.getElementById("cancelStep1Btn");
  const goToStep2Btn = document.getElementById("goToStep2Btn");
  const backToStep1Btn = document.getElementById("backToStep1Btn");
  const confirmPaymentBtn = document.getElementById("confirmPaymentBtn");
  const checkoutPayAmount = document.getElementById("checkoutPayAmount");

  const receiptOrderNo = document.getElementById("receiptOrderNo");
  const receiptAmount = document.getElementById("receiptAmount");
  const receiptPayment = document.getElementById("receiptPayment");
  const receiptAddress = document.getElementById("receiptAddress");
  const viewOrderDetailBtn = document.getElementById("viewOrderDetailBtn");
  const finishAndReturnBtn = document.getElementById("finishAndReturnBtn");

  const toastContainer = document.getElementById("toastContainer");

  // Helper: Toast notification
  function showToast(msg, icon) {
    if (!toastContainer) return;
    const toast = document.createElement("div");
    toast.className = "toast";
    toast.innerHTML = `<span>${icon || "ℹ️"}</span><span>${msg}</span>`;
    toastContainer.appendChild(toast);
    setTimeout(function () { toast.classList.add("active"); }, 20);
    setTimeout(function () {
      toast.classList.remove("active");
      setTimeout(function () { toast.remove(); }, 300);
    }, 2800);
  }

  // Filter & Sort Logic
  function getFilteredProducts() {
    let list = PRODUCTS.slice();

    if (currentCategory !== "all") {
      list = list.filter(function (p) { return p.category === currentCategory; });
    }

    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      list = list.filter(function (p) {
        return p.name.toLowerCase().includes(q) || p.category.toLowerCase().includes(q);
      });
    }

    if (currentSort === "price-asc") {
      list.sort(function (a, b) { return a.price - b.price; });
    } else if (currentSort === "price-desc") {
      list.sort(function (a, b) { return b.price - a.price; });
    } else if (currentSort === "rating") {
      list.sort(function (a, b) { return parseFloat(b.rating) - parseFloat(a.rating); });
    }

    return list;
  }

  // Render Product Grid
  function renderProducts() {
    if (!productGrid) return;
    const list = getFilteredProducts();

    if (list.length === 0) {
      productGrid.innerHTML = `
        <div style="grid-column: 1 / -1; text-align: center; padding: 60px 20px; color: var(--text-muted);">
          <div style="font-size: 36px; margin-bottom: 12px;">🔍</div>
          <p>没有找到与「<strong>${searchQuery}</strong>」相匹配的商品</p>
        </div>`;
      return;
    }

    productGrid.innerHTML = list.map(function (p) {
      const badgeHtml = p.badge
        ? `<span class="product-badge ${p.badgeType}">${p.badge}</span>`
        : "";
      return `
        <article class="product-card" data-id="${p.id}">
          <div class="product-image-container">
            ${badgeHtml}
            <div class="product-art">
              ${p.svg}
            </div>
          </div>
          <div class="product-info">
            <span class="product-category">${p.category}</span>
            <h3 class="product-title">${p.name}</h3>
            <div class="product-rating">
              <span class="product-stars">★★★★★</span>
              <span>${p.rating}</span>
              <span class="product-reviews">(${p.reviews})</span>
            </div>
            <div class="product-footer">
              <div class="product-price-box">
                <span class="product-price">¥${p.price}</span>
                <span class="product-orig-price">¥${p.origPrice}</span>
              </div>
              <button type="button" class="add-to-cart-btn" data-add-id="${p.id}">
                <span>+ 加入购物车</span>
              </button>
            </div>
          </div>
        </article>
      `;
    }).join("");

    // Attach click events
    productGrid.querySelectorAll("[data-add-id]").forEach(function (btn) {
      btn.addEventListener("click", function (e) {
        e.stopPropagation();
        const id = btn.getAttribute("data-add-id");
        addToCart(id);
      });
    });
  }

  // Cart Calculations
  function calculateCartTotals() {
    const subtotal = cart.reduce(function (sum, item) {
      return sum + item.product.price * item.quantity;
    }, 0);

    const isFreeShipping = subtotal >= FREE_SHIPPING_THRESHOLD || subtotal === 0;
    const shipping = isFreeShipping ? 0 : SHIPPING_COST;
    const discount = couponApplied && subtotal > 0 ? Math.min(COUPON_DISCOUNT, subtotal) : 0;
    const total = Math.max(0, subtotal + shipping - discount);

    return {
      subtotal: subtotal,
      shipping: shipping,
      isFreeShipping: isFreeShipping,
      discount: discount,
      total: total,
      totalCount: cart.reduce(function (c, item) { return c + item.quantity; }, 0)
    };
  }

  // Render Cart Drawer
  function renderCart() {
    const totals = calculateCartTotals();

    // Update Badges
    if (cartCountBadge) cartCountBadge.textContent = totals.totalCount;
    if (drawerCartCount) drawerCartCount.textContent = totals.totalCount;

    // Free Shipping Progress
    if (totals.subtotal >= FREE_SHIPPING_THRESHOLD) {
      if (shippingMessage) {
        shippingMessage.innerHTML = `<span>全场满 ¥${FREE_SHIPPING_THRESHOLD} 顺丰包邮</span><strong style="color: var(--color-success);">已享受包邮</strong>`;
      }
      if (shippingProgressFill) shippingProgressFill.style.width = "100%";
    } else {
      const diff = FREE_SHIPPING_THRESHOLD - totals.subtotal;
      const pct = Math.min(100, Math.round((totals.subtotal / FREE_SHIPPING_THRESHOLD) * 100));
      if (shippingMessage) {
        shippingMessage.innerHTML = `<span>还差 <strong>¥${diff}</strong> 即可享受顺丰包邮</span><span id="shippingStatusText">已达 ${pct}%</span>`;
      }
      if (shippingProgressFill) shippingProgressFill.style.width = pct + "%";
    }

    // Cart Items
    if (!cartItemsContainer) return;

    if (cart.length === 0) {
      cartItemsContainer.innerHTML = `
        <div class="cart-empty">
          <div class="cart-empty-icon">🛒</div>
          <p>购物车还是空的</p>
          <span style="font-size: 12px; color: var(--text-muted); margin-top: 6px; display: block;">快去挑选心仪的数字生活装备吧</span>
        </div>
      `;
      if (proceedCheckoutBtn) proceedCheckoutBtn.disabled = true;
    } else {
      if (proceedCheckoutBtn) proceedCheckoutBtn.disabled = false;
      cartItemsContainer.innerHTML = cart.map(function (item) {
        return `
          <div class="cart-item" data-item-id="${item.product.id}">
            <div class="cart-item-thumb">
              ${item.product.svg}
            </div>
            <div class="cart-item-info">
              <div class="cart-item-title">${item.product.name}</div>
              <div class="cart-item-variant">${item.product.category} · 现货</div>
              <div class="cart-item-row">
                <span class="cart-item-price">¥${item.product.price}</span>
                <div class="quantity-stepper">
                  <button type="button" class="stepper-btn" data-action="minus" data-id="${item.product.id}">−</button>
                  <span class="stepper-val">${item.quantity}</span>
                  <button type="button" class="stepper-btn" data-action="plus" data-id="${item.product.id}">+</button>
                </div>
                <button type="button" class="cart-item-delete" data-action="delete" data-id="${item.product.id}" title="移除商品">✕</button>
              </div>
            </div>
          </div>
        `;
      }).join("");

      // Stepper events
      cartItemsContainer.querySelectorAll("[data-action='minus']").forEach(function (btn) {
        btn.addEventListener("click", function () {
          updateQuantity(btn.getAttribute("data-id"), -1);
        });
      });
      cartItemsContainer.querySelectorAll("[data-action='plus']").forEach(function (btn) {
        btn.addEventListener("click", function () {
          updateQuantity(btn.getAttribute("data-id"), 1);
        });
      });
      cartItemsContainer.querySelectorAll("[data-action='delete']").forEach(function (btn) {
        btn.addEventListener("click", function () {
          removeFromCart(btn.getAttribute("data-id"));
        });
      });
    }

    // Cost summary
    if (summarySubtotal) summarySubtotal.textContent = `¥${totals.subtotal.toFixed(2)}`;
    if (summaryShipping) {
      summaryShipping.textContent = totals.shipping === 0 ? "¥0.00 (已免)" : `¥${totals.shipping.toFixed(2)}`;
    }
    if (summaryDiscountRow && summaryDiscount) {
      if (couponApplied && totals.discount > 0) {
        summaryDiscountRow.style.display = "flex";
        summaryDiscount.textContent = `-¥${totals.discount.toFixed(2)}`;
      } else {
        summaryDiscountRow.style.display = "none";
      }
    }
    if (summaryTotal) summaryTotal.textContent = `¥${totals.total.toFixed(2)}`;
    if (proceedCheckoutBtn) {
      proceedCheckoutBtn.textContent = totals.totalCount > 0
        ? `前往结算 (¥${totals.total.toFixed(2)})`
        : "购物车为空";
    }
  }

  // Cart Operations
  function addToCart(productId) {
    const prod = PRODUCTS.find(function (p) { return p.id === productId; });
    if (!prod) return;

    const existing = cart.find(function (item) { return item.product.id === productId; });
    if (existing) {
      existing.quantity += 1;
    } else {
      cart.push({ product: prod, quantity: 1 });
    }

    renderCart();
    showToast(`已加入购物车：${prod.name}`, "🛍️");
    openCartDrawer();
  }

  function updateQuantity(productId, delta) {
    const item = cart.find(function (c) { return c.product.id === productId; });
    if (!item) return;

    item.quantity += delta;
    if (item.quantity <= 0) {
      removeFromCart(productId);
    } else {
      renderCart();
    }
  }

  function removeFromCart(productId) {
    const item = cart.find(function (c) { return c.product.id === productId; });
    cart = cart.filter(function (c) { return c.product.id !== productId; });
    renderCart();
    if (item) {
      showToast(`已从购物车移除：${item.product.name}`, "🗑️");
    }
  }

  // Drawer Controls
  function openCartDrawer() {
    if (cartDrawer) cartDrawer.classList.add("active");
    if (cartBackdrop) cartBackdrop.classList.add("active");
  }

  function closeCartDrawer() {
    if (cartDrawer) cartDrawer.classList.remove("active");
    if (cartBackdrop) cartBackdrop.classList.remove("active");
  }

  // Coupon Logic
  function applyCoupon() {
    const code = (couponCodeInput ? couponCodeInput.value : "").trim().toUpperCase();
    if (!code) {
      showToast("请输入优惠券码", "⚠️");
      return;
    }
    if (code === "SPECPILOT" || code === "NEXUS50") {
      couponApplied = true;
      if (couponInputBox) couponInputBox.style.display = "none";
      if (couponAppliedBox) couponAppliedBox.style.display = "flex";
      renderCart();
      showToast("优惠券兑换成功，立减 ¥50！", "🎉");
    } else {
      showToast("优惠码无效或已过期", "❌");
    }
  }

  function removeCoupon() {
    couponApplied = false;
    if (couponCodeInput) couponCodeInput.value = "";
    if (couponInputBox) couponInputBox.style.display = "flex";
    if (couponAppliedBox) couponAppliedBox.style.display = "none";
    renderCart();
    showToast("已移除优惠码", "ℹ️");
  }

  // 3-Step Checkout Flow
  function openCheckout() {
    closeCartDrawer();
    const totals = calculateCartTotals();
    if (totals.totalCount === 0) {
      showToast("购物车内暂无商品，无法结算", "⚠️");
      return;
    }

    if (checkoutPayAmount) checkoutPayAmount.textContent = `¥${totals.total.toFixed(2)}`;
    setCheckoutStep(1);

    if (checkoutBackdrop) checkoutBackdrop.classList.add("active");
  }

  function closeCheckout() {
    if (checkoutBackdrop) checkoutBackdrop.classList.remove("active");
  }

  function setCheckoutStep(step) {
    // Stepper node states
    [stepNode1, stepNode2, stepNode3].forEach(function (node, idx) {
      if (!node) return;
      node.classList.remove("active", "completed");
      if (idx + 1 === step) {
        node.classList.add("active");
      } else if (idx + 1 < step) {
        node.classList.add("completed");
      }
    });

    // Body visibility
    if (stepBody1) stepBody1.style.display = step === 1 ? "flex" : "none";
    if (stepBody2) stepBody2.style.display = step === 2 ? "flex" : "none";
    if (stepBody3) stepBody3.style.display = step === 3 ? "flex" : "none";
  }

  function handlePaymentSuccess() {
    const totals = calculateCartTotals();
    const selectedAddress = document.querySelector(".address-card.selected .address-detail");
    const selectedPayment = document.querySelector(".payment-option.selected .payment-title");

    const orderNo = "SP-" + new Date().getFullYear() + String(new Date().getMonth() + 1).padStart(2, "0") + String(new Date().getDate()).padStart(2, "0") + "-" + Math.floor(10000 + Math.random() * 90000);

    if (receiptOrderNo) receiptOrderNo.textContent = orderNo;
    if (receiptAmount) receiptAmount.textContent = `¥${totals.total.toFixed(2)}`;
    if (receiptPayment && selectedPayment) receiptPayment.textContent = selectedPayment.textContent;
    if (receiptAddress && selectedAddress) receiptAddress.textContent = selectedAddress.textContent;

    setCheckoutStep(3);
    showToast("订单支付成功，已安排仓库拣配！", "✅");
  }

  function resetAllAfterOrder() {
    cart = [];
    couponApplied = false;
    if (couponCodeInput) couponCodeInput.value = "";
    if (couponInputBox) couponInputBox.style.display = "flex";
    if (couponAppliedBox) couponAppliedBox.style.display = "none";
    renderCart();
    closeCheckout();
    showToast("欢迎再次选购！", "🛒");
  }

  // Initialize Event Listeners
  function initEvents() {
    // Category tabs
    if (categoryTabs) {
      categoryTabs.addEventListener("click", function (e) {
        const tab = e.target.closest(".category-tab");
        if (!tab) return;
        categoryTabs.querySelectorAll(".category-tab").forEach(function (t) { t.classList.remove("active"); });
        tab.classList.add("active");
        currentCategory = tab.getAttribute("data-category") || "all";
        renderProducts();
      });
    }

    // Sort select
    if (sortSelect) {
      sortSelect.addEventListener("change", function () {
        currentSort = sortSelect.value;
        renderProducts();
      });
    }

    // Search input
    if (searchInput) {
      searchInput.addEventListener("input", function () {
        searchQuery = searchInput.value;
        renderProducts();
      });
    }

    // Drawer toggles
    if (cartTriggerBtn) cartTriggerBtn.addEventListener("click", openCartDrawer);
    if (drawerCloseBtn) drawerCloseBtn.addEventListener("click", closeCartDrawer);
    if (cartBackdrop) cartBackdrop.addEventListener("click", closeCartDrawer);

    // Coupon buttons
    if (applyCouponBtn) applyCouponBtn.addEventListener("click", applyCoupon);
    if (removeCouponBtn) removeCouponBtn.addEventListener("click", removeCoupon);
    if (couponCodeInput) {
      couponCodeInput.addEventListener("keydown", function (e) {
        if (e.key === "Enter") applyCoupon();
      });
    }

    // Checkout triggers
    if (proceedCheckoutBtn) proceedCheckoutBtn.addEventListener("click", openCheckout);
    if (checkoutModalCloseBtn) checkoutModalCloseBtn.addEventListener("click", closeCheckout);
    if (checkoutBackdrop) {
      checkoutBackdrop.addEventListener("click", function (e) {
        if (e.target === checkoutBackdrop) closeCheckout();
      });
    }

    // Checkout Navigation
    if (cancelStep1Btn) {
      cancelStep1Btn.addEventListener("click", function () {
        closeCheckout();
        openCartDrawer();
      });
    }
    if (goToStep2Btn) {
      goToStep2Btn.addEventListener("click", function () {
        setCheckoutStep(2);
      });
    }
    if (backToStep1Btn) {
      backToStep1Btn.addEventListener("click", function () {
        setCheckoutStep(1);
      });
    }
    if (confirmPaymentBtn) {
      confirmPaymentBtn.addEventListener("click", handlePaymentSuccess);
    }
    if (finishAndReturnBtn) {
      finishAndReturnBtn.addEventListener("click", resetAllAfterOrder);
    }
    if (viewOrderDetailBtn) {
      viewOrderDetailBtn.addEventListener("click", function () {
        showToast("已向您的注册手机号发送物流动态通知短信", "📱");
      });
    }

    // Address selector
    document.querySelectorAll(".address-card").forEach(function (card) {
      card.addEventListener("click", function () {
        document.querySelectorAll(".address-card").forEach(function (c) { c.classList.remove("selected"); });
        card.classList.add("selected");
      });
    });

    // Payment method selector
    document.querySelectorAll(".payment-option").forEach(function (opt) {
      opt.addEventListener("click", function () {
        document.querySelectorAll(".payment-option").forEach(function (o) { o.classList.remove("selected"); });
        opt.classList.add("selected");
      });
    });

    // Invoice pills
    document.querySelectorAll(".invoice-pill").forEach(function (pill) {
      pill.addEventListener("click", function () {
        document.querySelectorAll(".invoice-pill").forEach(function (p) { p.classList.remove("selected"); });
        pill.classList.add("selected");
      });
    });

    // Header Links
    const myOrdersLink = document.getElementById("myOrdersLink");
    if (myOrdersLink) {
      myOrdersLink.addEventListener("click", function (e) {
        e.preventDefault();
        showToast("当前无待发货订单，最近一笔订单已顺利履约", "📦");
      });
    }
    const helpLink = document.getElementById("helpLink");
    if (helpLink) {
      helpLink.addEventListener("click", function (e) {
        e.preventDefault();
        showToast("在线客服当前在线（9:00 - 22:00），为您提供售后支持", "🎧");
      });
    }
  }

  // Boot
  renderProducts();
  renderCart();
  initEvents();
})();
