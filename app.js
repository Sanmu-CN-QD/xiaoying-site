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
    const data = await r.json().catch(() => ({}));
    data._status = r.status;
    return data;
  } catch (e) {
    return { _status: 0, error: "网络异常，请稍后再试" };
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
})();
