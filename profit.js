export function parseFlexibleNumber(value) {
  if (value === null || value === undefined) {
    return Number.NaN;
  }

  if (typeof value === "number") {
    return value;
  }

  const raw = String(value).trim();
  if (!raw) {
    return Number.NaN;
  }

  const cleaned = raw.replace(/\s+/g, "").replace(/[^0-9,.-]/g, "");
  if (!cleaned) {
    return Number.NaN;
  }

  const hasComma = cleaned.includes(",");
  const hasDot = cleaned.includes(".");

  let normalized = cleaned;
  if (hasComma && hasDot) {
    normalized = cleaned.replace(/\./g, "").replace(",", ".");
  } else if (hasComma) {
    normalized = cleaned.replace(",", ".");
  } else if (hasDot) {
    const parts = cleaned.split(".");
    const looksLikeThousandGroups =
      parts.length >= 2 &&
      parts.every((part, index) => (index === 0 ? part.length >= 1 && part.length <= 3 : part.length === 3));
    if (looksLikeThousandGroups) normalized = cleaned.replace(/\./g, "");
  }

  return Number(normalized);
}

export function normalizeNumber(value, fallback = 0) {
  const parsed = parseFlexibleNumber(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function nonNegative(value) {
  return value > 0 ? value : 0;
}

export function calculateSimpleProfit(input = {}) {
  const salePrice = nonNegative(normalizeNumber(input.salePrice, 0));
  const costOfGoods = nonNegative(normalizeNumber(input.costOfGoods, 0));
  const shipping = nonNegative(normalizeNumber(input.shipping, 0));
  const otherCost = nonNegative(normalizeNumber(input.otherCost, 0));

  const totalCost = costOfGoods + shipping + otherCost;
  const netProfit = salePrice - totalCost;
  const netMargin = salePrice > 0 ? netProfit / salePrice : null;
  const roi = costOfGoods > 0 ? netProfit / costOfGoods : null;

  return {
    salePrice,
    costOfGoods,
    shipping,
    otherCost,
    totalCost,
    netProfit,
    netMargin,
    roi,
    breakEven: totalCost
  };
}
