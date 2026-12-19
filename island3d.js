/* 念屿 · 3D 天空之岛（three.js r150，本地 vendor/three.min.js） */
(function () {
  if (typeof THREE === "undefined") return;

  const R = 5.2;             // 物件可摆放半径（世界单位）
  const ISLAND_R = 7.6;      // 岛面草地半径
  const EMOJI_SCALE = 1.55;  // 物件精灵大小
  const GROUND_Y = 0;        // 草地顶面高度

  let renderer, scene, camera, clock, canvas, stageEl;
  let islandRoot, objectsRoot, cloudGroup;
  let pondMat, fallMat;
  const floaters = [];       // 空中飘浮物（迷你浮岛 / 小莲叶）
  const birds = [];
  const sprites = new Map(); // id -> { sprite, shadow, obj }
  let raycaster, ndc;
  let camTheta = -0.35, camPhi = 1.42, camDist = 24.5;
  let drag = null, rotating = null;
  let opts = {};
  let animId = 0;

  /* ---------- 坐标换算：百分比 <-> 世界坐标 ---------- */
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

  /* ---------- 伪随机（固定种子，构图每次一致） ---------- */
  let _seed = 20241219;
  function rnd() {
    _seed = (_seed * 1664525 + 1013904223) >>> 0;
    return _seed / 4294967296;
  }
  function rr(a, b) { return a + rnd() * (b - a); }

  /* ---------- 纹理 ---------- */
  function noiseTexture(base, spots, count, rmin, rmax, rx, ry) {
    const c = document.createElement("canvas");
    c.width = c.height = 256;
    const g = c.getContext("2d");
    g.fillStyle = base;
    g.fillRect(0, 0, 256, 256);
    for (let i = 0; i < count; i++) {
      g.fillStyle = spots[Math.floor(rnd() * spots.length)];
      g.globalAlpha = 0.18 + rnd() * 0.4;
      const r = rmin + rnd() * (rmax - rmin);
      g.beginPath();
      g.arc(rnd() * 256, rnd() * 256, r, 0, 6.283);
      g.fill();
    }
    g.globalAlpha = 1;
    const t = new THREE.CanvasTexture(c);
    t.encoding = THREE.sRGBEncoding;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(rx || 3, ry || 3);
    return t;
  }

  function emojiTexture(emoji) {
    const c = document.createElement("canvas");
    c.width = c.height = 128;
    const g = c.getContext("2d");
    g.font = "106px 'Apple Color Emoji','Segoe UI Emoji','Noto Color Emoji',sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(emoji, 64, 68);
    const t = new THREE.CanvasTexture(c);
    t.encoding = THREE.sRGBEncoding;
    t.needsUpdate = true;
    return t;
  }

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

  /* ---------- 天空与云 ---------- */
  function buildSky() {
    const sky = new THREE.Mesh(
      new THREE.SphereGeometry(300, 24, 16),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: {
          top: { value: new THREE.Color(0x0f5fd0) },
          mid: { value: new THREE.Color(0x2f93f0) },
          bot: { value: new THREE.Color(0x86cbf8) },
        },
        vertexShader:
          "varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
        fragmentShader:
          "varying vec3 vP; uniform vec3 top; uniform vec3 mid; uniform vec3 bot;" +
          "void main(){ float h = normalize(vP).y;" +
          " vec3 c = h > 0.0 ? mix(mid, top, smoothstep(0.0, 0.62, h)) : mix(mid, bot, smoothstep(0.02, 0.35, -h));" +
          " gl_FragColor = vec4(c, 1.0); }",
      })
    );
    scene.add(sky);
  }

  function buildClouds() {
    cloudGroup = new THREE.Group();
    const geo = new THREE.SphereGeometry(1, 14, 10);
    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0x8fb8e0, emissiveIntensity: 0.35 });
    const mkCloud = (scale) => {
      const g = new THREE.Group();
      const n = 5 + Math.floor(rnd() * 3);
      for (let i = 0; i < n; i++) {
        const t = i / (n - 1) - 0.5;
        const r = (0.62 + rnd() * 0.5) * (1 - Math.abs(t) * 0.85) * scale;
        const m = new THREE.Mesh(geo, mat);
        m.position.set(t * scale * 2.6, rr(-0.18, 0.3) * scale, rr(-0.5, 0.5) * scale);
        m.scale.set(r, r * 0.78, r);
        g.add(m);
      }
      const base = new THREE.Mesh(geo, mat);
      base.position.set(0, -0.12 * scale, 0);
      base.scale.set(scale * 1.5, scale * 0.42, scale * 0.8);
      g.add(base);
      return g;
    };
    for (let i = 0; i < 12; i++) {
      const c = mkCloud(rr(1.6, 3.6));
      const a = (i / 12) * Math.PI * 2 + rr(-0.2, 0.2);
      const rad = rr(26, 52);
      c.position.set(Math.cos(a) * rad, rr(-13, 16), Math.sin(a) * rad);
      c.rotation.y = rr(0, 6.28);
      cloudGroup.add(c);
    }
    scene.add(cloudGroup);
  }

  /* ---------- 岛体 ---------- */
  function islandShape(radius, seed) {
    const N = 110;
    const pts = [];
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2;
      const n =
        1 +
        0.05 * Math.sin(3 * a + seed) +
        0.032 * Math.sin(5 * a + seed * 2.3) +
        0.022 * Math.sin(9 * a + seed * 4.1);
      pts.push(new THREE.Vector2(Math.cos(a) * radius * n, Math.sin(a) * radius * n));
    }
    return new THREE.Shape(pts);
  }

  /** 带倒角的层块，顶面对齐 topY */
  function slab(shape, topY, depth, bevel, mat) {
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: depth,
      bevelEnabled: true,
      bevelSize: bevel,
      bevelThickness: bevel,
      bevelSegments: 2,
      curveSegments: 1,
    });
    geo.rotateX(-Math.PI / 2);
    geo.computeBoundingBox();
    geo.translate(0, topY - geo.boundingBox.max.y, 0);
    return new THREE.Mesh(geo, mat);
  }

  /** 岛底悬空岩体：上宽下尖，带岩棱起伏 */
  function buildRock() {
    const H = 6.8;
    const geo = new THREE.CylinderGeometry(ISLAND_R * 0.99, 0.45, H, 56, 16, true);
    const pos = geo.attributes.position;
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      const t = (v.y + H / 2) / H; // 0 底 → 1 顶
      const a = Math.atan2(v.z, v.x);
      const n =
        1 +
        0.09 * Math.sin(3 * a + t * 2.2) +
        0.06 * Math.sin(5 * a - t * 3.4) +
        0.04 * Math.sin(9 * a + t * 5.5);
      const prof = 1 + 0.13 * Math.sin(t * 8.5 + 0.6) * (1 - t);
      v.x *= n * prof;
      v.z *= n * prof;
      v.y += Math.sin(a * 4 + t * 7) * 0.22 * (1 - t);
      pos.setXYZ(i, v.x, v.y, v.z);
    }
    geo.computeVertexNormals();
    const rockTex = noiseTexture("#8f8478", ["#a79c8e", "#6d6459", "#b8ad9c", "#5f574e"], 700, 3, 12, 3, 2);
    const rock = new THREE.Mesh(
      geo,
      new THREE.MeshStandardMaterial({ map: rockTex, roughness: 1, flatShading: true })
    );
    rock.position.y = -H / 2 - 0.2;
    return rock;
  }

  function buildIsland(parent) {
    // 草皮下的土层
    const dirt = slab(
      islandShape(ISLAND_R * 0.99, 0.7), -0.42, 0.34, 0.2,
      new THREE.MeshStandardMaterial({
        map: noiseTexture("#8a6a45", ["#9c7a52", "#6f5233", "#a98a60", "#5c4429"], 500, 3, 10, 4, 1),
        roughness: 1,
      })
    );
    parent.add(dirt);

    // 草地（顶面 = GROUND_Y = 0）
    const grass = slab(
      islandShape(ISLAND_R, 1.9), GROUND_Y, 0.42, 0.2,
      new THREE.MeshStandardMaterial({
        map: noiseTexture("#4fa337", ["#66b842", "#3a8a2b", "#7cc94f", "#2e7424"], 900, 3, 12, 4, 4),
        roughness: 1,
      })
    );
    parent.add(grass);

    parent.add(buildRock());
  }

  /* ---------- 池塘与瀑布 ---------- */
  const POND = { x: -1.3, z: -0.7, rx: 2.5, rz: 1.75 };

  function buildPond(parent) {
    pondMat = new THREE.ShaderMaterial({
      transparent: true,
      uniforms: { uTime: { value: 0 } },
      vertexShader:
        "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
      fragmentShader:
        "uniform float uTime; varying vec2 vUv;" +
        "void main(){" +
        " vec2 p = vUv - 0.5;" +
        " float r = length(p) * 2.0;" +
        " float w = sin(p.x * 26.0 + uTime * 1.6) * sin(p.y * 22.0 - uTime * 1.2) * 0.5 + 0.5;" +
        " vec3 c = mix(vec3(0.05, 0.52, 0.78), vec3(0.55, 0.9, 0.98), w * 0.55 + 0.25);" +
        " c += vec3(0.25) * smoothstep(0.72, 0.95, w);" +
        " float edge = smoothstep(0.82, 1.0, r);" +
        " c = mix(c, vec3(0.85, 0.95, 1.0), edge * 0.5);" +
        " gl_FragColor = vec4(c, 0.94); }",
    });
    const pond = new THREE.Mesh(new THREE.CircleGeometry(1, 48), pondMat);
    pond.rotation.x = -Math.PI / 2;
    pond.scale.set(POND.rx, POND.rz, 1);
    pond.position.set(POND.x, 0.035, POND.z);
    parent.add(pond);

    // 池中小莲叶
    const padMat = new THREE.MeshStandardMaterial({ color: 0x4fae38, roughness: 0.9, side: THREE.DoubleSide });
    for (let i = 0; i < 8; i++) {
      const a = rnd() * 6.283;
      const rad = Math.sqrt(rnd()) * 0.78;
      const pad = new THREE.Mesh(new THREE.CircleGeometry(rr(0.22, 0.36), 20, 0.35, 5.6), padMat);
      pad.rotation.set(-Math.PI / 2, 0, rnd() * 6.28);
      pad.position.set(POND.x + Math.cos(a) * rad * POND.rx, 0.06, POND.z + Math.sin(a) * rad * POND.rz);
      parent.add(pad);
    }
  }

  function buildWaterfall(parent) {
    fallMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: { uTime: { value: 0 } },
      vertexShader:
        "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
      fragmentShader:
        "uniform float uTime; varying vec2 vUv;" +
        "void main(){" +
        " float s = fract(vUv.y * 3.0 - uTime * 1.1 + sin(vUv.x * 9.0) * 0.12);" +
        " float fade = smoothstep(0.0, 0.5, vUv.y);" +
        " float edge = smoothstep(0.0, 0.22, vUv.x) * smoothstep(1.0, 0.78, vUv.x);" +
        " float a = fade * edge * (0.6 + 0.4 * smoothstep(0.2, 0.9, s));" +
        " vec3 c = mix(vec3(0.32, 0.72, 0.92), vec3(0.92, 0.98, 1.0), s);" +
        " gl_FragColor = vec4(c, a * 0.95); }",
    });
    const fall = new THREE.Mesh(new THREE.PlaneGeometry(1.15, 5.2, 1, 8), fallMat);
    fall.position.set(-5.95, -2.55, 4.5);
    fall.rotation.y = -0.62;
    parent.add(fall);
  }

  /* ---------- 植被与建筑 ---------- */
  function makeTree(scale) {
    const g = new THREE.Group();
    const trunk = new THREE.Mesh(
      new THREE.CylinderGeometry(0.14 * scale, 0.24 * scale, 1.5 * scale, 8),
      new THREE.MeshStandardMaterial({ color: 0x8a5a34, roughness: 1 })
    );
    trunk.position.y = 0.75 * scale;
    g.add(trunk);
    const cols = [0x3f9a2e, 0x55b23c, 0x2f8426, 0x69c247];
    const blobs = [
      [0, 2.0, 0, 1.0],
      [0.5, 1.7, 0.25, 0.72],
      [-0.5, 1.75, -0.2, 0.68],
      [0.1, 2.55, -0.1, 0.7],
    ];
    blobs.forEach((b, i) => {
      const m = new THREE.Mesh(
        new THREE.IcosahedronGeometry(b[3] * scale, 1),
        new THREE.MeshStandardMaterial({ color: cols[i % cols.length], roughness: 1, flatShading: true })
      );
      m.position.set(b[0] * scale, b[1] * scale, b[2] * scale);
      g.add(m);
    });
    return g;
  }

  function makeHouse(scale, bodyCol, roofCol) {
    const g = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(1.25 * scale, 0.95 * scale, 1.05 * scale),
      new THREE.MeshStandardMaterial({ color: bodyCol, roughness: 0.95 })
    );
    body.position.y = 0.475 * scale;
    g.add(body);

    const roof = new THREE.Mesh(
      new THREE.ConeGeometry(1.08 * scale, 0.8 * scale, 4),
      new THREE.MeshStandardMaterial({ color: roofCol, roughness: 0.95, flatShading: true })
    );
    roof.position.y = 1.32 * scale;
    roof.rotation.y = Math.PI / 4;
    g.add(roof);

    const door = new THREE.Mesh(
      new THREE.BoxGeometry(0.3 * scale, 0.5 * scale, 0.05 * scale),
      new THREE.MeshStandardMaterial({ color: 0x6b4326, roughness: 1 })
    );
    door.position.set(-0.25 * scale, 0.25 * scale, 0.53 * scale);
    g.add(door);

    const win = new THREE.Mesh(
      new THREE.BoxGeometry(0.28 * scale, 0.28 * scale, 0.05 * scale),
      new THREE.MeshStandardMaterial({ color: 0xffe6a0, emissive: 0xffc24d, emissiveIntensity: 0.35 })
    );
    win.position.set(0.3 * scale, 0.58 * scale, 0.53 * scale);
    g.add(win);

    const chim = new THREE.Mesh(
      new THREE.BoxGeometry(0.2 * scale, 0.6 * scale, 0.2 * scale),
      new THREE.MeshStandardMaterial({ color: 0xb0705a, roughness: 1 })
    );
    chim.position.set(0.32 * scale, 1.5 * scale, -0.2 * scale);
    g.add(chim);
    return g;
  }

  function inPond(x, z, pad) {
    const dx = (x - POND.x) / (POND.rx + (pad || 0));
    const dz = (z - POND.z) / (POND.rz + (pad || 0));
    return dx * dx + dz * dz < 1;
  }

  /** 岛上的树、小屋、灌木、花（都放在外圈，把中间留给纪念物件） */
  function decorate(parent) {
    const trees = [
      [5.75, -2.6, 1.05], [-5.4, -2.4, 0.95], [1.6, -6.15, 1.15],
      [-3.4, 5.15, 0.85], [4.7, 4.3, 0.8],
    ];
    trees.forEach((t) => {
      const m = makeTree(t[2]);
      m.position.set(t[0], GROUND_Y, t[1]);
      m.rotation.y = rnd() * 6.28;
      parent.add(m);
    });

    const houses = [
      [-5.45, 1.3, 0.95, 0xfff1d0, 0xc5583e],
      [5.75, 0.8, 0.85, 0xf6e3bd, 0xa8482f],
    ];
    houses.forEach((h) => {
      const m = makeHouse(h[2], h[3], h[4]);
      m.position.set(h[0], GROUND_Y, h[1]);
      m.rotation.y = Math.atan2(h[0], h[1]) * 0.7 + 0.2;
      parent.add(m);
    });

    // 灌木
    const bushMat = new THREE.MeshStandardMaterial({ color: 0x3d8f2c, roughness: 1, flatShading: true });
    for (let i = 0; i < 12; i++) {
      const a = rnd() * 6.283;
      const rad = rr(4.9, 7.0);
      const x = Math.cos(a) * rad, z = Math.sin(a) * rad;
      if (inPond(x, z, 0.3)) continue;
      const s = rr(0.28, 0.5);
      const b = new THREE.Mesh(new THREE.IcosahedronGeometry(s, 1), bushMat);
      b.position.set(x, GROUND_Y + s * 0.55, z);
      b.scale.y = 0.8;
      b.rotation.y = rnd() * 6.28;
      parent.add(b);
    }

    // 小白花
    const texs = [
      flowerTexture("#ffffff", "#ffd23f"),
      flowerTexture("#fff3a8", "#f2a03d"),
      flowerTexture("#ffe9f0", "#ffb3c7"),
    ];
    const mats = texs.map(
      (t) => new THREE.SpriteMaterial({ map: t, transparent: true, alphaTest: 0.1, depthWrite: false })
    );
    for (let i = 0; i < 52; i++) {
      const a = rnd() * 6.283;
      const rad = rr(4.6, 7.2);
      const x = Math.cos(a) * rad, z = Math.sin(a) * rad;
      if (inPond(x, z, 0.35)) continue;
      const sp = new THREE.Sprite(mats[i % 3]);
      const s = rr(0.36, 0.62);
      sp.scale.set(s, s, 1);
      sp.position.set(x, GROUND_Y + 0.1 + s * 0.5, z);
      parent.add(sp);
    }
  }

  /* ---------- 空中飘浮物 ---------- */
  function buildFloaters() {
    const padMat = new THREE.MeshStandardMaterial({ color: 0x4fb03a, roughness: 0.9, side: THREE.DoubleSide });
    for (let i = 0; i < 7; i++) {
      const pad = new THREE.Mesh(new THREE.CircleGeometry(rr(0.32, 0.62), 24, 0.4, 5.6), padMat);
      pad.rotation.set(-Math.PI / 2 + rr(-0.3, 0.3), 0, rnd() * 6.28);
      const a = rr(0, 6.283);
      const rad = rr(10.2, 13.2);
      pad.position.set(Math.cos(a) * rad, rr(-6.5, -1.2), Math.sin(a) * rad);
      pad.userData = { baseY: pad.position.y, ph: rnd() * 6.28 };
      scene.add(pad);
      floaters.push(pad);
    }

    const rockMat = new THREE.MeshStandardMaterial({
      map: noiseTexture("#8f8478", ["#a79c8e", "#6d6459", "#b8ad9c"], 300, 4, 12, 2, 1),
      roughness: 1,
      flatShading: true,
    });
    const grassMat = new THREE.MeshStandardMaterial({ color: 0x5da83c, roughness: 1 });
    for (let i = 0; i < 4; i++) {
      const g = new THREE.Group();
      const rTop = rr(0.7, 1.1);
      const h = rr(1.6, 2.4);
      const rock = new THREE.Mesh(new THREE.ConeGeometry(rTop * 0.92, h, 7, 1), rockMat);
      rock.rotation.x = Math.PI;
      rock.position.y = -h / 2 + 0.06;
      g.add(rock);
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rTop * 0.96, 0.22, 14), grassMat);
      cap.position.y = 0.06;
      g.add(cap);
      const a = rr(0, 6.283);
      const rad = rr(9.5, 11.5);
      g.position.set(Math.cos(a) * rad, rr(-5.2, -1.6), Math.sin(a) * rad);
      g.userData = { baseY: g.position.y, ph: rnd() * 6.28 };
      scene.add(g);
      floaters.push(g);
    }
  }

  function buildBirds() {
    const tex = birdTexture();
    for (let i = 0; i < 3; i++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
      s.scale.set(1, 0.5, 1);
      s.userData = { r: rr(10, 14), y: rr(4.2, 7.5), ph: rnd() * 6.28, sp: rr(0.12, 0.2), sc: rr(0.9, 1.3) };
      scene.add(s);
      birds.push(s);
    }
  }

  /* ---------- 物件（Sprite + 手绘阴影） ---------- */
  function emojiOfKey(key) {
    const map = window.__ISLAND_EMOJI__ || {};
    return map[key] || "❔";
  }

  function addSprite(obj) {
    const pos = pctToWorld(obj.x, obj.y);

    const tex = emojiTexture(emojiOfKey(obj.item_key));
    const mat = new THREE.SpriteMaterial({
      map: tex,
      transparent: true,
      depthWrite: false,
      alphaTest: 0.02,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(EMOJI_SCALE, EMOJI_SCALE, 1);
    sprite.position.set(pos.x, GROUND_Y + EMOJI_SCALE * 0.5, pos.z);
    sprite.userData.id = obj.id;
    objectsRoot.add(sprite);

    const shadow = new THREE.Mesh(
      new THREE.CircleGeometry(0.42, 20),
      new THREE.MeshBasicMaterial({ color: 0x1d3a10, transparent: true, opacity: 0.28, depthWrite: false })
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.set(pos.x + 0.1, GROUND_Y + 0.02, pos.z + 0.1);
    shadow.userData.id = obj.id;
    objectsRoot.add(shadow);

    sprites.set(obj.id, { sprite, shadow, obj });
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
  }

  /* ---------- 相机 ---------- */
  function updateCamera() {
    const x = camDist * Math.sin(camPhi) * Math.sin(camTheta);
    const y = camDist * Math.cos(camPhi) + 1.4;
    const z = camDist * Math.sin(camPhi) * Math.cos(camTheta);
    camera.position.set(x, y, z);
    camera.lookAt(0, -0.9, 0);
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
          if (p) {
            rec.sprite.position.x = p.x;
            rec.sprite.position.z = p.z;
            rec.shadow.position.x = p.x + 0.1;
            rec.shadow.position.z = p.z + 0.1;
          }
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
            x: rec.sprite.position.x,
            z: rec.sprite.position.z,
          };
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

    canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        camDist = Math.max(13, Math.min(40, camDist + Math.sign(e.deltaY) * 1.5));
        updateCamera();
      },
      { passive: false }
    );
  }

  /* ---------- 尺寸 ---------- */
  function resize() {
    if (!stageEl) return;
    const w = stageEl.clientWidth || 640;
    const h = stageEl.clientHeight || 480;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }

  /* ---------- 渲染循环 ---------- */
  let lastFrame = 0;

  function tick() {
    const t = clock.getElapsedTime();
    if (pondMat) pondMat.uniforms.uTime.value = t;
    if (fallMat) fallMat.uniforms.uTime.value = t;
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

  let fallbackTimer = 0;
  function startRenderLoop() {
    animate();
    fallbackTimer = setInterval(() => {
      if (performance.now() - lastFrame > 120) tick();
    }, 60);
  }

  /* ---------- 对外接口 ---------- */
  window.Island3D = {
    ready: false,

    get sprites() {
      return sprites;
    },

    init(stage, options) {
      if (this.ready) return true;
      try {
        stageEl = stage;
        opts = options || {};
        canvas = document.getElementById("islandCanvas");
        if (!canvas) return false;

        renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, preserveDrawingBuffer: true });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.outputEncoding = THREE.sRGBEncoding;

        scene = new THREE.Scene();
        scene.background = new THREE.Color(0x2f93f0);
        clock = new THREE.Clock();

        camera = new THREE.PerspectiveCamera(42, 1, 0.1, 800);
        updateCamera();

        // 日间光照：蓝天漫射 + 暖阳 + 冷补光
        scene.add(new THREE.HemisphereLight(0xcfe6ff, 0x5f7f42, 0.72));
        const sun = new THREE.DirectionalLight(0xfff0cf, 1.05);
        sun.position.set(11, 18, 9);
        scene.add(sun);
        const fill = new THREE.DirectionalLight(0x9fc6ff, 0.28);
        fill.position.set(-10, 4, -8);
        scene.add(fill);

        buildSky();
        buildClouds();

        islandRoot = new THREE.Group();
        scene.add(islandRoot);
        buildIsland(islandRoot);
        buildPond(islandRoot);
        buildWaterfall(islandRoot);
        decorate(islandRoot);

        objectsRoot = new THREE.Group();
        islandRoot.add(objectsRoot);

        buildFloaters();
        buildBirds();

        raycaster = new THREE.Raycaster();
        ndc = new THREE.Vector2();

        resize();
        if (window.ResizeObserver) {
          new ResizeObserver(resize).observe(stageEl);
        } else {
          window.addEventListener("resize", resize);
        }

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
          const pos = pctToWorld(o.x, o.y);
          rec.sprite.position.x = pos.x;
          rec.sprite.position.z = pos.z;
          rec.shadow.position.x = pos.x + 0.1;
          rec.shadow.position.z = pos.z + 0.1;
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
          id,
          key: r.obj.item_key,
          pos: [r.sprite.position.x, r.sprite.position.y, r.sprite.position.z],
          vis: r.sprite.visible,
          hasMap: !!(r.sprite.material && r.sprite.material.map),
          inScene: !!r.sprite.parent,
        })
      );
      return {
        ready: true,
        sprites: sprites.size,
        sceneChildren: scene ? scene.children.length : -1,
        render: { calls: renderer.info.render.calls, tris: renderer.info.render.triangles },
        list,
      };
    },
  };
})();
