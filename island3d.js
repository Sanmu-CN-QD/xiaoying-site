/* 念屿 · 3D 岛屿（three.js r150，本地 vendor/three.min.js） */
(function () {
  if (typeof THREE === "undefined") return;

  const R = 7.2;            // 物件可摆放半径（世界单位）
  let GROUND_Y = 0.9;       // 草地顶面高度（init 时按真实几何计算）
  const EMOJI_SCALE = 1.75; // 物件精灵大小

  let renderer, scene, camera, clock, canvas, stageEl;
  let waterMat, starMats = [];
  let objectsRoot;
  const sprites = new Map(); // id -> { sprite, shadow, obj }
  let raycaster, ndc;
  let camTheta = 0.55, camPhi = 0.95, camDist = 27;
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

  /* ---------- 纹理 ---------- */
  function noiseTexture(base, spots, count, rmin, rmax, repeat) {
    const c = document.createElement("canvas");
    c.width = c.height = 256;
    const g = c.getContext("2d");
    g.fillStyle = base;
    g.fillRect(0, 0, 256, 256);
    for (let i = 0; i < count; i++) {
      g.fillStyle = spots[Math.floor(Math.random() * spots.length)];
      g.globalAlpha = 0.2 + Math.random() * 0.45;
      const r = rmin + Math.random() * (rmax - rmin);
      g.beginPath();
      g.arc(Math.random() * 256, Math.random() * 256, r, 0, 6.283);
      g.fill();
    }
    g.globalAlpha = 1;
    const t = new THREE.CanvasTexture(c);
    t.encoding = THREE.sRGBEncoding;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    const rp = repeat || 3;
    t.repeat.set(rp, rp);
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

  /* ---------- 场景搭建 ---------- */
  function buildSky() {
    const sky = new THREE.Mesh(
      new THREE.SphereGeometry(160, 24, 16),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: {
          top: { value: new THREE.Color(0x050f1d) },
          mid: { value: new THREE.Color(0x16324c) },
          bot: { value: new THREE.Color(0x24435c) },
        },
        vertexShader:
          "varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
        fragmentShader:
          "varying vec3 vP; uniform vec3 top; uniform vec3 mid; uniform vec3 bot;" +
          "void main(){ float h = normalize(vP).y;" +
          " vec3 c = h > 0.0 ? mix(mid, top, smoothstep(0.0, 0.6, h)) : mix(mid, bot, smoothstep(0.0, 0.3, -h));" +
          " gl_FragColor = vec4(c, 1.0); }",
      })
    );
    scene.add(sky);
  }

  function buildStars() {
    for (let layer = 0; layer < 2; layer++) {
      const n = 320;
      const pos = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        const u = Math.random();
        const v = Math.random();
        const theta = u * Math.PI * 2;
        const phi = Math.acos(0.22 + v * 0.78); // 只在上半球
        const r = 120 + Math.random() * 26;
        pos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
        pos[i * 3 + 1] = r * Math.cos(phi) + 6;
        pos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      const mat = new THREE.PointsMaterial({
        color: layer === 0 ? 0xffffff : 0xffe6b0,
        size: layer === 0 ? 0.9 : 1.5,
        sizeAttenuation: true,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
      });
      scene.add(new THREE.Points(geo, mat));
      starMats.push(mat);
    }
  }

  function buildWater() {
    const geo = new THREE.PlaneGeometry(160, 160, 96, 96);
    waterMat = new THREE.ShaderMaterial({
      transparent: true,
      uniforms: {
        uTime: { value: 0 },
        uDeep: { value: new THREE.Color(0x0a2540) },
        uShallow: { value: new THREE.Color(0x2d6f8a) },
        uFoam: { value: new THREE.Color(0xd8eef2) },
        uShore: { value: 9.4 },
      },
      vertexShader:
        "uniform float uTime; varying float vH; varying float vR;" +
        "void main(){ vec3 p = position;" +
        " float h = sin(p.x * 0.55 + uTime * 1.1) * 0.08 + sin(p.y * 0.42 + uTime * 1.4) * 0.07 + sin((p.x + p.y) * 0.33 + uTime * 0.7) * 0.04;" +
        " p.z += h; vH = h; vR = length(position.xy);" +
        " gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0); }",
      fragmentShader:
        "uniform vec3 uDeep; uniform vec3 uShallow; uniform vec3 uFoam; uniform float uShore; varying float vH; varying float vR;" +
        "void main(){ float k = smoothstep(-0.13, 0.13, vH);" +
        " vec3 c = mix(uDeep, uShallow, k * 0.8);" +
        " float shallow = 1.0 - smoothstep(uShore, 14.0, vR);" +
        " c = mix(c, vec3(0.24, 0.52, 0.62), shallow * 0.5);" +
        " float foam = 1.0 - smoothstep(0.0, 0.75, abs(vR - (uShore + 0.15)));" +
        " c = mix(c, uFoam, foam * 0.4);" +
        " c += vec3(0.08) * smoothstep(0.10, 0.2, vH);" +
        " gl_FragColor = vec4(c, 0.95); }",
    });
    const water = new THREE.Mesh(geo, waterMat);
    water.rotation.x = -Math.PI / 2;
    water.position.y = -1.15;
    scene.add(water);
  }

  /** 带自然起伏的海岸线轮廓 */
  function islandShape(radius, seed) {
    const N = 96;
    const pts = [];
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2;
      const n =
        1 +
        0.045 * Math.sin(3 * a + seed) +
        0.03 * Math.sin(5 * a + seed * 2.3) +
        0.02 * Math.sin(8 * a + seed * 4.1);
      const r = radius * n;
      pts.push(new THREE.Vector2(Math.cos(a) * r, Math.sin(a) * r));
    }
    return new THREE.Shape(pts);
  }

  /** 带倒角的层块：从 bottom 起、厚 depth，边缘 bevel 圆弧 */
  function slab(radius, seed, bottom, depth, bevel, mat) {
    const geo = new THREE.ExtrudeGeometry(islandShape(radius, seed), {
      depth: depth,
      bevelEnabled: true,
      bevelSize: bevel,
      bevelThickness: bevel,
      bevelSegments: 2,
      curveSegments: 1,
    });
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, bottom, 0);
    geo.computeBoundingBox();
    return new THREE.Mesh(geo, mat);
  }

  function buildIsland() {
    const g = new THREE.Group();

    // 岩壁底座（露出水面 1 米多，让岛有厚度）
    const rock = slab(
      8.2, 0.7, -2.3, 2.0, 0.25,
      new THREE.MeshStandardMaterial({
        map: noiseTexture("#4a4038", ["#5d5147", "#3c342d", "#6a5b4c"], 500, 2, 9, 0.35),
        roughness: 1,
      })
    );
    g.add(rock);

    // 沙滩
    const sand = slab(
      7.95, 0.7, 0.0, 0.46, 0.22,
      new THREE.MeshStandardMaterial({
        map: noiseTexture("#e6d3aa", ["#f2e3bf", "#d8c296", "#cdb488", "#f7ecd0"], 900, 1, 5, 0.35),
        roughness: 1,
      })
    );
    g.add(sand);

    // 草地
    const grass = slab(
      7.15, 1.9, 0.3, 0.36, 0.18,
      new THREE.MeshStandardMaterial({
        map: noiseTexture("#4c7553", ["#5d8c62", "#3f6448", "#6b9b6e", "#365a3f"], 1100, 1, 4, 0.35),
        roughness: 1,
      })
    );
    g.add(grass);

    GROUND_Y = grass.geometry.boundingBox.max.y;

    // 草地上零散小石头
    const stoneMat = new THREE.MeshStandardMaterial({ color: 0x8b8577, roughness: 1 });
    for (let i = 0; i < 6; i++) {
      const s = 0.22 + Math.random() * 0.2;
      const stone = new THREE.Mesh(new THREE.IcosahedronGeometry(s, 0), stoneMat);
      const a = Math.random() * Math.PI * 2;
      const r = 3.5 + Math.random() * 3.0;
      stone.position.set(Math.cos(a) * r, GROUND_Y + s * 0.4, Math.sin(a) * r);
      stone.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3);
      g.add(stone);
    }

    scene.add(g);
    return g;
  }

  /* ---------- 物件（Sprite + 手绘阴影） ---------- */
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
      new THREE.CircleGeometry(0.45, 20),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.22, depthWrite: false })
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.set(pos.x + 0.12, GROUND_Y + 0.012, pos.z + 0.12);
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

  function emojiOfKey(key) {
    const map = (window.__ISLAND_EMOJI__ || {});
    return map[key] || "❔";
  }

  /* ---------- 相机 ---------- */
  function updateCamera() {
    const x = camDist * Math.sin(camPhi) * Math.sin(camTheta);
    const y = camDist * Math.cos(camPhi) + 1.2;
    const z = camDist * Math.sin(camPhi) * Math.cos(camTheta);
    camera.position.set(x, y, z);
    camera.lookAt(0, 0.4, 0);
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
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -(GROUND_Y + 0.02));
    if (!raycaster.ray.intersectPlane(plane, out)) return null;
    const len = Math.hypot(out.x, out.z);
    if (len > R) { out.x *= R / len; out.z *= R / len; }
    return out;
  }

  function bindPointer() {
    let downX = 0, downY = 0;

    canvas.addEventListener("pointerdown", (e) => {
      canvas.setPointerCapture && canvas.setPointerCapture(e.pointerId);
      downX = e.clientX;
      downY = e.clientY;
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
            rec.shadow.position.x = p.x + 0.12;
            rec.shadow.position.z = p.z + 0.12;
          }
        }
        return;
      }
      if (rotating) {
        const dx = e.clientX - rotating.x;
        const dy = e.clientY - rotating.y;
        camTheta = rotating.theta - dx * 0.006;
        camPhi = Math.max(0.35, Math.min(1.2, rotating.phi - dy * 0.005));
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
        camDist = Math.max(11, Math.min(34, camDist + Math.sign(e.deltaY) * 1.5));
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
    if (waterMat) waterMat.uniforms.uTime.value = t;
    if (starMats.length) {
      starMats[0].opacity = 0.65 + 0.28 * Math.sin(t * 1.4);
      if (starMats[1]) starMats[1].opacity = 0.7 + 0.3 * Math.sin(t * 0.9 + 1.7);
    }
    renderer.render(scene, camera);
    lastFrame = performance.now();
  }

  function animate() {
    animId = requestAnimationFrame(animate);
    // 若 rAF 被节流（后台标签页等），用 interval 兜底，避免画面冻结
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

    /** 调试：直接访问内部 sprite 表 */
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
        clock = new THREE.Clock();

        camera = new THREE.PerspectiveCamera(42, 1, 0.1, 400);
        updateCamera();

        // 光照：冷天光 + 暖侧光
        scene.add(new THREE.HemisphereLight(0xa9c9ff, 0x3a2d22, 0.55));
        const sun = new THREE.DirectionalLight(0xffd8a2, 1.0);
        sun.position.set(9, 14, 8);
        scene.add(sun);
        const fill = new THREE.DirectionalLight(0x7fa6ff, 0.2);
        fill.position.set(-8, 6, -10);
        scene.add(fill);

        buildSky();
        buildStars();
        buildWater();
        buildIsland();

        objectsRoot = new THREE.Group();
        scene.add(objectsRoot);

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
          rec.shadow.position.x = pos.x + 0.12;
          rec.shadow.position.z = pos.z + 0.12;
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

    /** 调试用：查看内部状态 */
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
        objectsRootChildren: objectsRoot ? objectsRoot.children.length : -1,
        sceneChildren: scene ? scene.children.length : -1,
        render: { calls: renderer.info.render.calls, tris: renderer.info.render.triangles },
        list,
      };
    },
  };
})();
