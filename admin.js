/* 念屿 · 管理后台 */

const $1 = (s) => document.querySelector(s);
const escA = (s) =>
  String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );

function fmtDateA(ts) {
  if (!ts) return "-";
  const d = new Date(Number(ts));
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const snackMap = {
  fish: "🐟 小鱼干", can: "🥫 罐头", jerky: "🍖 肉干", bone: "🦴 骨头",
  carrot: "🥕 胡萝卜", chicken: "🍗 鸡腿", milk: "🥛 牛奶", cookie: "🍪 饼干",
};

let meUser = null;
let currentTab = "users";

/* ---------- 启动 ---------- */
(async function boot() {
  meUser = await me();
  if (!meUser) {
    document.getElementById("gateView").hidden = false;
    return;
  }
  if (!meUser.is_admin) {
    document.getElementById("gateView").hidden = false;
    $1("#gateView .section-title").textContent = "需要管理员权限";
    $1("#gateView .section-sub").textContent = "当前账号（" + escA(meUser.email) + "）不是管理员。";
    return;
  }
  document.getElementById("appView").hidden = false;
  $1("#adminHint").textContent = "以 " + meUser.email + " 登录 · 只读统计 + 用户/内容管理";
  await loadStats();
  await loadTab("users");
  bindTabs();
})();

function bindTabs() {
  document.querySelectorAll(".admin-tabs .tab").forEach((b) => {
    b.addEventListener("click", () => {
      document.querySelectorAll(".admin-tabs .tab").forEach((t) => t.classList.remove("active"));
      b.classList.add("active");
      currentTab = b.dataset.tab;
      loadTab(currentTab);
    });
  });
}

/* ---------- 统计 ---------- */
async function loadStats() {
  const d = await api("/api/admin/stats");
  if (!d.stats) return toast(d.error || "统计加载失败");
  const s = d.stats;
  const cards = [
    ["用户", s.users, "管理员 " + s.admins + " 人"],
    ["岛屿", s.islands, "已建岛用户"],
    ["物品", s.objects, "岛上摆放"],
    ["祈福", s.blessings, "留言"],
    ["零食", s.offerings, "投喂"],
    ["回忆", s.memories, "回忆册条目"],
    ["活跃会话", s.sessions, "14 天内登录"],
    ["最近注册", (d.recentUsers || []).length, "最新 5 人"],
  ];
  $1("#statGrid").innerHTML = cards
    .map(([t, v, sub]) => `<div class="stat-card"><strong>${v}</strong><span>${t} · ${sub}</span></div>`)
    .join("");
}

/* ---------- 各 Tab ---------- */
async function loadTab(tab) {
  const box = $1("#tabContent");
  box.innerHTML = '<p class="empty">加载中…</p>';
  if (tab === "users") return renderUsers(box);
  if (tab === "islands") return renderIslands(box);
  return renderContent(box, tab);
}

async function renderUsers(box) {
  const q = (box._q || "").trim();
  const d = await api("/api/admin/users" + (q ? "?q=" + encodeURIComponent(q) : ""));
  if (!d.users) return (box.innerHTML = '<p class="empty">' + escA(d.error || "加载失败") + "</p>");
  const rows = d.users
    .map((u) => {
      const badges =
        (u.is_admin ? '<span class="badge admin">管理员</span>' : "") +
        (u.banned ? '<span class="badge banned">已封禁</span>' : "");
      const mine = meUser && u.id === meUser.id;
      const actions = mine
        ? '<span class="muted">（当前账号）</span>'
        : [
            u.is_admin
              ? `<button class="mini-btn" onclick="setUser('${u.id}',{is_admin:0})">撤销管理员</button>`
              : `<button class="mini-btn" onclick="setUser('${u.id}',{is_admin:1})">设为管理员</button>`,
            u.banned
              ? `<button class="mini-btn" onclick="setUser('${u.id}',{banned:0})">解封</button>`
              : `<button class="mini-btn danger" onclick="setUser('${u.id}',{banned:1})">封禁</button>`,
            !u.is_admin ? `<button class="mini-btn danger" onclick="delUser('${u.id}')">删除</button>` : "",
          ].join("");
      return `<tr>
        <td>${escA(u.email)}${badges ? "<br/>" + badges : ""}</td>
        <td>${u.island_count ? escA(u.island_name) + "（" + escA(u.pet_name) + "）" : '<span class="muted">未建岛</span>'}</td>
        <td>${fmtDateA(u.created_at)}</td>
        <td>${actions}</td>
      </tr>`;
    })
    .join("");
  box.innerHTML = `
    <div class="search-row">
      <input class="input" id="userSearch" placeholder="按邮箱搜索用户…" value="${escA(q)}" />
      <button class="mini-btn" id="userSearchBtn">搜索</button>
    </div>
    <table><thead><tr><th>邮箱</th><th>岛屿</th><th>注册时间</th><th>操作</th></tr></thead><tbody>${rows}</tbody></table>`;
  $1("#userSearchBtn").addEventListener("click", () => {
    box._q = $1("#userSearch").value;
    loadTab("users");
  });
  $1("#userSearch").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      box._q = $1("#userSearch").value;
      loadTab("users");
    }
  });
}

async function renderIslands(box) {
  const d = await api("/api/admin/islands");
  if (!d.islands) return (box.innerHTML = '<p class="empty">' + escA(d.error || "加载失败") + "</p>");
  if (!d.islands.length) return (box.innerHTML = '<p class="empty">还没有人建岛。</p>');
  const rows = d.islands
    .map((i) => {
      const life = [i.pet_birth, i.pet_passed].filter(Boolean).join(" → ");
      return `<tr>
        <td><strong>${escA(i.island_name)}</strong><br/><span class="muted">${escA(i.pet_kind || "")} ${escA(i.pet_name)}${life ? " · " + life : ""}</span><br/><span class="muted">${escA(i.epitaph || "")}</span></td>
        <td>${escA(i.owner_email)}${i.owner_banned ? '<br/><span class="badge banned">已封禁</span>' : ""}</td>
        <td>物 ${i.object_count} / 祈 ${i.blessing_count} / 零 ${i.offering_count} / 忆 ${i.memory_count}</td>
        <td>${fmtDateA(i.updated_at)}</td>
        <td><button class="mini-btn danger" onclick="delContent('islands','${i.id}')">删除岛</button></td>
      </tr>`;
    })
    .join("");
  box.innerHTML =
    '<table><thead><tr><th>岛屿</th><th>主人</th><th>内容数</th><th>更新</th><th>操作</th></tr></thead><tbody>' +
    rows +
    "</tbody></table>";
}

async function renderContent(box, kind) {
  const d = await api("/api/admin/content?kind=" + kind);
  if (!d.items) return (box.innerHTML = '<p class="empty">' + escA(d.error || "加载失败") + "</p>");
  if (!d.items.length) return (box.innerHTML = '<p class="empty">暂无内容。</p>');
  let rows = "";
  if (kind === "blessings") {
    rows = d.items
      .map((b) => `<tr>
        <td class="content-cell">${escA(b.message)}</td>
        <td>${escA(b.nickname || "一位思念的人")}</td>
        <td>${escA(b.island_name)}（${escA(b.pet_name)}）<br/><span class="muted">${escA(b.owner_email)}</span></td>
        <td>${fmtDateA(b.created_at)}</td>
        <td><button class="mini-btn danger" onclick="delContent('blessings','${b.id}')">删除</button></td>
      </tr>`)
      .join("");
    return (box.innerHTML =
      '<table><thead><tr><th>祈福</th><th>署名</th><th>岛屿</th><th>时间</th><th>操作</th></tr></thead><tbody>' + rows + "</tbody></table>");
  }
  if (kind === "memories") {
    rows = d.items
      .map((m) => `<tr>
        <td class="content-cell"><strong>${escA(m.title)}</strong><br/><span class="muted">${escA(m.content || "")}</span></td>
        <td>${escA(m.island_name)}（${escA(m.pet_name)}）<br/><span class="muted">${escA(m.owner_email)}</span></td>
        <td>${fmtDateA(m.created_at)}</td>
        <td><button class="mini-btn danger" onclick="delContent('memories','${m.id}')">删除</button></td>
      </tr>`)
      .join("");
    return (box.innerHTML =
      '<table><thead><tr><th>回忆</th><th>岛屿</th><th>时间</th><th>操作</th></tr></thead><tbody>' + rows + "</tbody></table>");
  }
  rows = d.items
    .map((o) => `<tr>
      <td>${escA(snackMap[o.snack_key] || o.snack_key)}</td>
      <td>${escA(o.island_name)}（${escA(o.pet_name)}）<br/><span class="muted">${escA(o.owner_email)}</span></td>
      <td>${fmtDateA(o.created_at)}</td>
      <td><button class="mini-btn danger" onclick="delContent('offerings','${o.id}')">删除</button></td>
    </tr>`)
    .join("");
  box.innerHTML =
    '<table><thead><tr><th>零食</th><th>岛屿</th><th>时间</th><th>操作</th></tr></thead><tbody>' + rows + "</tbody></table>";
}

/* ---------- 操作 ---------- */
window.setUser = async function (id, patch) {
  const verb = patch.is_admin !== undefined ? (patch.is_admin ? "设为管理员" : "撤销管理员") : patch.banned ? "封禁" : "解封";
  if (!confirm("确认" + verb + "该用户？")) return;
  const r = await api("/api/admin/users/" + encodeURIComponent(id), { method: "PATCH", body: patch });
  if (r.user) {
    toast("已" + verb);
    loadStats();
    loadTab(currentTab);
  } else {
    toast(r.error || "操作失败");
  }
};

window.delUser = async function (id) {
  if (!confirm("删除该用户及其岛屿的全部内容？此操作不可恢复。")) return;
  const r = await api("/api/admin/users/" + encodeURIComponent(id), { method: "DELETE" });
  if (r.ok) {
    toast("已删除");
    loadStats();
    loadTab(currentTab);
  } else {
    toast(r.error || "删除失败");
  }
};

window.delContent = async function (kind, id) {
  if (!confirm("确认删除？此操作不可恢复。")) return;
  const r = await api("/api/admin/content/" + encodeURIComponent(kind) + "/" + encodeURIComponent(id), { method: "DELETE" });
  if (r.ok) {
    toast("已删除");
    loadStats();
    loadTab(currentTab);
  } else {
    toast(r.error || "删除失败");
  }
};
