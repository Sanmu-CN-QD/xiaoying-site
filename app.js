/* 念屿 · 公共脚本：导航登录态、toast、API 封装 */

window.$ = (sel, root = document) => root.querySelector(sel);
window.$$ = (sel, root = document) => [...root.querySelectorAll(sel)];

window.toast = function (msg, ms = 2200) {
  let el = document.querySelector(".toast");
  if (!el) {
    el = document.createElement("div");
    el.className = "toast";
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove("show"), ms);
};

window.api = async function (path, opts = {}) {
  const init = { method: opts.method || "GET", headers: {}, credentials: "same-origin" };
  if (opts.body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(opts.body);
  }
  try {
    const r = await fetch(path, init);
    const text = await r.text().catch(() => "");
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch (e) { data = {}; }
    /* 后端没返回 JSON（例如静态镜像站 405、网关错误页）时给出可读原因，而不是静默丢成 {} */
    if ((!data || typeof data !== "object") || (!data.error && !data.ok && r.status >= 400)) {
      data = (data && typeof data === "object") ? data : {};
      if (!data.error) {
        data.error = window.__isMirror
          ? "这是预览镜像站，摆放和保存请到「念屿完整版」"
          : "服务暂时不可用（" + r.status + "），请稍后再试";
        data._retryable = r.status === 0 || r.status >= 500;
      }
    }
    data._status = r.status;
    return data;
  } catch (e) {
    return { _status: 0, error: "网络异常，请稍后再试", _retryable: true };
  }
};

window.me = async function () {
  const d = await api("/api/me");
  return d.user || null;
};

/* 导航栏登录态 */
(async function initNav() {
  const y = document.getElementById("year");
  if (y) y.textContent = new Date().getFullYear();

  const box = document.getElementById("navAuth");
  if (!box) return;
  const user = await me();
  if (user) {
    box.innerHTML =
      (user.is_admin ? '<a href="admin.html">管理</a>' : "") +
      '<a href="island.html">我的岛屿</a>' +
      '<a href="#" id="navLogout">退出</a>';
    const out = document.getElementById("navLogout");
    if (out) {
      out.addEventListener("click", async (e) => {
        e.preventDefault();
        await api("/api/auth/logout", { method: "POST" });
        location.href = "index.html";
      });
    }
  } else {
    box.innerHTML =
      '<a href="login.html">登录</a>' +
      '<a class="nav-cta" href="register.html">注册</a>';
  }
  if (window.__fixMirrorLinks) window.__fixMirrorLinks();
})();

/* ---------- 静态镜像站（GitHub Pages 没有后端）：引导到完整版 ---------- */
(function () {
  const FULL = "https://xiaoying-site-git.pages.dev";
  const isMirror = /\.github\.io$/i.test(location.hostname) || location.protocol === "file:";
  if (!isMirror) return;
  window.__isMirror = true;

  window.__fixMirrorLinks = function () {
    document.querySelectorAll("a[href]").forEach((a) => {
      const h = a.getAttribute("href");
      if (!h || /^(https?:|#|mailto:|tel:|data:)/i.test(h)) return;
      if (!/\.html(\?|$)/i.test(h)) return;
      a.setAttribute("href", FULL + "/" + h.replace(/^\.?\//, ""));
    });
  };

  // 登录/注册页在镜像站上无法工作，直接转到完整版对应页面
  if (/login\.html|register\.html/i.test(location.pathname)) {
    location.replace(FULL + location.pathname.replace(/^\/xiaoying-site/, "") + location.search);
    return;
  }

  const bar = document.createElement("div");
  bar.className = "mirror-bar";
  bar.innerHTML =
    '这是预览镜像站，注册、登录和保存数据请到 <a href="' + FULL + '/index.html">念屿完整版</a>';
  document.body.insertBefore(bar, document.body.firstChild);

  window.__fixMirrorLinks();
})();
