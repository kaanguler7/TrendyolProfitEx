export function parseFlexibleNumber(value) {
  if (value === null || value === undefined) return Number.NaN;
  if (typeof value === "number") return Number.isFinite(value) ? value : Number.NaN;

  const raw = String(value).trim();
  if (!raw) return Number.NaN;

  const cleaned = raw.replace(/\s+/g, "").replace(/[^0-9,.-]/g, "");
  if (!cleaned) return Number.NaN;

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
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

export function normalizeNumber(value, fallback = 0) {
  const parsed = parseFlexibleNumber(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function finiteOrNull(value) {
  return Number.isFinite(value) ? value : null;
}

function roundSales(value) {
  const numeric = normalizeNumber(value, 0);
  if (numeric >= 100) return Math.round(numeric);
  return Math.round(numeric * 10) / 10;
}

const CATEGORY_PRIORS = {
  supermarket: {
    key: "supermarket",
    label: "Supermarket/Gida",
    basketToDaily: 0.11,
    viewToDaily: 0.02,
    basketWeight: 0.72,
    favoriteBaseline: 0.045
  },
  kozmetik: {
    key: "kozmetik",
    label: "Kozmetik",
    basketToDaily: 0.095,
    viewToDaily: 0.015,
    basketWeight: 0.7,
    favoriteBaseline: 0.055
  },
  giyim: {
    key: "giyim",
    label: "Giyim/Ayakkabi",
    basketToDaily: 0.08,
    viewToDaily: 0.012,
    basketWeight: 0.74,
    favoriteBaseline: 0.04
  },
  ev: {
    key: "ev",
    label: "Ev ve Yasam",
    basketToDaily: 0.068,
    viewToDaily: 0.01,
    basketWeight: 0.74,
    favoriteBaseline: 0.05
  },
  elektronik: {
    key: "elektronik",
    label: "Elektronik",
    basketToDaily: 0.052,
    viewToDaily: 0.007,
    basketWeight: 0.78,
    favoriteBaseline: 0.032
  },
  general: {
    key: "general",
    label: "Genel",
    basketToDaily: 0.07,
    viewToDaily: 0.011,
    basketWeight: 0.74,
    favoriteBaseline: 0.045
  }
};

export function inferCategoryKey(category = "") {
  const text = String(category || "").toLocaleLowerCase("tr-TR");
  if (!text) return "general";
  if (/supermarket|süpermarket|gida|gıda/.test(text)) return "supermarket";
  if (/kozmetik|cilt|makyaj|parfum|parfüm/.test(text)) return "kozmetik";
  if (/giyim|ayakkabi|ayakkabı|tekstil|moda|canta|çanta/.test(text)) return "giyim";
  if (/elektronik|telefon|bilgisayar|kulaklik|kulaklık/.test(text)) return "elektronik";
  if (/ev|mobilya|mutfak|yasam|yaşam/.test(text)) return "ev";
  return "general";
}

export function getCategoryPriors(category = "") {
  const key = inferCategoryKey(category);
  return CATEGORY_PRIORS[key] || CATEGORY_PRIORS.general;
}

function summarizeSellers(sellers) {
  const list = Array.isArray(sellers) ? sellers : [];
  const prices = list
    .map((seller) => normalizeNumber(seller?.price, Number.NaN))
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b);
  const primary = list.find((seller) => seller?.isPrimary);

  return {
    sellerCount: list.length,
    minSellerPrice: finiteOrNull(prices[0]),
    medianSellerPrice: finiteOrNull(medianOfSorted(prices)),
    primarySellerPrice: finiteOrNull(normalizeNumber(primary?.price, Number.NaN)),
    primarySellerScore: finiteOrNull(normalizeNumber(primary?.score, Number.NaN))
  };
}

function medianOfSorted(numbers) {
  if (!Array.isArray(numbers) || !numbers.length) return Number.NaN;
  const middle = Math.floor(numbers.length / 2);
  if (numbers.length % 2 === 1) return numbers[middle];
  return (numbers[middle - 1] + numbers[middle]) / 2;
}

export function sanitizeSnapshot(snapshot = {}) {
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
    salePrice: finiteOrNull(normalizeNumber(snapshot.salePrice, Number.NaN)),
    sellerCount: Math.max(0, Math.round(normalizeNumber(snapshot.sellerCount, 0))),
    minSellerPrice: finiteOrNull(normalizeNumber(snapshot.minSellerPrice, Number.NaN)),
    medianSellerPrice: finiteOrNull(normalizeNumber(snapshot.medianSellerPrice, Number.NaN)),
    primarySellerPrice: finiteOrNull(normalizeNumber(snapshot.primarySellerPrice, Number.NaN)),
    primarySellerScore: finiteOrNull(normalizeNumber(snapshot.primarySellerScore, Number.NaN)),
    category: String(snapshot.category || "").trim()
  };
}

export function sanitizeHistory(history = []) {
  const rows = Array.isArray(history) ? history : [];
  return rows
    .map((row) => sanitizeSnapshot(row))
    .sort((a, b) => a.ts - b.ts)
    .slice(-500);
}

function averageLast(values, count) {
  const list = values.slice(-Math.max(1, count));
  if (!list.length) return 0;
  return list.reduce((sum, value) => sum + value, 0) / list.length;
}

function computeTrendMultiplier(history = []) {
  const basketSeries = history.map((row) => normalizeNumber(row.basketCount, 0));
  const viewSeries = history.map((row) => normalizeNumber(row.pageViewCount, 0));

  const shortWindow = Math.min(12, history.length || 1);
  const longWindow = Math.min(72, history.length || 1);

  const basketShort = averageLast(basketSeries, shortWindow);
  const basketLong = averageLast(basketSeries, longWindow);
  const viewShort = averageLast(viewSeries, shortWindow);
  const viewLong = averageLast(viewSeries, longWindow);

  const basketTrend = (basketShort - basketLong) / Math.max(basketLong, 1);
  const viewTrend = (viewShort - viewLong) / Math.max(viewLong, 1);

  const multiplier = clamp(1 + basketTrend * 1.8 + viewTrend * 0.7, 0.55, 1.7);
  return { multiplier, basketTrend, viewTrend };
}

function computeQualityMultiplier(latest, priors) {
  const favorite = normalizeNumber(latest.favoriteCount, 0);
  const view = normalizeNumber(latest.pageViewCount, 0);
  const favoriteRatio = favorite / Math.max(view, 1);
  const deviation = favoriteRatio - normalizeNumber(priors.favoriteBaseline, 0.045);
  const multiplier = clamp(0.85 + deviation * 2.2, 0.75, 1.25);
  return { multiplier, favoriteRatio };
}

function computeCompetitionFactor(latest) {
  const sellerCount = Math.max(0, Math.round(normalizeNumber(latest.sellerCount, 0)));
  const minSellerPrice = normalizeNumber(latest.minSellerPrice, Number.NaN);
  const medianSellerPrice = normalizeNumber(latest.medianSellerPrice, Number.NaN);

  const sellerFactor = sellerCount > 0 ? clamp(0.9 + Math.log1p(sellerCount) / 5, 0.82, 1.2) : 1;
  const spread =
    Number.isFinite(minSellerPrice) && Number.isFinite(medianSellerPrice) && minSellerPrice > 0
      ? (medianSellerPrice - minSellerPrice) / minSellerPrice
      : 0;
  const spreadFactor = clamp(1 + spread * 0.1, 0.95, 1.12);
  const multiplier = clamp(sellerFactor * spreadFactor, 0.8, 1.25);

  return { multiplier, sellerCount, spread };
}

function computeConfidence(history = [], latest = {}) {
  const sampleFactor = clamp(history.length / 48, 0, 1);
  const signalFactor =
    [
      normalizeNumber(latest.basketCount, 0) > 0 ? 1 : 0,
      normalizeNumber(latest.favoriteCount, 0) > 0 ? 1 : 0,
      normalizeNumber(latest.pageViewCount, 0) > 0 ? 1 : 0,
      normalizeNumber(latest.sellerCount, 0) > 0 ? 1 : 0
    ].reduce((sum, value) => sum + value, 0) / 4;
  const sourceFactor = latest.source === "api" ? 1 : latest.source === "dom" ? 0.8 : 0.5;
  return clamp(0.25 + sampleFactor * 0.45 + signalFactor * 0.2 + sourceFactor * 0.1, 0.2, 0.95);
}

function rangeFromMid(mid, confidence) {
  const numericMid = Math.max(0, normalizeNumber(mid, 0));
  const uncertainty = clamp(0.55 - confidence * 0.35, 0.22, 0.5);
  return {
    low: roundSales(Math.max(0, numericMid * (1 - uncertainty))),
    mid: roundSales(numericMid),
    high: roundSales(numericMid * (1 + uncertainty * 1.35))
  };
}

function scaleRange(range, factor) {
  return {
    low: roundSales(normalizeNumber(range.low, 0) * factor),
    mid: roundSales(normalizeNumber(range.mid, 0) * factor),
    high: roundSales(normalizeNumber(range.high, 0) * factor)
  };
}

function computeDailyMid(latest, history, priors) {
  const basketCount = normalizeNumber(latest.basketCount, 0);
  const pageViewCount = normalizeNumber(latest.pageViewCount, 0);
  const basketBase = basketCount * normalizeNumber(priors.basketToDaily, 0.07);
  const viewBase = pageViewCount * normalizeNumber(priors.viewToDaily, 0.011);
  const base =
    normalizeNumber(priors.basketWeight, 0.74) * basketBase +
    (1 - normalizeNumber(priors.basketWeight, 0.74)) * viewBase;

  const trend = computeTrendMultiplier(history);
  const quality = computeQualityMultiplier(latest, priors);
  const competition = computeCompetitionFactor(latest);

  const mid = Math.max(0, base * trend.multiplier * quality.multiplier * competition.multiplier);
  return {
    mid,
    components: {
      base,
      trendMultiplier: trend.multiplier,
      qualityMultiplier: quality.multiplier,
      competitionFactor: competition.multiplier,
      basketTrend: trend.basketTrend,
      viewTrend: trend.viewTrend,
      favoriteRatio: quality.favoriteRatio,
      sellerCount: competition.sellerCount
    }
  };
}

function buildSeries(history, priors, confidence, limit = 48) {
  const result = [];
  if (!history.length) return result;

  const startIndex = Math.max(0, history.length - limit);
  for (let index = startIndex; index < history.length; index += 1) {
    const latest = history[index];
    const localHistory = history.slice(Math.max(0, index - 72), index + 1);
    const daily = computeDailyMid(latest, localHistory, priors);
    const range = rangeFromMid(daily.mid, confidence);
    result.push({
      ts: latest.ts,
      low: range.low,
      mid: range.mid,
      high: range.high
    });
  }
  return result;
}

export function calculateSalesEstimate(payload = {}) {
  const history = sanitizeHistory(payload.history || []);
  const latest = history.at(-1) || sanitizeSnapshot({});
  const sellerSummary = summarizeSellers(payload.sellers || []);

  const mergedLatest = sanitizeSnapshot({
    ...latest,
    sellerCount:
      normalizeNumber(latest.sellerCount, 0) > 0
        ? latest.sellerCount
        : normalizeNumber(sellerSummary.sellerCount, 0),
    minSellerPrice: latest.minSellerPrice ?? sellerSummary.minSellerPrice,
    medianSellerPrice: latest.medianSellerPrice ?? sellerSummary.medianSellerPrice,
    primarySellerPrice: latest.primarySellerPrice ?? sellerSummary.primarySellerPrice,
    primarySellerScore: latest.primarySellerScore ?? sellerSummary.primarySellerScore
  });

  const category = String(payload.category || mergedLatest.category || "").trim();
  const priors = getCategoryPriors(category);
  const confidence = computeConfidence(history, mergedLatest);

  if (!history.length) {
    const emptyRange = rangeFromMid(0, confidence);
    return {
      version: "sales_estimator_v1",
      categoryKey: priors.key,
      categoryLabel: priors.label,
      confidence,
      latestTs: null,
      daily: emptyRange,
      weekly: scaleRange(emptyRange, 7),
      monthly: scaleRange(emptyRange, 30),
      series: [],
      components: {
        base: 0,
        trendMultiplier: 1,
        qualityMultiplier: 1,
        competitionFactor: 1,
        basketTrend: 0,
        viewTrend: 0,
        favoriteRatio: 0,
        sellerCount: normalizeNumber(mergedLatest.sellerCount, 0)
      }
    };
  }

  const daily = computeDailyMid(mergedLatest, history, priors);
  const dailyRange = rangeFromMid(daily.mid, confidence);
  const weeklyRange = scaleRange(dailyRange, 7);
  const monthlyRange = scaleRange(dailyRange, 30);
  const series = buildSeries(history, priors, confidence, 60);

  return {
    version: "sales_estimator_v1",
    categoryKey: priors.key,
    categoryLabel: priors.label,
    confidence,
    latestTs: mergedLatest.ts,
    daily: dailyRange,
    weekly: weeklyRange,
    monthly: monthlyRange,
    series,
    components: daily.components
  };
}
