const PANEL_ID = "tp-profit-sidebar";
const OPEN_BUTTON_ID = "tp-profit-open-btn";

const STORAGE_GLOBAL_KEY = "tp_global_settings_v2";
const STORAGE_PRODUCT_KEY = "tp_product_settings_v2";
const STORAGE_HISTORY_KEY = "tp_demand_history_v2";
const STORAGE_HISTORY_LEGACY_KEY = "tp_demand_history_v1";
const DEMAND_POLL_MS = 5 * 60 * 1000;
const SNAPSHOT_MIN_GAP_MS = 5 * 60 * 1000;
const MAX_HISTORY_PRODUCTS = 300;
const MAX_SNAPSHOTS_PER_PRODUCT = 500;
const MAX_SELLERS_PER_SNAPSHOT = 25;
const SELLER_PREVIEW_COUNT = 7;
const ALIGNMENT_REVEAL_TIMEOUT_MS = 1400;
const DEMAND_WIDGET_OFFSET_X = -400;
const DEMAND_WIDGET_OFFSET_Y = -30;
const SHIPPING_DATA_PATH = "data/shipping_2026.json";
const SHIPPING_FIRMS = ["YURTICI", "ARAS", "SURAT", "TEX"];
const DEFAULT_SHIPPING_FIRM = "YURTICI";
const DEFAULT_DESI = 2;
const SHIPPING_VAT_RATE = 0.2;
const SHIPPING_CONFIG_FALLBACK = {
  vatExcluded: true,
  desiTable: [
    { desi: 0, TEX: 77.54, ARAS: 83.93, YURTICI: 112.77, SURAT: 89.71 },
    { desi: 1, TEX: 77.54, ARAS: 83.93, YURTICI: 112.77, SURAT: 89.71 },
    { desi: 2, TEX: 77.54, ARAS: 83.93, YURTICI: 112.77, SURAT: 89.71 },
    { desi: 3, TEX: 93.63, ARAS: 95.12, YURTICI: 120.56, SURAT: 99.96 },
    { desi: 4, TEX: 101.46, ARAS: 103.68, YURTICI: 123.15, SURAT: 109.3 },
    { desi: 5, TEX: 107.98, ARAS: 111.17, YURTICI: 142.91, SURAT: 114.94 }
  ]
};

const DEFAULT_GLOBAL_SETTINGS = {
  defaultCostOfGoods: 0,
  defaultShipping: 0,
  defaultOtherCost: 0
};

const STATE = {
  currentUrl: "",
  productId: "",
  productKey: "",
  currentViewId: "",
  scraped: null,
  globalSettings: { ...DEFAULT_GLOBAL_SETTINGS },
  routeTimer: null,
  calcTimer: null,
  panelBound: false,
  sellersExpanded: false,
  productCache: null,
  historyCache: null,
  observer: null,
  demandPollTimer: null,
  sellerAlignTimers: [],
  embedModeTimers: [],
  layoutPinnedForProductKey: "",
  layoutRevealTimer: null,
  shippingConfig: null,
  shippingConfigPromise: null
};

bootstrap();

function bootstrap() {
  if (!location.hostname.includes("trendyol.com")) return;
  installHistoryHook();
  setupNavigationFallback();
  scheduleRouteRefresh(80);
}

function installHistoryHook() {
  if (window.__tpHistoryListenerAttached) return;
  window.__tpHistoryListenerAttached = true;

  const scriptId = "tp-history-hook-script";
  if (!document.getElementById(scriptId)) {
    const script = document.createElement("script");
    script.id = scriptId;
    script.textContent = `(() => {
      if (window.__tpHistoryHookInstalled) return;
      window.__tpHistoryHookInstalled = true;
      const dispatch = () => window.dispatchEvent(new Event('tp-url-change'));
      const wrap = (method) => {
        const original = history[method];
        history[method] = function(...args) {
          const result = original.apply(this, args);
          dispatch();
          return result;
        };
      };
      wrap('pushState');
      wrap('replaceState');
      window.addEventListener('popstate', dispatch);
    })();`;
    (document.head || document.documentElement).appendChild(script);
    script.remove();
  }

  window.addEventListener("tp-url-change", () => scheduleRouteRefresh(120));
  window.addEventListener("popstate", () => scheduleRouteRefresh(120));
}

function setupNavigationFallback() {
  if (STATE.observer) return;

  const startObserver = () => {
    const root = document.body || document.documentElement;
    if (!root) return;
    STATE.observer = new MutationObserver(() => {
      if (location.href !== STATE.currentUrl) scheduleRouteRefresh(120);
    });
    STATE.observer.observe(root, { childList: true, subtree: false });
  };

  if (document.body) startObserver();
  else window.addEventListener("DOMContentLoaded", startObserver, { once: true });
}

function scheduleRouteRefresh(delay = 120) {
  clearTimeout(STATE.routeTimer);
  STATE.routeTimer = setTimeout(() => {
    handleRouteRefresh().catch((error) => console.error("[TY-Profit] route refresh error", error));
  }, delay);
}

async function handleRouteRefresh() {
  const previousProductKey = STATE.productKey;
  STATE.currentUrl = location.href;
  if (!isProductPage(STATE.currentUrl)) {
    stopDemandPolling();
    removePanel();
    STATE.productId = "";
    STATE.productKey = "";
    STATE.currentViewId = "";
    STATE.scraped = null;
    return;
  }

  const scraped = scrapeProductData(STATE.currentUrl);
  if (!scraped.productId) {
    stopDemandPolling();
    removePanel();
    STATE.currentViewId = "";
    return;
  }

  STATE.productId = scraped.productId;
  STATE.productKey = `trendyol_${scraped.productId}`;
  STATE.currentViewId = `view_${Date.now()}`;
  STATE.scraped = scraped;
  STATE.sellersExpanded = false;
  clearSellersAlignmentTimers();
  clearEmbedModeTimers();
  if (previousProductKey !== STATE.productKey) STATE.layoutPinnedForProductKey = "";
  STATE.globalSettings = await loadGlobalSettings();
  const productSettings = await loadProductSettings(STATE.productKey);

  ensurePanel({ prepareLayout: previousProductKey !== STATE.productKey });
  scheduleEmbedModeRetries();
  await populatePanel(scraped, productSettings, STATE.globalSettings);
  if (!isEmbedModeActive()) scheduleSellersAlignment(120);
  scheduleCalculation(100);
  await renderDemandSummary(STATE.productId);
  await renderSalesEstimate(STATE.productId);
  await refreshAndStoreDemandSnapshot(STATE.productId);
  startDemandPolling(STATE.productId);
}

function isProductPage(url) {
  return /^https:\/\/www\.trendyol\.com\//i.test(url) && /-p-(\d+)/i.test(url);
}

function ensurePanel(options = {}) {
  if (!document.getElementById(PANEL_ID)) createPanelElements();
  activateEmbedMode();
  if (!STATE.panelBound) {
    bindPanelEvents();
    STATE.panelBound = true;
  }
}

function createPanelElements() {
  const panel = document.createElement("aside");
  panel.id = PANEL_ID;
  panel.innerHTML = `
    <div class="tp-panel-header">
      <span class="tp-panel-title">TY Profit</span>
      <button id="tp-close-btn" class="tp-close-btn" type="button" aria-label="Close">\u00d7</button>
    </div>

    <div class="tp-panel-section">
      <div class="tp-section-title">Product</div>
      <div id="tp-product-name" class="tp-product-name">-</div>
      <div id="tp-product-category" class="tp-product-category">-</div>
    </div>

    <div class="tp-panel-section">
      <div class="tp-section-title">Calculator</div>
      <div class="tp-grid-2">
        <label>Sales Price (TL)<input id="tp-sale-price-input" type="number" min="0" step="0.01" /></label>
        <label>Cost of goods sold (TL)<input id="tp-cogs-input" type="number" min="0" step="0.01" /></label>
        <label>Kargo Firmasi
          <select id="tp-shipping-firm-input">
            <option value="YURTICI">YURTICI</option>
            <option value="ARAS">ARAS</option>
            <option value="SURAT">SURAT</option>
            <option value="TEX">TEX</option>
          </select>
        </label>
        <label>Shipping (TL)<input id="tp-shipping-input" type="number" min="0" step="0.01" readonly /></label>
        <label>Other Cost (TL)<input id="tp-other-cost-input" type="number" min="0" step="0.01" /></label>
      </div>
      <div id="tp-shipping-meta" class="tp-note">Varsayilan desi: 2 | Firma: YURTICI</div>
    </div>

    <div class="tp-panel-section">
      <div class="tp-section-title">Results</div>
      <div class="tp-result-card">
        <div class="tp-result-label">Net Profit</div>
        <div id="tp-result-net-profit" class="tp-result-big">-</div>
      </div>
      <div class="tp-grid-2 tp-metrics-grid">
        <div class="tp-metric-card"><span>Net Margin</span><strong id="tp-result-net-margin">-</strong></div>
        <div class="tp-metric-card"><span>ROI</span><strong id="tp-result-roi">-</strong></div>
      </div>
      <div class="tp-total-row"><span>Total Cost</span><strong id="tp-result-total-cost">-</strong></div>
      <div id="tp-warning-box" class="tp-warning-box"></div>
    </div>

    <div class="tp-panel-section">
      <div class="tp-section-title">Sellers</div>
      <div id="tp-seller-summary" class="tp-note">Satici verisi bekleniyor...</div>
      <div id="tp-seller-list" class="tp-seller-list"></div>
      <button id="tp-seller-toggle-btn" type="button" class="tp-link-btn tp-hidden">Daha fazla gor</button>
    </div>

    <div class="tp-panel-section">
      <div class="tp-section-title">Talep Ozeti</div>
      <div id="tp-demand-summary" class="tp-demand-summary">Talep verisi yukleniyor...</div>
    </div>

    <div class="tp-panel-section tp-panel-section-last">
      <div class="tp-section-title">Tahmini Satis</div>
      <div class="tp-sales-table">
        <div class="tp-sales-row tp-sales-row-head">
          <span>Periyot</span>
          <span>Low</span>
          <span>Mid</span>
          <span>High</span>
        </div>
        <div class="tp-sales-row">
          <span>Gunluk</span>
          <strong id="tp-est-daily-low">-</strong>
          <strong id="tp-est-daily-mid" class="tp-sales-mid">-</strong>
          <strong id="tp-est-daily-high">-</strong>
        </div>
        <div class="tp-sales-row">
          <span>Haftalik</span>
          <strong id="tp-est-weekly-low">-</strong>
          <strong id="tp-est-weekly-mid" class="tp-sales-mid">-</strong>
          <strong id="tp-est-weekly-high">-</strong>
        </div>
        <div class="tp-sales-row">
          <span>Aylik</span>
          <strong id="tp-est-monthly-low">-</strong>
          <strong id="tp-est-monthly-mid" class="tp-sales-mid">-</strong>
          <strong id="tp-est-monthly-high">-</strong>
        </div>
      </div>
      <div class="tp-sales-chart-wrap">
        <div class="tp-sales-hero">
          <span class="tp-sales-hero-title">Sales Graph</span>
          <div class="tp-sales-hero-values">
            <strong id="tp-sales-hero-mid">-</strong>
            <span id="tp-sales-hero-alt">(-)</span>
          </div>
        </div>
        <div class="tp-sales-chart-meta">
          <span id="tp-sales-chart-min">Min: -</span>
          <span id="tp-sales-chart-max">Max: -</span>
        </div>
        <canvas id="tp-sales-mini-chart" class="tp-sales-mini-chart"></canvas>
      </div>
      <div class="tp-sales-explain">Bant: Low-High | Cizgi: Mid | Son nokta: guncel tahmin</div>
      <div id="tp-sales-estimate-note" class="tp-note">Tahmin verisi yukleniyor...</div>
      <div id="tp-cache-price-note" class="tp-note">Fiyat cache hazirlaniyor...</div>
      <div id="tp-cache-seller-note" class="tp-note">Satici hareket cache hazirlaniyor...</div>
    </div>
  `;

  const openBtn = document.createElement("button");
  openBtn.id = OPEN_BUTTON_ID;
  openBtn.type = "button";
  openBtn.className = "tp-hidden";
  openBtn.textContent = "TY";

  const mountRoot = document.documentElement || document.body;
  if (!mountRoot) return;
  mountRoot.appendChild(panel);
  mountRoot.appendChild(openBtn);
}

function isEmbedModeActive() {
  const panel = document.getElementById(PANEL_ID);
  return panel instanceof HTMLElement && panel.classList.contains("tp-embed-mode");
}

function scheduleEmbedModeRetries() {
  clearEmbedModeTimers();
  const delays = [0, 300, 900, 1800];
  for (const delay of delays) {
    const timer = setTimeout(() => {
      const ok = activateEmbedMode();
      if (ok) clearEmbedModeTimers();
      STATE.embedModeTimers = STATE.embedModeTimers.filter((id) => id !== timer);
    }, delay);
    STATE.embedModeTimers.push(timer);
  }
}

function clearEmbedModeTimers() {
  if (!Array.isArray(STATE.embedModeTimers) || !STATE.embedModeTimers.length) return;
  for (const timer of STATE.embedModeTimers) clearTimeout(timer);
  STATE.embedModeTimers = [];
}

function activateEmbedMode() {
  return false;
}

function resetFloatingInlineStyles(panel) {
  if (!(panel instanceof HTMLElement)) return;
  panel.style.removeProperty("position");
  panel.style.removeProperty("inset");
  panel.style.removeProperty("top");
  panel.style.removeProperty("left");
  panel.style.removeProperty("right");
  panel.style.removeProperty("bottom");
  panel.style.removeProperty("width");
  panel.style.removeProperty("height");
  panel.style.removeProperty("transform");
  panel.style.removeProperty("pointer-events");
  panel.classList.remove("tp-absolute-lock");

  const sellersWidget = panel.querySelector(".tp-widget-sellers");
  const rightWidget = panel.querySelector(".tp-widget-right");
  const demandWidget = panel.querySelector(".tp-widget-demand");
  const closeBtn = panel.querySelector(".tp-close-btn");

  [sellersWidget, rightWidget, demandWidget, closeBtn].forEach((node) => {
    if (!(node instanceof HTMLElement)) return;
    node.style.removeProperty("top");
    node.style.removeProperty("left");
    node.style.removeProperty("right");
    node.style.removeProperty("bottom");
    node.style.removeProperty("width");
    node.style.removeProperty("transform");
    node.style.removeProperty("position");
  });
}

function findEmbedMountTarget() {
  const selectors = [
    "section.rightSide",
    ".rightSide",
    ".rightArea > section:last-child",
    ".pr-rnr-w",
    ".pr-rnr-cn",
    ".product-detail-right",
    ".product-right-column",
    "[data-testid='right-column']",
    "[data-testid='product-detail-right']"
  ];

  for (const selector of selectors) {
    const nodes = Array.from(document.querySelectorAll(selector));
    const matched = nodes.find((el) => isLikelyRightColumnRect(el.getBoundingClientRect()));
    if (matched) return matched;
  }

  const textCandidates = Array.from(document.querySelectorAll("div, section, aside"))
    .filter((el) => {
      const text = cleanupText(el.textContent || "");
      return /URUN KAMPANYALARI|ÃœRÃœN KAMPANYALARI/i.test(text);
    })
    .slice(0, 12);

  for (const el of textCandidates) {
    let current = el;
    while (current && current !== document.body && current !== document.documentElement) {
      if (current instanceof HTMLElement && isLikelyRightColumnRect(current.getBoundingClientRect())) return current;
      current = current.parentElement;
    }
  }

  return null;
}

function isLikelyRightColumnRect(rect) {
  if (!rect) return false;
  return rect.width >= 220 && rect.width <= 460 && rect.left >= window.innerWidth * 0.5 && rect.height >= 220;
}

function preparePanelForAlignment() {}

function bindPanelEvents() {
  const panel = document.getElementById(PANEL_ID);
  const openBtn = document.getElementById(OPEN_BUTTON_ID);
  if (!panel || !openBtn) return;

  panel.querySelector("#tp-close-btn")?.addEventListener("click", () => {
    panel.classList.add("tp-hidden");
    openBtn.classList.remove("tp-hidden");
  });
  openBtn.addEventListener("click", () => {
    panel.classList.remove("tp-hidden");
    openBtn.classList.add("tp-hidden");
    if (!isEmbedModeActive()) enforceFixedWidgetPositions();
  });

  panel.querySelectorAll("input, select").forEach((field) => {
    field.addEventListener("input", () => scheduleCalculation(250));
    field.addEventListener("change", () => scheduleCalculation(250));
  });

  panel.querySelector("#tp-shipping-firm-input")?.addEventListener("change", () => {
    syncShippingFromSelection().then(() => scheduleCalculation(50));
  });

  panel.querySelector("#tp-seller-toggle-btn")?.addEventListener("click", () => {
    STATE.sellersExpanded = !STATE.sellersExpanded;
    renderSellerSection(STATE.scraped?.sellers || []);
  });
}

async function populatePanel(scraped, settings, globalSettings) {
  setText("tp-product-name", scraped.name || "Urun adi bulunamadi");
  setText("tp-product-category", scraped.category || "Kategori bulunamadi");
  setInputValue("tp-sale-price-input", pickValue(settings.salePrice, scraped.salePrice));
  setInputValue("tp-cogs-input", pickValue(settings.costOfGoods, globalSettings.defaultCostOfGoods, 0));
  setSelectValue("tp-shipping-firm-input", normalizeShippingFirm(pickValue(settings.shippingFirm, DEFAULT_SHIPPING_FIRM)));
  await syncShippingFromSelection({
    fallbackShipping: pickValue(settings.shipping, globalSettings.defaultShipping, 0)
  });
  setInputValue("tp-other-cost-input", pickValue(settings.otherCost, globalSettings.defaultOtherCost, 0));
  STATE.sellersExpanded = false;
  renderSellerSection(scraped.sellers || []);
}

function scheduleCalculation(delay = 250) {
  clearTimeout(STATE.calcTimer);
  STATE.calcTimer = setTimeout(() => {
    recalculateAndPersist().catch((error) => console.error("[TY-Profit] recalc error", error));
  }, delay);
}

async function recalculateAndPersist() {
  if (!STATE.productKey) return;
  const shippingFirm = normalizeShippingFirm(getSelectValue("tp-shipping-firm-input"));
  await syncShippingFromSelection({
    preferredFirm: shippingFirm,
    fallbackShipping: STATE.globalSettings.defaultShipping
  });

  const input = {
    salePrice: parseLocaleNumber(getInputValue("tp-sale-price-input")),
    costOfGoods: parseLocaleNumber(getInputValue("tp-cogs-input")),
    shipping: parseLocaleNumber(getInputValue("tp-shipping-input")),
    otherCost: parseLocaleNumber(getInputValue("tp-other-cost-input"))
  };

  if (!(input.salePrice > 0)) {
    clearResultFields();
    renderWarnings(["Sales Price 0'dan buyuk olmalidir."]);
    return;
  }

  const response = await sendRuntimeMessage({ type: "CALC_SIMPLE", payload: input });
  if (!response?.ok) {
    clearResultFields();
    renderWarnings([response?.error || "Hesaplama yapilamadi."]);
    return;
  }

  renderCalculation(response.result, input);
  await persistProductSettings(STATE.productKey, {
    salePrice: nullableNumber(input.salePrice),
    costOfGoods: nullableNumber(input.costOfGoods),
    shippingFirm,
    shipping: nullableNumber(input.shipping),
    otherCost: nullableNumber(input.otherCost),
    updatedAt: Date.now()
  });
}

function renderCalculation(result, input) {
  const netProfitEl = document.getElementById("tp-result-net-profit");
  if (netProfitEl) {
    netProfitEl.textContent = formatCurrency(result.netProfit);
    netProfitEl.classList.remove("tp-positive", "tp-negative");
    netProfitEl.classList.add(result.netProfit >= 0 ? "tp-positive" : "tp-negative");
  }

  setText("tp-result-net-margin", Number.isFinite(result.netMargin) ? `${formatPercentNumber(result.netMargin)}%` : "-");
  setText("tp-result-roi", Number.isFinite(result.roi) ? `${formatPercentNumber(result.roi)}%` : "-");
  setText("tp-result-total-cost", formatCurrency(result.totalCost));

  const warnings = [];
  if (!(input.costOfGoods > 0)) warnings.push("Cost of goods sold girilmedigi icin ROI anlamsiz olabilir.");
  renderWarnings(warnings);
}

function clearResultFields() {
  setText("tp-result-net-profit", "-");
  setText("tp-result-net-margin", "-");
  setText("tp-result-roi", "-");
  setText("tp-result-total-cost", "-");
}

async function syncShippingFromSelection(options = {}) {
  const firm = normalizeShippingFirm(pickValue(options.preferredFirm, getSelectValue("tp-shipping-firm-input")));
  setSelectValue("tp-shipping-firm-input", firm);

  const shippingFromTable = await getShippingAmountFromTable(firm, DEFAULT_DESI);
  const fallbackShipping = normalizeNumber(options.fallbackShipping, 0);
  const shippingAmount = Number.isFinite(shippingFromTable) ? shippingFromTable : fallbackShipping;

  setInputValue("tp-shipping-input", shippingAmount);
  setText(
    "tp-shipping-meta",
    `Varsayilan desi: ${DEFAULT_DESI} | Firma: ${firm}${
      Number.isFinite(shippingFromTable) ? " | Tablo fiyati kullanildi" : " | Tablo verisi bulunamadi"
    }`
  );
}

async function getShippingAmountFromTable(firm, desi) {
  const config = await loadShippingConfig();
  if (!config || !Array.isArray(config.desiTable) || !config.desiTable.length) return null;

  const targetDesi = Math.max(0, Math.round(normalizeNumber(desi, DEFAULT_DESI)));
  const sorted = [...config.desiTable].sort((a, b) => normalizeNumber(a.desi, 0) - normalizeNumber(b.desi, 0));
  const row = sorted.find((item) => normalizeNumber(item.desi, -1) === targetDesi) || sorted.at(-1);
  if (!row) return null;

  const excluded = normalizeNumber(row[firm], Number.NaN);
  if (!Number.isFinite(excluded)) return null;

  const vatIncluded = config.vatExcluded ? excluded * (1 + SHIPPING_VAT_RATE) : excluded;
  return roundMoney(vatIncluded);
}

async function loadShippingConfig() {
  if (STATE.shippingConfig) return STATE.shippingConfig;
  if (STATE.shippingConfigPromise) return STATE.shippingConfigPromise;

  STATE.shippingConfigPromise = (async () => {
    try {
      const url = chrome.runtime.getURL(SHIPPING_DATA_PATH);
      const response = await fetch(url);
      if (!response.ok) throw new Error(`shipping data response failed (${response.status})`);

      const text = await response.text();
      const json = JSON.parse(text.replace(/^\uFEFF/, ""));
      const desiTable = Array.isArray(json?.desiTable) ? json.desiTable : [];
      const candidate = {
        vatExcluded: Boolean(json?.vatExcluded),
        desiTable
      };
      if (!candidate.desiTable.length) throw new Error("shipping table empty");
      STATE.shippingConfig = candidate;
      return candidate;
    } catch (error) {
      console.warn("[TY-Profit] shipping config load failed", error);
      STATE.shippingConfig = {
        vatExcluded: SHIPPING_CONFIG_FALLBACK.vatExcluded,
        desiTable: [...SHIPPING_CONFIG_FALLBACK.desiTable]
      };
      return STATE.shippingConfig;
    } finally {
      STATE.shippingConfigPromise = null;
    }
  })();

  return STATE.shippingConfigPromise;
}

function normalizeShippingFirm(value) {
  const candidate = String(value || "").trim().toUpperCase();
  return SHIPPING_FIRMS.includes(candidate) ? candidate : DEFAULT_SHIPPING_FIRM;
}

function roundMoney(value) {
  const number = normalizeNumber(value, 0);
  return Math.round(number * 100) / 100;
}

function scheduleSellersAlignment(delay = 0) {
  if (isEmbedModeActive()) return;
  const timer = setTimeout(() => {
    alignSellersWidgetToProductImage();
    STATE.sellerAlignTimers = STATE.sellerAlignTimers.filter((id) => id !== timer);
  }, Math.max(0, delay));
  STATE.sellerAlignTimers.push(timer);
}

function clearSellersAlignmentTimers() {
  if (!Array.isArray(STATE.sellerAlignTimers) || !STATE.sellerAlignTimers.length) return;
  for (const timer of STATE.sellerAlignTimers) clearTimeout(timer);
  STATE.sellerAlignTimers = [];
}

function enforceFixedWidgetPositions() {}

function installScrollGuard() {}

function alignSellersWidgetToProductImage() {}

function findDemandAnchorRect(mainImageRect) {
  if (!mainImageRect) return null;
  const thumbnailRects = findThumbnailRectsNearMainImage(mainImageRect);
  if (thumbnailRects.length < 3) return null;

  const top = Math.min(...thumbnailRects.map((r) => r.top));
  const bottom = Math.max(...thumbnailRects.map((r) => r.bottom));
  return {
    ...mainImageRect,
    top,
    bottom
  };
}

function findThumbnailRectsNearMainImage(mainImageRect) {
  const candidates = Array.from(document.querySelectorAll("img"))
    .map((img) => img.getBoundingClientRect())
    .filter((rect) => {
      if (!(rect.width >= 32 && rect.width <= 120 && rect.height >= 32 && rect.height <= 120)) return false;
      if (rect.top < mainImageRect.bottom - 30 || rect.top > mainImageRect.bottom + 220) return false;
      if (rect.left < mainImageRect.left - 30 || rect.right > mainImageRect.right + 30) return false;
      return true;
    })
    .sort((a, b) => (a.top === b.top ? a.left - b.left : a.top - b.top));

  if (candidates.length < 3) return [];

  const groups = [];
  for (const rect of candidates) {
    let group = groups.find((g) => Math.abs(g.top - rect.top) <= 14);
    if (!group) {
      group = { top: rect.top, rects: [] };
      groups.push(group);
    }
    group.rects.push(rect);
    group.top = group.rects.reduce((sum, item) => sum + item.top, 0) / group.rects.length;
  }

  const validGroups = groups
    .filter((g) => g.rects.length >= 3)
    .sort((a, b) => Math.abs(a.top - mainImageRect.bottom) - Math.abs(b.top - mainImageRect.bottom));

  return validGroups[0]?.rects || [];
}

function findMainProductImageAnchor() {
  const primarySelectors = [
    "[data-testid='media-gallery']",
    ".gallery-container",
    ".product-detail-image-container",
    ".product-detail-images"
  ];

  for (const selector of primarySelectors) {
    const el = document.querySelector(selector);
    if (el instanceof HTMLElement && isUsableImageAnchor(el.getBoundingClientRect())) {
      return el;
    }
  }

  const largeImages = Array.from(document.querySelectorAll("img"))
    .map((img) => ({ el: img, rect: img.getBoundingClientRect() }))
    .filter((item) => isUsableImageAnchor(item.rect))
    .sort((a, b) => b.rect.width * b.rect.height - a.rect.width * a.rect.height);

  return largeImages[0]?.el || null;
}

function isUsableImageAnchor(rect) {
  if (!rect) return false;
  return (
    rect.width >= 280 &&
    rect.height >= 260 &&
    rect.top >= 20 &&
    rect.top <= window.innerHeight * 0.9 &&
    rect.left >= 40 &&
    rect.left <= window.innerWidth * 0.85
  );
}

function clampNumber(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

async function refreshAndStoreDemandSnapshot(productId) {
  if (!productId || productId !== STATE.productId) return;
  const marketContext = buildSnapshotMarketContext();

  let snapshot = null;
  try {
    const response = await sendRuntimeMessage({ type: "GET_SOCIAL_PROOF", payload: { productId } });
    if (response?.ok && response.result) {
      const r = response.result;
      snapshot = {
        ts: r.capturedAt || Date.now(),
        basketCount: r.basketCount || 0,
        favoriteCount: r.favoriteCount || 0,
        pageViewCount: r.pageViewCount || 0,
        demandScore: r.demandScore || 0,
        basketRaw: r.basketRaw || "0",
        favoriteRaw: r.favoriteRaw || "0",
        pageViewRaw: r.pageViewRaw || "0",
        source: "api",
        ...marketContext
      };
    }
  } catch (error) {
    console.warn("[TY-Profit] social proof api failed", error);
  }

  if (!snapshot) {
    const fallback = parseSocialProofFromPage();
    if (fallback) snapshot = { ts: Date.now(), ...fallback, source: "dom", ...marketContext };
  }

  if (!snapshot) {
    // Keep the demand summary alive with a neutral point if social-proof is hidden for this product.
    snapshot = {
      ts: Date.now(),
      basketCount: 0,
      favoriteCount: 0,
      pageViewCount: 0,
      demandScore: 0,
      basketRaw: "0",
      favoriteRaw: "0",
      pageViewRaw: "0",
      source: "empty",
      ...marketContext
    };
  }

  await appendDemandSnapshot(productId, snapshot);
  console.debug("[TY-Profit] demand snapshot saved", {
    productId,
    source: snapshot.source,
    demandScore: snapshot.demandScore
  });
  if (productId === STATE.productId) {
    await renderDemandSummary(productId);
    await renderSalesEstimate(productId);
  }
}

async function renderDemandSummary(productId) {
  const summaryEl = document.getElementById("tp-demand-summary");
  if (!summaryEl) return;

  const history = await loadHistoryMap();
  const snapshots = Array.isArray(history[productId]) ? history[productId] : [];
  const latest = [...snapshots].sort((a, b) => a.ts - b.ts).at(-1);

  if (!latest) {
    summaryEl.textContent = "Sepet: - | Favori: - | Goruntulenme: - | Son guncelleme: -";
    return;
  }

  summaryEl.textContent = `Sepet: ${formatCompactNumber(latest.basketCount)} | Favori: ${formatCompactNumber(
    latest.favoriteCount
  )} | Goruntulenme: ${formatCompactNumber(latest.pageViewCount)} | Son guncelleme: ${new Date(
    latest.ts
  ).toLocaleString("tr-TR")}`;
}

async function renderSalesEstimate(productId) {
  const noteEl = document.getElementById("tp-sales-estimate-note");
  if (!noteEl) return;
  const historyMap = await loadHistoryMap();
  const snapshots = Array.isArray(historyMap[productId]) ? [...historyMap[productId]] : [];
  const input = buildEstimateInputFromCurrentState(productId, snapshots);
  const effectiveSnapshots = Array.isArray(input.history) ? input.history : [];
  let result = null;
  let mode = "model";
  try {
    const response = await sendRuntimeMessage({
      type: "ESTIMATE_SALES",
      payload: input
    });
    if (!response?.ok || !response.result) {
      throw new Error(response?.error || "Tahmin hesabi yapilamadi");
    }
    result = response.result;
  } catch (error) {
    console.warn("[TY-Profit] sales estimate render failed", error);
    result = calculateSalesEstimateLocalFallback(input);
    mode = "fallback";
  }
  renderSalesEstimateRows(result);
  renderSalesHero(result);
  drawSalesMiniChart(Array.isArray(result?.series) ? result.series : []);
  renderCachedMarketNotes(effectiveSnapshots);
  const confidence = Math.round(normalizeNumber(result?.confidence, 0) * 100);
  const latestTs = normalizeNumber(result?.latestTs, 0);
  const latestText = latestTs > 0 ? new Date(latestTs).toLocaleString("tr-TR") : "-";
  noteEl.textContent = `Kategori: ${result?.categoryLabel || "Genel"} | Guven: %${confidence} | Son: ${latestText} | Mod: ${mode}`;
}

function renderSalesHero(result) {
  const dailyMid = result?.daily?.mid;
  const monthlyMid = result?.monthly?.mid;
  setText("tp-sales-hero-mid", formatSalesCount(dailyMid));
  setText("tp-sales-hero-alt", `(${formatSalesCount(monthlyMid)})`);
}

function renderCachedMarketNotes(snapshots) {
  const priceNoteEl = document.getElementById("tp-cache-price-note");
  const sellerNoteEl = document.getElementById("tp-cache-seller-note");
  if (!priceNoteEl || !sellerNoteEl) return;

  const rows = [...(Array.isArray(snapshots) ? snapshots : [])].sort((a, b) => a.ts - b.ts);
  const latest = rows.at(-1);
  const prev = rows.length >= 2 ? rows[rows.length - 2] : null;

  if (!latest) {
    priceNoteEl.textContent = "Fiyat cache: kayit yok.";
    sellerNoteEl.textContent = "Satici hareketi: kayit yok.";
    return;
  }

  const latestPrice = normalizeNumber(latest.salePrice, Number.NaN);
  const prevPrice = normalizeNumber(prev?.salePrice, Number.NaN);
  const delta = Number.isFinite(latestPrice) && Number.isFinite(prevPrice) ? latestPrice - prevPrice : Number.NaN;
  const deltaText =
    Number.isFinite(delta) && Math.abs(delta) > 0.0001
      ? `${delta > 0 ? "+" : ""}${formatCurrency(delta)}`
      : "degisim yok";
  priceNoteEl.textContent = `Fiyat cache: ${rows.length} kayit | Son: ${
    Number.isFinite(latestPrice) ? formatCurrency(latestPrice) : "-"
  } | Oncekiye gore: ${deltaText}`;

  const movement = computeSellerMovement(prev?.sellers, latest?.sellers);
  sellerNoteEl.textContent = `Satici hareketi: +${movement.entered} giris | -${movement.exited} cikis | ${movement.priceChanged} fiyat degisimi`;
}
function renderSalesEstimateRows(result) {
  const periods = [
    { key: "daily", prefix: "tp-est-daily" },
    { key: "weekly", prefix: "tp-est-weekly" },
    { key: "monthly", prefix: "tp-est-monthly" }
  ];

  for (const period of periods) {
    const values = result?.[period.key];
    setText(`${period.prefix}-low`, formatSalesCount(values?.low));
    setText(`${period.prefix}-mid`, formatSalesCount(values?.mid));
    setText(`${period.prefix}-high`, formatSalesCount(values?.high));
  }
}

function formatSalesCount(value) {
  const numeric = normalizeNumber(value, Number.NaN);
  if (!Number.isFinite(numeric)) return "-";
  if (numeric >= 1_000_000) return `${(numeric / 1_000_000).toFixed(1).replace(".", ",")}M`;
  if (numeric >= 1_000) return `${(numeric / 1_000).toFixed(1).replace(".", ",")}K`;
  if (numeric >= 100) return `${Math.round(numeric)}`;
  return numeric.toFixed(1).replace(".", ",");
}

function buildEstimateInputFromCurrentState(_productId, snapshots) {
  const sortedSnapshots = [...(Array.isArray(snapshots) ? snapshots : [])].sort((a, b) => a.ts - b.ts);
  const marketContext = buildSnapshotMarketContext();
  const domSocial = parseSocialProofFromPage();

  if (!sortedSnapshots.length) {
    sortedSnapshots.push(
      normalizeSnapshotV2({
        ts: Date.now(),
        basketCount: domSocial?.basketCount || 0,
        favoriteCount: domSocial?.favoriteCount || 0,
        pageViewCount: domSocial?.pageViewCount || 0,
        demandScore: domSocial?.demandScore || 0,
        basketRaw: domSocial?.basketRaw || "0",
        favoriteRaw: domSocial?.favoriteRaw || "0",
        pageViewRaw: domSocial?.pageViewRaw || "0",
        source: domSocial ? "dom" : "empty",
        ...marketContext
      })
    );
  } else {
    const latest = normalizeSnapshotV2({ ...sortedSnapshots.at(-1), ...marketContext });
    sortedSnapshots[sortedSnapshots.length - 1] = latest;
  }

  return {
    history: sortedSnapshots.slice(-500),
    category: STATE.scraped?.category || sortedSnapshots.at(-1)?.category || "",
    sellers: Array.isArray(STATE.scraped?.sellers) ? STATE.scraped.sellers : []
  };
}

function calculateSalesEstimateLocalFallback(payload = {}) {
  const history = [...(Array.isArray(payload.history) ? payload.history : [])]
    .map((row) => normalizeSnapshotV2(row))
    .sort((a, b) => a.ts - b.ts);
  const latest = history.at(-1) || normalizeSnapshotV2({ ts: Date.now(), source: "empty" });
  const categoryText = String(payload.category || latest.category || "");
  const priors = getFallbackCategoryPriors(categoryText);
  const confidence = getFallbackConfidence(history, latest);
  const dailyMid = computeFallbackDailyMid(latest, history, priors);
  const daily = makeRangeFromMid(dailyMid, confidence);
  const weekly = scaleFallbackRange(daily, 7);
  const monthly = scaleFallbackRange(daily, 30);
  const series = buildFallbackSeries(history, priors, confidence);

  if (!series.length) {
    series.push(
      { ts: Date.now() - 60_000, low: daily.low, mid: daily.mid, high: daily.high },
      { ts: Date.now(), low: daily.low, mid: daily.mid, high: daily.high }
    );
  } else if (series.length === 1) {
    const first = series[0];
    series.unshift({
      ts: first.ts - 60_000,
      low: Math.max(0, roundEstimate(first.low * 0.96)),
      mid: Math.max(0, roundEstimate(first.mid * 0.96)),
      high: Math.max(0, roundEstimate(first.high * 0.96))
    });
  }

  return {
    version: "sales_estimator_fallback_v1",
    categoryKey: priors.key,
    categoryLabel: priors.label,
    confidence,
    latestTs: latest.ts || Date.now(),
    daily,
    weekly,
    monthly,
    series
  };
}

function getFallbackCategoryPriors(categoryText = "") {
  const text = String(categoryText || "").toLocaleLowerCase("tr-TR");
  if (/supermarket|süpermarket|gida|gıda/.test(text)) {
    return { key: "supermarket", label: "Supermarket/Gida", basketRate: 0.11, viewRate: 0.02, basketWeight: 0.72 };
  }
  if (/kozmetik|cilt|makyaj|parfum|parfüm/.test(text)) {
    return { key: "kozmetik", label: "Kozmetik", basketRate: 0.095, viewRate: 0.015, basketWeight: 0.7 };
  }
  if (/giyim|ayakkabi|ayakkabı|tekstil|moda|canta|çanta/.test(text)) {
    return { key: "giyim", label: "Giyim/Ayakkabi", basketRate: 0.08, viewRate: 0.012, basketWeight: 0.74 };
  }
  if (/elektronik|telefon|bilgisayar|kulaklik|kulaklık/.test(text)) {
    return { key: "elektronik", label: "Elektronik", basketRate: 0.052, viewRate: 0.007, basketWeight: 0.78 };
  }
  if (/ev|mobilya|mutfak|yasam|yaşam/.test(text)) {
    return { key: "ev", label: "Ev ve Yasam", basketRate: 0.068, viewRate: 0.01, basketWeight: 0.74 };
  }
  return { key: "general", label: "Genel", basketRate: 0.07, viewRate: 0.011, basketWeight: 0.74 };
}

function computeFallbackDailyMid(latest, history, priors) {
  const basket = normalizeNumber(latest?.basketCount, 0);
  const views = normalizeNumber(latest?.pageViewCount, 0);
  const favorites = normalizeNumber(latest?.favoriteCount, 0);
  const sellerCount = Math.max(0, normalizeNumber(latest?.sellerCount, 0));
  const favoriteRatio = favorites / Math.max(views, 1);

  const base =
    normalizeNumber(priors.basketWeight, 0.74) * basket * normalizeNumber(priors.basketRate, 0.07) +
    (1 - normalizeNumber(priors.basketWeight, 0.74)) * views * normalizeNumber(priors.viewRate, 0.011);

  const trend = getFallbackTrendMultiplier(history);
  const quality = clampNumber(0.9 + favoriteRatio * 2.0, 0.8, 1.22);
  const competition = sellerCount > 0 ? clampNumber(1 + Math.log1p(sellerCount) * 0.03, 0.92, 1.18) : 1;
  return Math.max(0, base * trend * quality * competition);
}

function getFallbackTrendMultiplier(history) {
  const rows = Array.isArray(history) ? history : [];
  if (rows.length < 2) return 1;

  const recent = rows.slice(-12);
  const older = rows.slice(Math.max(0, rows.length - 48), Math.max(0, rows.length - 12));
  const recentBasketAvg =
    recent.reduce((sum, row) => sum + normalizeNumber(row.basketCount, 0), 0) / Math.max(1, recent.length);
  const olderBasketAvg =
    older.reduce((sum, row) => sum + normalizeNumber(row.basketCount, 0), 0) / Math.max(1, older.length || 1);
  const delta = (recentBasketAvg - olderBasketAvg) / Math.max(olderBasketAvg, 1);
  return clampNumber(1 + delta * 1.2, 0.65, 1.5);
}

function getFallbackConfidence(history, latest) {
  const rows = Array.isArray(history) ? history : [];
  const sampleFactor = clampNumber(rows.length / 48, 0, 1);
  const signalCount =
    (normalizeNumber(latest?.basketCount, 0) > 0 ? 1 : 0) +
    (normalizeNumber(latest?.favoriteCount, 0) > 0 ? 1 : 0) +
    (normalizeNumber(latest?.pageViewCount, 0) > 0 ? 1 : 0);
  const signalFactor = signalCount / 3;
  return clampNumber(0.3 + sampleFactor * 0.4 + signalFactor * 0.25, 0.25, 0.92);
}

function makeRangeFromMid(mid, confidence) {
  const midValue = Math.max(0, normalizeNumber(mid, 0));
  const spread = clampNumber(0.52 - normalizeNumber(confidence, 0.3) * 0.3, 0.22, 0.48);
  return {
    low: roundEstimate(Math.max(0, midValue * (1 - spread))),
    mid: roundEstimate(midValue),
    high: roundEstimate(midValue * (1 + spread * 1.32))
  };
}

function scaleFallbackRange(range, factor) {
  return {
    low: roundEstimate(normalizeNumber(range?.low, 0) * factor),
    mid: roundEstimate(normalizeNumber(range?.mid, 0) * factor),
    high: roundEstimate(normalizeNumber(range?.high, 0) * factor)
  };
}

function roundEstimate(value) {
  const numeric = normalizeNumber(value, 0);
  if (numeric >= 100) return Math.round(numeric);
  return Math.round(numeric * 10) / 10;
}

function buildFallbackSeries(history, priors, confidence) {
  const rows = [...(Array.isArray(history) ? history : [])].sort((a, b) => a.ts - b.ts).slice(-60);
  const series = [];

  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    const localHistory = rows.slice(0, index + 1);
    const mid = computeFallbackDailyMid(row, localHistory, priors);
    const range = makeRangeFromMid(mid, confidence);
    series.push({
      ts: normalizeNumber(row.ts, Date.now() - (rows.length - index) * 300_000),
      low: range.low,
      mid: range.mid,
      high: range.high
    });
  }

  return series;
}

function drawSalesMiniChart(series) {
  const canvas = document.getElementById("tp-sales-mini-chart");
  if (!(canvas instanceof HTMLCanvasElement)) return;

  const rows = (Array.isArray(series) ? series : []).filter(
    (row) => Number.isFinite(normalizeNumber(row.mid, Number.NaN))
  );
  const width = Math.max(280, canvas.clientWidth || 300);
  const height = 92;
  const ratio = Math.max(1, window.devicePixelRatio || 1);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;

  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  setText("tp-sales-chart-min", "Min: -");
  setText("tp-sales-chart-max", "Max: -");

  if (rows.length < 1) {
    ctx.strokeStyle = "#f4c49c";
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(8, height / 2);
    ctx.lineTo(width - 8, height / 2);
    ctx.stroke();
    ctx.setLineDash([]);
    return;
  }

  const padding = { top: 8, right: 8, bottom: 12, left: 8 };
  const plotWidth = Math.max(1, width - padding.left - padding.right);
  const plotHeight = Math.max(1, height - padding.top - padding.bottom);

  const lows = rows.map((row) => normalizeNumber(row.low, normalizeNumber(row.mid, 0)));
  const highs = rows.map((row) => normalizeNumber(row.high, normalizeNumber(row.mid, 0)));
  const mids = rows.map((row) => normalizeNumber(row.mid, 0));
  const minValue = Math.min(...lows);
  const maxValue = Math.max(...highs);
  const safeMin = Number.isFinite(minValue) ? minValue : 0;
  const safeMax = Number.isFinite(maxValue) ? maxValue : safeMin + 1;
  const valueRange = Math.max(1, safeMax - safeMin);
  setText("tp-sales-chart-min", `Min: ${formatSalesCount(safeMin)}`);
  setText("tp-sales-chart-max", `Max: ${formatSalesCount(safeMax)}`);

  const toX = (index) =>
    rows.length === 1 ? padding.left + plotWidth / 2 : padding.left + (index / (rows.length - 1)) * plotWidth;
  const toY = (value) => padding.top + (1 - (value - safeMin) / valueRange) * plotHeight;

  ctx.strokeStyle = "#f7d9bf";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padding.left, padding.top + plotHeight);
  ctx.lineTo(width - padding.right, padding.top + plotHeight);
  ctx.stroke();

  if (rows.length === 1) {
    const x = toX(0);
    const highY = toY(highs[0]);
    const lowY = toY(lows[0]);
    const midY = toY(mids[0]);
    ctx.fillStyle = "rgba(242, 122, 26, 0.22)";
    ctx.fillRect(x - 8, highY, 16, Math.max(2, lowY - highY));
    ctx.strokeStyle = "#f27a1a";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x - 10, midY);
    ctx.lineTo(x + 10, midY);
    ctx.stroke();
  } else {
    ctx.fillStyle = "rgba(242, 122, 26, 0.22)";
    ctx.beginPath();
    for (let index = 0; index < rows.length; index += 1) {
      const x = toX(index);
      const y = toY(highs[index]);
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      ctx.lineTo(toX(index), toY(lows[index]));
    }
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = "#f27a1a";
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let index = 0; index < mids.length; index += 1) {
      const x = toX(index);
      const y = toY(mids[index]);
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  const lastX = toX(mids.length - 1);
  const lastY = toY(mids[mids.length - 1]);
  ctx.fillStyle = "#dd6a0f";
  ctx.beginPath();
  ctx.arc(lastX, lastY, 3, 0, Math.PI * 2);
  ctx.fill();
}

function parseSocialProofFromPage() {
  const text = cleanupText(document.body?.innerText || "");
  if (!text) return null;

  const basketRaw = matchCompactText(text, /(\d+[\d.,]*\s*[A-Za-zÃ‡ÄÄ°Ã–ÅÃœÃ§ÄŸÄ±Ã¶ÅŸÃ¼]*)\s+kiÅŸinin\s+sepetinde/i);
  const favoriteRaw = matchCompactText(text, /(\d+[\d.,]*\s*[A-Za-zÃ‡ÄÄ°Ã–ÅÃœÃ§ÄŸÄ±Ã¶ÅŸÃ¼]*)\s+kiÅŸi\s+favoriledi/i);
  const pageViewRaw = matchCompactText(
    text,
    /son\s+24\s+saatte\s+(\d+[\d.,]*\s*[A-Za-zÃ‡ÄÄ°Ã–ÅÃœÃ§ÄŸÄ±Ã¶ÅŸÃ¼]*)\s+kiÅŸi\s+gÃ¶rÃ¼ntÃ¼ledi/i
  );
  if (!basketRaw && !favoriteRaw && !pageViewRaw) return null;

  const basketCount = parseCompactCount(basketRaw || "0");
  const favoriteCount = parseCompactCount(favoriteRaw || "0");
  const pageViewCount = parseCompactCount(pageViewRaw || "0");

  return {
    basketRaw: basketRaw || "0",
    favoriteRaw: favoriteRaw || "0",
    pageViewRaw: pageViewRaw || "0",
    basketCount,
    favoriteCount,
    pageViewCount,
    demandScore: computeDemandScore({ basketCount, favoriteCount, pageViewCount })
  };
}

function matchCompactText(text, pattern) {
  const match = text.match(pattern);
  return match ? cleanupText(match[1]) : "";
}

function computeDemandScore(input = {}) {
  const basket = normalizeNumber(input.basketCount, 0);
  const favorite = normalizeNumber(input.favoriteCount, 0);
  const view = normalizeNumber(input.pageViewCount, 0);
  return basket * 0.45 + favorite * 0.35 + view * 0.2;
}

function buildSnapshotMarketContext() {
  const scraped = STATE.scraped || {};
  const sellers = normalizeSellerSnapshotList(scraped.sellers);
  const prices = sellers
    .map((seller) => normalizeNumber(seller?.price, Number.NaN))
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b);
  const primary = sellers.find((seller) => seller?.isPrimary);
  const minPrice = prices[0];
  let salePrice = normalizeNumber(scraped.salePrice, Number.NaN);
  if (!Number.isFinite(salePrice) || salePrice <= 0) salePrice = normalizeNumber(minPrice, Number.NaN);
  if (Number.isFinite(minPrice) && Number.isFinite(salePrice) && salePrice > minPrice * 10) {
    salePrice = minPrice;
  }

  return {
    salePrice: finiteOrNullNumber(salePrice),
    sellerCount: sellers.length,
    minSellerPrice: finiteOrNullNumber(minPrice),
    medianSellerPrice: finiteOrNullNumber(medianFromSortedNumbers(prices)),
    primarySellerPrice: finiteOrNullNumber(normalizeNumber(primary?.price, Number.NaN)),
    primarySellerScore: finiteOrNullNumber(normalizeNumber(primary?.score, Number.NaN)),
    category: cleanupText(scraped.category || ""),
    sellers,
    sellerHash: buildSellerHash(sellers),
    viewId: cleanupText(STATE.currentViewId || "")
  };
}

function normalizeSnapshotV2(snapshot = {}) {
  return {
    ts: normalizeNumber(snapshot.ts, Date.now()),
    basketCount: normalizeNumber(snapshot.basketCount, 0),
    favoriteCount: normalizeNumber(snapshot.favoriteCount, 0),
    pageViewCount: normalizeNumber(snapshot.pageViewCount, 0),
    demandScore: normalizeNumber(snapshot.demandScore, 0),
    basketRaw: String(snapshot.basketRaw || "0"),
    favoriteRaw: String(snapshot.favoriteRaw || "0"),
    pageViewRaw: String(snapshot.pageViewRaw || "0"),
    source: String(snapshot.source || "unknown"),
    salePrice: finiteOrNullNumber(normalizeNumber(snapshot.salePrice, Number.NaN)),
    sellerCount: Math.max(0, Math.round(normalizeNumber(snapshot.sellerCount, 0))),
    minSellerPrice: finiteOrNullNumber(normalizeNumber(snapshot.minSellerPrice, Number.NaN)),
    medianSellerPrice: finiteOrNullNumber(normalizeNumber(snapshot.medianSellerPrice, Number.NaN)),
    primarySellerPrice: finiteOrNullNumber(normalizeNumber(snapshot.primarySellerPrice, Number.NaN)),
    primarySellerScore: finiteOrNullNumber(normalizeNumber(snapshot.primarySellerScore, Number.NaN)),
    category: cleanupText(snapshot.category || ""),
    sellers: normalizeSellerSnapshotList(snapshot.sellers),
    sellerHash: cleanupText(snapshot.sellerHash || ""),
    viewId: cleanupText(snapshot.viewId || "")
  };
}

function normalizeSellerSnapshotList(rawSellers) {
  const sellers = Array.isArray(rawSellers) ? rawSellers : [];
  const normalized = sellers
    .map((seller) => {
      const id = cleanupText(
        seller?.merchantId || seller?.id || seller?.merchantCode || seller?.merchant || seller?.name || ""
      );
      if (!id) return null;
      return {
        merchantId: id,
        name: cleanupText(seller?.name || seller?.merchantName || "Bilinmeyen Satici"),
        price: finiteOrNullNumber(normalizeNumber(seller?.price, Number.NaN)),
        score: finiteOrNullNumber(normalizeNumber(seller?.score, Number.NaN)),
        isPrimary: Boolean(seller?.isPrimary)
      };
    })
    .filter(Boolean)
    .sort((a, b) => normalizeNumber(a.price, Number.MAX_VALUE) - normalizeNumber(b.price, Number.MAX_VALUE))
    .slice(0, MAX_SELLERS_PER_SNAPSHOT);

  return normalized;
}

function buildSellerHash(sellers) {
  const rows = Array.isArray(sellers) ? sellers : [];
  if (!rows.length) return "";
  return rows
    .map((seller) => {
      const price = normalizeNumber(seller?.price, Number.NaN);
      const score = normalizeNumber(seller?.score, Number.NaN);
      return `${cleanupText(seller?.merchantId || "")}:${Number.isFinite(price) ? price.toFixed(2) : "na"}:${
        Number.isFinite(score) ? score.toFixed(1) : "na"
      }:${seller?.isPrimary ? "1" : "0"}`;
    })
    .join("|");
}

function computeSellerMovement(prevSellers, nextSellers) {
  const prev = normalizeSellerSnapshotList(prevSellers);
  const next = normalizeSellerSnapshotList(nextSellers);

  const prevMap = new Map(prev.map((seller) => [seller.merchantId, seller]));
  const nextMap = new Map(next.map((seller) => [seller.merchantId, seller]));

  let entered = 0;
  let exited = 0;
  let priceChanged = 0;

  for (const seller of next) {
    const previous = prevMap.get(seller.merchantId);
    if (!previous) {
      entered += 1;
      continue;
    }
    const currentPrice = normalizeNumber(seller.price, Number.NaN);
    const previousPrice = normalizeNumber(previous.price, Number.NaN);
    if (Number.isFinite(currentPrice) && Number.isFinite(previousPrice) && Math.abs(currentPrice - previousPrice) >= 0.01) {
      priceChanged += 1;
    }
  }

  for (const seller of prev) {
    if (!nextMap.has(seller.merchantId)) exited += 1;
  }

  return { entered, exited, priceChanged };
}

function migrateHistoryMapToV2(historyMap) {
  const source = historyMap && typeof historyMap === "object" ? historyMap : {};
  const migrated = {};

  for (const [productId, rows] of Object.entries(source)) {
    if (!Array.isArray(rows) || !rows.length) continue;
    const normalizedRows = rows
      .map((row) => normalizeSnapshotV2(row))
      .sort((a, b) => a.ts - b.ts)
      .slice(-MAX_SNAPSHOTS_PER_PRODUCT);
    if (normalizedRows.length) migrated[productId] = normalizedRows;
  }

  return migrated;
}

function finiteOrNullNumber(value) {
  return Number.isFinite(value) ? value : null;
}

function medianFromSortedNumbers(values) {
  if (!Array.isArray(values) || !values.length) return Number.NaN;
  const middle = Math.floor(values.length / 2);
  if (values.length % 2 === 1) return values[middle];
  return (values[middle - 1] + values[middle]) / 2;
}

async function appendDemandSnapshot(productId, snapshot) {
  const history = await loadHistoryMap();
  const rows = Array.isArray(history[productId]) ? history[productId] : [];
  const normalized = normalizeSnapshotV2(snapshot);

  const last = rows.at(-1);
  const timeGap = normalized.ts - normalizeNumber(last?.ts, 0);
  const lastPrice = normalizeNumber(last?.salePrice, Number.NaN);
  const nextPrice = normalizeNumber(normalized.salePrice, Number.NaN);
  const priceChanged =
    Number.isFinite(lastPrice) && Number.isFinite(nextPrice) ? Math.abs(lastPrice - nextPrice) >= 0.01 : false;
  const sellersChanged = cleanupText(last?.sellerHash || "") !== cleanupText(normalized.sellerHash || "");
  const sameView = cleanupText(last?.viewId || "") === cleanupText(normalized.viewId || "");

  if (last && timeGap < SNAPSHOT_MIN_GAP_MS && !priceChanged && !sellersChanged && sameView) {
    rows[rows.length - 1] = normalized;
  }
  else rows.push(normalized);

  history[productId] = rows.slice(-MAX_SNAPSHOTS_PER_PRODUCT);
  trimHistoryMapByProducts(history, MAX_HISTORY_PRODUCTS);
  STATE.historyCache = history;
  await storageLocalSet(STORAGE_HISTORY_KEY, history);
}

function trimHistoryMapByProducts(historyMap, maxProducts) {
  const keys = Object.keys(historyMap || {});
  if (keys.length <= maxProducts) return;

  const scored = keys
    .map((key) => {
      const rows = Array.isArray(historyMap[key]) ? historyMap[key] : [];
      const latestTs = normalizeNumber(rows.at(-1)?.ts, 0);
      return { key, latestTs };
    })
    .sort((a, b) => b.latestTs - a.latestTs);

  const keep = new Set(scored.slice(0, maxProducts).map((item) => item.key));
  for (const key of keys) {
    if (!keep.has(key)) delete historyMap[key];
  }
}

function startDemandPolling(productId) {
  stopDemandPolling();
  if (!productId) return;

  STATE.demandPollTimer = setInterval(() => {
    if (!STATE.productId || STATE.productId !== productId) return;
    refreshAndStoreDemandSnapshot(productId).catch((error) => {
      console.warn("[TY-Profit] demand poll failed", error);
    });
  }, DEMAND_POLL_MS);
}

function stopDemandPolling() {
  if (!STATE.demandPollTimer) return;
  clearInterval(STATE.demandPollTimer);
  STATE.demandPollTimer = null;
}

function renderSellerSection(sellers) {
  const summary = document.getElementById("tp-seller-summary");
  const list = document.getElementById("tp-seller-list");
  const toggle = document.getElementById("tp-seller-toggle-btn");
  if (!summary || !list || !toggle) return;
  list.innerHTML = "";

  if (!Array.isArray(sellers) || !sellers.length) {
    summary.textContent = "Satici bilgisi bulunamadi.";
    toggle.classList.add("tp-hidden");
    return;
  }

  const sorted = [...sellers].sort(
    (a, b) => normalizeNumber(a.price, Number.MAX_VALUE) - normalizeNumber(b.price, Number.MAX_VALUE)
  );
  const minPrice = sorted.find((s) => Number.isFinite(s.price))?.price;
  summary.textContent = `Toplam satici: ${sorted.length}${Number.isFinite(minPrice) ? ` | En dusuk fiyat: ${formatCurrency(minPrice)}` : ""}`;

  const hasMoreThanPreview = sorted.length > SELLER_PREVIEW_COUNT;
  const visibleList = STATE.sellersExpanded || !hasMoreThanPreview ? sorted : sorted.slice(0, SELLER_PREVIEW_COUNT);

  for (const seller of visibleList) {
    const row = document.createElement("div");
    row.className = "tp-seller-row";

    const price = document.createElement("span");
    price.className = "tp-seller-price";
    price.textContent = Number.isFinite(seller.price) ? formatCurrency(seller.price) : "-";

    const name = document.createElement("span");
    name.className = "tp-seller-name";
    name.textContent = `${seller.name || "Bilinmeyen SatÄ±cÄ±"}${seller.isPrimary ? " (Ana)" : ""}`;

    const score = document.createElement("span");
    score.className = "tp-seller-score";
    score.textContent = Number.isFinite(seller.score) ? seller.score.toFixed(1) : "-";

    row.appendChild(price);
    row.appendChild(name);
    row.appendChild(score);
    list.appendChild(row);
  }

  if (!hasMoreThanPreview) {
    toggle.classList.add("tp-hidden");
    return;
  }

  toggle.classList.remove("tp-hidden");
  toggle.textContent = STATE.sellersExpanded ? "Daha az goster" : "Daha fazla gor";
}

function renderWarnings(warnings) {
  const box = document.getElementById("tp-warning-box");
  if (!box) return;
  if (!warnings || !warnings.length) {
    box.classList.remove("visible");
    box.textContent = "";
    return;
  }
  box.classList.add("visible");
  box.textContent = warnings.join(" ");
}

function scrapeProductData(url) {
  const productId = extractProductIdFromUrl(url);
  const embedded = extractEmbeddedProductData();

  let salePrice = pickPrice([
    ".prc-dsc",
    "[data-testid='price-current-price']",
    "[data-testid='normal-price']",
    "[data-testid='current-price']",
    ".product-price-container .prc-dsc",
    ".prc-slg",
    ".product-price .price",
    ".price.normal-price",
    ".price-current-price",
    "[class*='price-current-price']"
  ]);

  if (!(salePrice > 0)) salePrice = scrapePriceFromMetaOrJsonLd();
  if (!(salePrice > 0) && Number.isFinite(embedded.salePrice)) salePrice = embedded.salePrice;

  return {
    productId,
    name: pickText(["h1.pr-new-br", "h1[data-testid='product-name']", "h1.product-name", "h1"]),
    category: scrapeCategory(),
    salePrice,
    sellers: mergeSellers(embedded.sellers || [])
  };
}

function extractProductIdFromUrl(url) {
  const match = String(url || "").match(/-p-(\d+)/i);
  return match ? match[1] : "";
}

function extractEmbeddedProductData() {
  const prefixes = [
    'window["__envoy_flash-sales-banner__PROPS"]=',
    'window["__envoy_ty-plus-banner__PROPS"]='
  ];

  const scripts = Array.from(document.querySelectorAll("script"));
  for (const script of scripts) {
    const text = script.textContent || "";
    if (!text) continue;

    for (const prefix of prefixes) {
      const parsed = tryParseObjectAfterPrefix(text, prefix);
      const product = parsed?.product;
      if (!product || typeof product !== "object") continue;

      const merchantListing = product.merchantListing || {};
      const sellers = [];

      const primary = merchantListing.merchant;
      const winnerVariant = merchantListing.winnerVariant;
      if (primary) {
        sellers.push({
          merchantId: primary.id,
          name: cleanupText(primary.name),
          score: normalizeNumber(primary.sellerScore?.value, Number.NaN),
          price: readPriceValue(winnerVariant?.price),
          isPrimary: true
        });
      }

      const others = Array.isArray(merchantListing.otherMerchants) ? merchantListing.otherMerchants : [];
      for (const item of others) {
        sellers.push({
          merchantId: item.id,
          name: cleanupText(item.name),
          score: normalizeNumber(item.sellerScore?.value, Number.NaN),
          price: readPriceValue(item.price) || readPriceValue(item.variants?.[0]?.price),
          isPrimary: false
        });
      }

      return { salePrice: readPriceValue(winnerVariant?.price), sellers };
    }
  }

  return { salePrice: null, sellers: [] };
}

function tryParseObjectAfterPrefix(text, prefix) {
  const startIndex = text.indexOf(prefix);
  if (startIndex < 0) return null;
  const objectStart = text.indexOf("{", startIndex + prefix.length);
  if (objectStart < 0) return null;

  const objectString = extractBalancedObject(text, objectStart);
  if (!objectString) return null;
  try {
    return JSON.parse(objectString);
  } catch {
    return null;
  }
}

function extractBalancedObject(text, startIndex) {
  let depth = 0;
  let inString = false;
  let escape = false;

  for (let index = startIndex; index < text.length; index += 1) {
    const char = text[index];

    if (inString) {
      if (escape) escape = false;
      else if (char === "\\") escape = true;
      else if (char === '"') inString = false;
      continue;
    }

    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === "{") {
      depth += 1;
      continue;
    }
    if (char === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(startIndex, index + 1);
    }
  }

  return null;
}

function readPriceValue(priceObj) {
  const discounted = normalizeNumber(priceObj?.discountedPrice?.value, Number.NaN);
  if (Number.isFinite(discounted) && discounted > 0) return discounted;
  const selling = normalizeNumber(priceObj?.sellingPrice?.value, Number.NaN);
  if (Number.isFinite(selling) && selling > 0) return selling;
  return null;
}

function mergeSellers(sellers) {
  const map = new Map();
  for (const seller of sellers) {
    const key = String(seller.merchantId || seller.name || "").trim();
    if (!key) continue;

    if (!map.has(key)) {
      map.set(key, {
        merchantId: seller.merchantId,
        name: seller.name || "Bilinmeyen SatÄ±cÄ±",
        score: Number.isFinite(seller.score) ? seller.score : Number.NaN,
        price: Number.isFinite(seller.price) ? seller.price : Number.NaN,
        isPrimary: Boolean(seller.isPrimary)
      });
      continue;
    }

    const prev = map.get(key);
    if (!Number.isFinite(prev.price) && Number.isFinite(seller.price)) prev.price = seller.price;
    if (!Number.isFinite(prev.score) && Number.isFinite(seller.score)) prev.score = seller.score;
    prev.isPrimary = prev.isPrimary || Boolean(seller.isPrimary);
  }

  return Array.from(map.values());
}

function pickText(selectors) {
  for (const selector of selectors) {
    const text = cleanupText(document.querySelector(selector)?.textContent);
    if (text) return text;
  }
  return "";
}

function pickPrice(selectors) {
  for (const selector of selectors) {
    const value = parseLocaleNumber(cleanupText(document.querySelector(selector)?.textContent));
    if (Number.isFinite(value) && value > 0) return value;
  }
  return null;
}

function scrapePriceFromMetaOrJsonLd() {
  const metaSelectors = [
    "meta[property='product:price:amount']",
    "meta[itemprop='price']",
    "meta[property='og:price:amount']"
  ];

  for (const selector of metaSelectors) {
    const content = cleanupText(document.querySelector(selector)?.getAttribute("content"));
    const value = parseLocaleNumber(content);
    if (Number.isFinite(value) && value > 0) return value;
  }

  const scripts = Array.from(document.querySelectorAll("script[type='application/ld+json']"));
  for (const script of scripts) {
    try {
      const data = JSON.parse(script.textContent || "{}");
      const price = extractPriceFromJsonLdObject(data);
      if (Number.isFinite(price) && price > 0) return price;
    } catch {
      // ignore
    }
  }

  return null;
}

function extractPriceFromJsonLdObject(node) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const price = extractPriceFromJsonLdObject(item);
      if (Number.isFinite(price) && price > 0) return price;
    }
    return null;
  }

  if (node.offers) {
    const offers = Array.isArray(node.offers) ? node.offers : [node.offers];
    for (const offer of offers) {
      const primary = parseLocaleNumber(offer?.price);
      if (Number.isFinite(primary) && primary > 0) return primary;
      const secondary = parseLocaleNumber(offer?.lowPrice);
      if (Number.isFinite(secondary) && secondary > 0) return secondary;
    }
  }

  for (const value of Object.values(node)) {
    const price = extractPriceFromJsonLdObject(value);
    if (Number.isFinite(price) && price > 0) return price;
  }
  return null;
}

function scrapeCategory() {
  const selectors = [
    "nav[aria-label*='breadcrumb' i] a",
    "#product-detail-new-breadcrumb-without-gender a",
    ".breadcrumb a",
    "[id*='breadcrumb'] a[href*='-x-c']",
    "[class*='breadcrumb'] a[href*='-x-c']",
    "[data-testid*='breadcrumb'] a",
    ".product-detail-breadcrumb a",
    ".breadcrumbs a"
  ];

  for (const selector of selectors) {
    const links = Array.from(document.querySelectorAll(selector));
    const parts = buildCategoryPathFromLinks(links);
    if (parts.length) return Array.from(new Set(parts)).join(" > ");
  }

  const fromJsonLd = scrapeCategoryFromJsonLd();
  if (fromJsonLd) return fromJsonLd;

  return scrapeCategoryFromDataLayer();
}

function buildCategoryPathFromLinks(links) {
  const rows = (Array.isArray(links) ? links : [])
    .map((link) => ({
      name: cleanupText(link?.textContent),
      href: cleanupText(link?.getAttribute?.("href") || link?.href || "")
    }))
    .filter((row) => row.name && !isIgnoredBreadcrumbLabel(row.name));

  if (!rows.length) return [];

  const categoryRows = rows.filter((row) => /-x-c\d+/i.test(row.href) && !/-x-b\d+-c\d+/i.test(row.href));
  const picked = categoryRows.length ? categoryRows : rows;
  return Array.from(new Set(picked.map((row) => row.name).filter((name) => !isIgnoredBreadcrumbLabel(name))));
}

function scrapeCategoryFromJsonLd() {
  const scripts = Array.from(document.querySelectorAll("script[type='application/ld+json']"));
  for (const script of scripts) {
    try {
      const data = JSON.parse(script.textContent || "{}");
      const breadcrumb = findBreadcrumbListObject(data);
      if (!breadcrumb) continue;

      const path = buildCategoryPathFromBreadcrumbItems(breadcrumb.itemListElement);
      if (path.length) return path.join(" > ");
    } catch {
      // ignore invalid json-ld blocks
    }
  }

  return "";
}

function scrapeCategoryFromDataLayer() {
  const scripts = Array.from(document.querySelectorAll("script"));
  const pattern = /"product_cat_tree"\s*:\s*"([^"]+)"/i;

  for (const script of scripts) {
    const text = script.textContent || "";
    const match = text.match(pattern);
    if (!match) continue;

    const decoded = decodeEscapedJsonString(match[1]);
    const normalized = cleanupText(decoded).replace(/\//g, " > ");
    if (normalized) return normalized;
  }

  return "";
}

function findBreadcrumbListObject(node) {
  if (!node || typeof node !== "object") return null;

  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findBreadcrumbListObject(item);
      if (found) return found;
    }
    return null;
  }

  const type = node["@type"];
  const typeList = Array.isArray(type) ? type.map((t) => String(t)) : [String(type || "")];
  if (typeList.some((t) => t.toLowerCase() === "breadcrumblist") && Array.isArray(node.itemListElement)) {
    return node;
  }

  if (node.breadcrumb) {
    const foundFromBreadcrumb = findBreadcrumbListObject(node.breadcrumb);
    if (foundFromBreadcrumb) return foundFromBreadcrumb;
    if (Array.isArray(node.breadcrumb.itemListElement)) return node.breadcrumb;
  }

  for (const value of Object.values(node)) {
    const found = findBreadcrumbListObject(value);
    if (found) return found;
  }

  return null;
}

function buildCategoryPathFromBreadcrumbItems(items) {
  const rows = (Array.isArray(items) ? items : [])
    .map((row, index) => {
      const item = row?.item && typeof row.item === "object" ? row.item : {};
      return {
        position: normalizeNumber(row?.position, index + 1),
        name: cleanupText(item.name || row?.name || ""),
        href: cleanupText(item["@id"] || item.id || row?.["@id"] || row?.id || "")
      };
    })
    .filter((row) => row.name && !isIgnoredBreadcrumbLabel(row.name))
    .sort((a, b) => a.position - b.position);

  if (!rows.length) return [];

  const categoryRows = rows.filter((row) => /-x-c\d+/i.test(row.href) && !/-x-b\d+-c\d+/i.test(row.href));
  const picked = categoryRows.length ? categoryRows : rows;
  return Array.from(new Set(picked.map((row) => row.name).filter((name) => !isIgnoredBreadcrumbLabel(name))));
}

function isIgnoredBreadcrumbLabel(value) {
  const text = cleanupText(value).toLocaleLowerCase("tr-TR");
  return !text || text === "trendyol" || text === "anasayfa" || text === "home";
}

function decodeEscapedJsonString(value) {
  const source = String(value || "");
  if (!source) return "";

  try {
    return JSON.parse(`"${source.replace(/"/g, '\\"')}"`);
  } catch {
    return source;
  }
}

function parseLocaleNumber(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;

  const raw = String(value).trim();
  if (!raw) return null;

  const cleaned = raw.replace(/\s+/g, "").replace(/[^0-9,.-]/g, "");
  if (!cleaned) return null;

  const hasComma = cleaned.includes(",");
  const hasDot = cleaned.includes(".");
  let normalized = cleaned;

  if (hasComma && hasDot) normalized = cleaned.replace(/\./g, "").replace(",", ".");
  else if (hasComma) normalized = cleaned.replace(",", ".");
  else if (hasDot) {
    const parts = cleaned.split(".");
    const looksLikeThousandGroups =
      parts.length >= 2 &&
      parts.every((part, index) => (index === 0 ? part.length >= 1 && part.length <= 3 : part.length === 3));
    if (looksLikeThousandGroups) normalized = cleaned.replace(/\./g, "");
  }

  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseCompactCount(value) {
  const raw = cleanupText(value);
  if (!raw) return 0;

  const cleaned = raw.replace(/\s+/g, "");
  const suffixMatch = cleaned.match(/([a-zA-ZÃ§ÄŸÄ±Ã¶ÅŸÃ¼Ã‡ÄÄ°Ã–ÅÃœ]+)$/);
  const suffix = suffixMatch ? suffixMatch[1].toLocaleLowerCase("tr-TR") : "";
  const numberPart = suffix ? cleaned.slice(0, -suffix.length) : cleaned;

  const numericValue = normalizeNumber(numberPart, 0);
  if (["b", "bin", "k"].includes(suffix)) return Math.round(numericValue * 1_000);
  if (["m", "mn", "milyon", "million"].includes(suffix)) return Math.round(numericValue * 1_000_000);
  if (["mr", "milyar", "bn", "billion"].includes(suffix)) return Math.round(numericValue * 1_000_000_000);
  return Math.round(numericValue);
}

function normalizeNumber(value, fallback = 0) {
  const parsed = parseLocaleNumber(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function formatCurrency(value) {
  return Number(value).toLocaleString("tr-TR", {
    style: "currency",
    currency: "TRY",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

function formatPercentNumber(rate) {
  return (Number(rate) * 100).toFixed(2).replace(/\.00$/, "");
}

function formatCompactNumber(value) {
  const number = normalizeNumber(value, 0);
  if (number >= 1_000_000) return `${(number / 1_000_000).toFixed(1).replace(".", ",")}M`;
  if (number >= 1_000) return `${(number / 1_000).toFixed(1).replace(".", ",")}B`;
  return String(Math.round(number));
}

function cleanupText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function pickValue(...values) {
  for (const value of values) {
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return null;
}

function nullableNumber(value) {
  return Number.isFinite(value) ? value : null;
}

function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value || "";
}

function setInputValue(id, value) {
  const el = document.getElementById(id);
  if (!el) return;
  if (value === undefined || value === null || value === "") {
    el.value = "";
    return;
  }
  const numeric = Number(value);
  el.value = Number.isFinite(numeric)
    ? numeric.toFixed(2).replace(/\.00$/, "").replace(/(\.\d)0$/, "$1")
    : String(value);
}

function getInputValue(id) {
  const el = document.getElementById(id);
  return el ? el.value : "";
}

function setSelectValue(id, value) {
  const el = document.getElementById(id);
  if (!(el instanceof HTMLSelectElement)) return;
  const normalized = String(value || "").trim().toUpperCase();
  el.value = normalized;
}

function getSelectValue(id) {
  const el = document.getElementById(id);
  return el instanceof HTMLSelectElement ? el.value : "";
}

function removePanel() {
  document.getElementById(PANEL_ID)?.remove();
  document.getElementById(OPEN_BUTTON_ID)?.remove();
  clearSellersAlignmentTimers();
  clearEmbedModeTimers();
  STATE.layoutPinnedForProductKey = "";
  clearTimeout(STATE.layoutRevealTimer);
  STATE.layoutRevealTimer = null;
  STATE.panelBound = false;
}

async function loadGlobalSettings() {
  const stored = await storageSyncGet(STORAGE_GLOBAL_KEY);
  const legacy = await storageSyncGet("tp_global_settings_v1");
  const migrated = {
    defaultCostOfGoods: normalizeNumber(legacy?.defaultCostOfGoods, 0),
    defaultShipping: normalizeNumber(legacy?.defaultShipping, 0),
    defaultOtherCost: normalizeNumber(
      legacy?.defaultOtherCost !== undefined ? legacy.defaultOtherCost : legacy?.defaultOther,
      0
    )
  };

  return {
    ...DEFAULT_GLOBAL_SETTINGS,
    ...migrated,
    ...(stored || {})
  };
}

async function loadProductSettings(productKey) {
  const map = await loadSettingsMap();
  return map[productKey] || {};
}

async function persistProductSettings(productKey, settings) {
  const map = await loadSettingsMap();
  map[productKey] = { ...(map[productKey] || {}), ...settings };
  STATE.productCache = map;
  await storageSyncSet(STORAGE_PRODUCT_KEY, map);
}

async function loadSettingsMap() {
  if (STATE.productCache) return STATE.productCache;

  const v2 = await storageSyncGet(STORAGE_PRODUCT_KEY);
  if (v2 && typeof v2 === "object") {
    STATE.productCache = v2;
    return STATE.productCache;
  }

  const legacy = await storageSyncGet("tp_product_settings_v1");
  STATE.productCache = legacy && typeof legacy === "object" ? legacy : {};
  return STATE.productCache;
}

async function loadHistoryMap() {
  if (STATE.historyCache) return STATE.historyCache;

  const v2Stored = await storageLocalGet(STORAGE_HISTORY_KEY);
  if (v2Stored && typeof v2Stored === "object") {
    STATE.historyCache = migrateHistoryMapToV2(v2Stored);
    trimHistoryMapByProducts(STATE.historyCache, MAX_HISTORY_PRODUCTS);
    return STATE.historyCache;
  }

  const legacyStored = await storageLocalGet(STORAGE_HISTORY_LEGACY_KEY);
  STATE.historyCache = migrateHistoryMapToV2(legacyStored);
  trimHistoryMapByProducts(STATE.historyCache, MAX_HISTORY_PRODUCTS);
  await storageLocalSet(STORAGE_HISTORY_KEY, STATE.historyCache);
  return STATE.historyCache;
}

function storageSyncGet(key) {
  return new Promise((resolve, reject) => {
    chrome.storage.sync.get([key], (result) => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(result[key]);
    });
  });
}

function storageSyncSet(key, value) {
  return new Promise((resolve, reject) => {
    chrome.storage.sync.set({ [key]: value }, () => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve();
    });
  });
}

function storageLocalGet(key) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.get([key], (result) => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(result[key]);
    });
  });
}

function storageLocalSet(key, value) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.set({ [key]: value }, () => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve();
    });
  });
}

function sendRuntimeMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(response);
    });
  });
}

