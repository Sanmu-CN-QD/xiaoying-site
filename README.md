# 念屿 · Nianyu

给去世的毛孩子留一座岛。

为失去宠物的你，提供一个可以安放思念的地方：亲手布置一座小岛，种一棵树、立一块碑、数一颗星，写下一句话、送一份零食、放进一页回忆。

## 页面

| 文件 | 说明 |
|---|---|
| `index.html` | 首页：品牌故事与入口 |
| `island.html` | 我的岛屿（核心互动页） |
| `login.html` / `register.html` | 登录 / 注册 |
| `style.css` | 设计系统（夜空 + 暖金） |
| `app.js` | 导航登录态、toast、API 封装 |
| `island.js` | 岛屿交互（物品、拖拽、祈福、零食、回忆册） |
| `_worker.js` | Cloudflare Pages 后端（`/api/*`） |

## 后端接口（`_worker.js`）

- `GET  /api/island` — 我的岛屿（含物品、祈福、零食、回忆）
- `POST /api/island` — 创建岛屿（每位用户一座）
- `PATCH /api/island` — 修改岛屿/宠物信息
- `POST /api/island/objects` / `PATCH` `DELETE /api/island/objects/{id}` — 放置、移动、移除物品
- `POST /api/island/blessings` — 祈福留言
- `POST /api/island/offerings` — 送零食
- `POST /api/island/memories` — 回忆册

## 数据表（Cloudflare D1）

`islands`、`island_objects`、`blessings`、`offerings`、`memories`，以及原有的 `users`、`sessions`。

## 部署

`git push origin main` 后：
- GitHub Pages 自动部署（Actions）
- Cloudflare Pages 项目 `xiaoying-site-git` 自动构建（绑定 D1 变量名 `DB`）
