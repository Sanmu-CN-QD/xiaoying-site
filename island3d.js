/* 念屿 · 3D 天空之岛（写实版）· three.js r150 · vendor/three.min.js */
(function () {
  if (typeof THREE === "undefined") return;

  const R = 5.2;
  const ISLAND_R = 7.6;
  const EMOJI_SCALE = 1.55;
  const GROUND_Y = 0;
  const SUN_DIR = new THREE.Vector3(0.52, 0.66, 0.42).normalize();
  const POND = { x: -4.65, z: 0, rx: 2.6, rz: 1.72 };

  let renderer, scene, camera, clock, canvas, stageEl;
  let islandRoot, objectsRoot, cloudGroup, skyMesh, sunLight;
  let pondMat = null, fallMat = null;
  const grassU = [];
  const floaters = [];
  const birds = [];
  const sprites = new Map();
  const disposables = [];
  const TEX = {};
  let shadowTex = null;
  let raycaster, ndc;
  let camTheta = -0.35, camPhi = 1.36, camDist = 27.5;
  let drag = null, rotating = null;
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
  function groundH(x, z) {
    const r = Math.hypot(x, z);
    const a = Math.atan2(z, x);
    const rn = r / edgeRadius(a);
    let h = -0.62 * sstep(0.62, 1.0, rn) * sstep(0.62, 1.0, rn);
    h += (fbm(x * 0.42 + 11, z * 0.42 + 7, 3) - 0.5) * 0.16 * (1 - sstep(0.55, 0.95, rn));
    const pd = Math.hypot((x - POND.x) / (POND.rx * 1.3), (z - POND.z) / (POND.rz * 1.3));
    const k = 1 - sstep(0.74, 1.16, pd);
    return h * (1 - k) + (-0.06) * k;
  }/* ---------- 程序化无缝纹理（albedo + bump） ---------- */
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
    map.anisotropy = 4;
    const bump = new THREE.CanvasTexture(cb);
    bump.wrapS = bump.wrapT = THREE.RepeatWrapping;
    bump.anisotropy = 4;
    disposables.push(map, bump);
    return { map, bump };
  }

  function buildTextures() {
    /* 草地：深浅绿斑 + 细碎草叶噪点 */
    TEX.grass = texFromSampler(256, (u, v) => {
      const P = 6;
      const a = fbmP(u * P, v * P, 4, P, P);
      const b = fbmP(u * P * 3 + 3, v * P * 3 + 5, 3, P * 3, P * 3);
      const c = fbmP(u * P * 8, v * P * 8, 2, P * 8, P * 8);
      const t = a * 0.58 + b * 0.42;
      const k = (c - 0.5) * 34;
      return [46 + t * 50 + k, 88 + t * 56 + k * 1.1, 34 + t * 30 + k * 0.4,
        0.25 + a * 0.4 + b * 0.25 + c * 0.35];
    });

    /* 叶片（浅色，用于乘材质颜色） */
    TEX.leaf = texFromSampler(128, (u, v) => {
      const P = 6;
      const n = fbmP(u * P, v * P, 4, P, P);
      const n2 = fbmP(u * P * 4, v * P * 4, 2, P * 4, P * 4);
      const k = 0.66 + n * 0.5 + (n2 - 0.5) * 0.42;
      return [214 * k, 230 * k, 208 * k, 0.3 + n * 0.4 + n2 * 0.3];
    });

    /* 岩石：灰褐 + 横向层理 */
    TEX.rock = texFromSampler(256, (u, v) => {
      const P = 5;
      const n1 = fbmP(u * P, v * P, 5, P, P);
      const n2 = fbmP(u * P * 2 + 7, v * P * 2 + 3, 3, P * 2, P * 2);
      const band = Math.sin((v * 3 + n1 * 1.6) * 6.2832) * 0.5 + 0.5;
      const t = n1 * 0.55 + n2 * 0.45;
      const k = 0.9 + band * 0.1 + (n2 - 0.5) * 0.24;
      const crack = sstep(0.54, 0.46, n2);         // 暗色裂缝
      const cc = 1 - crack * 0.35;
      return [(104 + t * 86) * k * cc, (99 + t * 80) * k * cc, (92 + t * 70) * k * cc,
        0.3 + n1 * 0.45 + band * 0.1 - crack * 0.2];
    });/* 泥土 */
    TEX.dirt = texFromSampler(128, (u, v) => {
      const P = 6;
      const n = fbmP(u * P, v * P, 4, P, P);
      const n2 = fbmP(u * P * 4, v * P * 4, 2, P * 4, P * 4);
      const k = 0.9 + (n - 0.5) * 0.5 + (n2 - 0.5) * 0.3;
      return [128 * k + 26, 94 * k + 18, 62 * k + 10, 0.3 + n * 0.4 + n2 * 0.3];
    });

    /* 树皮：竖向纹理 */
    TEX.bark = texFromSampler(128, (u, v) => {
      const P = 4;
      const n = fbmP(u * P, v * P, 3, P, P);
      const n2 = fbmP(u * P * 4 + 1, v * P * 4, 2, P * 4, P * 4);
      const rib = Math.sin((u * 5 + n * 1.2) * 6.2832) * 0.5 + 0.5;
      const k = 0.84 + rib * 0.14 + (n2 - 0.5) * 0.2;
      return [196 * k, 176 * k, 152 * k, 0.25 + rib * 0.4 + n2 * 0.25];
    });

    /* 木墙 */
    TEX.wood = texFromSampler(128, (u, v) => {
      const P = 4;
      const n = fbmP(u * P, v * P, 3, P, P);
      const n2 = fbmP(u * P * 3, v * P * 3, 2, P * 3, P * 3);
      const rib = Math.sin((u * 4 + n * 1.4) * 6.2832) * 0.5 + 0.5;
      const k = 0.8 + rib * 0.18 + (n2 - 0.5) * 0.24;
      return [214 * k, 186 * k, 148 * k, 0.3 + rib * 0.45 + n2 * 0.25];
    });
  }

  /* ---------- 天空 / 云 / 光照 ---------- */
  function buildSky() {
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: {
        topCol: { value: new THREE.Color(0x1858c0) },
        midCol: { value: new THREE.Color(0x3f8fe0) },
        horCol: { value: new THREE.Color(0xaed3ef) },
        sunDir: { value: SUN_DIR.clone() },
      },
      vertexShader:
        "varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }",
      fragmentShader: [
        "varying vec3 vW;",
        "uniform vec3 topCol; uniform vec3 midCol; uniform vec3 horCol; uniform vec3 sunDir;",
        "void main(){",
        "  vec3 d = normalize(vW);",
        "  float h = d.y;",
        "  vec3 c = mix(horCol, midCol, smoothstep(0.0, 0.10, h));",
        "  c = mix(c, topCol, smoothstep(0.06, 0.42, h));",
        "  c = mix(c, horCol * 0.86, smoothstep(0.05, -0.35, h));",
        "  float sd = max(dot(d, normalize(sunDir)), 0.0);",
        "  c += vec3(1.0, 0.96, 0.86) * pow(sd, 320.0) * 1.6;",
        "  c += vec3(1.0, 0.94, 0.82) * pow(sd, 7.0) * 0.22;",
        "  gl_FragColor = vec4(c, 1.0);",
        "}",
      ].join("\n"),
    });
    skyMesh = new THREE.Mesh(new THREE.SphereGeometry(420, 32, 20), mat);
    skyMesh.frustumCulled = false;
    scene.add(skyMesh);
  }function cloudTexture(seed) {
    const size = 256;
    const c = document.createElement("canvas"); c.width = c.height = size;
    const g = c.getContext("2d");
    const img = g.createImageData(size, size), d = img.data;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const u = x / size, v = y / size;
        const px = (u - 0.5) * 2.0, py = (v - 0.5) * 2.0;
        const rd = Math.sqrt(px * px * 0.72 + py * py * 2.1);
        const n = fbm(u * 5 + seed, v * 5 + seed * 1.7, 5);
        const n2 = fbm(u * 11 + seed * 2, v * 11, 4);
        /* 四边渐隐，避免 sprite 出现方形边缘 */
        const fx = 1 - sstep(0.62, 0.98, Math.abs(px));
        const fy = 1 - sstep(0.55, 0.98, Math.abs(py));
        const fade = clamp(1 - rd, 0, 1) * fx * fy;
        let a = clamp(fade * 2.2 * (0.5 + n * 0.9) + (n2 - 0.5) * 0.3 * fade, 0, 1);
        a = Math.pow(a, 0.9);
        const sh = clamp(0.9 + (0.5 - v) * 0.2 + n2 * 0.08, 0.82, 1);
        const i = (y * size + x) * 4;
        d[i] = 255 * sh; d[i + 1] = 252 * sh; d[i + 2] = 250 * Math.min(1, sh + 0.05);
        d[i + 3] = a * 255;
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
    /* 环绕的云 */
    for (let i = 0; i < 12; i++) {
      const mat = new THREE.SpriteMaterial({
        map: texs[i % 3], transparent: true, depthWrite: false,
        opacity: rr(0.8, 1.0), color: 0xffffff, fog: false,
      });
      const s = new THREE.Sprite(mat);
      const a = (i / 12) * Math.PI * 2 + rr(-0.25, 0.25);
      const rad = rr(30, 70);
      const w = rr(24, 46);
      s.scale.set(w, w * rr(0.42, 0.56), 1);
      s.position.set(Math.cos(a) * rad, rr(-2, 20), Math.sin(a) * rad);
      cloudGroup.add(s);
    }
    /* 下方云海：让岛真正“悬在云上” */
    for (let i = 0; i < 10; i++) {
      const mat = new THREE.SpriteMaterial({
        map: texs[(i + 1) % 3], transparent: true, depthWrite: false,
        opacity: rr(0.4, 0.65), color: 0xf4f9ff, fog: false,
      });
      const s = new THREE.Sprite(mat);
      const a = rnd() * Math.PI * 2;
      const rad = rr(16, 52);
      const w = rr(22, 40);
      s.scale.set(w, w * rr(0.34, 0.46), 1);
      s.position.set(Math.cos(a) * rad, rr(-26, -18), Math.sin(a) * rad);
      cloudGroup.add(s);
    }
    scene.add(cloudGroup);
  }

  function buildLights() {
    scene.add(new THREE.HemisphereLight(0xbcd8ff, 0x4e6b36, 0.62));
    sunLight = new THREE.DirectionalLight(0xfff1d4, 1.3);
    sunLight.position.copy(SUN_DIR).multiplyScalar(34);
    sunLight.castShadow = true;
    sunLight.shadow.mapSize.width = sunLight.shadow.mapSize.height = 1024;
    const sc = sunLight.shadow.camera;
    sc.left = -13; sc.right = 13; sc.top = 13; sc.bottom = -13; sc.near = 4; sc.far = 80;
    sc.updateProjectionMatrix();
    sunLight.shadow.bias = -0.0012;
    sunLight.shadow.normalBias = 0.05;
    scene.add(sunLight);
    const fill = new THREE.DirectionalLight(0x9dc4ff, 0.32);
    fill.position.set(-14, 6, -10);
    scene.add(fill);
    const rim = new THREE.DirectionalLight(0xffe2b8, 0.22);
    rim.position.set(-6, -8, 12);
    scene.add(rim);
  }/* ---------- 通用网格生成 ---------- */
  function buildGrid(rows, segs, fn) {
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
    return geo;
  }

  /* ---------- 岛体：草地顶面 ---------- */
  function buildTopGeo() {
    const RINGS = 46, SEGS = 172;
    const pos = [], uv = [], idx = [];
    const pushV = (x, y, z) => { pos.push(x, y, z); uv.push(x * 0.22, z * 0.22); };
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
    geo.setIndex(idx);
    geo.computeVertexNormals();
    return geo;
  }

  function topRingY(a) {
    const r = edgeRadius(a) * 0.985;
    return groundH(Math.cos(a) * r, Math.sin(a) * r);
  }

  /* 崖壁裙边：f0→f1 为半径比例；yTop 为 "ring"（接顶面边缘）或数值 */
  function buildSkirt(f0, f1, yTop, yBot, rows, uRep, vRep) {
    return buildGrid(rows, 168, (t, af) => {
      const a = af * Math.PI * 2;
      const f = f0 + (f1 - f0) * t;
      const bump = 1 + (0.022 * Math.sin(8 * a + t * 3.1) + 0.014 * Math.sin(13 * a - t * 4.4)) * t;
      const r = edgeRadius(a) * f * bump;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      const yt = yTop === "ring" ? topRingY(a) : yTop;
      const y = yt * (1 - t) + yBot * t;
      return [x, y, z, af * uRep, t * vRep];
    });
  }

  /* 悬空岩体 */
  function buildRockGeo() {
    const H = 8.0;
    return buildGrid(40, 120, (t, af) => {
      const a = af * Math.PI * 2;
      const prof = Math.pow(1 - t, 0.55);
      const f = 0.04 + 0.844 * prof;
      const nz = 0.16 * Math.sin(3 * a + t * 2.6 + 0.8) + 0.11 * Math.sin(5 * a - t * 3.4 + 1.7)
        + 0.07 * Math.sin(9 * a + t * 5.2) + 0.04 * Math.sin(15 * a - t * 8.0 + 2.4);
      const r = edgeRadius(a) * f * (1 + nz * t * 1.25);
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      const y = -1.08 - H * t + Math.sin(a * 6 + t * 9) * 0.16 * t;
      return [x, y, z, af * 6, t * 3.4];
    });
  }function buildIsland(parent) {
    const topMat = new THREE.MeshStandardMaterial({
      map: TEX.grass.map, bumpMap: TEX.grass.bump, bumpScale: 0.55,
      roughness: 0.95, metalness: 0,
    });
    const top = new THREE.Mesh(buildTopGeo(), topMat);
    top.receiveShadow = true;
    parent.add(top);

    const grassSideMat = new THREE.MeshStandardMaterial({
      map: TEX.grass.map, bumpMap: TEX.grass.bump, bumpScale: 0.6,
      roughness: 0.95, color: 0x5f7a54,
    });
    const dirtMat = new THREE.MeshStandardMaterial({
      map: TEX.dirt.map, bumpMap: TEX.dirt.bump, bumpScale: 0.7, roughness: 1, color: 0xa8988a,
    });
    const rockMat = new THREE.MeshStandardMaterial({
      map: TEX.rock.map, bumpMap: TEX.rock.bump, bumpScale: 0.9,
      roughness: 0.97, color: 0xdedad2,
    });
    const rockFlatMat = new THREE.MeshStandardMaterial({
      map: TEX.rock.map, bumpMap: TEX.rock.bump, bumpScale: 0.8,
      roughness: 0.97, color: 0xd8d4cc, flatShading: true,
    });

    const grassSkirt = new THREE.Mesh(buildSkirt(0.985, 0.945, "ring", -0.78, 8, 9, 1), grassSideMat);
    parent.add(grassSkirt);

    const dirtSkirt = new THREE.Mesh(buildSkirt(0.945, 0.884, -0.78, -1.08, 8, 6, 1), dirtMat);
    parent.add(dirtSkirt);

    const rock = new THREE.Mesh(buildRockGeo(), rockMat);
    rock.receiveShadow = true;
    parent.add(rock);

    /* 崖壁凸起的小岩块，打破“圆柱感” */
    const chunkGeo = new THREE.IcosahedronGeometry(1, 1);
    for (let i = 0; i < 18; i++) {
      const a = rnd() * Math.PI * 2;
      const t = rr(0.04, 0.55);
      const f = 0.9 * Math.pow(1 - t, 0.55) + 0.03;
      const r = edgeRadius(a) * f * rr(0.84, 0.94);
      const m = new THREE.Mesh(chunkGeo, rockFlatMat);
      const s = rr(0.3, 0.62);
      m.position.set(Math.cos(a) * r, -1.05 - 8.0 * t, Math.sin(a) * r);
      m.scale.set(s * rr(0.9, 1.4), s * rr(1.1, 1.7), s * rr(0.9, 1.3));
      m.rotation.set(rnd() * 6.28, rnd() * 6.28, rnd() * 6.28);
      m.receiveShadow = true;
      parent.add(m);
    }

    /* 垂落藤蔓 */
    const vineMat = new THREE.MeshStandardMaterial({ color: 0x3f6a2a, roughness: 1 });
    for (let i = 0; i < 5; i++) {
      const a = rr(0, Math.PI * 2);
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
        new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 12, 0.04, 5, false),
        vineMat
      );
      parent.add(tube);
    }
  }/* ---------- 池塘与瀑布 ---------- */
  function buildPond(parent) {
    const bedMat = new THREE.MeshStandardMaterial({ color: 0x1c3b3a, roughness: 1 });
    const bed = new THREE.Mesh(new THREE.CircleGeometry(1, 48), bedMat);
    bed.rotation.x = -Math.PI / 2;
    bed.scale.set(POND.rx * 1.02, POND.rz * 1.02, 1);
    bed.position.set(POND.x, -0.04, POND.z);
    bed.receiveShadow = true;
    parent.add(bed);

    pondMat = new THREE.ShaderMaterial({
      transparent: true,
      uniforms: {
        uTime: { value: 0 },
        sky: { value: new THREE.Color(0x7fb8e0) },
        deep: { value: new THREE.Color(0x1b4c63) },
        sunDir: { value: SUN_DIR.clone() },
      },
      vertexShader:
        "varying vec2 vUv; varying vec3 vP;" +
        "void main(){ vUv = uv; vec4 w = modelMatrix * vec4(position,1.0); vP = w.xyz;" +
        " gl_Position = projectionMatrix * viewMatrix * w; }",
      fragmentShader: [
        "uniform float uTime; uniform vec3 sky; uniform vec3 deep; uniform vec3 sunDir;",
        "varying vec2 vUv; varying vec3 vP;",
        "void main(){",
        "  vec2 p = vUv - 0.5;",
        "  float r = length(p) * 2.0;",
        "  float t = uTime;",
        "  vec2 g = vec2(0.0);",
        "  g += vec2(cos(p.x * 26.0 + t * 1.7), 0.0) * 0.5;",
        "  g += vec2(0.0, cos(p.y * 22.0 - t * 1.3)) * 0.45;",
        "  g += vec2(cos((p.x + p.y) * 34.0 + t * 2.1), cos((p.x - p.y) * 30.0 - t * 1.9)) * 0.3;",
        "  vec3 n = normalize(vec3(-g.x * 0.16, 1.0, -g.y * 0.16));",
        "  vec3 v = normalize(cameraPosition - vP);",
        "  float fres = pow(1.0 - max(dot(n, v), 0.0), 3.0);",
        "  vec3 l = normalize(sunDir);",
        "  vec3 hh = normalize(l + v);",
        "  float spec = pow(max(dot(n, hh), 0.0), 180.0);",
        "  vec3 c = mix(deep, sky, clamp(fres * 0.55 + 0.08, 0.0, 1.0));",
        "  c += vec3(1.0, 0.97, 0.9) * spec * 1.4;",
        "  float edge = smoothstep(0.86, 1.02, r);",
        "  gl_FragColor = vec4(c, mix(0.9, 0.0, edge));",
        "}",
      ].join("\n"),
    });
    const pond = new THREE.Mesh(new THREE.CircleGeometry(1, 64), pondMat);
    pond.rotation.x = -Math.PI / 2;
    pond.scale.set(POND.rx, POND.rz, 1);
    pond.position.set(POND.x, 0.02, POND.z);
    parent.add(pond);

    /* 睡莲叶 */
    const padMat = new THREE.MeshStandardMaterial({
      color: 0x2f6b34, roughness: 0.85, side: THREE.DoubleSide,
    });
    const padGeo = new THREE.CircleGeometry(1, 24, 0.32, 5.64);
    for (let i = 0; i < 9; i++) {
      const a = rnd() * 6.283;
      const rad = Math.sqrt(rnd()) * 0.76;
      const s = rr(0.2, 0.36);
      const m = new THREE.Mesh(padGeo, padMat);
      m.rotation.set(-Math.PI / 2, 0, rnd() * 6.28);
      m.scale.set(s, s, 1);
      m.position.set(POND.x + Math.cos(a) * rad * POND.rx, 0.045, POND.z + Math.sin(a) * rad * POND.rz);
      parent.add(m);
    }
  }

  function fallShaderMat() {
    return new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { uTime: { value: 0 } },
      vertexShader:
        "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
      fragmentShader: [
        "uniform float uTime; varying vec2 vUv;",
        "void main(){",
        "  float t = uTime;",
        "  float streak = sin(vUv.x * 18.0 + sin(t * 3.0 + vUv.y * 10.0) * 1.0) * 0.5 + 0.5;",
        "  streak = 0.55 + pow(streak, 2.0) * 0.45;",
        "  float foam = 1.0 - smoothstep(0.0, 0.22, vUv.y);",
        "  vec3 c = mix(vec3(0.78, 0.88, 0.96), vec3(1.0), streak * 0.55 + foam * 0.9);",
        "  float a = (0.55 + streak * 0.35) * (1.0 - smoothstep(0.72, 1.0, vUv.y));",
        "  a = max(a, foam * 1.0 * (0.55 + streak * 0.45));",
        "  a *= smoothstep(0.0, 0.12, vUv.x) * smoothstep(1.0, 0.88, vUv.x);",
        "  gl_FragColor = vec4(c, clamp(a, 0.0, 0.95));",
        "}",
      ].join("\n"),
    });
  }function buildWaterfall(parent) {
    fallMat = fallShaderMat();
    /* 出水水舌（t<0.14）接垂直水帘（t>=0.14） */
    const geo = buildGrid(48, 14, (t, af) => {
      const u = af;
      let x, y, w;
      if (t < 0.09) {
        const k = t / 0.09;
        x = -7.0 - 0.3 * k;
        y = 0.02 - 0.42 * k;
        w = 3.0;
      } else {
        const k = (t - 0.09) / 0.91;
        x = -7.3 - 0.3 * k - 1.2 * k * k;
        y = -0.4 - 9.0 * k;
        w = 3.0 * (1 - 0.3 * k);
      }
      return [x, y, POND.z + (u - 0.5) * w, u, t];
    });
    const fall = new THREE.Mesh(geo, fallMat);
    parent.add(fall);

    /* 出水口白沫 */
    const foamTex = cloudTexture(5.5);
      const sheet = new THREE.Sprite(new THREE.SpriteMaterial({
        map: foamTex, transparent: true, depthWrite: false, opacity: 0.4, color: 0xffffff,
      }));
      sheet.scale.set(3.0, 0.9, 1);
      sheet.position.set(-7.0, 0.1, POND.z);
      parent.add(sheet);
  }

  /* ---------- 植被 ---------- */
  let leafMats = null, barkMat = null;

  function prepPlantMaterials() {
    leafMats = [0x3d7a30, 0x478534, 0x336b28, 0x52923c, 0x3a7430].map((c) =>
      new THREE.MeshStandardMaterial({
        map: TEX.leaf.map, bumpMap: TEX.leaf.bump, bumpScale: 0.5,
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
    const root = new THREE.Mesh(
      new THREE.CylinderGeometry(0.17 * scale, 0.3 * scale, 0.42 * scale, 9),
      barkMat
    );
    root.position.y = 0.21 * scale;
    root.castShadow = true;
    root.receiveShadow = true;
    g.add(root);
    /* 主干（略弯） */
    const pts = [];
    for (let i = 0; i <= 4; i++) {
      const t = i / 4;
      pts.push(new THREE.Vector3(
        Math.sin(t * 2.0 + scale * 3) * 0.11 * scale * t,
        0.3 * scale + t * H * 0.78,
        Math.cos(t * 1.6 + scale) * 0.09 * scale * t
      ));
    }
    const trunk = new THREE.Mesh(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 10, 0.13 * scale, 7, false),
      barkMat
    );
    trunk.castShadow = true;
    trunk.receiveShadow = true;
    g.add(trunk);
    /* 树冠：多簇小叶团 */
    const leafGeo = new THREE.IcosahedronGeometry(1, 2);
    const cy = 0.3 * scale + H * 0.78;
    const n = 11 + Math.floor(rnd() * 5);
    for (let i = 0; i < n; i++) {
      const ang = rnd() * 6.283;
      const rad = Math.pow(rnd(), 0.55) * 0.78 * scale;
      const yy = cy + rr(-0.1, 0.72) * scale;
      const s = rr(0.3, 0.62) * scale;
      const m = new THREE.Mesh(leafGeo, leafMats[Math.floor(rnd() * leafMats.length)]);
      m.position.set(Math.cos(ang) * rad, yy, Math.sin(ang) * rad);
      m.scale.set(s * rr(0.9, 1.15), s * rr(0.7, 0.95), s * rr(0.9, 1.15));
      m.rotation.set(rnd() * 6.28, rnd() * 6.28, rnd() * 6.28);
      m.castShadow = true;
      m.receiveShadow = true;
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
    const geo = new THREE.BufferGeometry();
    const v = new Float32Array([
      -0.05, 0, 0, 0.05, 0, 0, 0.03, 0.5, 0.02, -0.03, 0.5, 0.02,
    ]);
    geo.setAttribute("position", new THREE.BufferAttribute(v, 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
      color: 0x62a03f, roughness: 1, side: THREE.DoubleSide,
    });
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = { value: 0 };
      grassU.push(sh.uniforms.uTime);
      sh.vertexShader = sh.vertexShader.replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\n" +
        "float sway = sin(uTime * 1.6 + instanceMatrix[3].x * 0.7 + instanceMatrix[3].z * 0.5) * 0.08 * transformed.y;\n" +
        "transformed.x += sway; transformed.z += sway * 0.6;"
      );
    };
    const N = 700;
    const mesh = new THREE.InstancedMesh(geo, mat, N);
    const dummy = new THREE.Object3D();
    let placed = 0;
    for (let i = 0; i < N * 3 && placed < N; i++) {
      const a = rnd() * 6.283;
      const r = rr(4.4, 7.2);
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (r > edgeRadius(a) * 0.93) continue;
      if (inPond(x, z, 0.3)) continue;
      dummy.position.set(x, groundH(x, z), z);
      dummy.rotation.y = rnd() * 6.283;
      const s = rr(0.9, 1.8);
      dummy.scale.set(s, s * rr(0.8, 1.3), s);
      dummy.updateMatrix();
      mesh.setMatrixAt(placed++, dummy.matrix);
    }
    mesh.count = placed;
    mesh.instanceMatrix.needsUpdate = true;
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
    });

    /* 灌木 */
    for (let i = 0; i < 14; i++) {
      const a = rnd() * 6.283;
      const rad = rr(4.9, 7.0);
      const x = Math.cos(a) * rad, z = Math.sin(a) * rad;
      if (inPond(x, z, 0.4)) continue;
      if (rad > edgeRadius(a) * 0.92) continue;
      const s = rr(0.28, 0.5);
      const b = new THREE.Mesh(
        new THREE.IcosahedronGeometry(s, 1),
        leafMats[i % leafMats.length]
      );
      b.position.set(x, groundH(x, z) + s * 0.5, z);
      b.scale.y = 0.8;
      b.rotation.set(rnd() * 6.28, rnd() * 6.28, rnd() * 6.28);
      b.castShadow = true;
      b.receiveShadow = true;
      parent.add(b);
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
      roughness: 1, color: 0xdedad2,
    });
    const grassMat = new THREE.MeshStandardMaterial({
      map: TEX.grass.map, bumpMap: TEX.grass.bump, bumpScale: 0.4, roughness: 0.95,
    });
    for (let i = 0; i < 4; i++) {
      const g = new THREE.Group();
      const rTop = rr(0.55, 0.82);
      const h = rr(1.4, 2.1);
      const geo = new THREE.ConeGeometry(rTop, h, 14, 5, true);
      const pos = geo.attributes.position;
      const v = new THREE.Vector3();
      for (let k = 0; k < pos.count; k++) {
        v.fromBufferAttribute(pos, k);
        const a = Math.atan2(v.z, v.x);
        const n = 1 + 0.12 * Math.sin(3 * a) + 0.08 * Math.sin(5 * a + 1.3);
        v.x *= n; v.z *= n;
        pos.setXYZ(k, v.x, v.y, v.z);
      }
      geo.computeVertexNormals();
      const rock = new THREE.Mesh(geo, rockMat);
      rock.rotation.x = Math.PI;
      rock.position.y = -h / 2 + 0.05;
      g.add(rock);
      const cap = new THREE.Mesh(new THREE.CircleGeometry(rTop * 1.04, 20), grassMat);
      const uvAttr = cap.geometry.attributes.uv;
      for (let q = 0; q < uvAttr.count; q++) {
        uvAttr.setXY(q, uvAttr.getX(q) * 4, uvAttr.getY(q) * 4);
      }
      cap.rotation.x = -Math.PI / 2;
      cap.position.y = 0.06;
      g.add(cap);
      const a = rr(0, 6.283);
      const rad = rr(19, 27);
      g.position.set(Math.cos(a) * rad, rr(-10, -5.5), Math.sin(a) * rad);
      g.userData = { baseY: g.position.y, ph: rnd() * 6.28 };
      scene.add(g);
      floaters.push(g);
    }
  }

  function birdTexture() {
    const c = document.createElement("canvas");
    c.width = 64;
    c.height = 32;
    const g = c.getContext("2d");
    g.strokeStyle = "#ffffff";
    g.lineWidth = 4.5;
    g.lineCap = "round";
    g.beginPath();
    g.moveTo(6, 25);
    g.quadraticCurveTo(20, 8, 32, 23);
    g.quadraticCurveTo(44, 8, 58, 25);
    g.stroke();
    const t = new THREE.CanvasTexture(c);
    t.encoding = THREE.sRGBEncoding;
    return t;
  }

  function buildBirds() {
    const tex = birdTexture();
    for (let i = 0; i < 5; i++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({
        map: tex, transparent: true, depthWrite: false,
      }));
      s.scale.set(1, 0.5, 1);
      s.userData = { r: rr(9, 16), y: rr(4.2, 8.2), ph: rnd() * 6.28, sp: rr(0.1, 0.2), sc: rr(0.8, 1.3) };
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
    const grd = g.createRadialGradient(64, 64, 4, 64, 64, 64);
    grd.addColorStop(0, "rgba(18,38,14,0.6)");
    grd.addColorStop(0.5, "rgba(18,38,14,0.32)");
    grd.addColorStop(1, "rgba(18,38,14,0)");
    g.fillStyle = grd;
    g.fillRect(0, 0, 128, 128);
    shadowTex = new THREE.CanvasTexture(c);
    return shadowTex;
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
      new THREE.PlaneGeometry(1.15, 1.15),
      new THREE.MeshBasicMaterial({
        map: shadowBlob(), transparent: true, opacity: 0.75, depthWrite: false, color: 0xffffff,
      })
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.set(pos.x + 0.08, gy + 0.035, pos.z + 0.08);
    shadow.userData.id = obj.id;
    objectsRoot.add(shadow);

    sprites.set(obj.id, { sprite, shadow, obj });
  }

  function placeSprite(rec, pos) {
    const gy = groundH(pos.x, pos.z);
    rec.sprite.position.set(pos.x, gy + EMOJI_SCALE * 0.5, pos.z);
    rec.shadow.position.set(pos.x + 0.08, gy + 0.035, pos.z + 0.08);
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
    camera.lookAt(0, -1.1, 0);
  }

  /* ---------- 指针交互 ---------- */
  function updateNdc(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  }
  function pickSprite(clientX, clientY) {
    updateNdc(clientX, clientY);
    raycaster.setFromCamera(ndc, camera);
    const list = [...sprites.values()].map((r) => r.sprite);
    const hits = raycaster.intersectObjects(list, false);
    return hits.length ? hits[0].object.userData.id : null;
  }
  function pointerOnGround(clientX, clientY) {
    updateNdc(clientX, clientY);
    raycaster.setFromCamera(ndc, camera);
    const out = new THREE.Vector3();
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -(GROUND_Y + 0.05));
    if (!raycaster.ray.intersectPlane(plane, out)) return null;
    const len = Math.hypot(out.x, out.z);
    if (len > R) { out.x *= R / len; out.z *= R / len; }
    return out;
  }

  function bindPointer() {
    canvas.addEventListener("pointerdown", (e) => {
      canvas.setPointerCapture && canvas.setPointerCapture(e.pointerId);
      const id = pickSprite(e.clientX, e.clientY);
      if (id) {
        drag = { id, moved: false, startX: e.clientX, startY: e.clientY };
        canvas.style.cursor = "grabbing";
      } else {
        rotating = { theta: camTheta, phi: camPhi, x: e.clientX, y: e.clientY };
      }
    });

    canvas.addEventListener("pointermove", (e) => {
      if (drag) {
        if (Math.abs(e.clientX - drag.startX) + Math.abs(e.clientY - drag.startY) > 5) drag.moved = true;
        const rec = sprites.get(drag.id);
        if (rec) {
          const p = pointerOnGround(e.clientX, e.clientY);
          if (p) placeSprite(rec, p);
        }
        return;
      }
      if (rotating) {
        const dx = e.clientX - rotating.x;
        const dy = e.clientY - rotating.y;
        camTheta = rotating.theta - dx * 0.006;
        camPhi = Math.max(0.55, Math.min(1.5, rotating.phi - dy * 0.005));
        updateCamera();
      }
    });

    const finish = async (e) => {
      if (drag) {
        const rec = sprites.get(drag.id);
        const moved = drag.moved;
        const id = drag.id;
        drag = null;
        canvas.style.cursor = "grab";
        if (rec && moved) {
          const p = pointerOnGround(e.clientX, e.clientY) || {
            x: rec.sprite.position.x, z: rec.sprite.position.z,
          };
          placeSprite(rec, p);
          const pct = worldToPct(p.x, p.z);
          rec.obj.x = pct.x;
          rec.obj.y = pct.y;
          await api("/api/island/objects/" + encodeURIComponent(id), {
            method: "PATCH",
            body: { x: pct.x, y: pct.y },
          });
        } else if (rec) {
          const name = (window.__ISLAND_NAME__ || {})[rec.obj.item_key] || "这个物件";
          if (confirm("要把「" + name + "」从岛上移除吗？")) {
            const r = await api("/api/island/objects/" + encodeURIComponent(id), { method: "DELETE" });
            if (r.ok) {
              removeSprite(id);
              opts.onRemoved && opts.onRemoved(id);
            }
          }
        }
        return;
      }
      if (rotating) rotating = null;
    };

    canvas.addEventListener("pointerup", finish);
    canvas.addEventListener("pointercancel", () => { drag = null; rotating = null; });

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
    for (let i = 0; i < grassU.length; i++) grassU[i].value = t;
    if (cloudGroup) cloudGroup.rotation.y = t * 0.008;
    if (islandRoot) islandRoot.position.y = Math.sin(t * 0.5) * 0.16;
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
      b.scale.set(u.sc, u.sc * (0.45 + 0.15 * Math.abs(Math.sin(t * 3.2 + u.ph))), 1);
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

    init(stage, options) {
      if (this.ready) return true;
      try {
        stageEl = stage;
        opts = options || {};
        canvas = document.getElementById("islandCanvas");
        if (!canvas) return false;

        renderer = new THREE.WebGLRenderer({
          canvas, antialias: true, alpha: false, preserveDrawingBuffer: true,
        });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.outputEncoding = THREE.sRGBEncoding;
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = THREE.PCFSoftShadowMap;

        scene = new THREE.Scene();
        scene.background = new THREE.Color(0x69b0ea);
        scene.fog = new THREE.Fog(0xcfe2f2, 150, 420);
        clock = new THREE.Clock();

        camera = new THREE.PerspectiveCamera(42, 1, 0.1, 900);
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

    setObjects(list) {
      if (!this.ready) return;
      const keep = new Set(list.map((o) => o.id));
      for (const id of [...sprites.keys()]) {
        if (!keep.has(id)) removeSprite(id);
      }
      list.forEach((o) => {
        const rec = sprites.get(o.id);
        if (rec) {
          placeSprite(rec, pctToWorld(o.x, o.y));
          rec.obj = o;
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
        list,
      };
    },
  };
})();