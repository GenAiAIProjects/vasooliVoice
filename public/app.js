// ---------- Shared helpers (used by voice.js and dashboard.js too) ----------
const $ = (s, root = document) => root.querySelector(s);
const esc = (s = "") => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const inr = (n) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(n || 0);

const session = {
  get: () => { try { return sessionStorage.getItem("vv.token"); } catch { return null; } },
  set: (t) => { try { t ? sessionStorage.setItem("vv.token", t) : sessionStorage.removeItem("vv.token"); } catch {} },
};

async function api(path, method = "GET", body) {
  const res = await fetch(path, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.get()}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== "/api/login") { logoutLocal(); }
  if (!res.ok) throw Object.assign(new Error(data.error || data.errors?.form || "Something went wrong"), { errors: data.errors });
  return data;
}

// ---------- Register / Login ----------
const regForm = $("#registerForm");
const loginForm = $("#loginForm");

function setMode(mode) {
  document.querySelectorAll(".switch button").forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
  regForm.hidden = mode !== "register";
  loginForm.hidden = mode !== "login";
  [regForm, loginForm].forEach(clearErrors);
}
document.querySelectorAll(".switch button").forEach((b) => b.addEventListener("click", () => setMode(b.dataset.mode)));
document.querySelectorAll("#authView input[type=tel], #authView input.pin").forEach((i) =>
  i.addEventListener("input", () => (i.value = i.value.replace(/\D/g, "")))
);

function clearErrors(form) {
  form.querySelectorAll(".err").forEach((e) => (e.textContent = ""));
  form.querySelectorAll(".invalid").forEach((e) => e.classList.remove("invalid"));
}
function showErrors(form, errors) {
  clearErrors(form);
  for (const [key, msg] of Object.entries(errors)) {
    ($(`.err[data-for="${key}"]`, form) || $('.err[data-for="form"]', form)).textContent = msg;
    form.querySelector(`[name="${key}"]`)?.classList.add("invalid");
  }
}

async function submitAuth(form, path) {
  const btn = $("button[type=submit]", form);
  btn.disabled = true;
  try {
    const { token, business } = await api(path, "POST", Object.fromEntries(new FormData(form)));
    session.set(token);
    form.reset();
    enterDashboard(business);
  } catch (err) {
    showErrors(form, err.errors || { form: err.message || "Can't reach the server." });
  } finally {
    btn.disabled = false;
  }
}
regForm.addEventListener("submit", (e) => { e.preventDefault(); submitAuth(regForm, "/api/register"); });
loginForm.addEventListener("submit", (e) => { e.preventDefault(); submitAuth(loginForm, "/api/login"); });

// ---------- View switching ----------
function enterDashboard(business) {
  $("#authView").hidden = true;
  $("#dashView").hidden = false;
  window.Dashboard.open(business);
}
function logoutLocal() {
  session.set(null);
  $("#dashView").hidden = true;
  $("#authView").hidden = false;
  setMode("login");
}
$("#logout").addEventListener("click", async () => {
  await api("/api/logout", "POST").catch(() => {});
  logoutLocal();
});

// Restore session on refresh
window.addEventListener("DOMContentLoaded", async () => {
  if (!session.get()) return;
  try { enterDashboard((await api("/api/me")).business); } catch { logoutLocal(); }
});
