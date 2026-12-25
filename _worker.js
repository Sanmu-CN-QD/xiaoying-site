// Cloudflare Pages Functions：/api/* 全部路由
// 绑定：D1 数据库，变量名 DB（在 Pages 项目设置里配置）

const SESSION_DAYS = 14;

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...extra },
  });

const toHex = (buf) =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

const fromHex = (hex) =>
  new Uint8Array(hex.match(/.{1,2}/g).map((b) => parseInt(b, 16)));

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" }, key, 256
  );
  const saltHex = toHex(salt);
  const hashHex = toHex(new Uint8Array(bits));
  return `pbkdf2$100000$${saltHex}$${hashHex}`;
}

async function verifyPassword(password, stored) {
  if (!stored) return false;
  const [scheme, iter, saltHex, hashHex] = stored.split("$");
  if (scheme !== "pbkdf2") return false;
  const salt = fromHex(saltHex);
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: Number(iter), hash: "SHA-256" }, key, 256
  );
  const computed = toHex(new Uint8Array(bits));
  if (computed.length !== hashHex.length) return false;
  let diff = 0;
  for (let i = 0; i < computed.length; i++) diff |= computed.charCodeAt(i) ^ hashHex.charCodeAt(i);
  return diff === 0;
}

const getCookie = (req, name) => {
  const raw = req.headers.get("Cookie") || "";
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
};

function sessionCookie(sid, maxAge) {
  return `sid=${encodeURIComponent(sid)}; HttpOnly; Path=/; SameSite=Lax; Secure; Max-Age=${maxAge}`;
}

async function currentUser(env, req) {
  const sid = getCookie(req, "sid");
  if (!sid) return null;
  const row = await env.DB.prepare(
    `SELECT u.id, u.email, u.membership_tier, u.membership_expires_at, u.credits, u.is_admin, u.banned, u.created_at
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.id = ? AND s.expires_at > ?`
  ).bind(sid, Date.now()).first();
  if (row && row.banned) return { ...row, banned: true };
  return row || null;
}

const ADMIN_EMAILS = ["hitqzs@163.com"]; // 首位管理员白名单：注册即自动成为管理员

// 管理员快捷入口：首次登录时自动建号（只存 PBKDF2 哈希，明文不落库、不进仓库）
const BOOTSTRAP_ADMIN = {
  email: "admin@nianyu.site",
  password_hash: "pbkdf2$100000$2c023672f812a7e8e986f0a72942fd6f$fdeac3277cc6b3b879fd7984e9c23fdca2469dc72b4c22bd242c3b29d0ee1a3c",
};

async function requireAdmin(env, req) {
  const u = await currentUser(env, req);
  if (!u) return { err: json({ error: "请先登录" }, 401) };
  if (u.banned) return { err: json({ error: "账号已被封禁" }, 403) };
  if (!u.is_admin) return { err: json({ error: "需要管理员权限" }, 403) };
  return { user: u };
}

const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

async function auditLog(env, admin, action, targetType, targetId, detail) {
  try {
    await env.DB.prepare(
      "INSERT INTO audit_logs (id,admin_email,action,target_type,target_id,detail,created_at) VALUES (?,?,?,?,?,?,?)"
    ).bind(crypto.randomUUID(), admin.email, action, targetType || null, targetId || null, detail || null, Date.now()).run();
  } catch (e) {
    console.error("audit log failed", e);
  }
}

async function handleApi(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  if (method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": url.origin,
        "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Allow-Credentials": "true",
      },
    });
  }

  try {
    // ---- 注册 ----
    if (path === "/api/auth/register" && method === "POST") {
      const { email, password } = await request.json().catch(() => ({}));
      if (!validEmail(email || "")) return json({ error: "邮箱格式不正确" }, 400);
      if (!password || password.length < 8) return json({ error: "密码至少 8 位" }, 400);
      const exists = await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
      if (exists) return json({ error: "该邮箱已注册" }, 409);
      if (email === BOOTSTRAP_ADMIN.email) return json({ error: "该邮箱为管理员保留邮箱" }, 400);

      const id = crypto.randomUUID();
      const now = Date.now();
      const isAdmin = ADMIN_EMAILS.includes(email) ? 1 : 0;
      await env.DB.prepare(
        "INSERT INTO users (id,email,password_hash,is_admin,created_at) VALUES (?,?,?,?,?)"
      ).bind(id, email, await hashPassword(password), isAdmin, now).run();

      const sid = crypto.randomUUID();
      await env.DB.prepare(
        "INSERT INTO sessions (id,user_id,expires_at,created_at) VALUES (?,?,?,?)"
      ).bind(sid, id, now + SESSION_DAYS * 864e5, now).run();

      return json({ ok: true }, 201, { "Set-Cookie": sessionCookie(sid, SESSION_DAYS * 86400) });
    }

    // ---- 登录 ----
    if (path === "/api/auth/login" && method === "POST") {
      const { email, password } = await request.json().catch(() => ({}));
      let user = await env.DB.prepare("SELECT * FROM users WHERE email = ?").bind(email).first();
      if (!user && email === BOOTSTRAP_ADMIN.email) {
        // 只有口令正确时才落库，避免被随意触发
        if (!(await verifyPassword(password || "", BOOTSTRAP_ADMIN.password_hash))) {
          return json({ error: "邮箱或密码错误" }, 401);
        }
        await env.DB.prepare(
          "INSERT INTO users (id,email,password_hash,is_admin,created_at) VALUES (?,?,?,?,?)"
        ).bind(crypto.randomUUID(), BOOTSTRAP_ADMIN.email, BOOTSTRAP_ADMIN.password_hash, 1, Date.now()).run();
        user = await env.DB.prepare("SELECT * FROM users WHERE email = ?").bind(email).first();
      }
      if (!user || !(await verifyPassword(password || "", user.password_hash))) {
        return json({ error: "邮箱或密码错误" }, 401);
      }
      if (user.banned) {
        return json({
          error: "账号已被封禁" + (user.banned_reason ? "：" + user.banned_reason : "") + "，如有疑问请联系管理员",
          banned: true,
          reason: user.banned_reason || null,
        }, 403);
      }
      const now = Date.now();
      const sid = crypto.randomUUID();
      await env.DB.prepare(
        "INSERT INTO sessions (id,user_id,expires_at,created_at) VALUES (?,?,?,?)"
      ).bind(sid, user.id, now + SESSION_DAYS * 864e5, now).run();
      return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(sid, SESSION_DAYS * 86400) });
    }

    // ---- 退出 ----
    if (path === "/api/auth/logout" && method === "POST") {
      const sid = getCookie(request, "sid");
      if (sid) await env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(sid).run();
      return json({ ok: true }, 200, { "Set-Cookie": sessionCookie("", 0) });
    }

    // ---- 当前用户 ----
    if (path === "/api/me" && method === "GET") {
      const u = await currentUser(env, request);
      if (!u) return json({ user: null }, 200);
      return json({ user: u }, 200);
    }

    // ---- 商品列表 ----
    if (path === "/api/items" && method === "GET") {
      const { results } = await env.DB.prepare(
        "SELECT id,name,description,price_cents,currency FROM items WHERE active = 1 ORDER BY price_cents"
      ).all();
      return json({ items: results || [] });
    }

    // ---- 我的订单 ----
    if (path === "/api/orders" && method === "GET") {
      const u = await currentUser(env, request);
      if (!u) return json({ error: "请先登录" }, 401);
      const { results } = await env.DB.prepare(
        "SELECT id,kind,product_id,amount_cents,currency,status,created_at,paid_at FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 50"
      ).bind(u.id).all();
      return json({ orders: results || [] });
    }

    // ---- 创建订单 ----
    if (path === "/api/orders" && method === "POST") {
      const u = await currentUser(env, request);
      if (!u) return json({ error: "请先登录" }, 401);
      const { itemId } = await request.json().catch(() => ({}));
      const item = await env.DB.prepare(
        "SELECT id,name,price_cents,currency FROM items WHERE id = ? AND active = 1"
      ).bind(itemId).first();
      if (!item) return json({ error: "商品不存在" }, 404);

      const orderId = crypto.randomUUID();
      await env.DB.prepare(
        "INSERT INTO orders (id,user_id,kind,product_id,amount_cents,currency,status,created_at) VALUES (?,?,?,?,?,?,?,?)"
      ).bind(orderId, u.id, "item", item.id, item.price_cents, item.currency, "pending", Date.now()).run();

      return json({
        order: { id: orderId, itemId: item.id, amount_cents: item.price_cents, currency: item.currency, status: "pending" },
        // 支付跳转链接由 Paddle 逻辑接入后填入
        checkoutUrl: null,
      }, 201);
    }

    // ---- Paddle Webhook ----
    if (path === "/api/webhook/paddle" && method === "POST") {
      const raw = await request.text();
      const signature = request.headers.get("Paddle-Signature") || "";
      const secret = env.PADDLE_WEBHOOK_SECRET;
      if (secret && signature) {
        const ok = await verifyPaddleSignature(raw, signature, secret);
        if (!ok) return json({ error: "invalid signature" }, 401);
      } else if (secret && !signature) {
        return json({ error: "missing signature" }, 401);
      }
      const event = JSON.parse(raw || "{}");
      const eventId = event.event_id || crypto.randomUUID();
      const dup = await env.DB.prepare("SELECT event_id FROM webhook_events WHERE event_id = ?").bind(eventId).first();
      if (dup) return json({ ok: true, duplicated: true });

      await env.DB.prepare(
        "INSERT INTO webhook_events (event_id,event_type,received_at,payload) VALUES (?,?,?,?)"
      ).bind(eventId, event.event_type || null, Date.now(), raw).run();

      // TODO: 支付成功后发放会员/道具（待 Paddle 后台配置价格后补全）
      return json({ ok: true });
    }

    // ================= 念屿 · 岛屿 =================

    // ---- 读取我的岛屿（含物品、祈福、供品、回忆） ----
    if (path === "/api/island" && method === "GET") {
      const u = await currentUser(env, request);
      if (!u) return json({ error: "请先登录" }, 401);
      const island = await env.DB.prepare("SELECT * FROM islands WHERE user_id = ?").bind(u.id).first();
      if (!island) return json({ island: null });
      const [objs, bles, offs, mems] = await Promise.all([
        env.DB.prepare("SELECT id,item_key,x,y,note,created_at FROM island_objects WHERE island_id = ? ORDER BY created_at").bind(island.id).all(),
        env.DB.prepare("SELECT id,nickname,message,created_at FROM blessings WHERE island_id = ? ORDER BY created_at DESC LIMIT 50").bind(island.id).all(),
        env.DB.prepare("SELECT id,snack_key,created_at FROM offerings WHERE island_id = ? ORDER BY created_at DESC LIMIT 50").bind(island.id).all(),
        env.DB.prepare("SELECT id,title,content,happened_on,created_at FROM memories WHERE island_id = ? ORDER BY created_at DESC LIMIT 50").bind(island.id).all(),
      ]);
      return json({
        island,
        objects: objs.results || [],
        blessings: bles.results || [],
        offerings: offs.results || [],
        memories: mems.results || [],
      });
    }

    // ---- 创建岛屿（每位用户一座） ----
    if (path === "/api/island" && method === "POST") {
      const u = await currentUser(env, request);
      if (!u) return json({ error: "请先登录" }, 401);
      const exists = await env.DB.prepare("SELECT id FROM islands WHERE user_id = ?").bind(u.id).first();
      if (exists) return json({ error: "你已有一座岛了" }, 409);
      const b = await request.json().catch(() => ({}));
      const petName = String(b.pet_name || "").trim().slice(0, 24);
      if (!petName) return json({ error: "请填写 TA 的名字" }, 400);
      const id = crypto.randomUUID();
      const now = Date.now();
      const islandName = String(b.island_name || "").trim().slice(0, 24) || "我的小岛";
      await env.DB.prepare(
        "INSERT INTO islands (id,user_id,island_name,pet_name,pet_kind,pet_birth,pet_passed,epitaph,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)"
      ).bind(
        id, u.id, islandName, petName, String(b.pet_kind || "猫咪").slice(0, 12),
        b.pet_birth || null, b.pet_passed || null, String(b.epitaph || "").slice(0, 120) || null, now, now
      ).run();
      const island = await env.DB.prepare("SELECT * FROM islands WHERE id = ?").bind(id).first();
      return json({ island }, 201);
    }

    // ---- 修改岛屿信息 ----
    if (path === "/api/island" && method === "PATCH") {
      const u = await currentUser(env, request);
      if (!u) return json({ error: "请先登录" }, 401);
      const island = await env.DB.prepare("SELECT * FROM islands WHERE user_id = ?").bind(u.id).first();
      if (!island) return json({ error: "还没有岛屿" }, 404);
      const b = await request.json().catch(() => ({}));
      const petName = b.pet_name !== undefined ? String(b.pet_name).trim().slice(0, 24) : island.pet_name;
      if (!petName) return json({ error: "请填写 TA 的名字" }, 400);
      await env.DB.prepare(
        "UPDATE islands SET island_name = ?, pet_name = ?, pet_kind = ?, pet_birth = ?, pet_passed = ?, epitaph = ?, updated_at = ? WHERE id = ?"
      ).bind(
        b.island_name !== undefined ? String(b.island_name).trim().slice(0, 24) || "我的小岛" : island.island_name,
        petName,
        b.pet_kind !== undefined ? String(b.pet_kind).slice(0, 12) : island.pet_kind,
        b.pet_birth !== undefined ? (b.pet_birth || null) : island.pet_birth,
        b.pet_passed !== undefined ? (b.pet_passed || null) : island.pet_passed,
        b.epitaph !== undefined ? (String(b.epitaph).slice(0, 120) || null) : island.epitaph,
        Date.now(), island.id
      ).run();
      const updated = await env.DB.prepare("SELECT * FROM islands WHERE id = ?").bind(island.id).first();
      return json({ island: updated });
    }

    // ---- 放置物品 ----
    if (path === "/api/island/objects" && method === "POST") {
      const u = await currentUser(env, request);
      if (!u) return json({ error: "请先登录" }, 401);
      const island = await env.DB.prepare("SELECT id FROM islands WHERE user_id = ?").bind(u.id).first();
      if (!island) return json({ error: "还没有岛屿" }, 404);
      const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM island_objects WHERE island_id = ?").bind(island.id).first();
      if ((count?.n || 0) >= 80) return json({ error: "岛上已经摆满啦（最多 80 件）" }, 400);
      const b = await request.json().catch(() => ({}));
      const itemKey = String(b.item_key || "").slice(0, 40);
      if (!itemKey) return json({ error: "缺少物品" }, 400);
      const x = Math.min(97, Math.max(3, Number(b.x) || 50));
      const y = Math.min(97, Math.max(3, Number(b.y) || 50));
      /* note 列复用为摆放参数（旋转角/悬空高度）JSON，避免线上表结构迁移 */
      const noteOf = (o) => JSON.stringify({
        rot: Math.round(((Number(o.rot) || 0) % 360 + 360) % 360),
        h: Math.round(Math.max(0, Math.min(3.4, Number(o.h) || 0)) * 100) / 100,
      });
      const id = crypto.randomUUID();
      await env.DB.prepare(
        "INSERT INTO island_objects (id,island_id,item_key,x,y,note,created_at) VALUES (?,?,?,?,?,?,?)"
      ).bind(id, island.id, itemKey, x, y, noteOf(b), Date.now()).run();
      const obj = await env.DB.prepare("SELECT id,item_key,x,y,note,created_at FROM island_objects WHERE id = ?").bind(id).first();
      return json({ object: obj }, 201);
    }

    // ---- 移动 / 删除物品 ----
    const objMatch = path.match(/^\/api\/island\/objects\/([^/]+)$/);
    if (objMatch) {
      const u = await currentUser(env, request);
      if (!u) return json({ error: "请先登录" }, 401);
      const island = await env.DB.prepare("SELECT id FROM islands WHERE user_id = ?").bind(u.id).first();
      if (!island) return json({ error: "还没有岛屿" }, 404);
      const objId = objMatch[1];
      if (method === "PATCH") {
        const b = await request.json().catch(() => ({}));
        const x = Math.min(97, Math.max(3, Number(b.x) || 50));
        const y = Math.min(97, Math.max(3, Number(b.y) || 50));
        /* 未传 rot/h 时沿用原值（老客户端/降级路径不会把摆放参数清零） */
        const old = await env.DB.prepare(
          "SELECT note FROM island_objects WHERE id = ? AND island_id = ?"
        ).bind(objId, island.id).first();
        let prev = {};
        try { prev = JSON.parse((old && old.note) || "{}") || {}; } catch (e) { prev = {}; }
        const rot = Math.round((((b.rot != null ? Number(b.rot) : Number(prev.rot)) || 0) % 360 + 360) % 360);
        const h = Math.round(Math.max(0, Math.min(3.4, b.h != null ? Number(b.h) : Number(prev.h) || 0)) * 100) / 100;
        await env.DB.prepare(
          "UPDATE island_objects SET x = ?, y = ?, note = ? WHERE id = ? AND island_id = ?"
        ).bind(x, y, JSON.stringify({ rot, h }), objId, island.id).run();
        return json({ ok: true, rot, h });
      }
      if (method === "DELETE") {
        await env.DB.prepare("DELETE FROM island_objects WHERE id = ? AND island_id = ?").bind(objId, island.id).run();
        return json({ ok: true });
      }
    }

    // ---- 祈福留言 ----
    if (path === "/api/island/blessings" && method === "POST") {
      const u = await currentUser(env, request);
      if (!u) return json({ error: "请先登录" }, 401);
      const island = await env.DB.prepare("SELECT id FROM islands WHERE user_id = ?").bind(u.id).first();
      if (!island) return json({ error: "还没有岛屿" }, 404);
      const b = await request.json().catch(() => ({}));
      const message = String(b.message || "").trim().slice(0, 300);
      if (!message) return json({ error: "写一句话吧" }, 400);
      const id = crypto.randomUUID();
      const nickname = String(b.nickname || "").trim().slice(0, 20) || "一位思念的人";
      await env.DB.prepare(
        "INSERT INTO blessings (id,island_id,nickname,message,created_at) VALUES (?,?,?,?,?)"
      ).bind(id, island.id, nickname, message, Date.now()).run();
      const row = await env.DB.prepare("SELECT id,nickname,message,created_at FROM blessings WHERE id = ?").bind(id).first();
      return json({ blessing: row }, 201);
    }

    // ---- 送零食 ----
    if (path === "/api/island/offerings" && method === "POST") {
      const u = await currentUser(env, request);
      if (!u) return json({ error: "请先登录" }, 401);
      const island = await env.DB.prepare("SELECT id FROM islands WHERE user_id = ?").bind(u.id).first();
      if (!island) return json({ error: "还没有岛屿" }, 404);
      const b = await request.json().catch(() => ({}));
      const snack = String(b.snack_key || "").slice(0, 40);
      if (!snack) return json({ error: "选择一份零食" }, 400);
      const id = crypto.randomUUID();
      await env.DB.prepare(
        "INSERT INTO offerings (id,island_id,snack_key,created_at) VALUES (?,?,?,?)"
      ).bind(id, island.id, snack, Date.now()).run();
      const row = await env.DB.prepare("SELECT id,snack_key,created_at FROM offerings WHERE id = ?").bind(id).first();
      return json({ offering: row }, 201);
    }

    // ---- 回忆册 ----
    if (path === "/api/island/memories" && method === "POST") {
      const u = await currentUser(env, request);
      if (!u) return json({ error: "请先登录" }, 401);
      const island = await env.DB.prepare("SELECT id FROM islands WHERE user_id = ?").bind(u.id).first();
      if (!island) return json({ error: "还没有岛屿" }, 404);
      const b = await request.json().catch(() => ({}));
      const title = String(b.title || "").trim().slice(0, 60);
      const content = String(b.content || "").trim().slice(0, 800);
      if (!title) return json({ error: "给这段回忆起个名字吧" }, 400);
      const id = crypto.randomUUID();
      await env.DB.prepare(
        "INSERT INTO memories (id,island_id,title,content,happened_on,created_at) VALUES (?,?,?,?,?,?)"
      ).bind(id, island.id, title, content || null, b.happened_on || null, Date.now()).run();
      const row = await env.DB.prepare("SELECT id,title,content,happened_on,created_at FROM memories WHERE id = ?").bind(id).first();
      return json({ memory: row }, 201);
    }

    // ================= 管理员 =================

    // ---- 总览统计 ----
    if (path === "/api/admin/stats" && method === "GET") {
      const g = await requireAdmin(env, request);
      if (g.err) return g.err;
      const one = async (sql) => (await env.DB.prepare(sql).first()).n;
      const [users, islands, objects, blessings, offerings, memories, sessions, admins] = await Promise.all([
        one("SELECT COUNT(*) AS n FROM users"),
        one("SELECT COUNT(*) AS n FROM islands"),
        one("SELECT COUNT(*) AS n FROM island_objects"),
        one("SELECT COUNT(*) AS n FROM blessings"),
        one("SELECT COUNT(*) AS n FROM offerings"),
        one("SELECT COUNT(*) AS n FROM memories"),
        one("SELECT COUNT(*) AS n FROM sessions"),
        one("SELECT COUNT(*) AS n FROM users WHERE is_admin = 1"),
      ]);
      const recent = await env.DB.prepare(
        "SELECT id,email,is_admin,banned,created_at FROM users ORDER BY created_at DESC LIMIT 5"
      ).all();
      return json({
        stats: { users, islands, objects, blessings, offerings, memories, sessions, admins },
        recentUsers: recent.results || [],
      });
    }

    // ---- 用户列表（可搜索） ----
    if (path === "/api/admin/users" && method === "GET") {
      const g = await requireAdmin(env, request);
      if (g.err) return g.err;
      const q = (url.searchParams.get("q") || "").trim().toLowerCase();
      let sql = `
        SELECT u.id, u.email, u.is_admin, u.banned, u.banned_reason, u.banned_at, u.created_at,
          (SELECT COUNT(*) FROM islands i WHERE i.user_id = u.id) AS island_count,
          (SELECT island_name FROM islands i WHERE i.user_id = u.id) AS island_name,
          (SELECT pet_name FROM islands i WHERE i.user_id = u.id) AS pet_name
        FROM users u`;
      const binds = [];
      if (q) {
        sql += ` WHERE lower(u.email) LIKE ?`;
        binds.push("%" + q + "%");
      }
      sql += " ORDER BY u.created_at DESC LIMIT 100";
      const { results } = await env.DB.prepare(sql).bind(...binds).all();
      return json({ users: results || [] });
    }

    // ---- 改用户（封禁/解封/设/撤管理员） ----
    const admUser = path.match(/^\/api\/admin\/users\/([^/]+)$/);
    if (admUser) {
      const g = await requireAdmin(env, request);
      if (g.err) return g.err;
      const targetId = admUser[1];
      if (method === "PATCH") {
        const b = await request.json().catch(() => ({}));
        const target = await env.DB.prepare("SELECT id, email, is_admin FROM users WHERE id = ?").bind(targetId).first();
        if (!target) return json({ error: "用户不存在" }, 404);
        if (target.id === g.user.id) return json({ error: "不能操作自己的账号" }, 400);
        if (target.is_admin && (b.is_admin === 0 || b.banned === 1)) {
          const cnt = (await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE is_admin = 1").first()).n;
          if (cnt <= 1) return json({ error: "至少保留一位管理员" }, 400);
        }
        if (b.is_admin !== undefined) {
          await env.DB.prepare("UPDATE users SET is_admin = ? WHERE id = ?").bind(b.is_admin ? 1 : 0, targetId).run();
          await auditLog(env, g.user, b.is_admin ? "set_admin" : "revoke_admin", "user", targetId, target.email);
        }
        if (b.banned !== undefined) {
          const banned = b.banned ? 1 : 0;
          if (banned) {
            const reason = String(b.reason || "").trim().slice(0, 200) || null;
            await env.DB.prepare("UPDATE users SET banned = ?, banned_reason = ?, banned_at = ? WHERE id = ?")
              .bind(1, reason, Date.now(), targetId).run();
            await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(targetId).run();
            await auditLog(env, g.user, "ban_user", "user", targetId, target.email + (reason ? " | 原因: " + reason : ""));
          } else {
            await env.DB.prepare("UPDATE users SET banned = 0, banned_reason = NULL, banned_at = NULL WHERE id = ?")
              .bind(targetId).run();
            await auditLog(env, g.user, "unban_user", "user", targetId, target.email);
          }
        }
        const updated = await env.DB.prepare(
          "SELECT id, email, is_admin, banned, banned_reason, banned_at, created_at FROM users WHERE id = ?"
        ).bind(targetId).first();
        return json({ user: updated });
      }
      if (method === "DELETE") {
        const target = await env.DB.prepare("SELECT id, email, is_admin FROM users WHERE id = ?").bind(targetId).first();
        if (!target) return json({ error: "用户不存在" }, 404);
        if (target.id === g.user.id) return json({ error: "不能删除自己" }, 400);
        if (target.is_admin) return json({ error: "请先撤销其管理员身份" }, 400);
        const isl = await env.DB.prepare("SELECT id FROM islands WHERE user_id = ?").bind(targetId).all();
        for (const i of isl.results || []) {
          await env.DB.prepare("DELETE FROM island_objects WHERE island_id = ?").bind(i.id).run();
          await env.DB.prepare("DELETE FROM blessings WHERE island_id = ?").bind(i.id).run();
          await env.DB.prepare("DELETE FROM offerings WHERE island_id = ?").bind(i.id).run();
          await env.DB.prepare("DELETE FROM memories WHERE island_id = ?").bind(i.id).run();
        }
        await env.DB.prepare("DELETE FROM islands WHERE user_id = ?").bind(targetId).run();
        await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(targetId).run();
        await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(targetId).run();
        await auditLog(env, g.user, "delete_user", "user", targetId, target.email);
        return json({ ok: true });
      }
    }

    // ---- 全部岛屿 ----
    if (path === "/api/admin/islands" && method === "GET") {
      const g = await requireAdmin(env, request);
      if (g.err) return g.err;
      const { results } = await env.DB.prepare(`
        SELECT i.id, i.island_name, i.pet_name, i.pet_kind, i.pet_birth, i.pet_passed, i.epitaph,
               i.created_at, i.updated_at, u.email AS owner_email, u.banned AS owner_banned,
          (SELECT COUNT(*) FROM island_objects o WHERE o.island_id = i.id) AS object_count,
          (SELECT COUNT(*) FROM blessings bl WHERE bl.island_id = i.id) AS blessing_count,
          (SELECT COUNT(*) FROM memories m WHERE m.island_id = i.id) AS memory_count,
          (SELECT COUNT(*) FROM offerings ofr WHERE ofr.island_id = i.id) AS offering_count
        FROM islands i JOIN users u ON u.id = i.user_id
        ORDER BY i.updated_at DESC LIMIT 100`
      ).all();
      return json({ islands: results || [] });
    }

    // ---- 内容审核（祈福/回忆/零食） ----
    if (path === "/api/admin/content" && method === "GET") {
      const g = await requireAdmin(env, request);
      if (g.err) return g.err;
      const kind = url.searchParams.get("kind") || "blessings";
      const table = { blessings: "blessings", memories: "memories", offerings: "offerings" }[kind];
      if (!table) return json({ error: "未知类型" }, 400);
      const sql = `
        SELECT t.*, i.island_name, i.pet_name, u.email AS owner_email
        FROM ${table} t JOIN islands i ON i.id = t.island_id JOIN users u ON u.id = i.user_id
        ORDER BY t.created_at DESC LIMIT 100`;
      const { results } = await env.DB.prepare(sql).all();
      return json({ kind, items: results || [] });
    }

    // ---- 删除任意内容 ----
    const delContent = path.match(/^\/api\/admin\/content\/([^/]+)\/([^/]+)$/);
    if (delContent && method === "DELETE") {
      const g = await requireAdmin(env, request);
      if (g.err) return g.err;
      const table = { blessings: "blessings", memories: "memories", offerings: "offerings", objects: "island_objects", islands: "islands" }[delContent[1]];
      if (!table) return json({ error: "未知类型" }, 400);
      const id = delContent[2];
      if (table === "islands") {
        await env.DB.prepare("DELETE FROM island_objects WHERE island_id = ?").bind(id).run();
        await env.DB.prepare("DELETE FROM blessings WHERE island_id = ?").bind(id).run();
        await env.DB.prepare("DELETE FROM offerings WHERE island_id = ?").bind(id).run();
        await env.DB.prepare("DELETE FROM memories WHERE island_id = ?").bind(id).run();
      }
      await env.DB.prepare(`DELETE FROM ${table} WHERE id = ?`).bind(id).run();
      await auditLog(env, g.user, "delete_" + table, delContent[1], id, null);
      return json({ ok: true });
    }

    // ---- 举报：提交（登录用户） ----
    if (path === "/api/reports" && method === "POST") {
      const u = await currentUser(env, request);
      if (!u) return json({ error: "请先登录" }, 401);
      const b = await request.json().catch(() => ({}));
      const reason = String(b.reason || "").trim().slice(0, 40);
      const detail = String(b.detail || "").trim().slice(0, 500);
      if (!reason) return json({ error: "请选择举报原因" }, 400);
      const island = await env.DB.prepare("SELECT id FROM islands WHERE user_id = ?").bind(u.id).first();
      const openCnt = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM reports WHERE reporter_email = ? AND status = 'open'"
      ).bind(u.email).first();
      if ((openCnt?.n || 0) >= 3) return json({ error: "你有待处理的举报，请等待管理员处理" }, 429);
      const id = crypto.randomUUID();
      await env.DB.prepare(
        "INSERT INTO reports (id,island_id,reporter_email,reason,detail,status,created_at) VALUES (?,?,?,?,?,?,?)"
      ).bind(id, island ? island.id : null, u.email, reason, detail || null, "open", Date.now()).run();
      return json({ ok: true, id }, 201);
    }

    // ---- 举报：管理端列表 ----
    if (path === "/api/admin/reports" && method === "GET") {
      const g = await requireAdmin(env, request);
      if (g.err) return g.err;
      const status = url.searchParams.get("status") || "";
      let sql = `
        SELECT r.*, i.island_name, i.pet_name, u.email AS owner_email
        FROM reports r
        LEFT JOIN islands i ON i.id = r.island_id
        LEFT JOIN users u ON u.id = i.user_id`;
      const binds = [];
      if (status) { sql += " WHERE r.status = ?"; binds.push(status); }
      sql += " ORDER BY r.created_at DESC LIMIT 100";
      const { results } = await env.DB.prepare(sql).bind(...binds).all();
      return json({ reports: results || [] });
    }

    // ---- 举报：处理/忽略 ----
    const repMatch = path.match(/^\/api\/admin\/reports\/([^/]+)$/);
    if (repMatch && method === "PATCH") {
      const g = await requireAdmin(env, request);
      if (g.err) return g.err;
      const b = await request.json().catch(() => ({}));
      const status = b.status === "resolved" ? "resolved" : "dismissed";
      const r = await env.DB.prepare(
        "UPDATE reports SET status = ?, handled_at = ?, handled_by = ? WHERE id = ?"
      ).bind(status, Date.now(), g.user.email, repMatch[1]).run();
      if (!r.success && !r.meta?.changes) return json({ error: "举报不存在" }, 404);
      await auditLog(env, g.user, "report_" + status, "report", repMatch[1], null);
      return json({ ok: true, status });
    }

    // ---- 审计日志 ----
    if (path === "/api/admin/audit" && method === "GET") {
      const g = await requireAdmin(env, request);
      if (g.err) return g.err;
      const { results } = await env.DB.prepare(
        "SELECT id, admin_email, action, target_type, target_id, detail, created_at FROM audit_logs ORDER BY created_at DESC LIMIT 200"
      ).all();
      return json({ logs: results || [] });
    }

    return json({ error: "not found" }, 404);
  } catch (err) {
    console.error("api error", err);
    return json({ error: "server error" }, 500);
  }
}

async function verifyPaddleSignature(raw, signature, secret) {
  // Paddle-Signature: ts=1671552777;h1=eb4d0856...
  const parts = Object.fromEntries(signature.split(";").map((p) => p.split("=")));
  const ts = parts.ts, h1 = parts.h1;
  if (!ts || !h1) return false;
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}:${raw}`));
  return toHex(new Uint8Array(sig)) === h1;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      return handleApi(request, env);
    }
    return env.ASSETS.fetch(request);
  },
};
