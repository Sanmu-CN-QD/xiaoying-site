/* 念屿 · 3D 天空之岛（写实版）· three.js r150 · vendor/three.min.js */
(function () {
  if (typeof THREE === "undefined") return;

  const R = 5.2;
  const ISLAND_R = 7.6;
  const EMOJI_SCALE = 0.74;
  const GROUND_Y = 0;
  const SUN_DIR = new THREE.Vector3(-0.42, 0.62, 0.66).normalize();
  const POND = { x: -3.28, z: -0.10, rx: 1.74, rz: 1.42 };
  /* 道具可摆放范围（岛屿轮廓半径的比例）：可用 init 的 propBounds 或 setPropBounds 覆盖 */
  const PROP_BOUNDS = { tree: 0.91, house: 0.87, pond: 0.72 };
  /* 房子/树的大小倍率（1 = 默认大小）：可用 setPropScale 调整，立即生效 */
  const PROP_SCALE = { tree: 1.0, house: 1.0 };
  const PROP_SCALE_SEEN = {};
  function propScale(kind) {
    const v = Number(PROP_SCALE[kind]);
    return Number.isFinite(v) ? Math.max(0.3, Math.min(2.2, v)) : 1.0;
  }
  function propBound(kind) {
    const v = Number(PROP_BOUNDS[kind]);
    return Number.isFinite(v) ? Math.max(0.05, Math.min(1.0, v)) : 0.9;
  }

  let renderer, scene, camera, clock, canvas, stageEl;
  let islandRoot, objectsRoot, cloudGroup, skyMesh, sunLight;
  let pondMat = null, fallMat = null;
  const grassU = [];
  const floaters = [];
  const mists = [];
  const extraMats = [];
  const birds = [];
  const sprites = new Map();
  /* 可拖动/旋转的实体道具（树、房子、池水） */
  const props = [];
  const disposables = [];
  const TEX = {};
  let shadowTex = null;
  let raycaster, ndc;
  let camTheta = -1.18, camPhi = 1.34, camDist = 22.5;
  let drag = null, rotating = null, pmove = null;
  /* 当前选中的道具（点一下树/房子选中，用于单独调大小） */
  const SEL_MIN = 0.3, SEL_MAX = 2.2;
  let selProp = null, selRing = null;
  let opts = {};
  let animId = 0, lastFrame = 0, fallbackTimer = 0;

  /* ---------- 固定种子随机 ---------- */
  let _seed = 20241219;
  function rnd() { _seed = (_seed * 1664525 + 1013904223) >>> 0; return _seed / 4294967296; }
  function rr(a, b) { return a + rnd() * (b - a); }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function sstep(a, b, x) { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }

  /* ---------- 噪声 ---------- */
  function h2(x, y) {
    let n = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263);
    n = Math.imul(n ^ (n >> 13), 1274126177);
    return ((n ^ (n >> 16)) >>> 0) / 4294967295;
  }
  function vnoise(x, y) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = h2(xi, yi), b = h2(xi + 1, yi), c = h2(xi, yi + 1), d = h2(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  function fbm(x, y, oct) {
    let s = 0, amp = 0.5, f = 1, n = 0;
    for (let i = 0; i < oct; i++) { s += vnoise(x * f, y * f) * amp; n += amp; amp *= 0.5; f *= 2; }
    return s / n;
  }
  function md(n, p) { return ((n % p) + p) % p; }
  function vnoiseP(x, y, px, py) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = h2(md(xi, px), md(yi, py)), b = h2(md(xi + 1, px), md(yi, py));
    const c = h2(md(xi, px), md(yi + 1, py)), d = h2(md(xi + 1, px), md(yi + 1, py));
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  function fbmP(x, y, oct, px, py) {
    let s = 0, amp = 0.5, f = 1, n = 0;
    for (let i = 0; i < oct; i++) { s += vnoiseP(x * f, y * f, px * f, py * f) * amp; n += amp; amp *= 0.5; f *= 2; }
    return s / n;
  }

  /* ---------- 岛屿轮廓与地表高度 ---------- */
  function outline(a) {
    return 1 + 0.048 * Math.sin(3 * a + 0.9) + 0.03 * Math.sin(5 * a + 2.1)
      + 0.019 * Math.sin(9 * a + 4.4) + 0.012 * Math.sin(14 * a + 1.1);
  }
  function edgeRadius(a) { return ISLAND_R * outline(a); }
  /* 溪流：从池塘左缘流到崖唇（瀑布入口） */
  function streamSide(x) {
    const x0 = POND.x - POND.rx + 0.15, x1 = STREAM_X_END;
    if (x > x0 || x < x1) return 0;
    const t = (x0 - x) / (x0 - x1);
    /* 末端收成漏斗状吐口，衔接瀑布 */
    /* 池口处很细 → 中段渐宽 → 崖唇漏斗收口（原来全程等宽，在草地中挖出一个矩形坑） */
    const grow = sstep(0.0, 0.55, t);
    return (0.24 + 0.34 * grow) * (1 - 0.12 * t * t * t);
  }
  function streamCenter(x) {
    const x0 = POND.x - POND.rx + 0.15, x1 = STREAM_X_END;
    const t = clamp((x0 - x) / (x0 - x1), 0, 1);
    return 0.22 * Math.sin(t * 3.6 + 0.4) * (0.35 + 0.65 * t);
  }
  function streamMask(x, z) {
    const hw = streamSide(x);
    const x0 = POND.x - POND.rx + 0.15;
    if (x > x0) {
      /* 池塘内部：把水口向池内延伸一小段，避免水与池之间隔一道草坡 */
      const xin = POND.x - POND.rx * 0.42;
      if (x < xin) return 0;
      const hw0 = streamSide(x0), d0 = Math.abs(z - streamCenter(x0));
      const fade = 1 - sstep(x0, xin, x);
      return (1 - sstep(hw0 * 1.10, hw0 * 1.62, d0)) * fade;
    }
    if (hw <= 0) return 0;
    const d = Math.abs(z - streamCenter(x));
    /* 槽宽略大于水面（0.92·hw），保证水面不会被草坡盖住 */
    /* 槽要比水面宽一圈（网格格距 ~0.2，太窄就采不到槽底 → 草皮顶出水面） */
    return 1 - sstep(hw * 1.10, hw * 1.62, d);
  }
  /* 溪流末端 x（崖唇，瀑布入口） */
  const STREAM_X_END = -7.17;
    /* 地表基面（不含溪槽）：池盆 → 草地 */
  function baseH(x, z) {
    const r = Math.hypot(x, z);
    const a = Math.atan2(z, x);
    const rn = r / edgeRadius(a);
    let h = -0.62 * sstep(0.62, 1.0, rn) * sstep(0.62, 1.0, rn);
    h += (fbm(x * 0.42 + 11, z * 0.42 + 7, 3) - 0.5) * 0.034 * (1 - sstep(0.55, 0.95, rn));
    /* 池盆要到 pd≈1.0 才收到水面以下，否则池水只露出中间一半、与溪流断开 */
    const pd = Math.hypot((x - POND.x) / POND.rx, (z - POND.z) / POND.rz);
    const k = 1 - sstep(0.86, 1.10, pd);
    let b = h * (1 - k) + (-0.36) * k;
    /* 溪谷：池缘以外，沿溪道两侧把地形顺坡拉向溪床 */
    if (x < POND.x && x > STREAM_X_END - 0.4) {
      /* 注意方向：x 越小越靠崖外。池缘处 0，向外 1（原来参数写反，整条溪道恒为 0，
         溪谷从未生效，溪水被两侧草坡整个挡住，只露出零星几段「水洼」）。 */
      const out = sstep(POND.x - POND.rx + 0.10, POND.x - POND.rx - 0.80, x);
      if (out > 0) {
        const d = Math.abs(z - streamCenter(x));
        const vw = (1 - sstep(0.22, 1.05, d)) * out;
        if (vw > 0) b = b * (1 - vw) + streamBed(x) * vw;
      }
    }
    return b;
  }
  /* 溪床高程：从池缘 (-0.10) 单调降到崖唇 (-0.52)。
     它既是水面基准，也是"溪谷"的地形基准——地形要顺着它下凹，
     否则水面会浮在更高的草地上，看上去像一块贴上去的水洼。 */
  function streamBed(x) {
    const x0 = POND.x - POND.rx + 0.15, x1 = STREAM_X_END;
    const t = clamp((x0 - x) / (x0 - x1), 0, 1.4);
    return -0.10 - 0.42 * t;
  }
  /* 溪流水面高程：贴着溪床，略高于床面 */
  function streamY(x) { return streamBed(x) + 0.050; }
  function groundH(x, z) {
    const b = baseH(x, z);
    const sm = streamMask(x, z);
    if (sm <= 0) return b;
    /* 溪槽：仅浅浅下挖 0.055，形成两岸的草埂 */
    return b * (1 - sm) + (streamY(x) - 0.055) * sm;
  }
/* ---------- 程序化无缝纹理（albedo + bump） ---------- */
  function texFromSampler(size, sampler) {
    const c = document.createElement("canvas"); c.width = c.height = size;
    const ctx = c.getContext("2d");
    const img = ctx.createImageData(size, size), d = img.data;
    const cb = document.createElement("canvas"); cb.width = cb.height = size;
    const bctx = cb.getContext("2d");
    const bimg = bctx.createImageData(size, size), bd = bimg.data;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const s = sampler(x / size, y / size);
        const i = (y * size + x) * 4;
        d[i] = clamp(s[0], 0, 255); d[i + 1] = clamp(s[1], 0, 255); d[i + 2] = clamp(s[2], 0, 255); d[i + 3] = 255;
        const hh = clamp(s[3], 0, 1) * 255;
        bd[i] = bd[i + 1] = bd[i + 2] = hh; bd[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    bctx.putImageData(bimg, 0, 0);
    const map = new THREE.CanvasTexture(c);
    map.encoding = THREE.sRGBEncoding;
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.anisotropy = 8;
    const bump = new THREE.CanvasTexture(cb);
    bump.wrapS = bump.wrapT = THREE.RepeatWrapping;
    bump.anisotropy = 8;
    disposables.push(map, bump);
    /* 调试钩子：仅在显式开启 ?rkdebug=1 时导出岩壁贴图，默认不挂到 window 上 */
    if (size === 1024 && /[?&]rkdebug=1/.test(location.search)) { window.__rkMap = c.toDataURL("image/png"); window.__rkBump = cb.toDataURL("image/png"); }
    return { map, bump };
  }

  function buildTextures() {
    /* 草地：灰绿底 + 大尺度深浅斑 + 枯黄 + 细碎噪点（降低饱和度） */
    TEX.grass = texFromSampler(256, (u, v) => {
      /* 草地：跨图的柔和明暗斑 + 簇状草尖。
         原来用 128 格白噪声画草尖，贴图平铺 3~4 次后正好落到屏幕像素尺度 → 走样成
         一列列短竖线（"针织纹/麻布"）。改为 3~4 格的低频簇 + 6 格小团，
         再叠一点点像素级噪声当颗粒，肉眼只剩"一簇簇草"而不是网格。 */
      const big = fbmP(u * 2 + 1, v * 2 + 5, 4, 2, 2);
      const patch = fbmP(u * 1 + 9, v * 1 + 4, 3, 1, 1);
      const clump = fbmP(u * 4 + 3, v * 4 + 8, 3, 4, 4);
      const tuft = fbmP(u * 8 + 21, v * 8 + 13, 2, 8, 8);
      /* 像素级颗粒：幅度很小，只用来打散 8 级色阶的平坦感（不会在缩小时走样） */
      const sp = (h2(Math.floor(u * 256), Math.floor(v * 256)) - 0.5) * 2;
      const t = big * 0.50 + patch * 0.50;
      const speck = h2(Math.floor(u * 150) % 150, Math.floor(v * 150) % 150) - 0.5;
      const speck2 = h2(Math.floor(u * 74) % 74, Math.floor(v * 74) % 74) - 0.5;
      let t0 = (t - 0.5) * 50 + (clump - 0.5) * 30 + (tuft - 0.5) * 22 + sp * 7.0 + speck * 11 + speck2 * 8;
      /* 枯黄斑只出现在 1~2 格低频上，避免满地碎黄点 */
      const dry = sstep(0.48, 0.84, patch) * 0.46;
      let r0 = 150 + t * 48 + t0 * 1.20, g0 = 148 + t * 42 + t0 * 1.00, b0 = 92 + t * 26 + t0 * 0.44;
      /* 簇顶受光偏黄绿、簇底偏墨绿：靠 clump 给出草的高低起伏感 */
      const lum = (clump - 0.5) * 10 + (tuft - 0.5) * 7;
      r0 += lum * 0.8 + dry * 34; g0 += lum * 0.95 + dry * 16; b0 += lum * 0.35 + dry * 6;
      const bump = 0.16 + clump * 0.42 + tuft * 0.34 + speck2 * 0.10 + speck * 0.08;
      return [r0, g0, b0, clamp(bump, 0, 1)];
    });
    TEX.leaf = texFromSampler(128, (u, v) => {
      /* 叶片：低频 2 格打底（不产生规则织纹）+ 白噪声细碎颗粒当受光点，
         凹凸起伏压小，避免树冠上出现"脑纹/指纹"式的卷曲花纹 */
      const n = fbmP(u * 2, v * 2, 4, 2, 2);
      const n2 = fbmP(u * 4 + 3, v * 4 + 1, 3, 4, 4);
      const g1 = h2(Math.floor(u * 110), Math.floor(v * 110));
      const g2 = h2(Math.floor(u * 46) % 46, Math.floor(v * 46) % 46);
      const leafDot = sstep(0.52, 0.94, g2);
      const k = 0.60 + n * 0.26 + (n2 - 0.5) * 0.34 + (g1 - 0.5) * 0.30 + leafDot * 0.34;
      return [206 * k, 228 * k, 190 * k, 0.30 + n * 0.18 + n2 * 0.14 + (g1 - 0.5) * 0.18 + leafDot * 0.26];
    });
    /* 周期性 Voronoi：返回 [最近格哈希, 最近距, 边界距(到格边距离)]。
       格内是常量 → 岩块断面；边界处边界距→0 → 裂隙线。 */
    function vorRock(u, v, N) {
      const x = u * N, y = v * N;
      const ci = Math.floor(x), cj = Math.floor(y);
      let d1 = 9, d2 = 9, id1 = 0, id2 = 0;
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          const gi = ci + di, gj = cj + dj;
          const wi = ((gi % N) + N) % N, wj = ((gj % N) + N) % N;
          const px = gi + 0.5 + (h2(wi * 1.71 + 3.1, wj * 2.37 + 5.7) - 0.5) * 0.92;
          const py = gj + 0.5 + (h2(wi * 3.13 + 7.3, wj * 1.29 + 1.9) - 0.5) * 0.92;
          const dx = px - x, dy = py - y;
          const d = Math.sqrt(dx * dx + dy * dy);
          const hv = h2(wi * 4.71 + 2.1, wj * 3.31 + 8.3);
          if (d < d1) { d2 = d1; id2 = id1; d1 = d; id1 = hv; }
          else if (d < d2) { d2 = d; id2 = hv; }
        }
      }
      return [id1, d1, d2 - d1, id2];
    }
    TEX.rock = texFromSampler(1024, (u, v) => {
      /* 天然灰质岩：多尺度 fbm 风化 + 竖向水渍 + 细砂粒。
         不用 Voronoi 块面：4.2 周平铺时单元只有 ~40px，读作刻上去的三角片。
         岩面的块感交给几何与顶点色，贴图只负责石材肌理。 */
      /* 花岗岩：整体均匀中灰，明暗差异小；细节来自细颗粒与中等尺度斑驳，
         不画闭合轮廓线（fbm 等值线会切出闭合斑块 -> 迷彩/等高线感）。 */
      /* 石块尺度 Voronoi：先做域扭曲打散六边形网格，再按 6x5 周期取块 */
      const wq1 = fbmP(u * 4 + 2, v * 4 + 7, 3, 4, 4) - 0.5;
      const wq2 = fbmP(u * 5 + 9, v * 3 + 3, 3, 5, 3) - 0.5;
      const uq = u + wq1 * 0.34, vq = v + wq2 * 0.34;
      const cellN = 6, cellM = 5;
      let d1 = 9.0, d2 = 9.0, cid = 0.0;
      const cix = Math.floor(uq * cellN), ciy = Math.floor(vq * cellM);
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          const gx = (cix + ox + cellN) % cellN, gy = (ciy + oy + cellM) % cellM;
          const jx = h2(gx * 5.3 + 1.7, gy * 7.1 + 3.3), jy = h2(gx * 9.1 + 4.4, gy * 2.7 + 8.8);
          const fxp = (cix + ox + 0.5 + (jx - 0.5) * 0.95) / cellN - uq;
          const fyp = (ciy + oy + 0.5 + (jy - 0.5) * 0.95) / cellM - vq;
          const dd = Math.sqrt(fxp * fxp * 1.0 + fyp * fyp * 1.30);
          if (dd < d1) { d2 = d1; d1 = dd; cid = h2(gx * 3.7 + 6.1, gy * 4.9 + 2.2); }
          else if (dd < d2) { d2 = dd; }
        }
      }
      /* 块内轻微倾斜的明暗（按块哈希），块间 d2-d1 很小时压成凹缝 */
      const cellFace = (cid - 0.5) * 0.34;
      const seamBrk = sstep(0.34, 0.72, fbmP(u * 9 + 5, v * 9 + 1, 3, 9, 9));
      const cellSeam = (1 - sstep(0.010, 0.085, d2 - d1)) * (0.35 + 0.65 * seamBrk);
      const cellTilt = (d1 - 0.55) * 0.32;
      const wA = fbmP(u * 3, v * 3, 4, 3, 3);
      const wB = fbmP(u * 5, v * 5, 4, 5, 5);
      /* 高频项已降频：7 次 UV 平铺时，15~17 周期的细节每段网格不足 1 周期，
         会退化成斜向划痕状摩尔纹（拉丝金属感），故压到 8 周期以内 */
      /* Nyquist：7x2 平铺 + 46x120 网格下，每周期至少 2 段网格 → 周期数 ≤ 4。
         超过就会退化成斜向平行划痕（摩尔纹） */
      const wC = fbmP(u * 4, v * 4, 3, 4, 4);
      const sV = fbmP(u * 3, v * 5, 3, 3, 5);
      const gA = vnoiseP(u * 96, v * 96, 96, 96);
      const gB = vnoiseP(u * 180, v * 180, 180, 180);
      const grain = (gA - 0.5) * 0.56 + (gB - 0.5) * 0.44;
      const grainS = grain * 0.0;
      const sp1 = vnoiseP(u * 58 + 3.0, v * 58 + 7.0, 58, 58);
      const sp2 = vnoiseP(u * 118 + 1.0, v * 118 + 5.0, 118, 118);
      const speck = (sp1 - 0.5) * 0.55 + (sp2 - 0.5) * 0.45;
      /* 块缝线（Voronoi 边界）在崖面上读作等高线/龟裂纹，直接去掉；
         块面感交给 cellFace/cellTilt 的明暗 + 几何分面；
         斑驳交给 5 周期 wB（屏幕上约 14px 尺度，不会被网格欠采样） */
      /* 花岗岩：中灰底 + fbm 斑驳 + 细颗粒。块面明暗来自 Voronoi 的 cellFace（保留），
         但边界线 cellSeam 权重压到极低——它在崖面读作干裂缝线 */
      const F0 = 0.242;   /* fbmP 的实测中心（并非 0.5） */
      let tt = (wA - F0) * 0.030 + (wB - F0) * 0.045 + (wC - F0) * 0.040
             + (sV - F0) * 0.030;
      tt = 0.5 + 0.5 * Math.tanh(tt * 1.30);   /* 低频仅 ±0.05：避免云絮/大理石大花，底色接近均匀中灰 */
      tt = clamp(0.5 + (tt - 0.5) * 0.06 + grain * 0.20 + speck * 0.12, 0.0, 1.0);
      let base = 124 + tt * 40;
      const moss = sstep(0.80, 0.97, fbmP(u * 3 + 11, v * 3 + 5, 3, 3, 3)) * 0.5;
      const rc = base * 0.985, gc = base * 0.995, bc = base * 1.005;
      /* bump 走屏幕导数求法线扰动：高频项会被放大成斜纹/麻点，
         所以 bump 不含 grain/speck 颗粒，颗粒只留在 albedo */
      /* bump 走屏幕导数求法线扰动：去掉 cellFace 块阶跃（法线在块边突变 → 黑缝线），
         也不放高频颗粒（会被放大成斜纹）；只留 fbm 与块内连续渐变 cellTilt */
      const speckA = vnoiseP(u * 31 + 4.0, v * 31 + 9.0, 31, 31);
      const mB1 = vnoiseP(u * 11 + 2.0, v * 11 + 6.0, 11, 11);
      const mB2 = vnoiseP(u * 21 + 5.0, v * 21 + 1.0, 21, 21);
      const mB = (mB1 - 0.5) * 0.60 + (mB2 - 0.5) * 0.40;
      /* v558/v559 验证的花岗岩状态：bump = mB*0.04 + grain*0.05 */
      const bump = 0.5;
      return [rc - moss * 8, gc + moss * 1, bc - moss * 11, bump];
    });
    TEX.dirt = texFromSampler(128, (u, v) => {
      const P = 6;
      const n = fbmP(u * P, v * P, 4, P, P);
      const n2 = fbmP(u * P * 4, v * P * 4, 2, P * 4, P * 4);
      const k = 0.9 + (n - 0.5) * 0.5 + (n2 - 0.5) * 0.3;
      return [128 * k + 26, 94 * k + 18, 62 * k + 10, 0.3 + n * 0.4 + n2 * 0.3];
    });

    /* 树皮：竖向裂纹。u 沿管长、v 沿圆周（TubeGeometry 的 UV 约定），
       所以纹理脊必须以 v 为自变量、u 只做极低频的断续 → 真正的纵向树皮。 */
    TEX.bark = texFromSampler(128, (u, v) => {
      const n = fbmP(u * 4 + 1, v * 5 + 3, 3, 4, 5);
      const n2 = fbmP(u * 4 + 5, v * 9 + 1, 2, 4, 9);
      /* 纵向沟槽：沿树干长度 u 断续、随圆周 v 排布 6 条，并随高度轻微扭动 */
      const rib = Math.pow(Math.abs(Math.sin((v * 6 + n * 0.50 + u * 0.30) * 3.14159)), 0.62);
      const brk = sstep(0.34, 0.72, n);
      const deep = 1 - rib * rib;
      const k = 0.56 + rib * 0.34 * (0.40 + 0.60 * brk) + (n2 - 0.5) * 0.18;
      return [162 * k, 141 * k, 118 * k, 0.18 + rib * 0.46 * (0.38 + 0.62 * brk) + n2 * 0.20 - deep * 0.08];
    });

    /* 木墙：竖向木板。同样以 v 为"板缝方向"，u 只做低频断口 */
    TEX.wood = texFromSampler(128, (u, v) => {
      const n = fbmP(u * 2 + 2, v * 3 + 7, 3, 2, 3);
      const n2 = fbmP(u * 6 + 1, v * 2 + 4, 2, 6, 2);
      /* 木板缝：沿圆周 v 排 8 块板，沿高度 u 做断口错动 */
      const rib = Math.pow(Math.abs(Math.sin((v * 8 + n * 0.26) * 3.14159)), 0.42);
      const plank = sstep(0.30, 0.80, n2);          /* 板与板之间的断口 */
      const k = 0.68 + rib * 0.30 * (0.45 + 0.55 * plank) + (n2 - 0.5) * 0.16;
      return [206 * k, 176 * k, 140 * k, 0.22 + rib * 0.50 * (0.42 + 0.58 * plank) + n2 * 0.20];
    });
  }

  /* ---------- 天空 / 云 / 光照 ---------- */
  function buildSky() {
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: {
        topCol: { value: new THREE.Color(0x1e5cbe) },
        midCol: { value: new THREE.Color(0x62a3de) },
        horCol: { value: new THREE.Color(0xd8e8f4) },
        downCol: { value: new THREE.Color(0xe4edf4) },
        lowCol: { value: new THREE.Color(0x9fc2dd) },
        sunDir: { value: SUN_DIR.clone() },
      },
      vertexShader:
        "varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }",
      fragmentShader: [
        "varying vec3 vW;",
        "uniform vec3 topCol; uniform vec3 midCol; uniform vec3 horCol; uniform vec3 downCol; uniform vec3 lowCol; uniform vec3 sunDir;",
        "void main(){",
        "  vec3 d = normalize(vW);",
        "  float h = d.y;",
        "  /* 天顶→地平线（渐变区间下移，使平视时也能看到蓝天深度） */",
        "  vec3 c = mix(horCol, midCol, smoothstep(-0.10, 0.02, h));",
        "  c = mix(c, topCol, smoothstep(0.0, 0.30, h));",
        "  /* 地平线以下：先接云海亮白，再向深处转为淡蓝 */",
        "  c = mix(c, downCol, smoothstep(0.02, -0.14, h));",
        "  c = mix(c, lowCol, smoothstep(-0.12, -0.60, h));",
        "  /* 地平线附近一层薄雾亮带 */",
        "  c += vec3(1.0, 0.98, 0.94) * 0.06 * exp(-abs(h + 0.01) * 20.0);",
        "  float sd = max(dot(d, normalize(sunDir)), 0.0);",
        "  c += vec3(1.0, 0.96, 0.86) * pow(sd, 420.0) * 2.2;",
        "  c += vec3(1.0, 0.93, 0.80) * pow(sd, 6.0) * 0.18;",
        "  gl_FragColor = vec4(c, 1.0);",
        "}",
      ].join("\n"),
    });
    skyMesh = new THREE.Mesh(new THREE.SphereGeometry(420, 32, 20), mat);
    skyMesh.frustumCulled = false;
    scene.add(skyMesh);
    }
  /* 积云贴图：把云做成"密度场"——若干球团的密度相加（局部融合，不是各自完整的球），
     等值面给出圆润轮廓；法线由密度场梯度求出，据此做定向光照得到亮面/暗面。 */
  function cloudTexture(seed) {
    const size = 256;
    const c = document.createElement("canvas"); c.width = c.height = size;
    const g = c.getContext("2d");
    const img = g.createImageData(size, size), d = img.data;
    let s2 = seed * 7919;
    const rr2 = () => { s2 = (s2 * 9301 + 49297) % 233280; return s2 / 233280; };
    /* 云团：底排宽、向上收窄，形成积云轮廓 */
    const blobs = [];
    for (let i = 0; i < 3; i++) blobs.push({ x: 0.30 + i * 0.20 + (rr2() - 0.5) * 0.03, y: 0.58, r: 0.175 + rr2() * 0.03, w: 1.0 });
    for (let i = 0; i < 4; i++) blobs.push({ x: 0.27 + i * 0.155 + (rr2() - 0.5) * 0.04, y: 0.50 - rr2() * 0.03, r: 0.125 + rr2() * 0.03, w: 0.95 });
    for (let i = 0; i < 3; i++) blobs.push({ x: 0.40 + i * 0.10 + (rr2() - 0.5) * 0.04, y: 0.42 - rr2() * 0.04, r: 0.095 + rr2() * 0.03, w: 0.9 });
    blobs.push({ x: 0.50, y: 0.36 - rr2() * 0.03, r: 0.085 + rr2() * 0.02, w: 0.9 });

    /* 1) 预计算密度场（含域扰动与棉絮噪声） */
    const F = new Float32Array(size * size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const u = x / size, v = y / size;
        const wu = u + (fbm(u * 5 + seed, v * 5 + 3, 3) - 0.5) * 0.085;
        const wv = v + (fbm(u * 5 + 11, v * 5 + seed, 3) - 0.5) * 0.085;
        let f = 0;
        for (let k = 0; k < blobs.length; k++) {
          const bl = blobs[k];
          const dx = (wu - bl.x) / bl.r, dy = (wv - bl.y) * 1.18 / bl.r;
          const t = 1 - (dx * dx + dy * dy);
          if (t > 0) f += bl.w * t * t * t;
        }
        /* 棉絮撕边：高频噪声压低边缘处的密度 */
        const n1 = fbm(u * 22 + seed * 2, v * 22 + 4, 3) - 0.5;
        const n2 = fbm(u * 48 + 9, v * 48 + seed, 3) - 0.5;
        const n3 = fbm(u * 96 + 3, v * 96 + seed * 1.7, 2) - 0.5;
        f += (n1 * 0.44 + n2 * 0.26 + n3 * 0.12) * Math.min(1, f * 1.8);
        /* 云底压平 */
        f *= 1 - sstep(0.66, 0.80, v);
        F[y * size + x] = f;
      }
    }
    /* 2) 由梯度求法线并着色 */
    const TH = 0.16;
    const L = [0.44, -0.60, 0.67];
    const Ln = Math.sqrt(L[0] * L[0] + L[1] * L[1] + L[2] * L[2]);
    L[0] /= Ln; L[1] /= Ln; L[2] /= Ln;
    const S = 46.0;                 /* 梯度增益：密度每像素差 ~0.01，乘 46 才形成明显法线倾斜 */
    for (let y = 1; y < size - 1; y++) {
      for (let x = 1; x < size - 1; x++) {
        const f = F[y * size + x];
        if (f < TH) { d[(y * size + x) * 4 + 3] = 0; continue; }
        const i = (y * size + x) * 4;
        const gx = (F[y * size + x + 1] - F[y * size + x - 1]) * 0.5;
        const gy = (F[(y + 1) * size + x] - F[(y - 1) * size + x]) * 0.5;
        /* 法线朝外：指向密度下降方向 */
        let nx = -gx * S, ny = -gy * S, nz = 0.55;
        const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
        nx /= nl; ny /= nl; nz /= nl;
        const ndl = nx * L[0] + ny * L[1] + nz * L[2];
        /* 厚度遮蔽：密度越深越暗（云心不透光） */
        const thick = clamp(f * 1.9, 0, 1);
        const v = y / size;
        /* 薄云透光：云边和云絮的薄处被阳光穿透发亮，厚处才有底影
           （旧版边缘被法线压暗，整朵云因此有一圈灰描边，像贴纸） */
        const edgeLit = (1 - thick) * 0.30;
        let lit = 0.46 + ndl * 0.80 + (0.55 - v) * 0.40 - thick * 0.34 + edgeLit;
        lit = clamp(lit, 0, 1);
        lit = lit * lit * (3 - 2 * lit);
        /* 亮部近纯白微暖，暗部淡蓝灰（拉开层次，避免一片死白） */
        d[i] = 176 + 79 * lit;
        d[i + 1] = 190 + 65 * lit;
        d[i + 2] = 214 + 41 * lit;
        /* 边缘：自然软过渡，并把边缘透明度压薄 */
        d[i + 3] = sstep(TH, TH + 0.15, f) * 255;
      }
    }
    g.putImageData(img, 0, 0);
    const t = new THREE.CanvasTexture(c);
    t.encoding = THREE.sRGBEncoding;
    return t;
  }

  function buildClouds() {
    cloudGroup = new THREE.Group();
    const texs = [cloudTexture(3.1), cloudTexture(7.7), cloudTexture(12.4)];
    /* 环绕的中远景云：小而多，拉开远近层次 */
    for (let i = 0; i < 22; i++) {
      const mat = new THREE.SpriteMaterial({
        map: texs[i % 3], transparent: true, depthWrite: false,
        opacity: rr(0.90, 1.0), color: 0xffffff, fog: false,
      });
      const s = new THREE.Sprite(mat);
      const a = (i / 22) * Math.PI * 2 + rr(-0.18, 0.18);
      /* 一半在近圈，一半在远圈 */
      const far = i % 2 === 0;
      const rad = far ? rr(84, 136) : rr(42, 62);
      const w = far ? rr(38, 62) : rr(17, 27);
      s.scale.set(w, w * rr(0.60, 0.78), 1);
      s.position.set(Math.cos(a) * rad, rr(-10, 18) + (far ? 8 : 0), Math.sin(a) * rad);
      cloudGroup.add(s);
    }
    /* 下方云海：让岛真正“悬在云上” */
    for (let i = 0; i < 18; i++) {
      const mat = new THREE.SpriteMaterial({
        map: texs[(i + 1) % 3], transparent: true, depthWrite: false,
        opacity: rr(0.62, 0.86), color: 0xf2f8ff, fog: false,
      });
      const s = new THREE.Sprite(mat);
      const a = rnd() * Math.PI * 2;
      const rad = rr(16, 76);
      const w = rr(30, 54);
      s.scale.set(w, w * rr(0.48, 0.62), 1);
      s.position.set(Math.cos(a) * rad, rr(-34, -24), Math.sin(a) * rad);
      cloudGroup.add(s);
    }
    scene.add(cloudGroup);
  }

  function buildLights() {
    scene.add(new THREE.HemisphereLight(0xd6e8ff, 0x93a889, 0.98));
    sunLight = new THREE.DirectionalLight(0xfff2d6, 1.22);
    sunLight.position.copy(SUN_DIR).multiplyScalar(34);
    sunLight.castShadow = true;
    sunLight.shadow.mapSize.width = sunLight.shadow.mapSize.height = 1024;
    const sc = sunLight.shadow.camera;
    sc.left = -11; sc.right = 11; sc.top = 11; sc.bottom = -11; sc.near = 4; sc.far = 80;
    sc.updateProjectionMatrix();
    sunLight.shadow.bias = -0.0009;
    sunLight.shadow.radius = 3.5;
    sunLight.shadow.normalBias = 0.05;
    scene.add(sunLight);
    const fill = new THREE.DirectionalLight(0x9dc4ff, 0.34);
    fill.position.set(-14, 6, -10);
    scene.add(fill);
    const rim = new THREE.DirectionalLight(0xffe2b8, 0.22);
    rim.position.set(-6, -8, 12);
    scene.add(rim);
  }/* ---------- 通用网格生成 ---------- */
  function buildGrid(rows, segs, fn, wrap) {
    const pos = [], uv = [], idx = [];
    for (let i = 0; i <= rows; i++) {
      for (let j = 0; j <= segs; j++) {
        const p = fn(i / rows, j / segs);
        pos.push(p[0], p[1], p[2]);
        uv.push(p[3], p[4]);
      }
    }
    for (let i = 0; i < rows; i++) {
      for (let j = 0; j < segs; j++) {
        const A = i * (segs + 1) + j, B = A + 1, C = A + segs + 1, D = C + 1;
        idx.push(A, B, C, B, D, C);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    /* 环向首尾顶点重合但法线各自计算，会造成一条竖向阴影缝；
       把首列与末列的法线平均后写回，消除接缝 */
    if (wrap) {
      const nrm = geo.attributes.normal;
      for (let i = 0; i <= rows; i++) {
        const a = i * (segs + 1), b = a + segs;
        const nx = (nrm.getX(a) + nrm.getX(b)) * 0.5;
        const ny = (nrm.getY(a) + nrm.getY(b)) * 0.5;
        const nz = (nrm.getZ(a) + nrm.getZ(b)) * 0.5;
        const l = Math.hypot(nx, ny, nz) || 1;
        nrm.setXYZ(a, nx / l, ny / l, nz / l);
        nrm.setXYZ(b, nx / l, ny / l, nz / l);
      }
      nrm.needsUpdate = true;
    }
    return geo;
  }

    /* 顶面：环数与段数加密，削弱起伏采样造成的同心条纹 */
  function buildTopGeo() {
    const RINGS = 84, SEGS = 240;
    const pos = [], uv = [], idx = [], col = [];
    /* 顶点色：大尺度草色斑块（黄绿↔深绿）+ 靠近水边的湿深色 */
    const pushCol = (x, z) => {
      const n1 = fbm(x * 0.17 + 3.3, z * 0.17 + 5.1, 4);
      const n2 = fbm(x * 0.42 + 11.7, z * 0.42 + 7.3, 3);
      const n3 = fbm(x * 1.05 + 2.9, z * 1.05 + 8.4, 2);
      let v = 0.93 + (n1 - 0.5) * 0.46 + (n2 - 0.5) * 0.30 + (n3 - 0.5) * 0.22;
      /* 色相：n1 高的地方偏黄绿（晒得干），低的地方偏冷深绿（阴湿） */
      const hue = (n1 - 0.5) * 2.0;
      /* 湿地：池塘周围与溪流两侧颜色更深 */
      const pd = Math.hypot((x - POND.x) / POND.rx, (z - POND.z) / POND.rz);
      let wet = 1 - sstep(1.0, 1.55, pd);
      const sx = streamSide(x), sc = streamCenter(x);
      if (x < POND.x) wet = Math.max(wet, 1 - sstep(sx * 1.05, sx * 1.7, Math.abs(z - sc)));
      v *= 1 - wet * 0.14;
      /* 溪床：槽内压成湿石/湿泥的暗灰绿，水面透上来时不会变成一团荧光绿 */
      const smc = streamMask(x, z);
      if (smc > 0.01) {
        const m = sstep(0.15, 0.85, smc);
        const rb = 0.52 + (n2 - 0.5) * 0.14;
        col.push(v * (0.98 + hue * 0.075) * (1 - m) + rb * 0.90 * m,
                 v * 1.0 * (1 - m) + rb * 0.98 * m,
                 v * (0.94 - hue * 0.10) * (1 - m) + rb * 0.90 * m);
        return;
      }
      col.push(v * (0.98 + hue * 0.075), v * (1.0 - Math.abs(hue) * 0.02), v * (0.94 - hue * 0.10));
    };
    const pushV = (x, y, z) => { pos.push(x, y, z); uv.push(x * 0.42, z * 0.42); pushCol(x, z); };
    pushV(0, groundH(0, 0), 0);
    for (let i = 1; i <= RINGS; i++) {
      const t = i / RINGS;
      const rs = Math.pow(t, 0.94) * 0.985;
      for (let j = 0; j <= SEGS; j++) {
        const a = (j / SEGS) * Math.PI * 2;
        const r = edgeRadius(a) * rs;
        const x = Math.cos(a) * r, z = Math.sin(a) * r;
        pushV(x, groundH(x, z), z);
      }
    }
    const rb = (i) => 1 + (i - 1) * (SEGS + 1);
    for (let j = 0; j < SEGS; j++) idx.push(0, rb(1) + j + 1, rb(1) + j);
    for (let i = 1; i < RINGS; i++) {
      for (let j = 0; j < SEGS; j++) {
        const A = rb(i) + j, B = A + 1, C = rb(i + 1) + j, D = C + 1;
        idx.push(A, B, C, B, D, C);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    /* 顶面环向首尾法线平均，消除一条经向阴影缝 */
    {
      const nrm = geo.attributes.normal;
      for (let i = 1; i <= RINGS; i++) {
        const a = rb(i), b = a + SEGS;
        const nx = (nrm.getX(a) + nrm.getX(b)) * 0.5;
        const ny = (nrm.getY(a) + nrm.getY(b)) * 0.5;
        const nz = (nrm.getZ(a) + nrm.getZ(b)) * 0.5;
        const l = Math.hypot(nx, ny, nz) || 1;
        nrm.setXYZ(a, nx / l, ny / l, nz / l);
        nrm.setXYZ(b, nx / l, ny / l, nz / l);
      }
      nrm.needsUpdate = true;
    }
    return geo;
  }

  function topRingY(a) {
    const r = edgeRadius(a) * 0.985;
    return groundH(Math.cos(a) * r, Math.sin(a) * r);
  }

  /* 崖壁裙边：f0→f1 为半径比例；yTop 为 "ring"（接顶面边缘）或数值 */
  function buildSkirt(f0, f1, yTop, yBot, rows, uRep, vRep) {
    /* 段数与顶面一致（172），避免接缝铝齿 */
    return buildGrid(rows, 240, (t, af) => {
      const a = af * Math.PI * 2;
      const f = f0 + (f1 - f0) * t;
      const bump = 1 + (0.008 * Math.sin(8 * a + t * 3.1) + 0.005 * Math.sin(13 * a - t * 4.4)) * t;
      const r = edgeRadius(a) * f * bump;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      const yt = yTop === "ring" ? topRingY(a) : yTop;
      const y = yt * (1 - t) + yBot * t;
      return [x, y, z, af * uRep, t * vRep];
    }, true);
  }

  /* 悬空岩体剖面：上部近直立崖壁 → 中下段加速收分 → 底部收成尖锥 */
  function rockProfile(t) {
    let p;
    /* 顶部直径必须略小于土裙底缘，否则岩体顶环外括会露出天空缝 */
    if (t < 0.30) p = 0.900 - (t / 0.30) * 0.020;
    else {
      const k = (t - 0.30) / 0.70;
      /* 上段近直壁 → 越往下收得越快，t=1 收到 0（浮岛底部收成尖锥） */
      p = 0.880 * Math.pow(1 - k, 0.78);
    }
    return Math.max(0.0, p);
  }
  const ROCK_H = 10.6;

  /* 崖壁分块：周向 CLIFF_NB 块 × 竖向 CLIFF_TSEGS 层（位移与法线分组共用，不可分叉） */
  const CLIFF_NB = 8, CLIFF_TSEGS = 2.0;
  /* 崖壁外轮廓半径系数（按高度 y）：草裙 → 土裙 → 岩体 */
  const ROCK_TOP_Y = -0.92;
  function cliffF(y) {
    if (y >= ROCK_TOP_Y) return 0.945;
    const t = clamp((ROCK_TOP_Y - y) / ROCK_H, 0, 1);
    return rockProfile(t);
  }

  /* 悬空岩体：层理台阶 + 断裂面 + 破碎岩肋 */
  function buildRockGeo() {
    const ROWS = 48, SEGS = 120;   /* 120/40=3 段/棱、48/6=8 行/层：网格与棱面边界严格对齐 */
    const geo = buildGrid(ROWS, SEGS, (t, af) => {
      const a = af * Math.PI * 2;
      const f = rockProfile(t);
      /* 单一分块：周向 nb 块 x 竖向 4 层（错缝）。所有凹凸只由这一套块划分决定：
         块内取常量偏移（平整岩板），块间硬跳变（断棱）。此前 lobe/vrock/step/块
         四套互不对齐的阶梯叠加，结果是一层层小台阶 = 揉皱的泥。 */
      const nb = CLIFF_NB;
      const bi0 = ((Math.floor(af * nb) % nb) + nb) % nb;
      const stagger = vnoiseP(bi0 * 3.7 + 1.0, 5.5, 32, 32);
      const tSeg = Math.floor(t * CLIFF_TSEGS + stagger * 0.68 + 0.16 * Math.sin(3 * a));
      const bf = af * nb + 0.35 * Math.sin(t * 2.2 + tSeg);
      const biFull = Math.floor(bf);
      const bi = ((biFull % nb) + nb) % nb;
      const bfr = bf - biFull;
      const fallDamp = sstep(0.16, 0.34, Math.abs(a - Math.PI));
      const boff = (h2(bi * 1.37 + 3.1, tSeg * 2.11 + 7.7) - 0.5) * 0.26;
      const btilt = (0.5 - bfr) * 0.10 * (vnoiseP(bi * 2.3 + 1.0, tSeg * 2.1 + 9.0, 32, 32) - 0.5) * 2.0;
      const bval = h2(bi * 4.7 + 1.9, tSeg * 3.3 + 6.1) - 0.5;
      const damp = sstep(0.0, 0.10, t);
      const lens = 1.0;
      const tip = 1 - sstep(0.90, 1.0, t);
      /* ---- 岩壁形状：三部分叠加，全部平滑（无块常量跳变，避免折纸折线）----
         ① 层理台阶：沿高度交替外凸/内收的岩层平台，是花岗岩崖壁最明显的读法
         ② 竖向冲沟：若干条从顶贯通到底的凹陷沟槽（宽窄不一）
         ③ 表面起伏：中尺度 fbm 风化凹凸 */
      const strata = Math.sin(t * 8.6 + 0.90 * Math.sin(af * 6.283 + 0.7) + fbm(af * 4.0, t * 3.0, 2) * 2.4);
      const shelf = (0.50 + 0.50 * Math.tanh(strata * 3.2)) - 0.5;   /* 近似方波的层台 */
      const gully = 0.0;   /* 已弃用：6 周期竖向大波浪把崖体揉成软泥 */
      const surf = (fbm(af * 3.0 + 3.0, t * 2.4 + 1.0, 2) - 0.5) * 0.080
                 + (fbm(af * 5.0 + 9.0, t * 4.0 + 5.0, 2) - 0.5) * 0.030;
      const surf2 = (fbm(af * 2.0 + 1.0, t * 1.6 + 4.0, 2) - 0.5) * 0.095;
      /* 角向分面：把圆截面折成 NF 边棱柱。半径在相邻两角之间线性连接，
         相邻角半径不等 → 面内平直、棱处折角，崖壁才读得出岩石棱角 */
      const NF = 40;
      /* 分面角随高度缓慢扭转 → 相邻层的棱不在同一条竖线上（断层错动） */
      /* 按层错动：每层（NL 层）的角点半径 / 扭转角 / 倾角各自跳变 →
         块面平直、层间硬断棱、竖向错缝（断层错动），而不是平滑扭转的软泥柱 */
      const NL = 6;
      const tl = Math.min(NL - 1, Math.floor(t * NL));
      const layK = 1.0;
      const twist = ((h2(tl * 7.3 + 2.0, 4.1) - 0.5) * 0.30 + 0.14 * Math.sin(tl * 2.1)) * layK;
      const fs = af * NF + twist, fi = Math.floor(fs), ff = fs - fi;
      const fiA = ((fi % NF) + NF) % NF, fiB = (fiA + 1) % NF;
      const colRA = 0.91 + 0.18 * h2(fiA * 3.1 + 5.0, tl * 5.9 + 7.0);
      const colRB = 0.91 + 0.18 * h2(fiB * 3.1 + 5.0, tl * 5.9 + 7.0);
      const colR = colRA + (colRB - colRA) * ff;
      const ridgeA = (colR - 1.0) * 2.55 * layK;   /* 棱面半径差：几何棱面的明暗对比来源 */
      const depthK = 0.62 + 0.56 * t;
      const gK = 1.0;
      const rK = 1.0;   /* 分面一直延续到底部 */
      const colI = Math.floor(af * 4.0) % 4;
      const rawOff = (surf + surf2 + gully * 1.10 * gK + ridgeA * rK * 1.15) * depthK;
      /* 瀑布带内只保留向内凹（水帘贴更紧），向外凸起压平 */
      const blockOff = rawOff > 0 ? rawOff * fallDamp : rawOff * (0.40 + 0.60 * fallDamp);
      const colB = 1.0;   /* 按列半径扰动已移除：底部鼓包/布褶来源 */
      const bedK = 0.0;   /* 逐层半径偏移会产生整层水平亮面，已禁用 */
      const r = edgeRadius(a) * f * colB * (1 + bedK + blockOff * (0.35 + t * 0.65) * (0.35 + 0.65 * tip) * damp * lens);
      const x = Math.cos(a) * r + 0.24 * t * t;
      const z = Math.sin(a) * r - 0.16 * t * t;
      /* 角柱参差：底部各列下垂长度不同（瀑布正后方那列最短，让水帘完全露出） */
      /* 列间平滑插值，避免相邻列错位造成放射褶 */
      const colWp = af * 4.0 - colI;
      const colH = h2(colI * 2.7 + 1.0, 6.4) * (1 - colWp)
                 + h2(((colI + 1) % 4) * 2.7 + 1.0, 6.4) * colWp;
      const colF = Math.abs(af - 0.5) * 2.0;   /* 0 在瀑布正后方 */
      const hang = 0.0;   /* 逐列下垂会在崖底拉出尖刺与斜向细丝，已停用 */
      const y = ROCK_TOP_Y - ROCK_H * t - hang
              + (surf * 0.30 + surf2 * 0.16) * fallDamp * (0.25 + 0.75 * t) * lens;
      /* UV：周向 4 次、竖向 1 次（整数重复，无接缝）；
         此前 7x2 次重复把贴图里 15~17 周期的细节压到每段网格 1 周期以下，
         产生斜向划痕状摩尔纹（拉丝金属感），降到 4x1 后纹理重新可分辨且各向同性 */
      return [x, y, z, af * 4.0 + 0.0 * t, t * 1.0];
    }, true);

    /* 块内法线统一：buildGrid 的 computeVertexNormals 会把相邻块的法线抹平，
       结果所有棱面都退化成"布袋褶皱"。这里按 (块, 层) 把同一块的法线平均后写回，
       块内力线一致 → 块面是平的；块边界处法线突变 → 读作岩石的硬断棱。 */
    {
      const nrm = geo.attributes.normal;
      const nb = CLIFF_NB, COLS = SEGS + 1;
      /* 与几何位移完全同源的棱面分组：16 棱 x 6 层 */
      const NFn = 40, NLn = 6;
      const keyOf = (i, j) => {
        const t = i / ROWS;
        const af = (j % SEGS) / SEGS;     /* j=SEGS 与 j=0 同面，接缝不裂 */
        const tln = Math.min(NLn - 1, Math.floor(t * NLn));
        const layKn = 1.0;
        const twistn = ((h2(tln * 7.3 + 2.0, 4.1) - 0.5) * 0.30 + 0.14 * Math.sin(tln * 2.1)) * layKn;
        const fsn = af * NFn + twistn, fin = Math.floor(fsn);
        const fiAn = ((fin % NFn) + NFn) % NFn;
        const edge = (i === 0 || i === ROWS) ? "e" : "";
        return edge + fiAn + "_" + tln;
      };
      const acc = new Map();
      for (let i = 0; i <= ROWS; i++) {
        for (let j = 0; j <= SEGS; j++) {
          const k = i * COLS + j, key = keyOf(i, j);
          let a = acc.get(key);
          if (!a) { a = [0, 0, 0]; acc.set(key, a); }
          a[0] += nrm.getX(k); a[1] += nrm.getY(k); a[2] += nrm.getZ(k);
        }
      }
      for (let i = 0; i <= ROWS; i++) {
        for (let j = 0; j <= SEGS; j++) {
          const k = i * COLS + j, a = acc.get(keyOf(i, j));
          const l = Math.hypot(a[0], a[1], a[2]) || 1;
          const mx = nrm.getX(k), my = nrm.getY(k), mz = nrm.getZ(k);
          const ax = a[0] / l, ay = a[1] / l, az = a[2] / l;
          /* 硬棱：面内统一取面法线，掺 15% 网格法线保留细微起伏；
             崖底（分面已淡出）恢复纯网格法线 */
          let nx = mx, ny = my, nz = mz;
          /* 1 = 块内平均法线：块面平直、块间硬断棱（几何棱角由 ridgeA 提供）；
             0 = 纯网格法线：几何位移是低频 fbm，面法线仍光滑 → 黏土感 */
          const wHard = 1.0;
          if (wHard > 0.001) {
            const wF = 0.86 * wHard;
            nx = mx * (1 - wF) + ax * wF;
            ny = my * (1 - wF) + ay * wF;
            nz = mz * (1 - wF) + az * wF;
          }
          const nl = Math.hypot(nx, ny, nz) || 1;
          nrm.setXYZ(k, nx / nl, ny / nl, nz / nl);
        }
      }
      nrm.needsUpdate = true;
    }

    /* 顶点色：不用法线也能读出"一块块断开的岩石"。
       ① 每块断裂面独立明暗（同一套 bi/tSeg 分块，与几何偏移同源）
       ② 层理暗带（岩层之间压暗）
       ③ 冷暖微差：受光的块偏暖白，背光的偏青灰 —— 真实岩壁的色差远大于贴图能给的 */
    {
      const n = (ROWS + 1) * (SEGS + 1);
      const col = new Float32Array(n * 3);
      let k = 0;
      for (let i = 0; i <= ROWS; i++) {
        const t = i / ROWS;
        for (let j = 0; j <= SEGS; j++) {
          const af = j / SEGS, a = af * Math.PI * 2;
          /* 与位移/法线完全同源的分块：改参数必须三处同步 */
          const nb = CLIFF_NB;
          const bi0 = ((Math.floor(af * nb) % nb) + nb) % nb;
          const stagger = vnoiseP(bi0 * 3.7 + 1.0, 5.5, 32, 32);
          const tSeg = Math.floor(t * CLIFF_TSEGS + stagger * 0.68 + 0.16 * Math.sin(3 * a));
          const bfx = af * nb + 0.35 * Math.sin(t * 2.2 + tSeg);
          const biF = Math.floor(bfx);
          const bi = ((biF % nb) + nb) % nb;
          /* 块面明暗：直接取哈希（值噪声插值后波动太小，整面仍是均一灰） */
          const bn = h2(bi * 1.37 + 3.1, tSeg * 2.11 + 7.7);
          const bn2 = vnoiseP(bi * 3.1 + 2.0, tSeg * 2.7 + 5.0, 32, 32);
          /* 平滑风化：大尺度 fbm + 纵向水渍（不是按块跳变） */
          const wA = fbm(af * 2.6 + 2.0, t * 2.2 + 7.0, 2);
          const wStreak = fbm(af * 11.0 + 4.0, t * 0.9 + 1.0, 3);
          const sBand = Math.sin(t * 8.6 + 0.90 * Math.sin(af * 6.283 + 0.7) + fbm(af * 4.0, t * 3.0, 2) * 2.4);
          const sShelf = (0.50 + 0.50 * Math.tanh(sBand * 3.2)) - 0.5;
          /* 棱面独立明暗：与几何分面 NF/NL 同源，让每块岩面读成不同的断块 */
          const NFv = 40, NLv = 6;
          const tlv = Math.min(NLv - 1, Math.floor(t * NLv));
          const layKv = 1.0;
          const twistv = ((h2(tlv * 7.3 + 2.0, 4.1) - 0.5) * 0.30 + 0.14 * Math.sin(tlv * 2.1)) * layKv;
          const fsv = af * NFv + twistv, fiv = Math.floor(fsv);
          const fiAv = ((fiv % NFv) + NFv) % NFv;
          const fShade = Math.max(-0.55, Math.min(0.55, (h2(fiAv * 2.3 + 1.0, tlv * 4.1 + 3.0) - 0.5) * 2.0));
          const streakK = 1.0;   /* 底部不再收分，无需压暗纵向水渍 */
          const bA = Math.max(0.40, Math.pow(clamp(bn, 0.0, 1.0), 0.72));
          let v = 0.93 + wA * 0.02 + fShade * 0.70 * layKv + (bA - 0.62) * 0.46 + (bn2 - 0.5) * 0.26;
          /* 块边暗缝：块与块的交界处压暗（横向 + 竖向），给出不靠法线的硬棱线。
             这是"融化的蜡"到"断开的岩石"之间最关键的一步。 */
          const bfrx = bfx - biF;
          const edgeV = Math.min(bfrx, 1 - bfrx);            /* 0 在块界、0.5 在块心 */
          /* 竖缝宽度按列变化 + 沿高度不规则地断掉，避免"等宽网格" */
          const vw = 0.040 + 0.075 * vnoiseP(Math.floor(bfx) * 2.3 + 4.0, 1.7, 32, 32);
          const vbrk = 0.55 + 0.45 * vnoiseP(Math.floor(bfx) * 1.9 + 8.0, t * 4.0 + 2.0, 32, 32);
          const vSeam = (1 - sstep(0.0, vw, edgeV)) * vbrk;
          /* 横缝弱化并打散：只保留断续的裂隙段（真实崖面以竖向节理为主，横向层理是错落的） */
          const tf = t * CLIFF_TSEGS + stagger * 0.68 + 0.16 * Math.sin(3 * a);
          const tfr2 = tf - Math.floor(tf);
          const edgeH = Math.min(tfr2, 1 - tfr2);
          const hbrk = sstep(0.40, 0.70, vnoiseP(af * 7.0 + 5.0, Math.floor(tf) * 3.0 + 1.0, 32, 32));
          const hSeam = (1 - sstep(0.0, 0.055, edgeH)) * hbrk;
          const seam = Math.max(vSeam, hSeam * 0.55);
          v *= 1 - 0.24 * seam;
          /* 苔藓/潮气：靠近崖顶(草皮下方)略偏绿，往下渐干 */
          const wet = 1 - sstep(0.0, 0.10, t);
          /* 冷暖：bn 大的块偏暖（阳光照到的干岩面），小的偏冷青 */
          const warm = (bn - 0.5) * 2.0;
          col[k++] = v * clamp(1.0 + warm * 0.085 - wet * 0.05, 0.4, 1.15);
          col[k++] = v * clamp(1.0 + warm * 0.030 + wet * 0.02, 0.4, 1.15);
          col[k++] = v * clamp(1.0 - warm * 0.075 - wet * 0.04, 0.4, 1.15);
        }
      }
      geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
    }
    return geo;
  }function buildIsland(parent) {
    const topMat = new THREE.MeshStandardMaterial({
      map: TEX.grass.map, bumpMap: TEX.grass.bump, bumpScale: 1.05, vertexColors: true,
      roughness: 0.98, metalness: 0, color: 0xbfc8ad,
    });
    const top = new THREE.Mesh(buildTopGeo(), topMat);
    top.receiveShadow = true;
    parent.add(top);

    const grassSideMat = new THREE.MeshStandardMaterial({
      map: TEX.grass.map, bumpMap: TEX.grass.bump, bumpScale: 0.6,
      roughness: 0.95, color: 0x9caa86,
    });
    const dirtMat = new THREE.MeshStandardMaterial({
      map: TEX.dirt.map, bumpMap: TEX.dirt.bump, bumpScale: 0.7, roughness: 1, color: 0x6d6252,
    });
    const rockMat = new THREE.MeshStandardMaterial({
      map: TEX.rock.map, bumpMap: TEX.rock.bump, bumpScale: 0.46,
      roughness: 0.97, color: 0xdcd9d3, vertexColors: true,
    });
    /* 屏幕尺度花岗岩细粒：贴图在 4x1 UV 下被 mipmap 糊掉，这里直接在着色器按像素补
       细粒（双频硬噪声）+ 黑云母暗点 + 石英亮点。u tile ~115px、v tile ~300px，
       故 v 向频率约为 u 的 2.6 倍才能各向同性。 */
    /* 花岗岩细粒：贴图在 4x1 UV 下被 mipmap 糊平，这里在着色器里按屏幕尺度补。
       用带旋转的平滑值噪声（非硬格哈希，避免出现方格砖纹），双频叠加 + 稀疏黑云母。
       u tile ~115px、v tile ~300px → v 向频率取 u 的 2.6 倍才各向同性。 */
    rockMat.onBeforeCompile = (sh) => {
      sh.fragmentShader = sh.fragmentShader.replace("#include <common>", [
        "#include <common>",
        "float rkH(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }",
        "float rkVN(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f); return mix(mix(rkH(i), rkH(i+vec2(1.0,0.0)), f.x), mix(rkH(i+vec2(0.0,1.0)), rkH(i+vec2(1.0,1.0)), f.x), f.y); }",
      ].join("\n"));
      sh.fragmentShader = sh.fragmentShader.replace("#include <map_fragment>", [
        "#include <map_fragment>",
        "vec2 rp = gl_FragCoord.xy;",
        "float rkG = rkVN(rp * 0.34) * 0.50 + rkVN(rp * 0.72 + 7.3) * 0.32 + rkVN(rp * 0.19 + 3.1) * 0.18 - 0.5;",
        "diffuseColor.rgb *= 1.0 + rkG * 0.46;",
        "float rkD = rkVN(rp * 0.42 + 11.7);",
        "diffuseColor.rgb *= 1.0 - smoothstep(0.82, 0.97, rkD) * 0.14;",
      ].join("\n"));
    };
    const rockFlatMat = new THREE.MeshStandardMaterial({
      map: TEX.rock.map, bumpMap: TEX.rock.bump, bumpScale: 0.8,
      roughness: 0.97, color: 0xbdb2a4, flatShading: true,
    });

    /* 草皮翻唇：从顶面边缘先微微外鼓、再圆滑向下收，避免 90 度硬折角造成的锯齿感 */
    const lipGeo = buildGrid(11, 240, (t, af) => {
      const a = af * Math.PI * 2;
      const yt = topRingY(a), yBot = -0.86;
      const bulge = t < 0.42
        ? Math.sin((t / 0.42) * Math.PI * 0.5) * 0.026
        : 0.026 * (1 - sstep(0.42, 0.78, t));
      const f = 0.985 + bulge - 0.035 * sstep(0.42, 1.0, t);
      const bump = 1 + (0.008 * Math.sin(8 * a + t * 3.1) + 0.005 * Math.sin(13 * a - t * 4.4)) * t;
      const r = edgeRadius(a) * f * bump;
      const e = t < 0.42 ? Math.pow(t / 0.42, 0.62) * 0.24 : 0.24 + 0.76 * ((t - 0.42) / 0.58);
      const y = yt * (1 - e) + yBot * e;
      return [Math.cos(a) * r, y, Math.sin(a) * r, af * 9, t];
    }, true);
    const grassSkirt = new THREE.Mesh(lipGeo, grassSideMat);
    parent.add(grassSkirt);

    /* 土裙：上缘接草裙，下缘收进岩体内（避免露出透天的缝） */
    const dirtSkirt = new THREE.Mesh(buildSkirt(0.950, 0.876, -0.855, -1.10, 5, 6, 1), dirtMat);
    parent.add(dirtSkirt);

    const rock = new THREE.Mesh(buildRockGeo(), rockMat);
    rock.receiveShadow = true;
    parent.add(rock);

    /* 崖壁凸出的岩块：嵌入岩壁、扁平不规则，不是粘在表面的小球 */
    /* 细分 3、位移很小：扁平化后仍是圆润的岩块，不会露出三角形折面 */
    const chunkGeo = new THREE.IcosahedronGeometry(1, 3);
    {
      const p = chunkGeo.attributes.position, v = new THREE.Vector3();
      for (let k = 0; k < p.count; k++) {
        v.fromBufferAttribute(p, k);
        const n = 1 + 0.14 * (fbm(v.x * 1.7 + 3.1, v.y * 1.7 + v.z * 1.3, 3) - 0.5);
        v.multiplyScalar(n);
        p.setXYZ(k, v.x, v.y, v.z);
      }
      chunkGeo.computeVertexNormals();
      /* 与 rockMat(vertexColors) 配套：缺 color 属性会被当成黑色 */
      const cg = chunkGeo.attributes.color = new THREE.BufferAttribute(new Float32Array(p.count * 3), 3);
      const vv = new THREE.Vector3();
      for (let k = 0; k < p.count; k++) {
        vv.fromBufferAttribute(p, k);
        const n = 0.58 + (fbm(vv.x * 2.3 + 1.7, vv.y * 2.3 + vv.z * 2.1, 3) - 0.5) * 0.42;
        cg.setXYZ(k, n * 1.00, n * 1.00, n * 1.02);
      }
    }
    for (let i = 0; i < 14; i++) {
      const a = rnd() * Math.PI * 2;
      const t = rr(0.02, 0.56);
      const yy = ROCK_TOP_Y - ROCK_H * t;
      const ff = cliffF(yy);
      /* 避开瀑布正下方的角向区间，否则岩块会从水帘里穿出来 */
      if (Math.abs(Math.atan2(Math.sin(a - Math.PI), Math.cos(a - Math.PI))) < 0.55) continue;
      /* 嵌得更深（原来 0.74~0.88 有一半体积在崖面外，视觉上成了尖刺） */
      const r = edgeRadius(a) * ff * rr(0.50, 0.60);
      const m = new THREE.Mesh(chunkGeo, rockMat);
      const s = rr(0.22, 0.42);
      m.position.set(Math.cos(a) * r + 0.62 * t * t, yy, Math.sin(a) * r - 0.4 * t * t);
      /* 径向压扁、竖向拉伸：像从崖壁里长出来的岩层 */
      m.scale.set(s * rr(0.95, 1.25), s * rr(0.70, 0.95), s * rr(0.60, 0.82));
      m.lookAt(0, yy + rr(-2, 2), 0);
      m.rotateX(rr(-0.5, 0.5));
      m.receiveShadow = true;
      parent.add(m);
    }

    /* 垂落藤蔓（细短、暗绿，仅少量） */
    const vineMat = new THREE.MeshStandardMaterial({ color: 0x2c4a21, roughness: 1 });
    for (let i = 0; i < 2; i++) {
      const a = rr(0, Math.PI * 2);
      if (Math.abs(Math.atan2(Math.sin(a - Math.PI), Math.cos(a - Math.PI))) < 1.0) continue;
      const r = edgeRadius(a) * rr(0.9, 0.96);
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      const h = rr(1.2, 2.6);
      const pts = [];
      for (let k = 0; k <= 4; k++) {
        const u = k / 4;
        pts.push(new THREE.Vector3(
          x + Math.sin(u * 3 + a) * 0.22,
          -0.82 - h * u,
          z + Math.cos(u * 3 + a) * 0.22
        ));
      }
      const tube = new THREE.Mesh(
        new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 12, 0.026, 5, false),
        vineMat
      );
      parent.add(tube);
    }
  }/* ---------- 池塘与瀑布 ---------- */
  function buildPond(parent) {
    /* 水体整体（池底/池面/睡莲/溪流）挂在 pondPivot 下：绕池塘中心旋转、整体平移 */
    const pondPivot = new THREE.Group();
    pondPivot.position.set(POND.x, 0, POND.z);
    const inner = new THREE.Group();
    inner.position.set(-POND.x, 0, -POND.z);
    pondPivot.add(inner);
    parent.add(pondPivot);
    const bedMat = new THREE.MeshStandardMaterial({ color: 0x161a14, roughness: 1 });
    const bed = new THREE.Mesh(new THREE.CircleGeometry(1, 48), bedMat);
    bed.rotation.x = -Math.PI / 2;
    /* 池底：藏在水面之内，否则从斜角会看到池底盘的一圈亮边 */
    bed.scale.set(POND.rx * 0.66, POND.rz * 0.66, 1);
    bed.position.set(POND.x, -0.16, POND.z);
    bed.receiveShadow = true;
    inner.add(bed);

    pondMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        sky: { value: new THREE.Color(0x86b6c6) },
        deep: { value: new THREE.Color(0x235650) },
        sunDir: { value: SUN_DIR.clone() },
      },
      vertexShader:
        "varying vec2 vUv; varying vec3 vP;" +
        "void main(){ vUv = uv; vec4 w = modelMatrix * vec4(position,1.0); vP = w.xyz;" +
        " gl_Position = projectionMatrix * viewMatrix * w; }",
      fragmentShader: [
        "uniform float uTime; uniform vec3 sky; uniform vec3 deep; uniform vec3 sunDir;",
        "varying vec2 vUv; varying vec3 vP;",
        "float h21(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }",
        "float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f); return mix(mix(h21(i), h21(i+vec2(1.0,0.0)), f.x), mix(h21(i+vec2(0.0,1.0)), h21(i+vec2(1.0,1.0)), f.x), f.y); }",
        "void main(){",
        "  vec2 p = vUv - 0.5;",
        "  float r0 = length(p) * 2.0;",
        "  float ang = atan(p.y, p.x);",
        "  /* 岸线：正弦低频 + 值噪声细碎，形成不规则的自然水岸 */",
        "  float nzA = vn(vec2(cos(ang) * 2.4 + 3.0, sin(ang) * 2.4 + 7.0));",
        "  float nzB = vn(vec2(cos(ang) * 5.6 + 1.0, sin(ang) * 5.6 + 2.0));",
        "  float wob = 0.050 * sin(ang * 3.0 + 0.9) + 0.036 * sin(ang * 5.0 - 1.7) + 0.020 * sin(ang * 8.0 + 2.6) + (nzA - 0.5) * 0.12 + (nzB - 0.5) * 0.05;",
        "  float r = r0 / (1.0 + wob);",
        "  float t = uTime;",
        "  /* 值噪声波纹：流动的两个尺度，不再有规则交叉条纹 */",
        "  float wA = vn(vec2(p.x * 6.0 + t * 0.11, p.y * 5.0 - t * 0.16));",
        "  float wB = vn(vec2(p.x * 15.0 - t * 0.22, p.y * 13.0 + t * 0.19));",
        "  float wC = vn(vec2(p.x * 31.0 + 5.0 - t * 0.34, p.y * 27.0 + 3.0 + t * 0.28));",
        "  float dwA = wB - vn(vec2(p.x * 15.0 + 0.16 - t * 0.22, p.y * 13.0 + t * 0.19));",
        "  float dwB = wB - vn(vec2(p.x * 15.0 - t * 0.22, p.y * 13.0 + 0.16 + t * 0.19));",
        "  float dwC = wC - vn(vec2(p.x * 31.0 + 5.16 - t * 0.34, p.y * 27.0 + 3.0 + t * 0.28));",
        "  vec3 n = normalize(vec3((dwA * 9.0 + dwC * 5.0), 1.0, (dwB * 9.0 - dwA * 5.0)));",
        "  vec3 v = normalize(cameraPosition - vP);",
        "  float ndv = max(dot(n, v), 0.0);",
        "  float fres = pow(1.0 - ndv, 1.7);",
        "  vec3 l = normalize(sunDir);",
        "  vec3 hh = normalize(l + v);",
        "  float spec = pow(max(dot(n, hh), 0.0), 260.0);",
        "  /* 深浅：边缘浅（能看到岸边），中心深；水体偏绿褐而不是蓝瓷 */",
        "  float depth = smoothstep(0.0, 1.0, 1.0 - r);",
        "  float farK = smoothstep(-0.55, 0.55, -p.y);",
        "  vec3 shallow = vec3(0.300, 0.318, 0.196);",
        "  vec3 mid = vec3(0.125, 0.212, 0.182);",
        "  vec3 base = mix(shallow, mid, smoothstep(0.05, 0.75, depth));",
        "  base = mix(base, deep, smoothstep(0.40, 0.95, depth) * 0.62);",
        "  /* 天空反射降低，避免整面发蓝 */",
        "  /* 掠射反光只在中部，不让岸缘出现一整圈亮蓝月牙 */",
        "  float fresEdge = 1.0 - smoothstep(0.42, 0.86, r);",
        "  /* 反射被波纹打散：只有局部波面把天空反进眼里，其余仍是深色水体 */",
        "  float rgl = smoothstep(0.30, 0.88, wB * 0.55 + wC * 0.45);",
        "  float refl = clamp((fres * 0.20 * (0.35 + 0.65 * rgl) + 0.105 + farK * 0.070) * fresEdge, 0.0, 0.52);",
        "  vec3 c = mix(base, sky, refl);",
        "  c += vec3(1.0, 0.97, 0.90) * spec * 0.85;",
        "  /* 碎光：细波纹的高光点，阈值更高、强度更低，不再出现白色雪点 */",
        "  float gl = smoothstep(0.78, 0.98, wB) * smoothstep(0.55, 0.95, wC) * (0.40 + 0.60 * farK);",
        "  c += vec3(0.80, 0.90, 0.96) * gl * 0.07;",
        "  /* 岸线：贴着水边的湿泥色，并让不透明度提前淡出，避免硬边塑料片 */",
        "  float shore = smoothstep(0.78, 0.97, r);",
        "  c = mix(c, vec3(0.215, 0.260, 0.190), shore * 0.55);",
        "  /* 岸缘顺着噪声边缘碎化，alpha 提前淡到 0，不再是一圈硬塑料边 */",
        "  float a = 1.0 - smoothstep(0.70, 0.965, r + (nzA - 0.5) * 0.10);",
        "  gl_FragColor = vec4(c, a * 0.93);",
        "}",
      ].join("\n"),
    });
    const pond = new THREE.Mesh(new THREE.CircleGeometry(1, 64), pondMat);
    pond.rotation.x = -Math.PI / 2;
    pond.scale.set(POND.rx * 1.02, POND.rz * 1.02, 1);
    pond.position.set(POND.x, -0.06, POND.z);
    inner.add(pond);

    /* 睡莲叶：贴图带叶脉、径向明暗与柔化边缘（不再是一块硬边纯色片） */
    const padTex = (function () {
      const cv = document.createElement("canvas"); cv.width = cv.height = 128;
      const g = cv.getContext("2d");
      const img = g.createImageData(128, 128);
      for (let yy = 0; yy < 128; yy++) for (let xx = 0; xx < 128; xx++) {
        const u = xx / 63.5 - 1, w = yy / 63.5 - 1;
        const r = Math.sqrt(u * u + w * w);
        const i = (yy * 128 + xx) * 4;
        /* 叶脉：从中心放射，按角度分布 11 条淡脉 + 细频率纹理 */
        const ang = Math.atan2(w, u);
        const vein = Math.pow(Math.abs(Math.sin(ang * 5.5 + 0.3)), 10.0);
        const fine = fbm(u * 5.0 + 2.0, w * 5.0 + 4.0, 2);
        const rad = Math.max(0.0, 1.0 - r);
        /* 中心偏黄绿、边缘偏深青，叶脉略亮 */
        let rr0 = 0.052 + rad * 0.050 + vein * 0.075 * (0.35 + rad) + (fine - 0.242) * 0.030;
        let gg0 = 0.138 + rad * 0.108 + vein * 0.130 * (0.35 + rad) + (fine - 0.242) * 0.065;
        let bb0 = 0.058 + rad * 0.044 + vein * 0.070 * (0.35 + rad) + (fine - 0.242) * 0.026;
        /* 边缘 0.90→1.0 半透明渐隐，消除硬切轮廓 */
        const al = 1.0 - sstep(0.90, 1.0, r + (fine - 0.242) * 0.10);
        img.data[i] = Math.max(0, Math.min(255, rr0 * 255));
        img.data[i + 1] = Math.max(0, Math.min(255, gg0 * 255));
        img.data[i + 2] = Math.max(0, Math.min(255, bb0 * 255));
        img.data[i + 3] = Math.max(0, Math.min(255, al * 255));
      }
      g.putImageData(img, 0, 0);
      const t = new THREE.CanvasTexture(cv);
      t.encoding = THREE.sRGBEncoding; t.needsUpdate = true;
      return t;
    })();
    const padMat = new THREE.MeshStandardMaterial({
      map: padTex, transparent: true, alphaTest: 0.04, depthWrite: false,
      roughness: 1.0, side: THREE.DoubleSide,
    });
    const padGeo = new THREE.CircleGeometry(1, 28, 0.32, 5.64);
    for (let i = 0; i < 7; i++) {
      const a = rnd() * 6.283;
      const rad = Math.sqrt(rnd()) * 0.70;
      const s = rr(0.10, 0.19);
      const m = new THREE.Mesh(padGeo, padMat);
      m.rotation.set(-Math.PI / 2, 0, rnd() * 6.28);
      m.scale.set(s, s, 1);
      m.position.set(POND.x + Math.cos(a) * rad * POND.rx, -0.05, POND.z + Math.sin(a) * rad * POND.rz);
      inner.add(m);
    }

    /* 池岸碎石：贴水线平卧，半沉半露，不成圈、不直立 */
    const stMat = new THREE.MeshStandardMaterial({
      map: TEX.rock.map, bumpMap: TEX.rock.bump, bumpScale: 0.8,
      roughness: 0.98, color: 0x8c8378, flatShading: true,
    });
    for (let i = 0; i < 22; i++) {
      const a = rnd() * Math.PI * 2;
      if (Math.abs(Math.atan2(Math.sin(a - Math.PI), Math.cos(a - Math.PI))) < 0.40) continue;
      const rr0 = rr(0.96, 1.10);
      const s = rr(0.07, 0.17);
      const gx = POND.x + Math.cos(a) * POND.rx * rr0, gz = POND.z + Math.sin(a) * POND.rz * rr0;
      const st = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 2), stMat);
      /* inner 的偏移恰好抵消 pondPivot 的偏移，所以这里仍写世界坐标 */
      st.position.set(gx, groundH(gx, gz) + s * 0.10, gz);
      st.scale.set(s * rr(1.2, 2.0), s * rr(0.36, 0.58), s * rr(0.9, 1.5));
      st.rotation.set(rr(-0.18, 0.18), rnd() * 6.28, rr(-0.18, 0.18));
      st.castShadow = true; st.receiveShadow = true;
      /* 岸石随池塘整体平移/旋转（与 pondPivot 同坐标系） */
      inner.add(st);
    }

    /* 溪流：池塘左缘 → 崖唇，单独水面材质（横向边缘淡出） */
    const x0 = POND.x - POND.rx + 0.45, x1 = STREAM_X_END;
    const xIn = POND.x - POND.rx + 0.15;          /* 溪流正式起点（池缘） */
    /* 注：x0 在 xIn 内侧（x0 > xIn），故 x > xIn 的 'inner' 分支对池内段生效 */
    const hw0 = streamSide(xIn), c0 = streamCenter(xIn);
    const yIn = streamY(xIn);
    const sgeo = buildGrid(40, 14, (t, u) => {
      const x = x0 + (x1 - x0) * t;
      /* 池塘内侧段：宽度与高程都取池缘处的值，直接与池水叠合，避免形成一个尖三角 */
      const inner = x > xIn;
      const hw = inner ? hw0 : streamSide(x);
      const cc = inner ? c0 : streamCenter(x);
      const yy = inner ? yIn : streamY(x);
      const z = cc + (u - 0.5) * 2 * hw * 0.88;
      return [x, yy, z, u, t];
    });
    const streamMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        sky: { value: new THREE.Color(0x6d8fa2) },
        deep: { value: new THREE.Color(0x22504a) },
        sunDir: { value: SUN_DIR.clone() },
      },
      vertexShader:
        "varying vec2 vUv; varying vec3 vP;" +
        "void main(){ vUv = uv; vec4 w = modelMatrix * vec4(position,1.0); vP = w.xyz;" +
        " gl_Position = projectionMatrix * viewMatrix * w; }",
      fragmentShader: [
        "uniform float uTime; uniform vec3 sky; uniform vec3 deep; uniform vec3 sunDir;",
        "varying vec2 vUv; varying vec3 vP;",
        "float h21(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }",
        "float vn2(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);",
        "  return mix(mix(h21(i), h21(i+vec2(1.0,0.0)), f.x), mix(h21(i+vec2(0.0,1.0)), h21(i+vec2(1.0,1.0)), f.x), f.y); }",
        "void main(){",
        "  float u = vUv.x, t = vUv.y;",
        "  /* 岸线扰动：溪边不再笔直，随流程左右摆动 */",
        "  float wob = 0.13 * sin(t * 17.0 + 0.7) + 0.07 * sin(t * 39.0 - 2.1);",
        "  float cx = abs(u - 0.5 + wob * 0.5) * 2.0;",
        "  float tt = uTime;",
        "  /* 溪面法线：顺流拉伸的值噪声（不是规则 cos 网格），有限差分求梯度 */",
        "  float n1 = vn2(vec2(u * 7.0 + 0.5, t * 26.0 - tt * 2.8));",
        "  float n2 = vn2(vec2(u * 13.0 - 2.0, t * 52.0 - tt * 4.6));",
        "  float n3 = vn2(vec2(u * 23.0 + 4.0, t * 86.0 - tt * 6.4));",
        "  float e = 0.012;",
        "  float n1x = vn2(vec2((u + e) * 7.0 + 0.5, t * 26.0 - tt * 2.8)) - n1;",
        "  float n1t = vn2(vec2(u * 7.0 + 0.5, (t + e) * 26.0 - tt * 2.8)) - n1;",
        "  float n3x = vn2(vec2((u + e) * 23.0 + 4.0, t * 86.0 - tt * 6.4)) - n3;",
        "  vec3 n = normalize(vec3(-n1x * 5.2 - n3x * 3.4, 1.0, -n1t * 4.6));",
        "  vec3 v = normalize(cameraPosition - vP);",
        "  float ndv = max(dot(n, v), 0.0);",
        "  float fres = pow(1.0 - ndv, 4.2);",
        "  vec3 l = normalize(sunDir);",
        "  vec3 hh = normalize(l + v);",
        "  float spec = pow(max(dot(n, hh), 0.0), 180.0);",
        "  /* 溪水：深青绿打底（能透见溪床），只有掠射角 + 波峰断片才反天光 */",
        "  vec3 shallowC = vec3(0.330, 0.400, 0.300);",
        "  vec3 midC = vec3(0.165, 0.265, 0.235);",
        "  float depthK = smoothstep(0.15, 0.92, 1.0 - cx);",
        "  vec3 c = mix(shallowC, midC, depthK * 0.85);",
        "  float rgl = smoothstep(0.34, 0.88, n1 * 0.55 + n2 * 0.45);",
        "  float refl = clamp(fres * 0.26 * (0.30 + 0.70 * rgl) + 0.020, 0.0, 0.18);",
        "  c = mix(c, sky * 0.60, refl);",
        "  c += vec3(1.0, 0.97, 0.90) * spec * 2.6;",
        "  /* 细碎白沫：只在很窄的顺流丝上出现，绝不铺成白带 */",
        "  float f1 = vn2(vec2(u * 11.0 + t * 3.0, t * 46.0 - tt * 2.6));",
        "  float foam = smoothstep(0.84, 0.97, f1) * smoothstep(0.30, 0.90, t);",
        "  c = mix(c, vec3(0.86, 0.92, 0.95), foam * 0.34);",
        "  /* 岸边颜色加深成湿泥，透明度沿横向平滑淡出 */",
        "  float shore = smoothstep(0.60, 0.96, cx);",
        "  c = mix(c, vec3(0.520, 0.560, 0.470), shore * 0.55);",
        "  /* 顺流反光带：水面被波纹切成明暗条 + 细碎亮点 */",
        "  float streak = n1 * 0.60 + n2 * 0.40;",
        "  float glint = smoothstep(0.62, 0.92, streak) * (1.0 - 0.45 * cx);",
        "  c += vec3(0.62, 0.74, 0.78) * glint * 0.30;",
        "  float sp = smoothstep(0.90, 0.99, n3) * (1.0 - 0.60 * cx);",
        "  c += vec3(0.86, 0.93, 0.97) * sp * 0.16;",
        "  /* 岸边一线湿石深边：让水与草地之间有明确分界 */",
        "  float wetLine = 0.0;",
        "  c = mix(c, vec3(0.11, 0.15, 0.12), wetLine * 0.60);",
        "  float alpha = (1.0 - smoothstep(0.52, 0.98, cx)) * mix(0.92, 0.40, shore);",
        "  alpha *= 0.62 + 0.38 * smoothstep(0.20, 0.75, streak + 0.25);",
        "  alpha += foam * 0.05;",
        "  alpha *= (1.0 - smoothstep(0.992, 1.0, t)) * smoothstep(0.0, 0.075, t);",
        "  gl_FragColor = vec4(c, alpha);",
        "}",
      ].join("\n"),
    });
    const stream = new THREE.Mesh(sgeo, streamMat);
    inner.add(stream);
    addProp("pond", pondPivot, POND.x, POND.z, 0);
    /* 水面时间同步 */
    extraMats.push(streamMat);
  }

  function fallShaderMat() {
    /* 瀑布着色器 v4：半透水膜 + 亮白水股 + 股间暗缝。
       厚度 thick 决定亮度与不透明度；股间 st→0 时 alpha 接近 0，透出岩壁；
       顶缘落水口连续最白；底部渐碎化雾。 */
    return new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { uTime: { value: 0 } },
      vertexShader:
        "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
      fragmentShader: [
        "uniform float uTime; varying vec2 vUv;",
        "float h21(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }",
        "float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f); return mix(mix(h21(i), h21(i+vec2(1.0,0.0)), f.x), mix(h21(i+vec2(0.0,1.0)), h21(i+vec2(1.0,1.0)), f.x), f.y); }",
        "void main(){",
        "  float y = vUv.y;",
        "  float cx = abs(vUv.x - 0.5) * 2.0;",
        "  float t = uTime;",
        "  float wv = 0.80 + 0.32 * y + 0.05 * sin(y * 3.1 + 0.6) + (vn(vec2(cx * 1.6 + 3.0, y * 1.1 + 0.4)) - 0.5) * 0.16;",
        "  float e = cx / max(wv, 0.2);",
        "  float eWob = (vn(vec2(cx * 2.4 + 7.0, y * 1.5 - t * 0.35)) - 0.5) * 0.34 + (vn(vec2(cx * 5.0 + 1.1, y * 2.6 - t * 0.5)) - 0.5) * 0.30 + (vn(vec2(cx * 12.0 + 3.0, y * 5.4 - t * 0.9)) - 0.5) * 0.22;",
        "  float edge = 1.0 - smoothstep(0.52 + eWob, 1.04 + eWob, e);",
        "  float bend = 0.045 * sin(y * 5.2 + cx * 3.4) + 0.030 * sin(y * 9.1 - cx * 2.2 + 1.1);",
        "  float wq = cx + bend + (vn(vec2(cx * 2.0 + 1.0, y * 1.2 - t * 0.45)) - 0.5) * 0.16 + (vn(vec2(cx * 0.9 + 6.0, y * 0.55 - t * 0.20)) - 0.5) * 0.20;",
        "  float f1 = vn(vec2(wq * 2.3 + 4.0, y * 0.80 - t * 0.85));",
        "  float f2 = vn(vec2(wq * 4.4 + 2.0, y * 1.30 - t * 1.25));",
        "  float f3 = vn(vec2(wq * 8.8 + 9.0, y * 1.85 - t * 1.80));",
        "  float f4 = vn(vec2(wq * 19.0 + 5.0, y * 2.60 - t * 2.40));",
        "  float strand = f1 * 0.36 + f2 * 0.30 + f3 * 0.22 + f4 * 0.12;",
        "  float breat = 0.70 + 0.46 * vn(vec2(wq * 2.6 + 3.0, y * 2.2 - t * 1.7));",
        "  float sheet = vn(vec2(cx * 2.1 + 8.0, y * 1.5 - t * 0.55));",
        "  float film = 0.31 + 0.27 * sheet;",
        "  float st = smoothstep(0.32, 0.68, strand * breat);",
        "  float fine = vn(vec2(wq * 21.0 + 4.0, y * 1.5 - t * 1.7)) * 0.60 + vn(vec2(wq * 41.0 + 1.0, y * 2.6 - t * 2.6)) * 0.40;",
        "  float r1 = vn(vec2(wq * 27.0 + 3.0, y * 0.62 - t * 1.9));",
        "  float r2 = vn(vec2(wq * 54.0 + 8.0, y * 0.95 - t * 3.1));",
        "  float silk = pow(smoothstep(0.56, 0.92, r1 * 0.62 + r2 * 0.38), 1.6) * 0.55;",
        "  float froth = smoothstep(0.66, 0.94, vn(vec2(wq * 24.0 + 1.0, y * 2.9 - t * 3.0)) * 0.6 + vn(vec2(wq * 48.0 + 4.0, y * 4.6 - t * 4.0)) * 0.4);",
        "  float fil = vn(vec2(wq * 34.0 + 2.0, y * 0.85 - t * 2.1)) * 0.62 + vn(vec2(wq * 58.0 + 7.0, y * 1.25 - t * 3.0)) * 0.38;",
        "  float thread = smoothstep(0.58, 0.86, fil);",
        "  float sxb = (cx + 1.0) * 0.5 * 23.0 + (vn(vec2(cx * 3.1 + 4.0, y * 1.3 + 1.0)) - 0.5) * 3.4 + (vn(vec2(cx * 7.3 + 2.0, y * 2.2)) - 0.5) * 1.6;",
        "  float si = floor(sxb);",
        "  float sf = fract(sxb);",
        "  float hA = h21(vec2(si, 1.7));",
        "  float hB = h21(vec2(si, 9.3));",
        "  float sWob = 0.20 * sin(y * 2.6 + si * 1.7) + 0.11 * sin(y * 4.9 - si * 0.9 + 1.1);",
        "  float sCen = 0.5 + (hA - 0.5) * 0.6 + sWob;",
        "  float sWid = 0.15 + 0.38 * hB;",
        "  float hair = 1.0 - smoothstep(0.0, sWid, abs(sf - sCen));",
        "  float sFlow = 0.62 + 0.50 * vn(vec2(si * 3.1, y * 3.4 - t * 2.8));",
        "  float hairS = hair * (0.40 + 0.60 * hA) * sFlow * (0.55 + 0.45 * st);",
        "  float down = smoothstep(0.0, 0.92, y);",
        "  float midT = smoothstep(0.08, 0.40, y) * (1.0 - smoothstep(0.58, 0.92, y));",
        "  float topN = vn(vec2(cx * 1.8 + 3.0, 1.7)) * 0.72 + vn(vec2(cx * 4.2 + 6.0, 0.4)) * 0.28;",
        "  float topT = smoothstep(0.0, 0.045 + 0.105 * topN, y);",
        "  float thick = film * (0.50 + 0.40 * sheet) + st * 0.74 + (fine - 0.5) * (0.16 + 0.30 * st) + thread * (0.18 + 0.26 * st);",
        "  thick += hairS * (0.12 + 0.22 * st);",
        "  thick += froth * (0.06 + 0.22 * down) + down * 0.10 * st + silk * (0.16 + 0.30 * st);",
        "  float topThin = mix(0.02, 1.0, smoothstep(0.05 + 0.03 * topN, 0.27 + 0.11 * topN, y));",
        "  thick *= edge * topThin * (1.0 - 0.30 * midT);",
        "  vec3 thinC  = vec3(0.455, 0.530, 0.605);",
        "  vec3 midC   = vec3(0.680, 0.752, 0.812);",
        "  vec3 thickC = vec3(0.855, 0.895, 0.935);",
        "  vec3 col = mix(thinC, midC, smoothstep(0.20, 0.46, thick));",
        "  col = mix(col, thickC, smoothstep(0.46, 0.74, thick));",
        "  col = mix(mix(thinC, midC, 0.55), col, topThin);",
        "  float lipSh = (1.0 - smoothstep(0.0, 0.11, y)) * (0.55 + 0.45 * vn(vec2(wq * 3.0 + 1.0, 2.0)));",
        "  col *= 1.0 - lipSh * 0.06;",
        "  float stri = vn(vec2(wq * 46.0 + 3.0, y * 0.90 - t * 2.4)) * 0.62 + vn(vec2(wq * 88.0 + 9.0, y * 1.35 - t * 3.4)) * 0.38;",
        "  col *= 0.84 + 0.34 * smoothstep(0.20, 0.86, stri);",
        "  float pulse = vn(vec2(wq * 5.5 + 1.3, y * 6.5 - t * 3.0)) * 0.62 + vn(vec2(wq * 11.0 + 4.7, y * 12.5 - t * 5.0)) * 0.38;",
        "  float pk = smoothstep(0.24, 0.84, pulse);",
        "  col *= 0.88 + 0.24 * pk;",
        "  float lit = 0.5 - vUv.x;",
        "  col *= 1.0 + lit * 0.10;",
        "  float alpha = edge * (0.14 + 0.80 * smoothstep(0.12, 0.78, thick)) * (1.0 - 0.10 * down);",
        "  alpha *= mix(0.80, 1.0, clamp(st * 0.66 + film * 0.90, 0.0, 1.0));",
        "  alpha *= mix(0.86, 1.0, hairS) * (1.0 - 0.30 * smoothstep(0.45, 1.0, y));",
        "  alpha *= mix(0.80, 1.0, pk) * (1.0 + 0.16 * pk);",
        "  alpha = max(alpha, edge * 0.07);",
        "  float sk1 = vn(vec2(cx * 33.0 + 2.0, y * 22.0 - t * 3.2));",
        "  float sk2 = vn(vec2(cx * 62.0 + 5.0, y * 44.0 - t * 4.6));",
        "  float spk = smoothstep(0.74, 0.94, sk1 * 0.55 + sk2 * 0.45);",
        "  float outer = (1.0 - smoothstep(0.80, 1.14 + eWob, e)) * (1.0 - edge);",
        "  alpha = max(alpha, outer * spk * 0.42);",
        "  alpha *= smoothstep(0.040 + 0.040 * topN, 0.22 + 0.12 * topN, y);",
        "  float mist = smoothstep(0.78, 1.00, y);",
        "  float mw = vn(vec2(cx * 5.0 + 5.0, y * 9.0 - t * 1.1)) * 0.6 + vn(vec2(cx * 11.0 + 2.0, y * 17.0 - t * 1.6)) * 0.4;",
        "  float fog = (1.0 - smoothstep(0.50, 1.72, e)) * mist * smoothstep(0.14, 0.66, mw) * (0.34 + 0.66 * st);",
        "  col = mix(col, vec3(0.945, 0.960, 0.975), fog * 0.80);",
        "  alpha = mix(alpha, max(alpha * 0.50, fog * 0.78), mist * 0.70);",
        "  float fd = vn(vec2(cx * 4.2 + 7.0, y * 4.6 - t * 0.6)) * 0.62 + vn(vec2(cx * 9.0 + 2.0, y * 9.0 - t * 1.0)) * 0.38;",
        "  float endN = vn(vec2(cx * 3.4 + 2.0, 1.3)) * 0.72 + vn(vec2(cx * 7.1 + 5.0, 0.7)) * 0.28;",
        "  float endY = 0.80 + 0.20 * endN + 0.09 * fd;",
        "  alpha *= 1.0 - smoothstep(endY - 0.26, endY + 0.16, y);",
        "  alpha *= 1.0 - smoothstep(0.80, 0.995, y);",
        "  gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.62));",
        "}",
      ].join("\n"),
    });
  }

  function mistTexture() {
    const size = 128;
    const c = document.createElement("canvas"); c.width = c.height = size;
    const g = c.getContext("2d");
    const img = g.createImageData(size, size), d = img.data;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const u = x / size, v = y / size;
        const px = (u - 0.5) * 2, py = (v - 0.5) * 2;
        const rd = Math.sqrt(px * px + py * py);
        const n = fbm(u * 4.2 + 3.7, v * 4.2 + 1.3, 4);
        const a = clamp((1 - rd) * 1.35 * (0.45 + n * 0.85), 0, 1);
        const i = (y * size + x) * 4;
        d[i] = d[i + 1] = d[i + 2] = 255;
        d[i + 3] = Math.pow(a, 1.15) * 255;
      }
    }
    g.putImageData(img, 0, 0);
    const t = new THREE.CanvasTexture(c);
    t.encoding = THREE.sRGBEncoding;
    return t;
  }
  /* 给定高度 y 与横向位置 z，求崖壁外表面的 x（迭代逼近） */
  function cliffXAt(y, z) {
    const cf = cliffF(y);
    let r = edgeRadius(Math.PI) * cf;
    let x = -Math.sqrt(Math.max(0.01, r * r - z * z));
    for (let i = 0; i < 2; i++) {
      const a = Math.atan2(z, x);
      r = edgeRadius(a) * cf;
      x = -Math.sqrt(Math.max(0.01, r * r - z * z));
    }
    return x;
  }

  function buildWaterfall(parent) {
    fallMat = fallShaderMat();
    /*
      瀑布贴崖壁下落：
      t=0 在池塘左侧出水口（y≈0），t=1 在崖底（y≈-8）
      x 跟随岩体轮廓收分（prof 与 buildRockGeo 一致），使水不悬空
    */
    /*
      瀑布：池塘左缘溢流 → 贴崖壁下落 → 底部雾化成水雾
      x 由 cliffF(y) 得出，紧贴崖壁，不悬空
    */
    /* 溢流口与溪流末端（崖唇内）无缝衔接，再外抛下坠 */
    const yTop = streamY(STREAM_X_END) - 0.06;   /* 压到草唇下缘之下，避免水帘顶端露在草地上成碎白带 */
    /* 唇缘 x：取崖顶草唇的真实外缘（不再写死 -7.27，否则会悬空出一截白条） */
    const lipX = STREAM_X_END - 0.12;   /* 外移到草唇外缘以外，水从唇下吐出 */
    const zc0 = POND.z - 0.17;
    const geo = buildGrid(110, 44, (t0, af) => {
      const u = af;
      const k = t0;
      /* 底缘参差：不同横向位置的水舌落得长短不一，避免整片水帘被水平一刀切断 */
      const tongue = 0.40 * Math.sin(u * 7.0 + 0.7) + 0.34 * Math.sin(u * 13.0 - 1.9)
                   + 0.26 * Math.sin(u * 19.0 + 2.4);
      const yEnd = -6.60 + tongue * 0.62;
      /* 不再有"平躺的唇口段"：那截网格几乎水平，shader 的竖向丝流横过来就是一条
         白色栅栏条。现在 k=0 就站在崖唇外缘上，从第一刻起就是下落的水舌。 */
      const drop = 0.24 * k + 0.76 * k * k;
      const y = yTop - (yTop - yEnd) * drop;
      /* 宽度：顶部 = 溪流末端宽度，往下逐渐张开成水帘 */
      const w = (1.78 + 2.06 * Math.pow(k, 0.72)) + 0.09 * Math.sin(k * 11.0);
      const halfSpan = 3.45;
      const z = zc0 + clamp((u - 0.5) * w, -halfSpan, halfSpan) + 0.05 * Math.sin(k * 7.0 + u * 9.0) * sstep(0.15, 0.6, k);
      /* x 取「自由落体的位置」与「崖壁外表面外贴 0.10」的较小者：
         岩体往下快速收分，若只按自由落体会在崖外悬空成冰柱；
         若一路硬贴崖又会被拽成沿岩底的拖尾。取外扩包络即可两全。 */
      const xFace = cliffXAt(y, z);
      /* 贴崖下落：只在崖面外留 0.12 余量，不再向外推 → 水帘不会悬空到崖外 */
      const x = xFace - 0.26 - 0.30 * drop + 0.030 * Math.sin(z * 3.2 + y * 1.5) * drop;
      const uvy = k;
      return [x, y, z, u, uvy];
    });
    const fall = new THREE.Mesh(geo, fallMat);
    parent.add(fall);
    /* 出水口：只在崖唇抹一丁点白，不再放亮片 */
    const foamTex = mistTexture();
    /* 瀑底水雾：水帘落入谷底时激起的水汽（真实瀑布底部一定有） */
    const fogDefs = [
      { dy: 0.35, dz: 0.00, sx: 4.2, sy: 2.4, op: 0.42 },
      { dy: 0.05, dz: -1.25, sx: 2.8, sy: 1.7, op: 0.34 },
      { dy: 0.10, dz: 1.20, sx: 2.9, sy: 1.6, op: 0.32 },
      { dy: -0.55, dz: 0.30, sx: 5.0, sy: 2.0, op: 0.26 },
    ];
    for (let i = 0; i < fogDefs.length; i++) {
      const fd = fogDefs[i];
      const fz = zc0 + fd.dz;
      const fy = -6.42 + fd.dy;
      const fx = cliffXAt(fy, fz) - 0.34 - i * 0.05;
      const fm = new THREE.SpriteMaterial({ map: foamTex, transparent: true, depthWrite: false, opacity: fd.op, color: 0xeaf4fb, fog: false });
      const fs = new THREE.Sprite(fm);
      fs.position.set(fx, fy, fz);
      fs.scale.set(fd.sx, fd.sy, 1);
      fs.userData.mist = { base: fy, ph: i * 1.7, baseOp: fd.op };
      parent.add(fs);
      mists.push(fs);
    }


  }

  /* ---------- 植被 ---------- */
  let leafMats = null, barkMat = null;

  function prepPlantMaterials() {
    leafMats = [0x39562e, 0x425c33, 0x304827, 0x4a6238, 0x35502c].map((c) =>
      new THREE.MeshStandardMaterial({
        map: TEX.leaf.map, bumpMap: TEX.leaf.bump, bumpScale: 0.95,
        roughness: 1, color: c,
      })
    );
    barkMat = new THREE.MeshStandardMaterial({
      map: TEX.bark.map, bumpMap: TEX.bark.bump, bumpScale: 0.5,
      roughness: 1, color: 0x9c8b76,
    });
  }

  function makeTree(scale) {
    const g = new THREE.Group();
    const H = 1.85 * scale;
    /* 根部加粗 */
    const rootGeo = new THREE.CylinderGeometry(0.17 * scale, 0.3 * scale, 0.42 * scale, 9);
    {   /* Cylinder 的 uv 与 Tube 相反（u 圆周 / v 高度），交换后树皮竖纹才对得上 */
      const ru = rootGeo.attributes.uv, rv = new THREE.Vector2();
      for (let i = 0; i < ru.count; i++) {
        rv.fromBufferAttribute(ru, i);
        ru.setXY(i, rv.y, rv.x * 2);
      }
      ru.needsUpdate = true;
    }
    const root = new THREE.Mesh(rootGeo, barkMat);
    root.position.y = 0.21 * scale;
    root.castShadow = true;
    root.receiveShadow = true;
    g.add(root);
    /* 主干（略弯，分叉） */
    const pts = [];
    for (let i = 0; i <= 4; i++) {
      const t = i / 4;
      pts.push(new THREE.Vector3(
        Math.sin(t * 2.0 + scale * 3) * 0.13 * scale * t,
        0.3 * scale + t * H * 0.72,
        Math.cos(t * 1.6 + scale) * 0.11 * scale * t
      ));
    }
    const trunk = new THREE.Mesh(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 10, 0.115 * scale, 7, false),
      barkMat
    );
    trunk.castShadow = true;
    trunk.receiveShadow = true;
    g.add(trunk);
    /* 两根主枝 */
    for (let b = 0; b < 2; b++) {
      const a = b * 2.6 + scale;
      const bp = [
        new THREE.Vector3(Math.sin(a) * 0.05 * scale, 0.3 * scale + H * 0.55, Math.cos(a) * 0.05 * scale),
        new THREE.Vector3(Math.cos(a) * 0.34 * scale, 0.3 * scale + H * 0.85, Math.sin(a) * 0.34 * scale),
      ];
      const br = new THREE.Mesh(
        new THREE.TubeGeometry(new THREE.CatmullRomCurve3(bp), 6, 0.062 * scale, 6, false),
        barkMat
      );
      br.castShadow = true;
      g.add(br);
    }
    /* 树冠：多层叶簇（横向扁平、大小错落，非单球） */
    const leafGeo = new THREE.IcosahedronGeometry(1, 2);
    {   /* 把球面揉出凹凸：不然每个叶簇都是光溜溜的鸡蛋 */
      const lp = leafGeo.attributes.position, lv = new THREE.Vector3();
      for (let k = 0; k < lp.count; k++) {
        lv.fromBufferAttribute(lp, k);
        const n = 1 + 0.30 * (fbm(lv.x * 2.2 + 5.1, lv.y * 2.2 + lv.z * 1.9 + 1.3, 3) - 0.5)
                    + 0.16 * (fbm(lv.x * 4.5 + 2.7, lv.y * 4.5 + lv.z * 3.6 + 7.1, 2) - 0.5);
        lv.multiplyScalar(n);
        lp.setXYZ(k, lv.x, lv.y, lv.z);
      }
      leafGeo.computeVertexNormals();
    }
    const cy = 0.3 * scale + H * 0.74;
    const layers = 4;
    for (let L = 0; L < layers; L++) {
      const t = L / (layers - 1);
      const n = 6 + Math.floor(rnd() * 3);
      const ringR = (0.66 - t * 0.44) * scale;
      const by = cy + (t - 0.15) * 0.52 * scale;
      for (let i = 0; i < n; i++) {
        const ang = (i / n) * 6.283 + L * 1.1 + rnd() * 0.5;
        const rad = ringR * rr(0.60, 1.0);
        const s = rr(0.22, 0.40) * scale * (1.05 - t * 0.3);
        const m = new THREE.Mesh(leafGeo, leafMats[Math.floor(rnd() * leafMats.length)]);
        m.position.set(Math.cos(ang) * rad, by + rr(-0.06, 0.06) * scale, Math.sin(ang) * rad);
        m.scale.set(s * rr(1.0, 1.35), s * rr(0.55, 0.75), s * rr(1.0, 1.35));
        m.rotation.set(rnd() * 6.28, rnd() * 6.28, rnd() * 6.28);
        m.castShadow = true;
        m.receiveShadow = true;
        g.add(m);
      }
    }
    /* 顶部封顶簇 */
    for (let i = 0; i < 3; i++) {
      const s = rr(0.28, 0.42) * scale;
      const m = new THREE.Mesh(leafGeo, leafMats[(i + 1) % leafMats.length]);
      m.position.set(rr(-0.16, 0.16) * scale, cy + (0.42 + rr(0, 0.14)) * scale, rr(-0.16, 0.16) * scale);
      m.scale.set(s * 1.2, s * 0.85, s * 1.2);
      m.rotation.set(rnd() * 6.28, rnd() * 6.28, rnd() * 6.28);
      m.castShadow = true;
      g.add(m);
    }
    return g;
  }function makeHouse(scale, bodyCol, roofCol) {
    const g = new THREE.Group();
    const woodMat = new THREE.MeshStandardMaterial({
      map: TEX.wood.map, bumpMap: TEX.wood.bump, bumpScale: 0.5, roughness: 0.95, color: bodyCol,
    });
    /* 石基 */
    const base = new THREE.Mesh(
      new THREE.BoxGeometry(1.42 * scale, 0.2 * scale, 1.2 * scale),
      new THREE.MeshStandardMaterial({ map: TEX.rock.map, bumpMap: TEX.rock.bump, bumpScale: 0.5, roughness: 1, color: 0xa8a298 })
    );
    base.position.y = 0.1 * scale;
    base.castShadow = true; base.receiveShadow = true;
    g.add(base);
    /* 木墙 */
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.25 * scale, 0.95 * scale, 1.05 * scale), woodMat);
    body.position.y = 0.675 * scale;
    body.castShadow = true; body.receiveShadow = true;
    g.add(body);
    /* 屋顶（四坡） */
    const creamRoof = { map: TEX.rock.map, bumpMap: TEX.rock.bump, bumpScale: 0.6, roughness: 0.95, color: roofCol };
    const roof = new THREE.Mesh(new THREE.ConeGeometry(1.08 * scale, 0.82 * scale, 4), new THREE.MeshStandardMaterial(creamRoof));
    roof.position.y = 1.56 * scale;
    roof.rotation.y = Math.PI / 4;
    roof.castShadow = true;
    g.add(roof);
    /* 门 */
    const door = new THREE.Mesh(
      new THREE.BoxGeometry(0.3 * scale, 0.52 * scale, 0.05 * scale),
      new THREE.MeshStandardMaterial({ color: 0x5c3a22, roughness: 1 })
    );
    door.position.set(-0.25 * scale, 0.46 * scale, 0.54 * scale);
    g.add(door);
    /* 窗（带暖光） */
    const win = new THREE.Mesh(
      new THREE.BoxGeometry(0.3 * scale, 0.3 * scale, 0.05 * scale),
      new THREE.MeshStandardMaterial({ color: 0xffe6a0, emissive: 0xffb347, emissiveIntensity: 0.9, roughness: 0.6 })
    );
    win.position.set(0.32 * scale, 0.82 * scale, 0.54 * scale);
    g.add(win);
    /* 烟囱 */
    const chim = new THREE.Mesh(
      new THREE.BoxGeometry(0.2 * scale, 0.66 * scale, 0.2 * scale),
      new THREE.MeshStandardMaterial({ map: TEX.rock.map, roughness: 1, color: 0xb07a66 })
    );
    chim.position.set(0.32 * scale, 1.72 * scale, -0.2 * scale);
    chim.castShadow = true;
    g.add(chim);
    return g;
  }

  function inPond(x, z, pad) {
    const dx = (x - POND.x) / (POND.rx + (pad || 0));
    const dz = (z - POND.z) / (POND.rz + (pad || 0));
    return dx * dx + dz * dz < 1;
  }

  /* 草叶（实例化，带风摆） */
  function buildGrassBlades(parent) {
    /* 草叶：一根两节、顶端收尖并略弯的叶片（平面 3 顶点三角带 → 改成 4 段共 5 个
       高度层的细长带），配 instanceColor 做深浅/枯黄分化。原来是 700 根同一纯绿，
       在全景里读作一片平涂绿毯。 */
    const geo = new THREE.BufferGeometry();
    const P = [], U = [], IDX = [];
    const seg = 4;
    for (let i = 0; i <= seg; i++) {
      const k = i / seg;
      const w = 0.040 * (1 - k * k * 0.92);
      const bend = 0.060 * k * k;             /* 叶尖往前弯 */
      const y = k * 0.21;
      P.push(-w, y, bend, w, y, bend);
      U.push(0, k, 1, k);
      if (i < seg) {
        const o = i * 2;
        IDX.push(o, o + 1, o + 3, o, o + 3, o + 2);
      }
    }
    geo.setAttribute("position", new THREE.Float32BufferAttribute(P, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(U, 2));
    geo.setIndex(IDX);
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
      map: TEX.grass.map, roughness: 1, side: THREE.DoubleSide, color: 0xffffff,
    });
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = { value: 0 };
      grassU.push(sh.uniforms.uTime);
      sh.vertexShader = sh.vertexShader.replace(
        "#include <common>",
        "#include <common>\nuniform float uTime;"
      );
      sh.vertexShader = sh.vertexShader.replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\n" +
        "float sway = sin(uTime * 1.6 + instanceMatrix[3].x * 0.7 + instanceMatrix[3].z * 0.5) * 0.10 * transformed.y;\n" +
        "transformed.x += sway; transformed.z += sway * 0.6;"
      );
    };
    const N = 4600;
    const mesh = new THREE.InstancedMesh(geo, mat, N);
    const dummy = new THREE.Object3D();
    const colA = new THREE.Color();
    let placed = 0;
    for (let i = 0; i < N * 4 && placed < N; i++) {
      const a = rnd() * 6.283;
      const r = Math.sqrt(rnd()) * 7.3;        /* 平方根分布：铺满整片草地 */
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (r > edgeRadius(a) * 0.955) continue;
      if (inPond(x, z, 0.08)) continue;
      /* 溪流与崖唇附近不长（水面/湿泥） */
      if (x < POND.x - POND.rx + 0.3) {
        const hwS = streamSide(Math.max(x, STREAM_X_END));
        if (Math.abs(z - streamCenter(Math.max(x, STREAM_X_END))) < hwS * 1.05) continue;
      }
      dummy.position.set(x, groundH(x, z) - 0.02, z);
      dummy.rotation.y = rnd() * 6.283;
      const s2 = rr(0.55, 1.15);
      dummy.scale.set(s2 * rr(0.75, 1.15), s2 * rr(0.90, 1.35), s2);
      dummy.updateMatrix();
      mesh.setMatrixAt(placed, dummy.matrix);
      /* 颜色分化：偏黄绿 / 偏墨绿，少量枯黄 */
      const k = rnd();
      const dryK = Math.max(0, fbm(x * 0.55 + 11.3, z * 0.55 + 4.7, 3) - 0.55) * 2.4;
      const g = 0.44 + 0.30 * k + dryK * 0.08;
      colA.setRGB(
        (0.62 + 0.26 * k + dryK * 0.55) * g,
        (0.74 + 0.14 * k + dryK * 0.25) * g,
        (0.42 + 0.22 * k) * g * 0.98
      );
      mesh.setColorAt(placed, colA);
      placed++;
    }
    mesh.count = placed;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
  }/* 花朵（小型 sprite 花簇） */
  function flowerTexture(petal, center) {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const g = c.getContext("2d");
    g.translate(32, 32);
    g.fillStyle = petal;
    for (let i = 0; i < 5; i++) {
      const a = i * 1.2566;
      g.beginPath();
      g.ellipse(Math.cos(a) * 13, Math.sin(a) * 13, 11, 8.5, a, 0, 6.283);
      g.fill();
    }
    g.fillStyle = center;
    g.beginPath();
    g.arc(0, 0, 7.5, 0, 6.283);
    g.fill();
    const t = new THREE.CanvasTexture(c);
    t.encoding = THREE.sRGBEncoding;
    return t;
  }

  function decorate(parent) {
    const trees = [
      [5.75, -2.6, 1.05], [-5.4, -2.9, 0.95], [1.6, -6.15, 1.15],
      [-4.4, 5.15, 0.85], [4.7, 4.3, 0.8], [6.2, 1.9, 0.72],
    ];
    trees.forEach((t) => {
      const m = makeTree(t[2]);
      m.position.set(t[0], groundH(t[0], t[1]), t[1]);
      m.rotation.y = rnd() * 6.28;
      parent.add(m);
      addProp("tree", m, t[0], t[1], m.rotation.y);
    });

    const houses = [
      [-2.2, 5.2, 0.95, 0xfff1d0, 0xc5583e],
      [5.95, -0.2, 0.85, 0xf6e3bd, 0xa8482f],
    ];
    houses.forEach((h) => {
      if (inPond(h[0], h[1], 1.0)) return;
      const m = makeHouse(h[2], h[3], h[4]);
      m.position.set(h[0], groundH(h[0], h[1]), h[1]);
      m.rotation.y = Math.atan2(h[0], h[1]) * 0.7 + 0.2;
      parent.add(m);
      addProp("house", m, h[0], h[1], m.rotation.y);
    });

    /* 灌木用的小叶簇几何：类球 + fbm 揉皱，法线重算 */
    const bushLeafGeo = new THREE.IcosahedronGeometry(1, 2);
    {
      const bp = bushLeafGeo.attributes.position, bv = new THREE.Vector3();
      for (let k = 0; k < bp.count; k++) {
        bv.fromBufferAttribute(bp, k);
        const n = 1 + 0.34 * (fbm(bv.x * 2.4 + 0.7, bv.y * 2.4 + bv.z * 2.1 + 4.2, 3) - 0.5);
        bv.multiplyScalar(n);
        bp.setXYZ(k, bv.x, bv.y, bv.z);
      }
      bushLeafGeo.computeVertexNormals();
    }

    /* 灌木：多簇小叶叠成，避免单个圆球的“绿团”感 */
    for (let i = 0; i < 14; i++) {
      const a = rnd() * 6.283;
      const rad = rr(4.9, 7.0);
      const x = Math.cos(a) * rad, z = Math.sin(a) * rad;
      if (inPond(x, z, 0.4)) continue;
      if (rad > edgeRadius(a) * 0.92) continue;
      const s = rr(0.22, 0.40);
      const by = groundH(x, z);
      const mat0 = leafMats[i % leafMats.length];
      /* 一片片小叶簇（与树冠同一套揉皱的叶球），不用整颗光滑球——
         光滑球在写实场景里就是一颗"绿馒头"。 */
      const lobes = 7 + Math.floor(rnd() * 5);
      for (let j = 0; j < lobes; j++) {
        const lb = new THREE.Mesh(bushLeafGeo, leafMats[(i + j) % leafMats.length]);
        const ls = s * rr(0.26, 0.46);
        const la = (j / lobes) * 6.283 + rnd() * 0.8;
        const lr = s * rr(0.18, 0.86);
        lb.position.set(x + Math.cos(la) * lr, by + s * rr(0.18, 0.50), z + Math.sin(la) * lr);
        lb.scale.set(ls * rr(1.0, 1.3), ls * rr(0.62, 0.86), ls * rr(1.0, 1.3));
        lb.rotation.set(rnd() * 0.5 - 0.25, rnd() * 6.28, rnd() * 0.5 - 0.25);
        lb.castShadow = true;
        lb.receiveShadow = true;
        parent.add(lb);
      }
    }

    /* 小花 */
    const texs = [
      flowerTexture("#ffffff", "#ffd23f"),
      flowerTexture("#fff3a8", "#f2a03d"),
      flowerTexture("#ffe9f0", "#ffb3c7"),
    ];
    const mats = texs.map((t) =>
      new THREE.SpriteMaterial({ map: t, transparent: true, alphaTest: 0.1, depthWrite: false })
    );
    for (let i = 0; i < 44; i++) {
      const a = rnd() * 6.283;
      const rad = rr(4.6, 7.1);
      const x = Math.cos(a) * rad, z = Math.sin(a) * rad;
      if (inPond(x, z, 0.35)) continue;
      if (rad > edgeRadius(a) * 0.93) continue;
      const sp = new THREE.Sprite(mats[i % 3]);
      const s = rr(0.2, 0.34);
      sp.scale.set(s, s, 1);
      sp.position.set(x, groundH(x, z) + 0.16 + s * 0.4, z);
      parent.add(sp);
    }
  }/* ---------- 飘浮小岛与飞鸟 ---------- */
  function buildFloaters() {
    const rockMat = new THREE.MeshStandardMaterial({
      map: TEX.rock.map, bumpMap: TEX.rock.bump, bumpScale: 0.7,
      roughness: 1, color: 0xfff8ee,
    });
    const grassMat = new THREE.MeshStandardMaterial({
      map: TEX.grass.map, bumpMap: TEX.grass.bump, bumpScale: 0.4, roughness: 0.95,
    });
    for (let i = 0; i < 5; i++) {
      const g = new THREE.Group();
      const rTop = rr(0.62, 0.95);
      const h = rr(1.5, 2.4);
      /* 碎岩块：半椭球状底部（下半球），不是尖锥 */
      const geo = new THREE.IcosahedronGeometry(1, 2);
      const pos = geo.attributes.position;
      const v = new THREE.Vector3();
      const sd = rnd() * 100;
      for (let k = 0; k < pos.count; k++) {
        v.fromBufferAttribute(pos, k);
        const a = Math.atan2(v.z, v.x);
        const n = 1 + 0.2 * (fbm(v.x * 1.6 + sd, v.y * 1.6 + v.z * 1.4, 3) - 0.5) * 2
          + 0.1 * Math.sin(3 * a + 1.7) + 0.06 * Math.sin(5 * a + 0.6);
        v.multiplyScalar(n);
        /* 压成上宽下窄的悬浮岩块：y 越低越窄 */
        const t = (1 - v.y) / 2;
        v.x *= rTop * (1 - 0.72 * t * t);
        v.z *= rTop * (1 - 0.72 * t * t);
        v.y = v.y * h * 0.5 - h * 0.08;
        pos.setXYZ(k, v.x, v.y, v.z);
      }
      geo.computeVertexNormals();
      const rock = new THREE.Mesh(geo, rockMat);
      g.add(rock);
      /* 顶部草皮：稍小一点的圆盘，贴在岩块顶面 */
      const cap = new THREE.Mesh(new THREE.CircleGeometry(rTop * 0.86, 22), grassMat);
      const uvAttr = cap.geometry.attributes.uv;
      for (let q = 0; q < uvAttr.count; q++) {
        uvAttr.setXY(q, uvAttr.getX(q) * 4, uvAttr.getY(q) * 4);
      }
      cap.rotation.x = -Math.PI / 2;
      cap.position.y = h * 0.42 - h * 0.08;
      g.add(cap);
      /* 顶上一两棵小树或灌木，增加“岛”的量感 */
      if (i < 3) {
        const tr = makeTree(rr(0.22, 0.34));
        tr.position.set(rr(-0.2, 0.2), h * 0.42 - h * 0.08, rr(-0.18, 0.18));
        g.add(tr);
      }
      const a = rr(0, 6.283);
      const rad = rr(21, 30);
      g.position.set(Math.cos(a) * rad, rr(-7, -3.5), Math.sin(a) * rad);
      g.userData = { baseY: g.position.y, ph: rnd() * 6.28 };
      scene.add(g);
      floaters.push(g);
    }
  }

  function birdTexture() {
    /* 海鸥：白身、翼尖灰黑，剪影自然 */
    const c = document.createElement("canvas");
    c.width = 128;
    c.height = 56;
    const g = c.getContext("2d");
    g.lineCap = "round";
    /* 翼尖深灰 */
    g.strokeStyle = "rgba(88,96,108,0.9)";
    g.lineWidth = 7;
    g.beginPath();
    g.moveTo(12, 46); g.quadraticCurveTo(30, 14, 62, 38);
    g.moveTo(116, 46); g.quadraticCurveTo(98, 14, 66, 38);
    g.stroke();
    /* 翼身白 */
    g.strokeStyle = "rgba(250,252,255,0.98)";
    g.lineWidth = 5;
    g.beginPath();
    g.moveTo(24, 42); g.quadraticCurveTo(38, 18, 64, 38);
    g.moveTo(104, 42); g.quadraticCurveTo(90, 18, 64, 38);
    g.stroke();
    /* 身体 */
    g.fillStyle = "rgba(250,252,255,0.98)";
    g.beginPath();
    g.ellipse(64, 39, 9, 4.6, 0, 0, 6.283);
    g.fill();
    const t = new THREE.CanvasTexture(c);
    t.encoding = THREE.sRGBEncoding;
    return t;
  }

  function buildBirds() {
    const tex = birdTexture();
    for (let i = 0; i < 7; i++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({
        map: tex, transparent: true, depthWrite: false, opacity: 0.92,
      }));
      const sc = rr(0.22, 0.34);
      s.scale.set(sc * 2.0, sc * 0.88, 1);
      s.userData = { r: rr(13, 22), y: rr(5.2, 9.4), ph: rnd() * 6.28, sp: rr(0.08, 0.14), sc: sc };
      scene.add(s);
      birds.push(s);
    }
  }/* ---------- 物件（Sprite + 柔和落影） ---------- */
  function pctToWorld(px, py) {
    let dx = (Number(px) - 50) / 50;
    let dz = (Number(py) - 50) / 50;
    const len = Math.hypot(dx, dz);
    if (len > 0.95) { dx *= 0.95 / len; dz *= 0.95 / len; }
    return { x: dx * R, z: dz * R };
  }
  function worldToPct(x, z) {
    const p = (v) => Math.max(3, Math.min(97, 50 + (v / R) * 50));
    return { x: p(x), y: p(z) };
  }
  function emojiOfKey(key) {
    const map = window.__ISLAND_EMOJI__ || {};
    return map[key] || "❔";
  }
  function emojiTexture(emoji) {
    const c = document.createElement("canvas");
    c.width = c.height = 160;
    const g = c.getContext("2d");
    g.font = "132px 'Apple Color Emoji','Segoe UI Emoji','Noto Color Emoji',sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(emoji, 80, 86);
    const t = new THREE.CanvasTexture(c);
    t.encoding = THREE.sRGBEncoding;
    t.needsUpdate = true;
    return t;
  }
  function shadowBlob() {
    if (shadowTex) return shadowTex;
    const c = document.createElement("canvas");
    c.width = c.height = 128;
    const g = c.getContext("2d");
    const grd = g.createRadialGradient(64, 64, 2, 64, 64, 63);
    /* 多级柔和衰减：中心也只有 0.3 左右的遮光，外圈缓慢拖尾 */
    grd.addColorStop(0.0, "rgba(20,40,16,0.22)");
    grd.addColorStop(0.30, "rgba(20,40,16,0.16)");
    grd.addColorStop(0.62, "rgba(20,40,16,0.07)");
    grd.addColorStop(0.85, "rgba(20,40,16,0.02)");
    grd.addColorStop(1.0, "rgba(20,40,16,0)");
    g.fillStyle = grd;
    g.fillRect(0, 0, 128, 128);
    shadowTex = new THREE.CanvasTexture(c);
    return shadowTex;
  }

  const PROP_KEY = "xiaoying_island_props_v1";
  /* 固定不动的道具：池水/溪流位置与朝向锁定，不可拖动、不可旋转 */
  const FIXED_PROP = { pond: true };
  function addProp(kind, root, x, z, rot, yOff) {
    const pr = { kind, root, x, z, rot: rot || 0, yOff: yOff || 0, gy: root.position.y,
      fixed: !!FIXED_PROP[kind], def: { x, z, rot: rot || 0 },
      baseScale: root.scale.x || 1, scale: propScale(kind) };
    root.userData.prop = pr;
    props.push(pr);
    return pr;
  }
  function applyProp(pr) {
    pr.root.position.x = pr.x;
    pr.root.position.z = pr.z;
    pr.root.position.y = pr.kind === "pond" ? pr.gy : groundH(pr.x, pr.z) + pr.yOff;
    pr.root.rotation.y = pr.rot;
    if (pr.kind === "tree" || pr.kind === "house") {
      const k = (Number.isFinite(pr.scale) ? pr.scale : 1) * (pr.baseScale || 1);
      pr.root.scale.setScalar(k);
    }
  }
  function saveProps() {
    try {
      const arr = props.map((p) => (p.fixed ? null : { x: p.x, z: p.z, rot: p.rot, s: p.scale }));
      localStorage.setItem(PROP_KEY, JSON.stringify(arr));
    } catch (e) {}
  }
  function loadProps() {
    try {
      const arr = JSON.parse(localStorage.getItem(PROP_KEY) || "null");
      if (!Array.isArray(arr)) return;
      arr.forEach((a, i) => {
        const pr = props[i];
        if (!pr || pr.fixed || !a) return;
        if (Number.isFinite(a.x) && Number.isFinite(a.z)) {
          pr.x = a.x; pr.z = a.z;
          if (Number.isFinite(a.rot)) pr.rot = a.rot;
          if (Number.isFinite(a.s) && (pr.kind === "tree" || pr.kind === "house")) {
            pr.scale = Math.max(0.3, Math.min(2.2, a.s));
            /* 面板"整体大小"回填取该类首个已存档件的值（单件各不相同则显示首个） */
            if (!PROP_SCALE_SEEN[pr.kind]) { PROP_SCALE_SEEN[pr.kind] = 1; PROP_SCALE[pr.kind] = pr.scale; }
          }
          applyProp(pr);
        }
      });
    } catch (e) {}
  }
  function normDeg(d) { d = d % 360; if (d < 0) d += 360; return d; }

  /* 选中高亮：脚下一圈淡金色光环（仅本地显示，不参与拾取） */
  function ensureSelRing() {
    if (selRing) return selRing;
    const g = new THREE.RingGeometry(0.86, 1.0, 56);
    const m = new THREE.MeshBasicMaterial({ color: 0xffe08a, transparent: true, opacity: 0.9,
      side: THREE.DoubleSide, depthWrite: false, depthTest: false });
    selRing = new THREE.Mesh(g, m);
    selRing.rotation.x = -Math.PI / 2;
    selRing.renderOrder = 999;
    selRing.visible = false;
    if (islandRoot) islandRoot.add(selRing);
    return selRing;
  }
  function ringRadius(pr) {
    return (pr.kind === "house" ? 1.02 : 0.78) * (Number(pr.scale) || 1) * (pr.baseScale || 1);
  }
  function placeSelRing() {
    if (!selRing || !selProp) return;
    selRing.position.set(selProp.x, groundH(selProp.x, selProp.z) + 0.09, selProp.z);
    const r0 = ringRadius(selProp);
    selRing.scale.set(r0, r0, 1);
  }
  function emitSelect() {
    if (opts && typeof opts.onSelect === "function") {
      opts.onSelect(selProp ? { kind: selProp.kind, scale: Number(selProp.scale) || 1 } : null);
    }
  }
  function selectProp(pr) {
    if (pr && pr.fixed) pr = null;
    selProp = pr || null;
    const ring = ensureSelRing();
    ring.visible = !!selProp;
    if (selProp) placeSelRing();
    emitSelect();
  }
  function setSelectedScale(v) {
    if (!selProp) return null;
    const s = Math.max(SEL_MIN, Math.min(SEL_MAX, Number(v) || 1));
    selProp.scale = s;
    applyProp(selProp);
    if (selRing && selRing.visible) placeSelRing();
    saveProps();
    return s;
  }

  function addSprite(obj) {
    const pos = pctToWorld(obj.x, obj.y);
    const gy = groundH(pos.x, pos.z);
    const tex = emojiTexture(emojiOfKey(obj.item_key));
    const mat = new THREE.SpriteMaterial({
      map: tex, transparent: true, depthWrite: false, alphaTest: 0.02,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(EMOJI_SCALE, EMOJI_SCALE, 1);
    sprite.position.set(pos.x, gy + EMOJI_SCALE * 0.5, pos.z);
    sprite.userData.id = obj.id;
    objectsRoot.add(sprite);

    const shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(0.74, 0.74),
      new THREE.MeshBasicMaterial({
        map: shadowBlob(), transparent: true, opacity: 0.62, depthWrite: false, color: 0xffffff,
      })
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.set(pos.x + 0.08, gy + 0.035, pos.z + 0.08);
    shadow.userData.id = obj.id;
    objectsRoot.add(shadow);

    hydrateObj(obj);
    sprites.set(obj.id, { sprite, shadow, obj });
    placeSprite(sprites.get(obj.id), pos);
  }

  function hydrateObj(o) {
    if (!o || o.rot != null || o.h != null) return;
    const n = o.note;
    if (typeof n === "string" && n.charAt(0) === "{") {
      try {
        const j = JSON.parse(n);
        if (Number.isFinite(j.rot)) o.rot = j.rot;
        if (Number.isFinite(j.h)) o.h = j.h;
      } catch (e) {}
    }
  }

  function placeSprite(rec, pos) {
    const gy = groundH(pos.x, pos.z);
    const h = Math.max(0, Math.min(3.4, Number(rec.obj.h) || 0));
    rec.sprite.position.set(pos.x, gy + EMOJI_SCALE * 0.5 + h, pos.z);
    rec.sprite.material.rotation = (Number(rec.obj.rot) || 0) * Math.PI / 180;
    rec.shadow.position.set(pos.x + 0.08, gy + 0.035, pos.z + 0.08);
    /* 升得越高，落影越小越淡 */
    const k = 1 - Math.min(0.55, h * 0.18);
    rec.shadow.scale.set(k, k, 1);
    rec.shadow.material.opacity = 0.62 * (0.45 + 0.55 * k);
  }

  function removeSprite(id) {
    const rec = sprites.get(id);
    if (!rec) return;
    objectsRoot.remove(rec.sprite, rec.shadow);
    rec.sprite.material.map.dispose();
    rec.sprite.material.dispose();
    rec.shadow.geometry.dispose();
    rec.shadow.material.dispose();
    sprites.delete(id);
  }/* ---------- 相机 ---------- */
  function updateCamera() {
    const x = camDist * Math.sin(camPhi) * Math.sin(camTheta);
    const y = camDist * Math.cos(camPhi) + 1.4;
    const z = camDist * Math.sin(camPhi) * Math.cos(camTheta);
    camera.position.set(x, y, z);
    camera.lookAt(0, -2.0, 0);
  }

  /* ---------- 指针交互 ---------- */
  function updateNdc(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    /* 容器尺寸为 0 时（隐藏/懒挂载）退回画布像素尺寸，避免除零导致拾取失效 */
    const w = rect.width || canvas.width || 1;
    const h = rect.height || canvas.height || 1;
    ndc.x = ((clientX - rect.left) / w) * 2 - 1;
    ndc.y = -((clientY - rect.top) / h) * 2 + 1;
  }
  function pickSprite(clientX, clientY) {
    updateNdc(clientX, clientY);
    raycaster.setFromCamera(ndc, camera);
    const list = [...sprites.values()].map((r) => r.sprite);
    const hits = raycaster.intersectObjects(list, false);
    return hits.length ? hits[0].object.userData.id : null;
  }
  function pickProp(clientX, clientY) {
    updateNdc(clientX, clientY);
    raycaster.setFromCamera(ndc, camera);
    const roots = props.filter((p) => !p.fixed).map((p) => p.root);
    const hits = raycaster.intersectObjects(roots, true);
    if (!hits.length) return null;
    let o = hits[0].object;
    while (o && !o.userData.prop) o = o.parent;
    return o ? o.userData.prop : null;
  }
  /* 屏幕点 → 地面平面交点（不夹半径，供树/房子/池塘按岛屿真实轮廓限位） */
  function pointerOnPlane(clientX, clientY) {
    updateNdc(clientX, clientY);
    raycaster.setFromCamera(ndc, camera);
    const out = new THREE.Vector3();
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -(GROUND_Y + 0.05));
    if (!raycaster.ray.intersectPlane(plane, out)) return null;
    return out;
  }
  function pointerOnGround(clientX, clientY) {
    const out = pointerOnPlane(clientX, clientY);
    if (!out) return null;
    const len = Math.hypot(out.x, out.z);
    if (len > R) { out.x *= R / len; out.z *= R / len; }
    return out;
  }

  function bindPointer() {
    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    canvas.addEventListener("pointerdown", (e) => {
      try { canvas.setPointerCapture && canvas.setPointerCapture(e.pointerId); } catch (err) {}
      const mod = e.shiftKey || e.altKey || e.button === 2;
      const id = pickSprite(e.clientX, e.clientY);
      if (id) {
        if (selProp) selectProp(null);
        drag = { id, moved: false, startX: e.clientX, startY: e.clientY, mod: mod, rot0: 0, h0: 0 };
        const rec = sprites.get(id);
        if (rec) { drag.rot0 = Number(rec.obj.rot) || 0; drag.h0 = Number(rec.obj.h) || 0; }
        canvas.style.cursor = "grabbing";
        return;
      }
      const pr = pickProp(e.clientX, e.clientY);
      if (pr) {
        pmove = { pr, moved: false, startX: e.clientX, startY: e.clientY, mod: mod,
                  x0: pr.x, z0: pr.z, rot0: pr.rot,
                  anchor: new THREE.Vector3(pr.x, pr.kind === "pond" ? 0 : pr.gy, pr.z) };
        canvas.style.cursor = "grabbing";
      } else {
        rotating = { theta: camTheta, phi: camPhi, x: e.clientX, y: e.clientY, moved: false };
      }
    });

    canvas.addEventListener("pointermove", (e) => {
      if (drag) {
        const dx = e.clientX - drag.startX, dy = e.clientY - drag.startY;
        if (Math.abs(dx) + Math.abs(dy) > 5) drag.moved = true;
        const rec = sprites.get(drag.id);
        if (rec) {
          if (drag.mod) {
            /* 旋转 + 高度：横拖转角度，竖拖调上下 */
            rec.obj.rot = normDeg(drag.rot0 + dx * 0.7);
            rec.obj.h = Math.max(0, Math.min(3.4, drag.h0 - dy * 0.012));
            placeSprite(rec, { x: rec.sprite.position.x, z: rec.sprite.position.z });
          } else {
            const p = pointerOnGround(e.clientX, e.clientY);
            if (p) placeSprite(rec, p);
          }
        }
        return;
      }
      if (pmove) {
        const dx = e.clientX - pmove.startX, dy = e.clientY - pmove.startY;
        if (Math.abs(dx) + Math.abs(dy) > 5) pmove.moved = true;
        const pr = pmove.pr;
        if (pmove.mod) {
          pr.rot = pmove.rot0 + dx * 0.012;
        } else if (pmove.moved) {
          const p = pointerOnPlane(e.clientX, e.clientY);
          if (p) {
            let nx = p.x, nz = p.z;
            const len = Math.hypot(nx, nz);
            /* 树与房子可摆到岛屿轮廓边缘（按轮廓半径限位，而不是固定 R） */
            const a = Math.atan2(nz, nx);
            const lim = pr.kind === "pond" ? R * propBound("pond")
              : edgeRadius(a) * propBound(pr.kind);
            if (len > lim) { nx *= lim / len; nz *= lim / len; }
            if (pr.kind === "pond") {
              nx = clamp(nx, -R * 0.55, R * 0.25);
              nz = clamp(nz, -R * 0.55, R * 0.55);
            } else if (pr.kind === "house") {
              if (inPond(nx, nz, 0.9)) return;
            } else if (pr.kind === "tree") {
              if (inPond(nx, nz, 0.2)) return;
            }
            pr.x = nx; pr.z = nz;
            applyProp(pr);
          }
        }
        return;
      }
      if (rotating) {
        const dx = e.clientX - rotating.x;
        const dy = e.clientY - rotating.y;
        if (Math.abs(dx) + Math.abs(dy) > 4) rotating.moved = true;
        camTheta = rotating.theta - dx * 0.006;
        camPhi = Math.max(0.55, Math.min(1.5, rotating.phi - dy * 0.005));
        updateCamera();
      }
    });

    const finish = async (e) => {
      if (pmove) {
        const m = pmove; pmove = null;
        canvas.style.cursor = "grab";
        if (m.moved) saveProps();
        else selectProp(selProp === m.pr ? null : m.pr);
        return;
      }
      if (drag) {
        const rec = sprites.get(drag.id);
        const moved = drag.moved;
        const id = drag.id;
        const mod = drag.mod, rot0 = drag.rot0, h0 = drag.h0;
        drag = null;
        canvas.style.cursor = "grab";
        if (rec && moved) {
          const p = mod
            ? { x: rec.sprite.position.x, z: rec.sprite.position.z }
            : (pointerOnGround(e.clientX, e.clientY) || {
                x: rec.sprite.position.x, z: rec.sprite.position.z,
              });
          placeSprite(rec, p);
          const pct = worldToPct(p.x, p.z);
          rec.obj.x = pct.x;
          rec.obj.y = pct.y;
          const body = {
            x: pct.x, y: pct.y,
            rot: Math.round(normDeg(Number(rec.obj.rot) || 0)),
            h: Math.round((Number(rec.obj.h) || 0) * 100) / 100,
          };
          try {
            if (window.api) await window.api("/api/island/objects/" + encodeURIComponent(id), { method: "PATCH", body: body });
          } catch (err) { console.warn("保存摆放参数失败", err); }
        } else if (rec) {
          const name = (window.__ISLAND_NAME__ || {})[rec.obj.item_key] || "这个物件";
          if (confirm("要把「" + name + "」从岛上移除吗？")) {
            const r = window.api ? await window.api("/api/island/objects/" + encodeURIComponent(id), { method: "DELETE" }) : { ok: true };
            if (r.ok) {
              removeSprite(id);
              opts.onRemoved && opts.onRemoved(id);
            }
          }
        }
        return;
      }
      if (rotating) { if (!rotating.moved) selectProp(null); rotating = null; }
    };

    canvas.addEventListener("pointerup", finish);
    canvas.addEventListener("pointercancel", () => { drag = null; rotating = null; pmove = null; });

    canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      camDist = Math.max(13, Math.min(42, camDist + Math.sign(e.deltaY) * 1.5));
      updateCamera();
    }, { passive: false });
  }/* ---------- 尺寸 ---------- */
  function resize() {
    if (!stageEl) return;
    const w = stageEl.clientWidth || 640;
    const h = stageEl.clientHeight || 480;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }

  /* ---------- 渲染循环 ---------- */
  function tick() {
    const t = clock.getElapsedTime();
    if (pondMat) pondMat.uniforms.uTime.value = t;
    if (fallMat) fallMat.uniforms.uTime.value = t;
    for (let i = 0; i < extraMats.length; i++) extraMats[i].uniforms.uTime.value = t;
    for (let i = 0; i < grassU.length; i++) grassU[i].value = t;
    for (let i = 0; i < mists.length; i++) {
      const m = mists[i];
      const u = m.userData.mist;
      m.position.y = u.base + Math.sin(t * 0.8 + u.ph) * 0.35;
      m.material.opacity = u.baseOp * (0.65 + 0.35 * Math.sin(t * 0.6 + u.ph * 2.0));
    }
    if (cloudGroup) cloudGroup.rotation.y = t * 0.008;
    if (islandRoot) islandRoot.position.y = Math.sin(t * 0.5) * 0.16;
    if (selRing && selRing.visible && selProp) {
      placeSelRing();
      selRing.material.opacity = 0.62 + 0.30 * Math.sin(t * 3.0);
    }
    for (let i = 0; i < floaters.length; i++) {
      const f = floaters[i];
      f.position.y = f.userData.baseY + Math.sin(t * 0.6 + f.userData.ph) * 0.32;
      f.rotation.y += 0.0012;
    }
    for (let i = 0; i < birds.length; i++) {
      const b = birds[i];
      const u = b.userData;
      const a = t * u.sp + u.ph;
      b.position.set(Math.cos(a) * u.r, u.y + Math.sin(t * 0.9 + u.ph) * 0.5, Math.sin(a) * u.r);
      b.scale.set(u.sc * 2.0, u.sc * 0.88 * (0.78 + 0.34 * Math.abs(Math.sin(t * 3.2 + u.ph))), 1);
    }
    renderer.render(scene, camera);
    lastFrame = performance.now();
  }

  function animate() {
    animId = requestAnimationFrame(animate);
    if (performance.now() - lastFrame < 16) return;
    tick();
  }

  function startRenderLoop() {
    animate();
    fallbackTimer = setInterval(() => {
      if (performance.now() - lastFrame > 120) tick();
    }, 60);
  }

  /* ---------- 对外接口 ---------- */
  window.Island3D = {
    ready: false,

    get sprites() { return sprites; },
    get props() { return props; },

    /* 树/房子/池塘的边界比例（0.05–1.0，相对岛屿轮廓半径）：可在任意时刻调整，立即生效 */
    setPropBounds(b) {
      if (!b || typeof b !== "object") return Object.assign({}, PROP_BOUNDS);
      ["tree", "house", "pond"].forEach((k) => {
        const v = Number(b[k]);
        if (Number.isFinite(v)) PROP_BOUNDS[k] = Math.max(0.05, Math.min(1.0, v));
      });
      return Object.assign({}, PROP_BOUNDS);
    },
    getPropBounds() { return Object.assign({}, PROP_BOUNDS); },

    /* 房子/树的大小倍率（0.3–2.2，1 = 默认大小）：立即生效并记住到本地摆放存档 */
    setPropScale(sc) {
      if (!sc || typeof sc !== "object") return Object.assign({}, PROP_SCALE);
      ["tree", "house"].forEach((k) => {
        const v = Number(sc[k]);
        if (Number.isFinite(v)) PROP_SCALE[k] = Math.max(0.3, Math.min(2.2, v));
      });
      props.forEach((pr) => {
        if (pr.kind === "tree" || pr.kind === "house") {
          pr.scale = propScale(pr.kind);
          applyProp(pr);
        }
      });
      saveProps();
      if (selProp) emitSelect();
      return Object.assign({}, PROP_SCALE);
    },
    getPropScale() { return Object.assign({}, PROP_SCALE); },

    /* 选中的单个道具：查看 / 单独调大小 / 取消选中 */
    getSelected() {
      return selProp ? { kind: selProp.kind, scale: Number(selProp.scale) || 1, x: selProp.x, z: selProp.z } : null;
    },
    setSelectedScale(v) { return setSelectedScale(v); },
    clearSelection() { selectProp(null); },
    selectAt(clientX, clientY) {
      const pr = pickProp(clientX, clientY);
      selectProp(pr);
      return pr ? { kind: pr.kind, scale: Number(pr.scale) || 1 } : null;
    },

    init(stage, options) {
      if (this.ready) return true;
      try {
        stageEl = stage;
        opts = options || {};
        if (opts.propBounds) this.setPropBounds(opts.propBounds);
        /* 调试/调参：?tb=树比例&hb=房比例&pb=池比例 覆盖边界比例 */
        const qB = {};
        [["tb", "tree"], ["hb", "house"], ["pb", "pond"]].forEach((kv) => {
          const m = new RegExp("[?&]" + kv[0] + "=([0-9.]+)").exec(location.search);
          if (m) qB[kv[1]] = Number(m[1]);
        });
        if (Object.keys(qB).length) this.setPropBounds(qB);
        canvas = document.getElementById("islandCanvas");
        if (!canvas) return false;

        renderer = new THREE.WebGLRenderer({
          canvas, antialias: true, alpha: false, preserveDrawingBuffer: true,
        });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.outputEncoding = THREE.sRGBEncoding;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.05;
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = THREE.PCFSoftShadowMap;

        scene = new THREE.Scene();
        scene.background = new THREE.Color(0x5c9fdd);
        scene.fog = new THREE.Fog(0xb7d4ea, 60, 300);
        clock = new THREE.Clock();

        camera = new THREE.PerspectiveCamera(42, 1, 0.1, 900);
        /* 调试：?d= 指定初始相机距离（不影响默认 22.5） */
        const qD = /[?&]d=([0-9.]+)/.exec(location.search);
        if (qD) camDist = Math.max(13, Math.min(42, Number(qD[1]) || 22.5));
        updateCamera();

        buildTextures();
        prepPlantMaterials();
        buildLights();
        buildSky();
        buildClouds();

        islandRoot = new THREE.Group();
        scene.add(islandRoot);
        buildIsland(islandRoot);
        buildPond(islandRoot);
        buildWaterfall(islandRoot);
        decorate(islandRoot);
        buildGrassBlades(islandRoot);

        objectsRoot = new THREE.Group();
        islandRoot.add(objectsRoot);

        buildFloaters();
        buildBirds();

        raycaster = new THREE.Raycaster();
        ndc = new THREE.Vector2();

        resize();
        if (window.ResizeObserver) new ResizeObserver(resize).observe(stageEl);
        else window.addEventListener("resize", resize);

        loadProps();
        bindPointer();
        stageEl.classList.add("mode-3d");
        this.ready = true;

        startRenderLoop();
        return true;
      } catch (e) {
        console.error("Island3D init failed", e);
        this.ready = false;
        return false;
      }
    },

    /* 世界坐标 → 画布像素坐标（像素中心），供自动化验证与调试 */
    project(x, y, z) {
      if (!this.ready) return null;
      const v = new THREE.Vector3(x, y, z).project(camera);
      const r = canvas.getBoundingClientRect();
      const w = r.width || canvas.width, h = r.height || canvas.height;
      return { x: (v.x * 0.5 + 0.5) * w, y: (-v.y * 0.5 + 0.5) * h };
    },

    /* 交互探针：返回屏幕坐标下命中的物件/道具（供自动化验证与调试） */
    pick(clientX, clientY) {
      const sid = pickSprite(clientX, clientY);
      if (sid) return { type: "sprite", id: sid };
      const pr = pickProp(clientX, clientY);
      if (pr) return { type: "prop", kind: pr.kind, x: pr.x, z: pr.z, rot: pr.rot };
      return null;
    },

    setObjects(list) {
      if (!this.ready) return;
      const keep = new Set(list.map((o) => o.id));
      for (const id of [...sprites.keys()]) {
        if (!keep.has(id)) removeSprite(id);
      }
      list.forEach((o) => {
        const rec = sprites.get(o.id);
        if (rec) {
          rec.obj = o;
          placeSprite(rec, pctToWorld(o.x, o.y));
        } else {
          addSprite(o);
        }
      });
    },

    destroy() {
      if (animId) cancelAnimationFrame(animId);
      if (fallbackTimer) clearInterval(fallbackTimer);
      animId = 0;
      fallbackTimer = 0;
    },

    debug() {
      if (!this.ready) return { ready: false };
      const list = [];
      sprites.forEach((r, id) =>
        list.push({
          id, key: r.obj.item_key,
          pos: [r.sprite.position.x, r.sprite.position.y, r.sprite.position.z],
          vis: r.sprite.visible,
          hasMap: !!(r.sprite.material && r.sprite.material.map),
          inScene: !!r.sprite.parent,
        })
      );
      return {
        ready: true,
        sprites: sprites.size,
        shadow: sunLight ? (sunLight.shadow.map ? 1 : 0) : -1,
        sceneChildren: scene ? scene.children.length : -1,
        render: { calls: renderer.info.render.calls, tris: renderer.info.render.triangles },
        props: props.map((p) => ({ kind: p.kind, x: +p.x.toFixed(2), z: +p.z.toFixed(2), rot: +p.rot.toFixed(3), y: +p.root.position.y.toFixed(2) })),
        list,
      };
    },
  };
})();