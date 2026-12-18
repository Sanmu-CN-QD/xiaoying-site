# xiaoying-site

一个零依赖的静态站点，可直接通过 **GitHub Pages** 与 **Vercel** 访问。

## 目录结构

```
xiaoying-site/
├── index.html                     # 首页（唯一页面，内容可直接改）
├── style.css                      # 样式：响应式 + 深色模式
├── script.js                      # 主题切换、滚动动画、数字滚动
├── .github/workflows/deploy-pages.yml  # GitHub Pages 自动部署
├── vercel.json                    # Vercel 路由与缓存头
├── .nojekyll                      # 告诉 Pages 不要走 Jekyll
└── .gitignore
```

## 本地预览

直接双击 `index.html` 用浏览器打开即可，或用任意静态服务器：

```bash
python -m http.server 5500
```

## GitHub Pages

推送到 `main` 分支后，工作流会自动构建并部署。首次需要在仓库页面操作一次：

1. 打开仓库 **Settings → Pages**
2. **Build and deployment → Source** 选择 **GitHub Actions**
3. 回到 **Actions** 页，确认 `Deploy to GitHub Pages` 工作流已运行完成
4. 访问地址：`https://<用户名>.github.io/xiaoying-site/`

> 若后续想用自定义域名，在仓库 Settings → Pages → Custom domain 填写，并在仓库根目录添加 `CNAME` 文件，内容为域名本身。

## Vercel

1. 打开 https://vercel.com/new ，选择 **Import Git Repository**
2. 选中 `xiaoying-site` 仓库
3. Framework Preset 选 **Other**，Build Command 与 Output Directory 保持默认（纯静态无需构建）
4. 点击 **Deploy**，完成后会得到 `https://<项目名>.vercel.app`

Vercel 会自动识别 `vercel.json` 中的缓存头与路由配置。

## 修改内容

- 文字：直接编辑 `index.html`
- 配色：修改 `style.css` 顶部 `:root` 与 `[data-theme="dark"]` 中的变量
- 项目卡片：复制 `index.html` 中 `<article class="card">` 块即可新增
