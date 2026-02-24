const STORAGE_GLOBAL_KEY = "tp_global_settings_v2";

const DEFAULT_GLOBAL_SETTINGS = {
  defaultCostOfGoods: 0,
  defaultShipping: 0,
  defaultOtherCost: 0
};

document.addEventListener("DOMContentLoaded", () => {
  initialize().catch((error) => {
    console.error("[TY-Profit] popup init error", error);
    setStatus("Ayarlar yuklenemedi.", true);
  });
});

async function initialize() {
  const settings = await loadSettings();
  fillForm(settings);

  document.getElementById("save-btn")?.addEventListener("click", onSave);
  document.getElementById("reset-btn")?.addEventListener("click", onReset);
}

async function onSave() {
  const nextSettings = {
    defaultCostOfGoods: parseNumber(readValue("default-cogs"), 0),
    defaultShipping: parseNumber(readValue("default-shipping"), 0),
    defaultOtherCost: parseNumber(readValue("default-other"), 0)
  };

  await storageSet(STORAGE_GLOBAL_KEY, nextSettings);
  setStatus("Ayarlar kaydedildi.");
}

async function onReset() {
  await storageSet(STORAGE_GLOBAL_KEY, { ...DEFAULT_GLOBAL_SETTINGS });
  fillForm(DEFAULT_GLOBAL_SETTINGS);
  setStatus("Varsayilan degerler geri yuklendi.");
}

async function loadSettings() {
  const stored = await storageGet(STORAGE_GLOBAL_KEY);

  const legacy = await storageGet("tp_global_settings_v1");
  const migrated = {
    defaultCostOfGoods: parseNumber(legacy?.defaultCostOfGoods, 0),
    defaultShipping: parseNumber(legacy?.defaultShipping, 0),
    defaultOtherCost: parseNumber(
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

function fillForm(settings) {
  setValue("default-cogs", settings.defaultCostOfGoods);
  setValue("default-shipping", settings.defaultShipping);
  setValue("default-other", settings.defaultOtherCost);
}

function readValue(id) {
  const el = document.getElementById(id);
  return el ? el.value : "";
}

function setValue(id, value) {
  const el = document.getElementById(id);
  if (!el) {
    return;
  }

  const numeric = Number(value);
  el.value = Number.isFinite(numeric)
    ? numeric.toFixed(2).replace(/\.00$/, "").replace(/(\.\d)0$/, "$1")
    : "";
}

function parseNumber(value, fallback = 0) {
  const raw = String(value || "").trim();
  if (!raw) {
    return fallback;
  }

  const normalized = raw.replace(/\s+/g, "").replace(",", ".");
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function setStatus(message, isError = false) {
  const status = document.getElementById("status");
  if (!status) {
    return;
  }

  status.textContent = message;
  status.style.color = isError ? "#991b1b" : "#065f46";
}

function storageGet(key) {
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

function storageSet(key, value) {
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
