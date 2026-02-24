import { calculateSimpleProfit, normalizeNumber } from "./profit.js";
import { calculateSalesEstimate } from "./sales_estimator.js";

const SOCIAL_PROOF_API =
  "https://apigw.trendyol.com/discovery-storefront-trproductgw-service/api/social-proof/?contentIds={productId}&channelId=1";

chrome.runtime.onInstalled.addListener(() => {
  console.log("[TY-Profit] Extension installed.");
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) {
    return false;
  }

  if (message.type === "CALC_SIMPLE") {
    try {
      const result = calculateSimpleProfit(message.payload || {});
      sendResponse({ ok: true, result });
    } catch (error) {
      console.error("[TY-Profit] CALC_SIMPLE error", error);
      sendResponse({ ok: false, error: error.message || "Unknown calculation error" });
    }

    return false;
  }

  if (message.type === "GET_SOCIAL_PROOF") {
    handleSocialProofRequest(message.payload)
      .then((result) => sendResponse({ ok: true, result }))
      .catch((error) => {
        console.error("[TY-Profit] GET_SOCIAL_PROOF error", error);
        sendResponse({ ok: false, error: error.message || "Social proof fetch error" });
      });

    return true;
  }

  if (message.type === "ESTIMATE_SALES") {
    try {
      const result = calculateSalesEstimate(message.payload || {});
      sendResponse({ ok: true, result });
    } catch (error) {
      console.error("[TY-Profit] ESTIMATE_SALES error", error);
      sendResponse({ ok: false, error: error.message || "Sales estimate error" });
    }

    return false;
  }

  return false;
});

async function handleSocialProofRequest(payload = {}) {
  const productId = String(payload.productId || "").trim();
  if (!/^\d+$/.test(productId)) {
    throw new Error("Invalid productId");
  }

  const url = SOCIAL_PROOF_API.replace("{productId}", encodeURIComponent(productId));
  const response = await fetch(url, {
    headers: {
      "x-platform": "web"
    }
  });

  if (!response.ok) {
    throw new Error(`Social proof response failed (${response.status})`);
  }

  const data = await response.json();
  const productData = data?.[productId];
  const socialProofs = Array.isArray(productData?.socialProofs) ? productData.socialProofs : [];

  const byId = Object.fromEntries(socialProofs.map((item) => [item.id, item]));

  const basketRaw = byId["basket-count"]?.count || "0";
  const favoriteRaw = byId["favorite-count"]?.count || "0";
  const pageViewRaw = byId["page-view-count"]?.count || "0";

  const basketCount = parseCompactCount(basketRaw);
  const favoriteCount = parseCompactCount(favoriteRaw);
  const pageViewCount = parseCompactCount(pageViewRaw);

  return {
    productId,
    basketRaw,
    favoriteRaw,
    pageViewRaw,
    basketCount,
    favoriteCount,
    pageViewCount,
    demandScore: computeDemandScore({ basketCount, favoriteCount, pageViewCount }),
    capturedAt: Date.now()
  };
}

function parseCompactCount(value) {
  const raw = String(value || "").trim();
  if (!raw) {
    return 0;
  }

  const cleaned = raw.replace(/\s+/g, "");
  const suffixMatch = cleaned.match(/([a-zA-ZçğıöşüÇĞİÖŞÜ]+)$/);
  const suffix = suffixMatch ? suffixMatch[1].toLocaleLowerCase("tr-TR") : "";
  const numberPart = suffix ? cleaned.slice(0, -suffix.length) : cleaned;

  const numericValue = normalizeNumber(numberPart, 0);

  if (["b", "bin", "k"].includes(suffix)) {
    return Math.round(numericValue * 1_000);
  }

  if (["m", "mn", "milyon", "million"].includes(suffix)) {
    return Math.round(numericValue * 1_000_000);
  }

  if (["mr", "milyar", "bn", "billion"].includes(suffix)) {
    return Math.round(numericValue * 1_000_000_000);
  }

  return Math.round(numericValue);
}

function computeDemandScore(input = {}) {
  const basketCount = normalizeNumber(input.basketCount, 0);
  const favoriteCount = normalizeNumber(input.favoriteCount, 0);
  const pageViewCount = normalizeNumber(input.pageViewCount, 0);

  return basketCount * 0.45 + favoriteCount * 0.35 + pageViewCount * 0.2;
}
