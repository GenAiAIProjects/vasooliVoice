// Small helpers for reading optional settings from the environment.

// A secret counts as "set" only if it's non-empty and not a placeholder copied from .env.example.
export function secret(name) {
  const v = (process.env[name] || "").trim();
  return !v || /^(your[-_]|<|changeme|placeholder|xxx)/i.test(v) || /[-_]here$/i.test(v) ? "" : v;
}

export function setting(name, fallback = "") {
  const v = (process.env[name] || "").trim();
  return v || fallback;
}

// JSON settings like LLM_EXTRA_BODY={"temperature":0.2}. Bad JSON is ignored with a warning, never a crash.
export function jsonSetting(name) {
  const raw = setting(name);
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    if (v && typeof v === "object" && !Array.isArray(v)) return v;
    throw new Error("must be a JSON object");
  } catch (err) {
    console.warn(`⚠️  Ignoring ${name}: ${err.message}`);
    return {};
  }
}

export const hostOf = (url) => {
  try { return new URL(url).host; } catch { return url; }
};
