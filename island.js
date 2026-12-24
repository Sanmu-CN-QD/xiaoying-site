/* 念屿 · 岛屿交互 */

const esc = (s) =>
  String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

const CATALOG = {
  plant: {
    label: "植物",
    items: [
      { key: "sakura", emoji: "🌸", name: "樱花树" },
      { key: "pine", emoji: "🌲", name: "松树" },
      { key: "sunflower", emoji: "🌻", name: "向日葵" },
      { key: "clover", emoji: "🍀", name: "四叶草" },
      { key: "flower", emoji: "🌼", name: "小野花" },
      { key: "bamboo", emoji: "🎋", name: "许愿竹" },
      { key: "tulip", emoji: "🌷", name: "郁金香" },
      { key: "mushroom", emoji: "🍄", name: "小蘑菇" },
    ],
  },
  memory: {
    label: "纪念",
    items: [
      { key: "tomb", emoji: "🪦", name: "墓碑" },
      { key: "framed", emoji: "🖼️", name: "相框" },
      { key: "candle", emoji: "🕯️", name: "烛光" },
      { key: "letter", emoji: "💌", name: "信" },
      { key: "paw", emoji: "🐾", name: "脚印" },
      { key: "bell", emoji: "🔔", name: "铃铛" },
      { key: "gift", emoji: "🎁", name: "礼物" },
      { key: "ribbon", emoji: "🎀", name: "蝴蝶结" },
    ],
  },
  sky: {
    label: "天空",
    items: [
      { key: "star", emoji: "⭐", name: "星星" },
      { key: "moon", emoji: "🌙", name: "月亮" },
      { key: "lantern", emoji: "🏮", name: "灯笼" },
      { key: "cloud", emoji: "☁️", name: "云" },
      { key: "sparkle", emoji: "✨", name: "星光" },
      { key: "rainbow", emoji: "🌈", name: "彩虹" },
    ],
  },
  cozy: {
    label: "温馨",
    items: [
      { key: "bench", emoji: "🪑", name: "长椅" },
      { key: "chime", emoji: "🎐", name: "风铃" },
      { key: "shell", emoji: "🐚", name: "贝壳" },
      { key: "umbrella", emoji: "⛱️", name: "遮阳伞" },
      { key: "book", emoji: "📖", name: "故事书" },
      { key: "kite", emoji: "🪁", name: "风筝" },
    ],
  },
};

const SNACKS = [
  { key: "fish", emoji: "🐟", name: "小鱼干" },
  { key: "can", emoji: "🥫", name: "罐头" },
  { key: "jerky", emoji: "🍖", name: "肉干" },
  { key: "bone", emoji: "🦴", name: "骨头" },
  { key: "carrot", emoji: "🥕", name: "胡萝卜" },
  { key: "chicken", emoji: "🍗", name: "鸡腿" },
  { key: "milk", emoji: "🥛", name: "牛奶" },
  { key: "cookie", emoji: "🍪", name: "饼干" },
];

const ALL_ITEMS = Object.values(CATALOG).flatMap((c) => c.items);
const emojiOf = (k) => (ALL_ITEMS.find((i) => i.key === k) || {}).emoji || "❔";
const nameOf = (k) => (ALL_ITEMS.find((i) => i.key === k) || {}).name || k;

// 给 3D 模块用
window.__ISLAND_EMOJI__ = Object.fromEntries(ALL_ITEMS.map((i) => [i.key, i.emoji]));
window.__ISLAND_NAME__ = Object.fromEntries(ALL_ITEMS.map((i) => [i.key, i.name]));
const snackOf = (k) => SNACKS.find((s) => s.key === k) || { emoji: "🍽️", name: k };

const state = {
  island: null,
  objects: [],
  blessings: [],
  offerings: [],
  memories: [],
};

const $1 = (s) => document.querySelector(s);

function show(viewId) {
  ["gateView", "createView", "appView"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.hidden = id !== viewId;
  });
}

function fmtDate(ts) {
  const d = new Date(Number(ts));
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/* ---------- 头部信息 ---------- */
function renderHead() {
  const i = state.island;
  const bits = [];
  if (i.pet_kind) bits.push(i.pet_kind);
  bits.push("TA 叫 " + i.pet_name);
  if (i.pet_birth) bits.push("来到你身边 " + i.pet_birth);
  if (i.pet_passed) bits.push("去往星星 " + i.pet_passed);
  $1("#islandHead").innerHTML =
    `<h1>${esc(i.island_name)}</h1>` +
    `<span class="meta">${esc(bits.join(" · "))}</span>` +
    (i.epitaph ? `<p class="epitaph">“${esc(i.epitaph)}”</p>` : "");
}

/* ---------- 物品与拖拽 ---------- */
function renderObjects() {
  // 优先走 3D 渲染（island3d.js）；WebGL 不可用时降级回 SVG + DOM
  if (window.Island3D && window.Island3D.ready) {
    window.Island3D.setObjects(state.objects);
    return;
  }
  const layer = $1("#objectsLayer");
  layer.innerHTML = "";
  state.objects.forEach((o) => {
    const el = document.createElement("div");
    el.className = "island-object";
    el.style.left = o.x + "%";
    el.style.top = o.y + "%";
    el.textContent = emojiOf(o.item_key);
    el.title = nameOf(o.item_key);
    layer.appendChild(el);
    bindDrag(el, o);
  });
}

function bindDrag(el, obj) {
  let startX = 0, startY = 0, moved = false, dragging = false;

  el.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    dragging = true;
    moved = false;
    startX = e.clientX;
    startY = e.clientY;
    if (el.setPointerCapture) el.setPointerCapture(e.pointerId);
  });

  el.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    if (Math.abs(e.clientX - startX) + Math.abs(e.clientY - startY) > 4) moved = true;
    if (!moved) return;
    const rect = $1("#stage").getBoundingClientRect();
    const x = clamp(((e.clientX - rect.left) / rect.width) * 100, 3, 97);
    const y = clamp(((e.clientY - rect.top) / rect.height) * 100, 3, 97);
    el.style.left = x + "%";
    el.style.top = y + "%";
    obj._x = x;
    obj._y = y;
  });

  el.addEventListener("pointerup", async () => {
    if (!dragging) return;
    dragging = false;
    if (moved) {
      const nx = obj._x != null ? obj._x : obj.x;
      const ny = obj._y != null ? obj._y : obj.y;
      obj.x = nx; obj.y = ny;
      const body = { x: nx, y: ny };
      if (obj.rot != null) body.rot = obj.rot;
      if (obj.h != null) body.h = obj.h;
      await api("/api/island/objects/" + encodeURIComponent(obj.id), { method: "PATCH", body });
    } else if (confirm("要把「" + nameOf(obj.item_key) + "」从岛上移除吗？")) {
      const r = await api("/api/island/objects/" + encodeURIComponent(obj.id), { method: "DELETE" });
      if (r.ok) {
        state.objects = state.objects.filter((o) => o.id !== obj.id);
        renderObjects();
      }
    }
  });

  el.addEventListener("pointercancel", () => { dragging = false; });
}

/* ---------- 物品栏 ---------- */
function renderTabs() {
  const tabs = $1("#tabs");
  tabs.innerHTML = "";
  Object.entries(CATALOG).forEach(([k, cat], i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "tab" + (i === 0 ? " active" : "");
    b.textContent = cat.label;
    b.addEventListener("click", () => {
      tabs.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
      b.classList.add("active");
      renderPalette(k);
    });
    tabs.appendChild(b);
  });
}

function renderPalette(catKey) {
  const pal = $1("#palette");
  pal.innerHTML = "";
  CATALOG[catKey].items.forEach((it) => {
    const d = document.createElement("div");
    d.className = "pal-item";
    d.innerHTML =
      `<span style="font-size:20px">${it.emoji}</span><span>${esc(it.name)}</span>`;
    d.addEventListener("click", () => addObject(it));
    pal.appendChild(d);
  });
}

async function addObject(item) {
  const x = 35 + Math.random() * 30;
  const y = 42 + Math.random() * 28;
  const body = { item_key: item.key, x, y };
  let r = await api("/api/island/objects", { method: "POST", body });
  if (!r.object && r._retryable) {
    /* 偶发网络/网关抖动：自动重试一次再报错 */
    await new Promise((res) => setTimeout(res, 450));
    r = await api("/api/island/objects", { method: "POST", body });
  }
  if (r.object) {
    state.objects.push(r.object);
    renderObjects();
    toast("已放到岛上：" + item.name);
  } else {
    toast(r.error || "放不上去，稍后再试");
  }
}

/* ---------- 零食 ---------- */
function renderSnackPalette() {
  const pal = $1("#snackPalette");
  pal.innerHTML = "";
  SNACKS.forEach((s) => {
    const d = document.createElement("div");
    d.className = "pal-item";
    d.innerHTML =
      `<span style="font-size:20px">${s.emoji}</span><span>${esc(s.name)}</span>`;
    d.addEventListener("click", async () => {
      const r = await api("/api/island/offerings", {
        method: "POST",
        body: { snack_key: s.key },
      });
      if (r.offering) {
        state.offerings.unshift(r.offering);
        renderOfferings();
        toast(`给 ${state.island.pet_name} 送去了一份${s.name}`);
      } else {
        toast(r.error || "送不出去，稍后再试");
      }
    });
    pal.appendChild(d);
  });
}

/* ---------- 列表渲染 ---------- */
function renderBlessings() {
  const ul = $1("#blessingList");
  if (!state.blessings.length) {
    ul.innerHTML = '<li class="empty">还没有人来说话，第一句留给你。</li>';
    return;
  }
  ul.innerHTML = state.blessings
    .map(
      (b) =>
        `<li>${esc(b.message)}<span class="meta">${esc(b.nickname || "一位思念的人")} · ${fmtDate(b.created_at)}</span></li>`
    )
    .join("");
}

function renderOfferings() {
  const ul = $1("#offeringList");
  if (!state.offerings.length) {
    ul.innerHTML = '<li class="empty">还没有送过零食。</li>';
    return;
  }
  ul.innerHTML = state.offerings
    .slice(0, 12)
    .map((o) => {
      const s = snackOf(o.snack_key);
      return `<li>${s.emoji} ${esc(s.name)}<span class="meta">${fmtDate(o.created_at)}</span></li>`;
    })
    .join("");
}

function renderMemories() {
  const ul = $1("#memList");
  if (!state.memories.length) {
    ul.innerHTML = '<li class="empty">回忆册还是空的，写下第一段吧。</li>';
    return;
  }
  ul.innerHTML = state.memories
    .map(
      (m) =>
        `<li><strong>${esc(m.title)}</strong>${m.content ? `<div style="color: var(--muted); font-size: 13px; white-space: pre-wrap;">${esc(m.content)}</div>` : ""}<span class="meta">${m.happened_on ? esc(m.happened_on) + " · " : ""}${fmtDate(m.created_at)}</span></li>`
    )
    .join("");
}

/* ---------- 创建岛屿 ---------- */
$1("#createForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const body = {
    pet_name: $1("#pet_name").value.trim(),
    pet_kind: $1("#pet_kind").value,
    pet_birth: $1("#pet_birth").value || null,
    pet_passed: $1("#pet_passed").value || null,
    island_name: $1("#island_name").value.trim(),
    epitaph: $1("#epitaph").value.trim(),
  };
  if (!body.pet_name) return toast("请先填 TA 的名字");
  const r = await api("/api/island", { method: "POST", body });
  if (r.island) location.reload();
  else toast(r.error || "创建失败，稍后再试");
});

/* ---------- 编辑信息 ---------- */
function bindEditForm() {
  $1("#editToggle").addEventListener("click", (e) => {
    e.preventDefault();
    const box = $1("#editBox");
    box.hidden = !box.hidden;
    if (!box.hidden) {
      const i = state.island;
      $1("#e_pet_name").value = i.pet_name || "";
      $1("#e_pet_kind").value = i.pet_kind || "猫咪";
      $1("#e_pet_birth").value = i.pet_birth || "";
      $1("#e_pet_passed").value = i.pet_passed || "";
      $1("#e_island_name").value = i.island_name || "";
      $1("#e_epitaph").value = i.epitaph || "";
    }
  });

  $1("#editForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = {
      pet_name: $1("#e_pet_name").value.trim(),
      pet_kind: $1("#e_pet_kind").value,
      pet_birth: $1("#e_pet_birth").value || null,
      pet_passed: $1("#e_pet_passed").value || null,
      island_name: $1("#e_island_name").value.trim(),
      epitaph: $1("#e_epitaph").value.trim(),
    };
    const r = await api("/api/island", { method: "PATCH", body });
    if (r.island) {
      state.island = r.island;
      renderHead();
      $1("#editBox").hidden = true;
      toast("已保存");
    } else {
      toast(r.error || "保存失败");
    }
  });
}

/* ---------- 祈福 ---------- */
function bindBlessing() {
  $1("#blessingBtn").addEventListener("click", async () => {
    const msg = $1("#blessingMsg").value.trim();
    if (!msg) return toast("先写一句想说的话");
    const r = await api("/api/island/blessings", { method: "POST", body: { message: msg } });
    if (r.blessing) {
      state.blessings.unshift(r.blessing);
      $1("#blessingMsg").value = "";
      renderBlessings();
      toast("灯亮了。TA 会听到的。");
    } else {
      toast(r.error || "发送失败");
    }
  });
}

/* ---------- 回忆册 ---------- */
function bindMemory() {
  $1("#memBtn").addEventListener("click", async () => {
    const title = $1("#memTitle").value.trim();
    const content = $1("#memContent").value.trim();
    if (!title) return toast("先给这段回忆起个名字");
    const r = await api("/api/island/memories", { method: "POST", body: { title, content } });
    if (r.memory) {
      state.memories.unshift(r.memory);
      $1("#memTitle").value = "";
      $1("#memContent").value = "";
      renderMemories();
      toast("已写进回忆册");
    } else {
      toast(r.error || "保存失败");
    }
  });
}

/* ---------- 启动 ---------- */
(async function boot() {
  const user = await me();
  if (!user) {
    show("gateView");
    return;
  }
  const d = await api("/api/island");
  if (!d.island) {
    show("createView");
    return;
  }
  state.island = d.island;
  state.objects = d.objects || [];
  state.blessings = d.blessings || [];
  state.offerings = d.offerings || [];
  state.memories = d.memories || [];

  show("appView");
  // 先尝试升级为 3D 视图（失败不影响原有 SVG 视图）
  if (window.Island3D) {
    window.Island3D.init($1("#stage"), {
      onRemoved(id) {
        state.objects = state.objects.filter((o) => o.id !== id);
      },
      onSelect(sel) {
        showSelRow(sel);
      },
    });
    bindBounds();
  }
  renderHead();
  renderTabs();
  renderPalette("plant");
  renderSnackPalette();
  renderObjects();
  renderBlessings();
  renderOfferings();
  renderMemories();
  bindEditForm();
  bindBlessing();
  bindMemory();
  bindReport();
})();

/* ---------- 举报 ---------- */
function bindReport() {
  const btn = $1("#reportBtn");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    const reason = $1("#reportReason").value;
    const detail = $1("#reportDetail").value.trim();
    const r = await api("/api/reports", { method: "POST", body: { reason, detail } });
    if (r.ok) {
      $1("#reportDetail").value = "";
      toast("已提交给管理员，我们会尽快处理");
    } else {
      toast(r.error || "提交失败，稍后再试");
    }
  });
}

/* ---------- 树/房子 可摆边界比例滑块 ---------- */
function bindBounds() {
  const panel = $1("#boundsPanel");
  if (!panel || !window.Island3D || !window.Island3D.ready) return;
  const KEY = "xiaoying_island_bounds_v1";
  const saved = (() => {
    try { return JSON.parse(localStorage.getItem(KEY) || "null") || {}; } catch (e) { return {}; }
  })();
  const cur = window.Island3D.getPropBounds ? window.Island3D.getPropBounds() : { tree: 0.91, house: 0.87 };
  if (Object.keys(saved).length && window.Island3D.setPropBounds) {
    window.Island3D.setPropBounds({ tree: saved.tree, house: saved.house });
  }
  const pair = [
    ["#boundTree", "#boundTreeVal", "tree"],
    ["#boundHouse", "#boundHouseVal", "house"],
  ];
  pair.forEach(([id, vid, key]) => {
    const inp = $1(id), out = $1(vid);
    if (!inp) return;
    if (inp.parentElement) inp.parentElement.style.display = "";
    inp.value = String(cur[key] != null ? cur[key] : inp.value);
    if (out) out.textContent = Number(inp.value).toFixed(2);
    inp.addEventListener("input", () => {
      const v = Math.max(0.05, Math.min(1, Number(inp.value) || 0.9));
      if (out) out.textContent = v.toFixed(2);
      if (window.Island3D.setPropBounds) window.Island3D.setPropBounds({ [key]: v });
      try {
        const now = JSON.parse(localStorage.getItem(KEY) || "{}") || {};
        now[key] = v;
        localStorage.setItem(KEY, JSON.stringify(now));
      } catch (e) {}
    });
  });
  panel.hidden = false;
  bindPropScale();
  bindSelScale();
}

/* ---------- 选中单个树/房子后调大小 ---------- */
function showSelRow(sel) {
  const row = $1("#selRow");
  if (!row) return;
  if (!sel) { row.hidden = true; return; }
  row.hidden = false;
  const lab = $1("#selLabel");
  if (lab) lab.textContent = sel.kind === "house" ? "所选房子" : "所选树";
  const inp = $1("#scaleSel"), out = $1("#scaleSelVal");
  if (inp) inp.value = String(sel.scale != null ? sel.scale : 1);
  if (out) out.textContent = Number(inp ? inp.value : 1).toFixed(2);
}

function bindSelScale() {
  const inp = $1("#scaleSel"), out = $1("#scaleSelVal");
  if (!inp) return;
  inp.addEventListener("input", () => {
    const v = Math.max(0.3, Math.min(2.2, Number(inp.value) || 1));
    if (out) out.textContent = v.toFixed(2);
    const sel = window.Island3D.getSelected && window.Island3D.getSelected();
    if (sel && window.Island3D.setSelectedScale) window.Island3D.setSelectedScale(v);
    else if (window.Island3D.setPropScale) window.Island3D.setPropScale({ [sel ? sel.kind : "house"]: v });
  });
}

/* ---------- 房子/树 的大小倍率滑块 ---------- */
function bindPropScale() {
  const pairs = [
    ["#scaleHouse", "#scaleHouseVal", "house"],
    ["#scaleTree", "#scaleTreeVal", "tree"],
  ];
  pairs.forEach(([id, vid, key]) => {
    const inp = $1(id), out = $1(vid);
    if (!inp) return;
    const cur = window.Island3D.getPropScale ? window.Island3D.getPropScale() : { tree: 1, house: 1 };
    inp.value = String(cur[key] != null ? cur[key] : 1);
    if (out) out.textContent = Number(inp.value).toFixed(2);
    inp.addEventListener("input", () => {
      const v = Math.max(0.3, Math.min(2.2, Number(inp.value) || 1));
      if (out) out.textContent = v.toFixed(2);
      if (window.Island3D.setPropScale) window.Island3D.setPropScale({ [key]: v });
    });
  });
}
