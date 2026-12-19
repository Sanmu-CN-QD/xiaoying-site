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
    `SELECT u.id, u.email, u.membership_tier, u.membership_expires_at, u.credits, u.created_at
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.id = ? AND s.expires_at > ?`
  ).bind(sid, Date.now()).first();
  return row || null;
}

const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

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

      const id = crypto.randomUUID();
      const now = Date.now();
      await env.DB.prepare(
        "INSERT INTO users (id,email,password_hash,created_at) VALUES (?,?,?,?)"
      ).bind(id, email, await hashPassword(password), now).run();

      const sid = crypto.randomUUID();
      await env.DB.prepare(
        "INSERT INTO sessions (id,user_id,expires_at,created_at) VALUES (?,?,?,?)"
      ).bind(sid, id, now + SESSION_DAYS * 864e5, now).run();

      return json({ ok: true }, 201, { "Set-Cookie": sessionCookie(sid, SESSION_DAYS * 86400) });
    }

    // ---- 登录 ----
    if (path === "/api/auth/login" && method === "POST") {
      const { email, password } = await request.json().catch(() => ({}));
      const user = await env.DB.prepare("SELECT * FROM users WHERE email = ?").bind(email).first();
      if (!user || !(await verifyPassword(password || "", user.password_hash))) {
        return json({ error: "邮箱或密码错误" }, 401);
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
      const id = crypto.randomUUID();
      await env.DB.prepare(
        "INSERT INTO island_objects (id,island_id,item_key,x,y,note,created_at) VALUES (?,?,?,?,?,?,?)"
      ).bind(id, island.id, itemKey, x, y, String(b.note || "").slice(0, 80) || null, Date.now()).run();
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
        await env.DB.prepare(
          "UPDATE island_objects SET x = ?, y = ? WHERE id = ? AND island_id = ?"
        ).bind(x, y, objId, island.id).run();
        return json({ ok: true });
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
