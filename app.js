/* 臺北 3D 城市地景時光機（雛形）
 * 圖資：臺北市歷史圖資展示系統 WMTS；地形：市府 DEM_TP_2016；建物：LOD1_2025 或該系統介接之全市仿真模型。 */
require([
  "esri/Map", "esri/Ground", "esri/views/SceneView", "esri/Graphic", "esri/geometry/Polygon", "esri/geometry/geometryEngine",
  "esri/layers/BaseTileLayer", "esri/layers/ElevationLayer", "esri/layers/SceneLayer", "esri/layers/GroupLayer",
  "esri/layers/GraphicsLayer", "esri/layers/support/TileInfo", "esri/layers/support/SceneFilter",
  "esri/core/Collection", "esri/core/reactiveUtils", "esri/intl",
  "esri/widgets/Expand", "esri/widgets/DirectLineMeasurement3D"
], (EsriMap, Ground, SceneView, Graphic, Polygon, geometryEngine, BaseTileLayer, ElevationLayer, SceneLayer, GroupLayer,
  GraphicsLayer, TileInfo, SceneFilter, Collection, reactiveUtils, intl, Expand, DirectLineMeasurement3D) => {
  "use strict";
  intl.setLocale("zh-TW");

  const HOST = "https://historygis.udd.gov.taipei/arcgis/rest/services/";
  const T0 = 1910, T1 = 2028;                       // 時間軸範圍
  const HALF = 20037508.342789244;                  // Web Mercator 半寬
  const SR = { wkid: 3857 };
  const LAYERS = window.LTM_LAYERS;
  const byId = new Map(LAYERS.map((l) => [l.id, l]));
  const $ = (id) => document.getElementById(id);
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

  const PLACES = [
    ["西門町・臺北車站", 121.5120, 25.0445, 9000, 20],
    ["大稻埕・大橋頭", 121.5110, 25.0590, 8000, 340],
    ["信義計畫區・臺北 101", 121.5640, 25.0360, 9000, 60],
    ["松山機場", 121.5510, 25.0680, 12000, 20],
    ["大直・基隆河截彎取直", 121.5580, 25.0780, 14000, 80],
    ["士林・社子島", 121.5080, 25.0960, 16000, 330],
    ["公館・臺灣大學", 121.5370, 25.0150, 9000, 150],
    ["南港經貿園區", 121.6170, 25.0560, 11000, 70],
    ["北投・關渡平原", 121.4880, 25.1210, 18000, 350]
  ];

  /* ---------- 狀態與網址參數（x y z h t from to e i f 與 Landscape Time Machine 相同） ---------- */
  const q = new URLSearchParams(location.search);
  const num = (k, d, lo = -Infinity, hi = Infinity) => {
    const raw = q.get(k), v = Number(raw);
    return raw !== null && raw !== "" && Number.isFinite(v) && v >= lo && v <= hi ? v : d;
  };
  const flag = (k, d) => (q.get(k) === "1" ? true : q.get(k) === "0" ? false : d);
  const year = (k, d) => {
    const v = parseInt(q.get(k), 10);
    return Number.isFinite(v) ? Math.min(T1, Math.max(T0, v)) : d;
  };
  const state = {
    from: year("from", 1945), to: year("to", 2025),
    filter: flag("f", true), extent: flag("e", true),
    model: flag("m", true), modelStyle: q.get("ms") === "real" ? "real" : "lod1", modelOpacity: num("mo", 45, 10, 100),
    imageOpacity: 100, kinds: new Set(["aerial", "scan"]),
    active: byId.has(q.get("l")) ? q.get("l") : null, playing: false
  };
  if (state.from > state.to) [state.from, state.to] = [state.to, state.from];

  /* ---------- 紀年 ---------- */
  const era = (y) => {
    if (y <= 1911) return `明治 ${y - 1867} 年`;
    if (y <= 1925) return `大正 ${y - 1911} 年`;
    if (y < 1945) return `昭和 ${y - 1925} 年`;
    if (y === 1945) return "民國 34／昭和 20 年";
    return `民國 ${y - 1911} 年`;
  };
  const yearText = (l) => (l.y0 === l.y1 ? String(l.y0) : `${l.y0}–${String(l.y1)}`);
  const eraText = (l) => (l.y0 === l.y1 ? era(l.y0) : `${era(l.y0)}–${era(l.y1).replace(/^\S+ /, "")}`);

  /* ---------- 影像圖磚層：以足跡判斷是否需要請求，並裁掉外緣黑／白無資料區 ---------- */
  const lods = [];
  for (let z = 0; z <= 21; z++) {
    const resolution = (HALF * 2) / 256 / 2 ** z;
    lods.push({ level: z, resolution, scale: resolution * 96 * 39.37 });
  }
  const bboxOf = (rings) => {
    let b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const r of rings) for (const [x, y] of r) b = [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)];
    return b;
  };
  for (const l of LAYERS) {
    l.bbox = bboxOf(l.rings);
    l.polygon = new Polygon({ rings: l.rings, spatialReference: SR });
  }
  const blank = () => { const c = document.createElement("canvas"); c.width = c.height = 256; return c; };

  const HistoryTileLayer = BaseTileLayer.createSubclass({
    properties: { def: null },
    async fetchTile(level, row, col, options) {
      const tile = await this.loadTile(level, row, col, options);
      if (options && options.signal && options.signal.aborted) throw new DOMException("Aborted", "AbortError");
      return tile;
    },
    async loadTile(level, row, col, options) {
      const d = this.def, size = (HALF * 2) / 2 ** level;
      const x0 = col * size - HALF, y1 = HALF - row * size, canvas = blank();
      const pad = 150;                              // 足跡誤差緩衝（公尺）
      if (level < 10 || x0 > d.bbox[2] + pad || x0 + size < d.bbox[0] - pad || y1 < d.bbox[1] - pad || y1 - size > d.bbox[3] + pad) return canvas;
      const url = d.url.replace("{level}", level).replace("{row}", row).replace("{col}", col);
      let res;
      try {
        res = await fetch(url, { signal: options && options.signal });
      } catch (e) {
        if (e.name === "AbortError") throw e;
        noteTileError();
        return canvas;
      }
      if (res.status !== 200) { if (res.status >= 500) noteTileError(); return canvas; }   // 204／400／404：該處無圖磚
      const img = await createImageBitmap(await res.blob());
      const g = canvas.getContext("2d");
      if (d.clip) {
        g.beginPath();
        for (const r of d.rings) {
          r.forEach(([x, y], i) => g[i ? "lineTo" : "moveTo"](((x - x0) / size) * 256, ((y1 - y) / size) * 256));
          g.closePath();
        }
        g.clip();
      }
      g.drawImage(img, 0, 0, 256, 256);
      return canvas;
    }
  });

  let tileErrors = 0;
  function noteTileError() { if (++tileErrors === 6) toast("部分圖磚暫時無法取得，請稍後再試或移動畫面重新載入。"); }

  /* ---------- 3D 模型 ---------- */
  const LOD1_RENDERER = {
    type: "simple",
    symbol: { type: "mesh-3d", symbolLayers: [{ type: "fill", material: { color: "#ffffff", colorMixMode: "replace" }, edges: { type: "solid", color: [40, 48, 50, 0.45], size: 0.6 } }] }
  };
  // 官方圖台為避免地標與仿真模型重疊而設定的排除範圍（座標取自該系統的圖層設定）
  const LANDMARK_HOLES = [
    [[13536311.7, 2882260.5], [13536348.7, 2882129.1], [13536450.5, 2882128.8], [13536501, 2882121.3], [13536506.4, 2882085.5], [13536195.2, 2882038.3], [13536189.3, 2882080.1], [13536253.2, 2882094.5], [13536219.1, 2882256.9], [13536263.9, 2882275.7], [13536311.7, 2882260.5]],
    [[13532425.3, 2880528.3], [13532594.8, 2880523.6], [13532590.4, 2880190.4], [13532416.1, 2880194.6], [13532425.3, 2880528.3]],
    [[13536916.3, 2882523.9], [13536961.9, 2882527.5], [13536963.9, 2882492.5], [13536991.3, 2882496.8], [13536996, 2882468.5], [13536887.8, 2882446.6], [13536895.1, 2882409.7], [13536858, 2882404.2], [13536861.9, 2882452.8], [13536903.5, 2882462.7], [13536915.5, 2882500.9], [13536916.3, 2882523.9]]
  ];
  const makeModel = {
    lod1: () => new SceneLayer({
      url: HOST + "Hosted/LOD1_2025/SceneServer/layers/0", title: "114 年版積木模型", renderer: LOD1_RENDERER,
      elevationInfo: { mode: "absolute-height", offset: 0 },
      definitionExpression: "H > 0 AND H < 520",    // 原始資料含少數高度異常值（最大 18,347 公尺）
      outFields: ["BuildType", "Label", "H", "BUILD_GE", "BUILD_RE"],
      popupTemplate: {
        title: "現況建物（114 年版）",
        content: [{ type: "fields", fieldInfos: [
          { fieldName: "BuildType", label: "建物類型" }, { fieldName: "Label", label: "樓層註記" },
          { fieldName: "H", label: "建物高度（公尺）", format: { places: 1 } },
          { fieldName: "BUILD_GE", label: "出入口高程（公尺）", format: { places: 1 } },
          { fieldName: "BUILD_RE", label: "屋頂高程（公尺）", format: { places: 1 } }] }]
      }
    }),
    real: () => new GroupLayer({
      title: "全市仿真貼圖模型",
      layers: [
        new SceneLayer({
          url: "https://i3s.nlsc.gov.tw/building/i3s/SceneServer/layers/0", popupEnabled: false, elevationInfo: { mode: "absolute-height", offset: 0 },
          filter: new SceneFilter({ spatialRelationship: "disjoint", geometries: new Collection(LANDMARK_HOLES.map((r) => new Polygon({ rings: [r], spatialReference: SR }))) })
        }),
        new SceneLayer({ url: HOST + "Hosted/3DModel_2019_2/SceneServer/layers/0", popupEnabled: false, elevationInfo: { mode: "absolute-height", offset: 0 } }),
        new SceneLayer({ url: HOST + "Hosted/" + encodeURIComponent("臺北市政府_20210118") + "/SceneServer/layers/0", popupEnabled: false, elevationInfo: { mode: "absolute-height", offset: 9 } })
      ]
    })
  };
  const models = {};
  function applyModel() {
    if (state.model && !models[state.modelStyle]) {
      const m = (models[state.modelStyle] = makeModel[state.modelStyle]());
      map.add(m);
      (m.layers ? m.layers.toArray() : [m]).forEach((s) => s.load().catch(() => toast(`3D 模型「${m.title}」目前無法載入。`)));
    }
    for (const [k, m] of Object.entries(models)) {
      m.visible = state.model && k === state.modelStyle;
      m.opacity = state.modelOpacity / 100;
    }
    $("model-opts").hidden = !state.model;
  }

  /* ---------- 場景 ---------- */
  const frames = new GraphicsLayer({ title: "影像範圍框", elevationInfo: { mode: "on-the-ground" } });
  const otherFrames = new GraphicsLayer({ title: "其他年代範圍框", elevationInfo: { mode: "on-the-ground" }, maxScale: 25000 });   // 近看時隱藏，避免干擾判讀
  const map = new EsriMap({
    ground: new Ground({
      layers: [
        new ElevationLayer({ url: "https://elevation3d.arcgis.com/arcgis/rest/services/WorldElevation3D/Terrain3D/ImageServer" }),   // 市界外的地形
        new ElevationLayer({ url: HOST + "DEM_TP_2016/ImageServer", copyright: "臺北市政府都市發展局" })
      ],
      surfaceColor: "#a9b2af"
    }),
    layers: [otherFrames, frames]
  });
  const view = new SceneView({
    container: "view", map, qualityProfile: "medium",
    camera: {
      position: { x: num("x", 13525560), y: num("y", 2878060), z: num("z", 1250), spatialReference: SR },
      heading: num("h", 24), tilt: num("t", 62, 0, 180)
    },
    environment: { starsEnabled: false, atmosphereEnabled: false, background: { type: "color", color: [196, 206, 208, 1] },   // 不加大氣霧化，保留影像原色調
      lighting: { type: "sun", date: new Date("2025-10-15T02:00:00Z"), directShadowsEnabled: true, cameraTrackingEnabled: false } },
    popup: { dockEnabled: true, dockOptions: { position: "bottom-left", breakpoint: false, buttonEnabled: false } }
  });
  view.ui.padding = { top: 14, left: 14, right: 14, bottom: 138 };

  const measure = new DirectLineMeasurement3D({ view, container: document.createElement("div") });
  const exMeasure = new Expand({ view, content: measure, expandIcon: "measure", expandTooltip: "量測距離", group: "tools" });
  const exShare = new Expand({ view, content: $("dlg-share"), expandIcon: "share", expandTooltip: "分享目前畫面", group: "tools" });
  const exInfo = new Expand({ view, content: $("dlg-info"), expandIcon: "information", expandTooltip: "關於這個雛形", group: "tools", expanded: flag("i", false) });
  view.ui.add([exMeasure, exShare, exInfo], "top-left");
  reactiveUtils.when(() => !exMeasure.expanded, () => measure.viewModel.clear());

  /* ---------- 篩選邏輯 ---------- */
  const inPeriod = (l) => !state.filter || (l.y0 <= state.to && l.y1 >= state.from);
  const kindOn = (l) => state.kinds.has(l.kind);
  let area = null, center = null;
  const inView = (l) => !area || geometryEngine.intersects(l.polygon, area);
  const atCenter = (l) => !center || l.polygon.contains(center);
  const listed = () => LAYERS.filter((l) => kindOn(l) && inPeriod(l) && inView(l));
  function playable() { const c = listed(), hit = c.filter(atCenter); return hit.length ? hit : c; }
  const dist = (l, y) => (y < l.y0 ? l.y0 - y : y > l.y1 ? y - l.y1 : 0);

  function ensureActive() {
    const cur = byId.get(state.active);
    if (cur && kindOn(cur) && inPeriod(cur)) return;
    const pool = playable(), y = cur ? cur.y0 : lastYear;
    pool.sort((a, b) => dist(a, y) - dist(b, y));
    setActive(pool.length ? pool[0].id : null);
  }

  /* ---------- 切換影像（交叉淡入） ---------- */
  const cache = new Map();                           // id -> 圖層，最多保留 6 個年代
  let shown = null, ticket = 0, lastYear = 1945;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  function layerFor(id) {
    let lyr = cache.get(id);
    if (lyr) cache.delete(id);
    else {
      const d = byId.get(id);
      lyr = new HistoryTileLayer({
        def: d, title: d.title, opacity: 0, copyright: d.org || "臺北市歷史圖資展示系統",
        tileInfo: new TileInfo({ size: [256, 256], dpi: 96, format: "png", origin: { x: -HALF, y: HALF, spatialReference: SR }, spatialReference: SR, lods: lods.slice(0, d.maxLevel + 1) }),
        spatialReference: SR
      });
    }
    cache.set(id, lyr);
    for (const [k, old] of cache) {
      if (cache.size <= 6) break;
      if (k !== id && k !== shown) { cache.delete(k); map.remove(old); old.destroy(); }
    }
    return lyr;
  }
  async function settle(lyr, ms) {
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), ms);
    try {
      const lv = await view.whenLayerView(lyr);
      await reactiveUtils.whenOnce(() => !lv.updating, stop.signal);
    } catch (e) { /* 逾時：先顯示已載入的部分 */ } finally { clearTimeout(timer); }
  }
  async function setActive(id) {
    const my = ++ticket;
    state.active = id;
    if (id) lastYear = byId.get(id).y0;
    render();
    if (!id) { for (const l of cache.values()) l.visible = false; shown = null; $("busy").hidden = true; return; }
    $("busy").hidden = false;
    const lyr = layerFor(id), target = state.imageOpacity / 100;
    if (id !== shown) lyr.opacity = 0;
    lyr.visible = true;
    map.add(lyr);
    map.reorder(lyr, map.layers.length - 1);
    await wait(60);
    await settle(lyr, state.playing ? 4000 : 7000);
    if (my !== ticket) return;
    if (id !== shown) {
      const t0 = performance.now(), dur = reduceMotion ? 0 : 650;
      for (;;) {
        const k = dur ? Math.min(1, (performance.now() - t0) / dur) : 1;
        lyr.opacity = target * k;
        if (k >= 1) break;
        await wait(33);
        if (my !== ticket) return;
      }
    } else lyr.opacity = target;
    shown = id;
    for (const [k, l] of cache) if (k !== id) { l.visible = false; l.opacity = 0; }
    $("busy").hidden = true;
  }

  /* ---------- 播放 ---------- */
  function step(dir, loop) {
    const pool = playable(), i = pool.findIndex((l) => l.id === state.active);
    if (!pool.length) return false;
    let n;
    if (i >= 0) n = i + dir;
    else {
      const y = (byId.get(state.active) || { y0: state.from }).y0;
      n = dir > 0 ? pool.findIndex((l) => l.y0 >= y) : pool.length - 1 - [...pool].reverse().findIndex((l) => l.y0 <= y);
      if (n < 0 || n >= pool.length) n = dir > 0 ? pool.length : -1;
    }
    if (n < 0 || n >= pool.length) { if (!loop) return false; n = (n + pool.length) % pool.length; }
    return setActive(pool[n].id);
  }
  // 播放時先在背景載入下一個年代（不透明度 0），切換才會順暢
  function preloadNext() {
    const pool = playable(), i = pool.findIndex((l) => l.id === state.active);
    if (pool.length < 2) return;
    const id = pool[(i + 1) % pool.length].id, lyr = layerFor(id);
    if (id === shown) return;
    lyr.opacity = 0;
    lyr.visible = true;
    map.add(lyr);
  }
  let playRun = 0;
  async function play(on) {
    state.playing = on;
    const run = ++playRun;
    $("play").classList.toggle("playing", on);
    $("play").setAttribute("aria-label", on ? "暫停播放" : "依年代播放");
    $("play").title = on ? "暫停播放" : "依年代播放";
    while (on && run === playRun) {
      await step(1, true);
      if (run !== playRun) return;
      preloadNext();
      await wait(2600);
    }
  }
  const halt = () => { if (state.playing) play(false); };

  /* ---------- 時間軸 ---------- */
  const pct = (y) => ((y - T0) / (T1 - T0)) * 100;
  const marks = new Map();
  (function buildTimeline() {
    const axis = $("axis");
    for (let y = T0; y <= T1; y++) {
      const i = document.createElement("i");
      i.style.left = pct(y) + "%";
      if (y % 10 === 0) {
        i.className = "d";
        const s = document.createElement("span");
        s.style.left = pct(y) + "%";
        s.textContent = y;
        axis.append(s);
      }
      axis.append(i);
    }
    const used = [];                                 // 同年代往上堆疊
    for (const l of LAYERS) {
      let lane = 0;
      while (used.some((u) => u.lane === lane && l.y0 <= u.y1 && l.y1 >= u.y0)) lane++;
      used.push({ lane, y0: l.y0, y1: l.y1 });
      const b = document.createElement("button");
      b.type = "button";
      b.tabIndex = -1;                               // 鍵盤操作由清單提供
      b.className = "mark " + l.kind + (l.y1 > l.y0 ? " span" : "");
      b.style.left = pct(l.y0) + "%";
      if (l.y1 > l.y0) b.style.width = pct(l.y1) - pct(l.y0) + "%";
      b.style.bottom = 5 + lane * 15 + "px";
      b.title = `${yearText(l)}　${l.title}`;
      b.addEventListener("click", () => { halt(); reveal(l); setActive(l.id); });
      $("marks").append(b);
      marks.set(l.id, b);
    }
  })();
  // 點選期間外的刻度時，把期間擴大到包含它
  function reveal(l) {
    if (l.y1 < state.from) state.from = l.y0;
    if (l.y0 > state.to) state.to = l.y1;
    if (!state.kinds.has(l.kind)) state.kinds.add(l.kind);
  }

  function setPeriod(a, b) {
    state.from = Math.max(T0, Math.min(a, b));
    state.to = Math.min(T1, Math.max(a, b));
    halt();
    render();
    clearTimeout(setPeriod.t);
    setPeriod.t = setTimeout(ensureActive, 180);
  }
  function dragX(el, onStart, onMove) {
    el.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      el.focus && el.focus();
      el.setPointerCapture(e.pointerId);
      const w = $("rail").getBoundingClientRect(), s = onStart(), x0 = e.clientX;
      const move = (ev) => onMove(s, Math.round(((ev.clientX - x0) / w.width) * (T1 - T0)));
      const up = () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); el.removeEventListener("pointercancel", up); };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", up);
      el.addEventListener("pointercancel", up);
    });
  }
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  // 把手可互相越過（setPeriod 會重新排序），避免重疊時卡住
  dragX($("th-from"), () => [state.from, state.to], ([a, b], d) => setPeriod(clamp(a + d, T0, T1), b));
  dragX($("th-to"), () => [state.from, state.to], ([a, b], d) => setPeriod(a, clamp(b + d, T0, T1)));
  dragX($("window"), () => [state.from, state.to], ([a, b], d) => { d = clamp(d, T0 - a, T1 - b); setPeriod(a + d, b + d); });
  for (const [id, key] of [["th-from", "from"], ["th-to", "to"]]) {
    $(id).addEventListener("keydown", (e) => {
      const d = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -10, PageUp: 10, Home: -999, End: 999 }[e.key];
      if (!d) return;
      e.preventDefault();
      if (key === "from") setPeriod(clamp(state.from + d, T0, state.to), state.to);
      else setPeriod(state.from, clamp(state.to + d, state.from, T1));
    });
  }

  /* ---------- 畫面更新 ---------- */
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  let lastScrolled = null;
  function render() {
    const act = byId.get(state.active), rows = listed(), ids = new Set(rows.map((l) => l.id));

    $("track").parentElement.classList.toggle("off", !state.filter);
    for (const [id, y] of [["th-from", state.from], ["th-to", state.to]]) {
      const t = $(id);
      t.style.left = pct(y) + "%";
      t.firstElementChild.textContent = y;
      t.setAttribute("aria-valuenow", y);
      t.setAttribute("aria-valuemin", T0);
      t.setAttribute("aria-valuemax", T1);
      t.setAttribute("aria-valuetext", `${y}，${era(y)}`);
      t.tabIndex = state.filter ? 0 : -1;
    }
    $("window").style.left = pct(state.from) + "%";
    $("window").style.width = pct(state.to) - pct(state.from) + "%";
    for (const l of LAYERS) {
      const c = marks.get(l.id).classList, vis = kindOn(l) && inView(l);
      c.toggle("in", ids.has(l.id));
      c.toggle("out", vis && !inPeriod(l));
      c.toggle("now", l.id === state.active);
    }

    $("now-year").textContent = act ? yearText(act) : "—";
    $("now-year").classList.toggle("span", !!act && act.y1 > act.y0);
    $("now-era").textContent = act ? eraText(act) : "此期間沒有影像";

    document.querySelectorAll(".chip").forEach((c) => c.setAttribute("aria-pressed", state.kinds.has(c.dataset.kind)));
    $("count").textContent = `${rows.length} 幅`;
    $("empty").hidden = rows.length > 0;
    $("list").hidden = !rows.length;
    $("empty").textContent = state.kinds.size ? "目前視野與期間內沒有圖資。請放寬期間，或移動到其他地區。" : "請至少選擇一種圖資類別。";
    const list = $("list"), keep = list.scrollTop, focused = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.id : null;
    list.innerHTML = rows.map((l) =>
      `<li><button type="button" data-id="${l.id}" aria-current="${l.id === state.active}"><b>${l.y0}</b><span>${esc(l.title)}${atCenter(l) ? "" : "<em>畫面中心無影像</em>"}</span></button></li>`).join("");
    list.scrollTop = keep;
    if (focused) { const f = list.querySelector(`[data-id="${focused}"]`); if (f) f.focus({ preventScroll: true }); }
    if (lastScrolled !== state.active) {
      const el = list.querySelector("[aria-current=true]");
      if (el) { list.scrollTop = el.offsetTop - list.offsetTop - list.clientHeight / 2 + 20; lastScrolled = state.active; }
    }

    const meta = $("meta");
    if (act) {
      const bits = [act.scale && `比例尺 ${act.scale}`, act.date, act.org].filter(Boolean).map(esc).join("　");
      meta.innerHTML = `<b>${esc(act.title)}</b>${bits}<label class="range">影像不透明度<input type="range" min="10" max="100" step="5" value="${state.imageOpacity}" id="image-opacity"></label>`;
      $("image-opacity").addEventListener("input", (e) => {
        state.imageOpacity = +e.target.value;
        const lyr = cache.get(state.active);
        if (lyr) lyr.opacity = state.imageOpacity / 100;
      });
    }
    meta.hidden = !act;
    drawFrames(rows, act);
    updateShare();
  }

  let frameKey = "";
  function drawFrames(rows, act) {
    const key = state.extent ? (act ? act.id : "") + "|" + rows.map((l) => l.id).join() : "off";
    if (key === frameKey) return;
    frameKey = key;
    frames.removeAll();
    otherFrames.removeAll();
    if (!state.extent) return;
    const outline = (l, color, size) => new Graphic({
      geometry: { type: "polyline", paths: l.rings, spatialReference: SR },
      symbol: { type: "line-3d", symbolLayers: [{ type: "line", material: { color }, size }] }
    });
    otherFrames.addMany(rows.filter((l) => l !== act).map((l) => outline(l, [42, 94, 168, 0.55], 0.8)));
    if (act) frames.add(outline(act, [200, 40, 30, 1], 2.4));
  }

  function shareUrl() {
    const c = view.camera, p = new URLSearchParams();
    if (c) {
      p.set("x", c.position.x.toFixed(2)); p.set("y", c.position.y.toFixed(2)); p.set("z", c.position.z.toFixed(2));
      p.set("h", c.heading.toFixed(2)); p.set("t", c.tilt.toFixed(2));
    }
    p.set("from", `${state.from}-01-01`); p.set("to", `${state.to}-12-31`);
    p.set("e", +state.extent); p.set("f", +state.filter); p.set("m", +state.model);
    p.set("ms", state.modelStyle); p.set("mo", state.modelOpacity);
    if (state.active) p.set("l", state.active);
    return `${location.href.split(/[?#]/)[0]}?${p}`;
  }
  function updateShare() { $("share-url").value = shareUrl(); }

  function toast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast.t);
    toast.t = setTimeout(() => (t.hidden = true), 5000);
  }

  /* ---------- 事件 ---------- */
  $("sw-extent").checked = state.extent;
  $("sw-filter").checked = state.filter;
  $("sw-model").checked = state.model;
  $("model-style").value = state.modelStyle;
  $("model-opacity").value = state.modelOpacity;
  $("sw-extent").addEventListener("change", (e) => { state.extent = e.target.checked; render(); });
  $("sw-filter").addEventListener("change", (e) => { state.filter = e.target.checked; render(); ensureActive(); });
  $("sw-model").addEventListener("change", (e) => { state.model = e.target.checked; applyModel(); updateShare(); });
  $("model-style").addEventListener("change", (e) => { state.modelStyle = e.target.value; applyModel(); updateShare(); });
  $("model-opacity").addEventListener("input", (e) => { state.modelOpacity = +e.target.value; applyModel(); updateShare(); });
  $("list").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { halt(); setActive(b.dataset.id); } });
  document.querySelectorAll(".chip").forEach((c) => c.addEventListener("click", () => {
    const k = c.dataset.kind;
    state.kinds.has(k) ? state.kinds.delete(k) : state.kinds.add(k);
    render();
    ensureActive();
  }));
  $("prev").addEventListener("click", () => { halt(); if (step(-1) === false) toast("這是目前期間內最早的影像。"); });
  $("next").addEventListener("click", () => { halt(); if (step(1) === false) toast("這是目前期間內最近的影像。"); });
  $("play").addEventListener("click", () => play(!state.playing));
  $("panel-toggle").addEventListener("click", () => {
    const closed = $("panel").classList.toggle("closed");
    $("panel-toggle").textContent = closed ? "展開" : "收合";
    $("panel-toggle").setAttribute("aria-expanded", !closed);
  });
  PLACES.forEach(([name], i) => $("places").add(new Option(name, i)));
  $("places").addEventListener("change", (e) => {
    const p = PLACES[e.target.value];
    if (!p) return;
    view.goTo({ center: [p[1], p[2]], scale: p[3], heading: p[4], tilt: 62 }, reduceMotion ? { animate: false } : { duration: 2200 }).catch(() => {});
    e.target.value = "";
  });
  $("share-copy").addEventListener("click", async () => {
    updateShare();
    try { await navigator.clipboard.writeText($("share-url").value); toast("已複製連結。"); }
    catch (e) { $("share-url").select(); toast("瀏覽器不允許自動複製，請按 Ctrl+C 複製已選取的連結。"); }
  });

  if (innerWidth < 760) $("panel-toggle").click();
  render();
  view.when(() => {
    applyModel();
    if (state.active) { reveal(byId.get(state.active)); setActive(state.active); }
    else setActive("Image_1945_A");
    reactiveUtils.watch(() => view.stationary, (s) => {
      if (!s) return;
      area = view.visibleArea;
      center = view.center;
      render();
    }, { initial: true });
  }, () => toast("無法啟動 3D 場景。請確認瀏覽器已啟用 WebGL2 硬體加速。"));

  window.LTM = { view, map, state, models, setActive, listed, playable };   // 除錯與後續擴充用
});
