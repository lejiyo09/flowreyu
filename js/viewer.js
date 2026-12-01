// PDF 뷰어: 카메라(확대/이동), 페이지 배치, PDF 렌더링, 필기 레이어 그리기
//
// 좌표계
//  - 월드 좌표: 페이지를 세로로 이어 붙인 공간. 단위 = PDF 포인트(1배율)
//  - 화면 좌표: 뷰포트 엘리먼트 기준 CSS px.  screen = world * z + (tx, ty)
//  - 페이지 좌표: 각 페이지 좌상단 기준 월드 좌표. 필기는 이 좌표로 저장된다.
//
// 렌더링 구조
//  - #world (CSS transform) 안의 페이지마다: base 캔버스(페이지 전체, 해상도 상한) + detail 캔버스(보이는 영역만 고해상도)
//    → 이동/확대 중에는 GPU 변환만 일어나므로 끊김이 적고, 멈추면 선명하게 다시 그린다.
//  - 필기는 화면 크기의 캔버스(형광펜 레이어 / 펜 레이어)에 벡터로 매 프레임 다시 그린다 → 어떤 배율에서도 선명.
//
// 무한 캔버스·무한 스크롤 (surface 모드)
//  - PDF 없이 페이지 0 하나만 둔다. 카메라 한계·보기 위치·배경은 모드 엔진(canvas-engine.js / scroll-engine.js)이 정하고
//    필기 좌표·도구·입력은 PDF 노트와 똑같이 페이지 좌표를 쓴다.
//  - 배경 무늬는 화면 크기의 배경 캔버스에 보이는 부분만 그리고, 필기는 공간 인덱스로 보이는 것만 그린다.
import { Emitter, clamp, rectsIntersect } from './util.js';
import { queryIndex } from './spatial-index.js';
import { drawItem, isHighlighter, bbox, foldHidden, layerSorted, onTopLayer, transformItem, OBJECT_TYPES } from './ink.js';
import * as pdfjsLib from '../vendor/pdfjs/pdf.min.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
export { pdfjsLib };

const PAGE_GAP = 14; // 월드 단위
const MARGIN = 16; // 화면 px
const MAX_BASE_PIXELS = 4.5e6; // base 캔버스 최대 픽셀 수 (메모리 보호)
const KEEP_RANGE = 3; // 보이는 페이지 ± n 장의 base 렌더 유지
// 쪽 그림(base+detail) 전체 픽셀 예산. 넘치면 먼 쪽부터 버림 — 크롬은 캔버스 메모리가 모자라면 그림을 비워 버리고(흰/검은 빈 쪽·필기 사라짐) 심하면 탭이 꺼진다
const MEM_GB = (typeof navigator !== 'undefined' && navigator.deviceMemory) || 4;
const PAGE_BUDGET = MEM_GB <= 4 ? 16e6 : 30e6;
/** 캔버스 그림을 흑백 반전(밝기만 뒤집고 색상은 유지)해 굽기. ctx.filter 가 없으면 false (그때는 CSS 로) */
export function bakeDark(c) {
  const ctx = c.getContext('2d');
  if (!ctx || !('filter' in ctx) || !c.width || !c.height) return false;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.filter = 'invert(1) hue-rotate(180deg)';
  ctx.globalCompositeOperation = 'copy';
  ctx.drawImage(c, 0, 0);
  ctx.restore();
  return true;
}

export class Viewer extends Emitter {
  constructor(viewportEl, worldEl, canvases) {
    super();
    this.el = viewportEl;
    this.insetTop = 0; // 화면 위쪽을 덮는 반투명 바 높이 (글래스 디자인: 페이지가 바 밑으로 지나가되 처음·맨 위는 바 아래에서 시작)
    this.world = worldEl;
    this.bgCanvas = canvases.bg || null;
    this.bgCtx = this.bgCanvas?.getContext('2d') || null;
    this.surface = null; // 무한 캔버스·스크롤 엔진 (PDF 노트면 null)
    this.hlCanvas = canvases.hl;
    this.inkCanvas = canvases.ink;
    this.liveCanvas = canvases.live;
    this.hlCtx = this.hlCanvas.getContext('2d');
    this.inkCtx = this.inkCanvas.getContext('2d');
    // desynchronized: 지원 기기(안드로이드/크롬OS)에서 펜 지연 감소
    this.liveCtx = this.liveCanvas.getContext('2d', { desynchronized: true }) || this.liveCanvas.getContext('2d');
    this.darkPaper = false; // 흑백 반전: 쪽 그림을 반전해서 구움 (CSS filter 는 캔버스마다 GPU 메모리를 한 벌 더 써서 안 씀)
    // 크롬이 GPU 메모리 부족 등으로 캔버스를 비웠다가 되살리면 다시 그림 (안 하면 필기가 안 보인 채로 남음)
    for (const c of [this.hlCanvas, this.inkCanvas, this.bgCanvas].filter(Boolean)) {
      c.addEventListener('contextrestored', () => { this.drawnCam = null; this.requestInk(); this.emit('canvasrestored'); });
    }
    this.pdf = null;
    this.doc = null;
    this.pages = []; // {index, w, h, x, y, el, base, baseScale, detail, detailKey, vt}
    this.contentW = 0;
    this.contentH = 0;
    this.cam = { tx: 0, ty: 0, z: 1 };
    this.vw = 1; this.vh = 1; this.dpr = 1;
    this.rect = { left: 0, top: 0 };
    this.fitZ = 1;
    this.renderBusy = false;
    this.renderPaused = false;
    this._resumeWaiters = [];
    this._inkFrame = 0;
    this.inkCost = 0; this.drawnCam = null; this.inkOffset = false; this._lastFullInk = 0;
    this._settleTimer = 0;
    this._renderGen = 0;
    this.selection = null; // {page, ids:Set, m:{s,ox,oy,dx,dy}} 이동 중 미리보기
    this.hidden = null; // 편집 중 숨길 객체 id (텍스트 편집)
    this.search = null; // 검색 강조 {hits: Map(page → [{rects}]), cur: {page, i}}
    this._ro = new ResizeObserver(() => this.resize());
    this._ro.observe(this.el);
    this.resize(true);
  }

  // ───────────────────────── 문서 로드 / 배치 ─────────────────────────

  async open(pdf, doc, view) {
    this.close();
    this.pdf = pdf;
    this.doc = doc;
    const n = pdf.numPages;
    const first = await pdf.getPage(1);
    const vp1 = first.getViewport({ scale: 1 });
    this.pages = [];
    for (let i = 0; i < n; i++) {
      const el = document.createElement('div');
      el.className = 'page';
      el.dataset.page = i;
      this.world.appendChild(el);
      this.pages.push({ index: i, w: vp1.width, h: vp1.height, x: 0, y: 0, el, base: null, baseScale: 0, detail: null, detailKey: '', vt: null, sized: false, proxy: null });
    }
    this.pages[0].vt = vp1.transform; this.pages[0].proxy = first; this.pages[0].sized = true;
    this.layout();
    this.resize(true);
    this.restoreView(view);
    this.requestInk();
    this.scheduleRender(0);
    // 나머지 페이지 크기를 백그라운드로 읽어 배치 갱신 (대용량 PDF에서 UI가 멈추지 않도록 나눠서)
    this._sizeAll(pdf).catch((e) => console.warn('page size scan', e));
  }

  /** 무한 캔버스·무한 스크롤 문서 열기 (PDF 없음) */
  openSurface(engine, doc, view) {
    this.close();
    this.surface = engine;
    this.doc = doc;
    this.el.classList.add('surface-' + engine.kind);
    const el = document.createElement('div');
    el.className = 'page surface-page';
    el.dataset.page = 0;
    this.world.appendChild(el);
    this.pages = [{ index: 0, w: 0, h: 0, x: 0, y: 0, el, base: null, baseScale: 0, detail: null, detailKey: '', vt: null, sized: true, proxy: null }];
    this.layout();
    this.resize(true);
    this.restoreView(view);
    this.requestInk();
    this.emit('sized');
  }

  /** 문서가 바뀐 뒤 (스크롤 문서는 내용에 맞춰 길이가 늘거나 줄어듦) */
  relayout() {
    if (!this.surface?.update(this)) return;
    this.layout();
    this.clampCamera();
    this.applyCamera();
    this.emit('sized');
  }

  async _sizeAll(pdf) {
    let changed = false;
    for (let i = 1; i < this.pages.length; i++) {
      if (this.pdf !== pdf) return;
      const p = this.pages[i];
      const page = await pdf.getPage(i + 1);
      const vp = page.getViewport({ scale: 1 });
      p.vt = vp.transform;
      p.sized = true;
      if (Math.abs(vp.width - p.w) > 0.5 || Math.abs(vp.height - p.h) > 0.5) { p.w = vp.width; p.h = vp.height; changed = true; }
      if (changed && (i % 40 === 0 || i === this.pages.length - 1)) {
        const anchor = this.anchor();
        this.layout();
        this.restoreAnchor(anchor);
        changed = false;
      }
      if (i % 20 === 0) await new Promise((r) => setTimeout(r, 0));
    }
    this.emit('sized');
  }

  close() {
    this._renderGen++;
    for (const p of this.pages) { this._freeBase(p); this._freeDetail(p); p.el.remove(); p.proxy?.cleanup?.(); }
    this.pages = [];
    this.pdf = null;
    this.doc = null;
    if (this.surface) {
      this.surface.dispose?.(); // 타이핑형: 편집기 자리
      this.el.classList.remove('surface-' + this.surface.kind);
      this.surface = null;
      if (this.bgCanvas) { this.bgCanvas.style.display = 'none'; this.bgCanvas.width = this.bgCanvas.height = 0; }
    }
    this.selection = null;
    this.clearLive();
    this.requestInk();
  }

  layout() {
    if (this.surface) { this.surface.layout(this); return; }
    let maxW = 0;
    for (const p of this.pages) maxW = Math.max(maxW, p.w);
    let y = 0;
    for (const p of this.pages) {
      p.x = (maxW - p.w) / 2;
      p.y = y;
      y += p.h + PAGE_GAP;
      const s = p.el.style;
      s.left = p.x + 'px'; s.top = p.y + 'px'; s.width = p.w + 'px'; s.height = p.h + 'px';
    }
    this.contentW = maxW;
    this.contentH = Math.max(0, y - PAGE_GAP);
    this.fitZ = this.pages.length ? (this.vw - MARGIN * 2) / maxW : 1;
  }

  resize(force) {
    const r = this.el.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const w = Math.max(1, r.width), h = Math.max(1, r.height);
    this.rect = { left: r.left, top: r.top };
    if (!force && w === this.vw && h === this.vh && dpr === this.dpr) return;
    const anchor = this.pages.length ? this.anchor() : null;
    this.vw = w; this.vh = h; this.dpr = dpr;
    // 배경 캔버스는 무한 캔버스·스크롤에서만 (PDF 노트에서는 빈 화면 크기 층이라도 합성 비용·메모리만 듦)
    if (this.bgCanvas) {
      this.bgCanvas.style.display = this.surface ? '' : 'none';
      if (!this.surface) this.bgCanvas.width = this.bgCanvas.height = 0;
    }
    for (const c of [this.surface ? this.bgCanvas : null, this.hlCanvas, this.inkCanvas, this.liveCanvas]) {
      if (!c) continue;
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
      c.style.width = w + 'px';
      c.style.height = h + 'px';
    }
    if (this.surface) {
      this.layout();
      if (anchor && !force) this.surface.restore(this, anchor);
    } else if (this.pages.length) {
      this.fitZ = (this.vw - MARGIN * 2) / this.contentW;
      if (anchor && !force) {
        this.cam.z = clamp(anchor.zr * this.pageFitZ(anchor.page), this.minZ(), this.maxZ());
        this.restoreAnchor(anchor);
      }
    }
    this.applyCamera();
    this.emit('resize');
  }

  updateRect() {
    const r = this.el.getBoundingClientRect();
    this.rect = { left: r.left, top: r.top };
  }

  // ───────────────────────── 카메라 ─────────────────────────

  minZ() { if (this.surface) return this.surface.minZ(this); return Math.min(this.fitZ * 0.25, (this.vh - MARGIN * 2) / (this.pages[0]?.h || 800) * 0.5); }
  maxZ() { if (this.surface) return this.surface.maxZ(this); return Math.max(this.fitZ * 10, 8); }

  clampCamera(c = this.cam) {
    if (this.surface) return this.surface.clamp(this, c);
    c.z = clamp(c.z, this.minZ(), this.maxZ());
    const cw = this.contentW * c.z, ch = this.contentH * c.z;
    if (cw + MARGIN * 2 <= this.vw) c.tx = (this.vw - cw) / 2;
    else c.tx = clamp(c.tx, this.vw - cw - MARGIN, MARGIN);
    const top = MARGIN + this.insetTop, bottom = this.vh - ch - 64 * c.z - MARGIN * 2; // 마지막 페이지 아래 "페이지 추가" 버튼까지 보이도록
    if (ch + MARGIN * 2 + this.insetTop <= this.vh) c.ty = clamp(c.ty, Math.min(top, bottom), Math.max(top, (this.vh + this.insetTop - ch) / 2));
    else c.ty = clamp(c.ty, Math.min(bottom, top), top);
    return c;
  }

  setCamera(tx, ty, z, { clampIt = true } = {}) {
    this.cam.tx = tx; this.cam.ty = ty; this.cam.z = z;
    if (clampIt) this.clampCamera();
    this.applyCamera();
  }

  applyCamera() {
    const { tx, ty, z } = this.cam;
    this.world.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${z})`;
    this._inkFollowCamera();
    this.emit('camera');
    this.scheduleRender();
  }

  /** 화면 점(sx,sy)을 고정한 채 확대 */
  zoomAt(sx, sy, z) {
    z = clamp(z, this.minZ(), this.maxZ());
    const wx = (sx - this.cam.tx) / this.cam.z, wy = (sy - this.cam.ty) / this.cam.z;
    this.setCamera(sx - wx * z, sy - wy * z, z);
  }

  zoomBy(f) { this.zoomAt(this.vw / 2, this.vh / 2, this.cam.z * f); }

  /** 페이지 폭에 맞추는 배율 (페이지마다 폭이 다를 수 있음) */
  pageFitZ(i = this.currentPage()) {
    if (this.surface) return this.surface.fitZ(this);
    const p = this.pages[i];
    return p ? (this.vw - MARGIN * 2) / p.w : this.fitZ;
  }

  /** 현재 페이지 폭 맞춤 기준 배율 (100% = 폭 맞춤) */
  relZoom() { return this.cam.z / this.pageFitZ(); }

  fitWidth() {
    if (this.surface) { this.surface.fit(this, 'width'); return; }
    const a = this.anchor();
    this.cam.z = clamp(this.pageFitZ(a?.page), this.minZ(), this.maxZ());
    if (a) a.fx = 0.5; // 폭 맞춤은 페이지를 가로 중앙에
    this.restoreAnchor(a);
  }

  fitPage() {
    if (this.surface) { this.surface.fit(this, 'page'); return; }
    const p = this.pages[this.currentPage()];
    if (!p) return;
    const vh = this.vh - this.insetTop;
    const z = Math.min((this.vw - MARGIN * 2) / p.w, (vh - MARGIN * 2) / p.h);
    this.setCamera(this.vw / 2 - (p.x + p.w / 2) * z, this.insetTop + vh / 2 - (p.y + p.h / 2) * z, z);
  }

  toWorld(sx, sy) { return { x: (sx - this.cam.tx) / this.cam.z, y: (sy - this.cam.ty) / this.cam.z }; }
  toScreen(wx, wy) { return { x: wx * this.cam.z + this.cam.tx, y: wy * this.cam.z + this.cam.ty }; }

  /** clientX/Y → 뷰포트 화면 좌표 */
  clientToScreen(cx, cy) { return { x: cx - this.rect.left, y: cy - this.rect.top }; }

  /** 화면 좌표의 페이지와 페이지 좌표. 페이지 사이 여백이면 가장 가까운 페이지 */
  pageAtScreen(sx, sy, strict = false) {
    const w = this.toWorld(sx, sy);
    let best = null, bestD = Infinity;
    for (const p of this.visiblePages(0.2)) {
      const inside = w.x >= p.x && w.x <= p.x + p.w && w.y >= p.y && w.y <= p.y + p.h;
      if (inside) return { page: p.index, x: w.x - p.x, y: w.y - p.y, inside: true };
      if (strict) continue;
      const dx = Math.max(p.x - w.x, 0, w.x - (p.x + p.w)), dy = Math.max(p.y - w.y, 0, w.y - (p.y + p.h));
      const d = Math.hypot(dx, dy);
      if (d < bestD) { bestD = d; best = { page: p.index, x: w.x - p.x, y: w.y - p.y, inside: false }; }
    }
    return best;
  }

  pageToScreen(page, x, y) {
    const p = this.pages[page];
    return this.toScreen(p.x + x, p.y + y);
  }

  visiblePages(extra = 0) {
    if (!this.pages.length) return [];
    const top = (-this.cam.ty - this.vh * extra) / this.cam.z;
    const bottom = (this.vh * (1 + extra) - this.cam.ty) / this.cam.z;
    // 이진 탐색으로 첫 페이지 찾기
    let lo = 0, hi = this.pages.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const p = this.pages[mid];
      if (p.y + p.h < top) lo = mid + 1; else hi = mid;
    }
    const out = [];
    for (let i = lo; i < this.pages.length; i++) {
      const p = this.pages[i];
      if (p.y > bottom) break;
      if (p.y + p.h >= top) out.push(p);
    }
    return out;
  }

  /** 화면 중앙에 가장 많이 걸친 페이지 */
  currentPage() {
    const vis = this.visiblePages();
    if (!vis.length) return 0;
    const cy = (this.vh / 2 - this.cam.ty) / this.cam.z;
    let best = vis[0], bestD = Infinity;
    for (const p of vis) {
      const d = cy < p.y ? p.y - cy : cy > p.y + p.h ? cy - (p.y + p.h) : 0;
      if (d < bestD) { bestD = d; best = p; }
    }
    return best.index;
  }

  /** i 페이지로 이동. y 를 주면 페이지 안의 그 높이가 화면 위쪽에 오도록 */
  goToPage(i, y = 0) {
    if (this.surface && this.surface.kind !== 'typing') { if (this.surface.kind === 'scroll') this.setCamera(this.cam.tx, MARGIN + this.insetTop - y * this.cam.z, this.cam.z); return; } // 타이핑형은 실제 쪽이 있어 아래 일반 처리
    i = clamp(i, 0, this.pages.length - 1);
    const p = this.pages[i];
    if (!p) return;
    this.setCamera(this.cam.tx, MARGIN + this.insetTop - (p.y + clamp(y, 0, p.h)) * this.cam.z, this.cam.z);
  }

  // ───────────────────────── PDF 안의 링크 ─────────────────────────

  /** 페이지의 링크 주석 → [{x,y,w,h, url?, dest?}] (페이지 좌표). 페이지별로 한 번만 읽는다 */
  pdfLinks(i) {
    const p = this.pages[i];
    if (!p || !this.pdf) return Promise.resolve([]);
    if (!p.linksP) {
      const pdf = this.pdf;
      p.linksP = (async () => {
        const page = await pdf.getPage(i + 1);
        const vt = page.getViewport({ scale: 1 }).transform;
        const ann = await page.getAnnotations({ intent: 'display' });
        const T = (x, y) => [vt[0] * x + vt[2] * y + vt[4], vt[1] * x + vt[3] * y + vt[5]];
        return ann.filter((a) => a.subtype === 'Link' && Array.isArray(a.rect) && (a.url || a.unsafeUrl || a.dest)).map((a) => {
          const [x1, y1] = T(a.rect[0], a.rect[1]), [x2, y2] = T(a.rect[2], a.rect[3]);
          return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1), url: a.url || a.unsafeUrl || null, dest: a.dest || null };
        });
      })().catch((e) => { console.warn('links', e); return []; }).then((l) => { p.links = l; return l; }); // p.links: 동기 조회용 (마우스 커서)
    }
    return p.linksP;
  }

  /** PDF 내부 목적지 → {page, y} */
  async resolveDest(dest) {
    const pdf = this.pdf;
    const explicit = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
    if (!Array.isArray(explicit)) return null;
    const ref = explicit[0];
    const page = typeof ref === 'object' && ref ? await pdf.getPageIndex(ref) : Number.isInteger(ref) ? ref : null;
    if (page == null || !this.pages[page]) return null;
    let y = 0;
    if (explicit[1]?.name === 'XYZ' && typeof explicit[3] === 'number') {
      const vt = (await pdf.getPage(page + 1)).getViewport({ scale: 1 }).transform;
      y = Math.max(0, vt[1] * (explicit[2] || 0) + vt[3] * explicit[3] + vt[5] - 20);
    }
    return { page, y };
  }

  /** 현재 보기 위치를 페이지 기준 상대 값으로 (리사이즈·복원용) */
  anchor() {
    if (this.surface) return this.surface.anchor(this);
    const p = this.pages[this.currentPage()] || this.pages[0];
    if (!p) return null;
    const w = this.toWorld(this.vw / 2, 0);
    return { page: p.index, fx: (w.x - p.x) / p.w, fy: ((-this.cam.ty) / this.cam.z - p.y) / p.h, zr: this.cam.z / this.pageFitZ(p.index) };
  }

  restoreAnchor(a) {
    if (!a || !this.pages[a.page]) return;
    const p = this.pages[a.page];
    const z = this.cam.z;
    const wx = p.x + a.fx * p.w;
    const wy = p.y + a.fy * p.h;
    this.setCamera(this.vw / 2 - wx * z, -wy * z, z);
  }

  restoreView(view) {
    if (this.surface) { this.surface.restore(this, view); return; }
    if (view && Number.isFinite(view.zr) && this.pages[view.page]) {
      this.cam.z = clamp(view.zr * this.pageFitZ(view.page), this.minZ(), this.maxZ());
      this.restoreAnchor(view);
    } else {
      this.cam.z = this.pageFitZ(0);
      this.setCamera((this.vw - this.contentW * this.cam.z) / 2, MARGIN + this.insetTop, this.cam.z);
    }
  }

  // ───────────────────────── PDF 렌더링 ─────────────────────────

  /** 펜 입력 중에는 PDF 렌더링을 잠시 멈춰 필기 지연을 줄인다 */
  pauseRender(p) {
    this.renderPaused = p;
    if (!p) {
      const w = this._resumeWaiters; this._resumeWaiters = []; w.forEach((f) => f());
      // 이어서 진행만 한다. scheduleRender 를 부르면 진행 중인 고해상도 렌더가 취소되어
      // 획을 계속 쓰는 동안 페이지가 영영 선명해지지 않는다.
      if (!this.renderBusy) { clearTimeout(this._settleTimer); this._settleTimer = setTimeout(() => this._renderLoop(), 60); }
    }
  }

  scheduleRender(delay = 140) {
    clearTimeout(this._settleTimer);
    this._renderGen++;
    // 카메라가 바뀌면 진행 중인 고해상도 렌더는 쓸모가 없어지므로 취소
    if (this._detailTask) { try { this._detailTask.cancel(); } catch { /* */ } }
    this._settleTimer = setTimeout(() => this._renderLoop(), delay);
  }

  async _getProxy(p) {
    if (!p.proxy) p.proxy = await this.pdf.getPage(p.index + 1);
    return p.proxy;
  }

  async _renderLoop() {
    if (!this.pdf) return;
    if (this.renderBusy) { this._again = true; return; }
    this.renderBusy = true;
    try {
      do {
        this._again = false;
        const gen = this._renderGen;
        const jobs = this._planJobs();
        for (const job of jobs) {
          if (gen !== this._renderGen && job.kind === 'detail') break;
          if (!this.pdf) return;
          try { await job.run(); }
          catch (e) { if (e?.name !== 'RenderingCancelledException') console.warn('render', e); }
        }
        this._releaseFar();
        // 보이는 페이지의 PDF 링크를 미리 읽어 둔다 (마우스로 쓰는 중에도 첫 클릭부터 링크로 인식하도록)
        for (const p of this.visiblePages()) if (!p.linksP) this.pdfLinks(p.index);
      } while (this._again);
    } finally {
      this.renderBusy = false;
    }
  }

  _planJobs() {
    const jobs = [];
    const vis = this.visiblePages();
    const cur = this.currentPage();
    vis.sort((a, b) => Math.abs(a.index - cur) - Math.abs(b.index - cur));
    const target = this.cam.z * this.dpr;
    // 1) 보이는 페이지 base
    for (const p of vis) {
      const cap = Math.sqrt(MAX_BASE_PIXELS / (p.w * p.h));
      const want = Math.min(target, cap);
      if (!p.base || p.baseScale < want * 0.6 || p.baseScale > want * 2.2) jobs.push({ kind: 'base', run: () => this._renderBase(p, want) });
    }
    // 2) 보이는 영역 고해상도 (base가 충분히 선명하지 않을 때만)
    for (const p of vis) {
      const cap = Math.sqrt(MAX_BASE_PIXELS / (p.w * p.h));
      if (Math.min(target, cap) < target * 0.95) jobs.push({ kind: 'detail', run: () => this._renderDetail(p) });
      else this._freeDetail(p);
    }
    // 3) 앞뒤 페이지 미리 렌더
    // (예산 안에서만: 미리 그린 쪽을 예산 때문에 다시 버리고 또 그리는 반복을 막음)
    const near = this.visiblePages(1.0).filter((p) => !vis.includes(p));
    let room = PAGE_BUDGET - this.pagePixels() - vis.reduce((t, p) => t + (p.base ? 0 : p.w * p.h * Math.min(target, Math.sqrt(MAX_BASE_PIXELS / (p.w * p.h))) ** 2), 0);
    for (const p of near) {
      const cap = Math.sqrt(MAX_BASE_PIXELS / (p.w * p.h));
      const want = Math.min(target, cap) * 0.6;
      if (p.base) continue;
      const px = p.w * p.h * want * want;
      if (px > room) break;
      room -= px;
      jobs.push({ kind: 'base', run: () => this._renderBase(p, want) });
    }
    return jobs;
  }

  _waitResume() {
    return new Promise((r) => (this.renderPaused ? this._resumeWaiters.push(r) : r()));
  }

  async _renderTo(canvas, p, scale, offX, offY) {
    const page = await this._getProxy(p);
    await this._waitResume();
    const viewport = page.getViewport({ scale });
    const ctx = canvas.getContext('2d', { alpha: false });
    const task = page.render({
      canvasContext: ctx,
      viewport,
      transform: offX || offY ? [1, 0, 0, 1, -offX, -offY] : undefined,
      background: '#ffffff',
    });
    // 펜 입력 중이면 렌더 조각 실행을 미뤄서 필기 이벤트가 먼저 처리되게 한다
    task.onContinue = (cont) => { if (this.renderPaused) this._resumeWaiters.push(cont); else cont(); };
    return task;
  }

  async _renderBase(p, scale) {
    const c = document.createElement('canvas');
    c.className = 'pdf-base';
    c.width = Math.max(1, Math.floor(p.w * scale));
    c.height = Math.max(1, Math.floor(p.h * scale));
    const task = await this._renderTo(c, p, scale, 0, 0);
    await task.promise;
    if (!this.pages.includes(p)) return;
    this.postRender?.(c, scale); // 색 가리기 등 (main.js)
    this._finishCanvas(c, p);
    this._freeBase(p);
    p.base = c;
    p.baseScale = scale;
    p.el.prepend(c);
    p.el.classList.add('rendered');
  }

  async _renderDetail(p) {
    const z = this.cam.z, dpr = this.dpr;
    // 페이지 중 화면에 보이는 영역 (월드 좌표, 약간 여유)
    const w0 = this.toWorld(0, 0), w1 = this.toWorld(this.vw, this.vh);
    const padX = (w1.x - w0.x) * 0.1, padY = (w1.y - w0.y) * 0.1;
    const rx0 = Math.max(p.x, w0.x - padX), ry0 = Math.max(p.y, w0.y - padY);
    const rx1 = Math.min(p.x + p.w, w1.x + padX), ry1 = Math.min(p.y + p.h, w1.y + padY);
    if (rx1 <= rx0 || ry1 <= ry0) { this._freeDetail(p); return; }
    const scale = z * dpr;
    const key = [rx0, ry0, rx1, ry1, scale].map((v) => v.toFixed(1)).join(',');
    if (p.detailKey === key && p.detail) return;
    const lx = (rx0 - p.x) * scale, ly = (ry0 - p.y) * scale;
    const c = document.createElement('canvas');
    c.className = 'pdf-detail';
    c.width = Math.ceil((rx1 - rx0) * scale);
    c.height = Math.ceil((ry1 - ry0) * scale);
    const task = await this._renderTo(c, p, scale, Math.floor(lx), Math.floor(ly));
    this._detailTask = task;
    await task.promise;
    this._detailTask = null;
    if (!this.pages.includes(p)) return;
    this.postRender?.(c, scale);
    this._finishCanvas(c, p);
    this._freeDetail(p);
    const ox = Math.floor(lx) / scale, oy = Math.floor(ly) / scale;
    c.style.left = ox + 'px';
    c.style.top = oy + 'px';
    c.style.width = c.width / scale + 'px';
    c.style.height = c.height / scale + 'px';
    p.detail = c;
    p.detailKey = key;
    p.el.appendChild(c);
  }

  /** 다 그린 쪽 그림 마무리: 흑백 반전 굽기, 캔버스가 비워졌다 되살아나면 그 쪽 다시 그리기 */
  _finishCanvas(c, p) {
    c.classList.toggle('css-invert', this.darkPaper && !bakeDark(c));
    c.addEventListener('contextrestored', () => {
      if (p.base === c) { this._freeBase(p); p.el.classList.remove('rendered'); }
      if (p.detail === c) this._freeDetail(p);
      this.scheduleRender(0);
    });
  }

  /** 흑백 반전 켜고 끄기: 쪽 그림을 새로 그림 */
  setDarkPaper(on) {
    on = !!on;
    if (this.darkPaper === on) return;
    this.darkPaper = on;
    if (this.pdf && !this.surface) this.rerenderAll();
  }

  /** 지금 쪽 그림이 쓰는 픽셀 수 */
  _pagePixels(p) { return (p.base ? p.base.width * p.base.height : 0) + (p.detail ? p.detail.width * p.detail.height : 0); }
  pagePixels() { let t = 0; for (const p of this.pages) t += this._pagePixels(p); return t; }

  /** 예산을 넘으면 화면에 안 보이는 쪽부터 (현재 쪽에서 먼 순서로) 그림을 버림 */
  _enforceBudget() {
    let total = this.pagePixels();
    if (total <= PAGE_BUDGET) return;
    const vis = new Set(this.visiblePages());
    const cur = this.currentPage();
    const list = this.pages.filter((p) => !vis.has(p) && this._pagePixels(p)).sort((a, b) => Math.abs(b.index - cur) - Math.abs(a.index - cur));
    for (const p of list) {
      if (total <= PAGE_BUDGET) break;
      total -= this._pagePixels(p);
      this._freeBase(p); this._freeDetail(p); p.el.classList.remove('rendered');
    }
  }

  /** PDF 쪽 그림을 모두 다시 그림 (색 가리기 설정이 바뀐 경우 등) */
  rerenderAll() {
    for (const p of this.pages) { this._freeBase(p); this._freeDetail(p); p.el.classList.remove('rendered'); }
    this.scheduleRender(0);
  }

  _freeBase(p) {
    if (p.base) { p.base.width = p.base.height = 0; p.base.remove(); p.base = null; p.baseScale = 0; }
  }
  _freeDetail(p) {
    if (p.detail) { p.detail.width = p.detail.height = 0; p.detail.remove(); p.detail = null; p.detailKey = ''; }
  }

  _releaseFar() {
    const vis = this.visiblePages();
    if (!vis.length) return;
    const a = vis[0].index - KEEP_RANGE, b = vis[vis.length - 1].index + KEEP_RANGE;
    for (const p of this.pages) {
      if (p.index < a || p.index > b) {
        if (p.base) { this._freeBase(p); p.el.classList.remove('rendered'); }
        this._freeDetail(p);
        if (p.proxy && p.index !== 0) { p.proxy.cleanup(); p.proxy = null; }
      } else if (!vis.includes(p)) {
        this._freeDetail(p);
        // 크게 확대했을 때 그린 고해상도 그림이 화면 밖에 남아 메모리를 차지하지 않게
        const cap = Math.sqrt(MAX_BASE_PIXELS / (p.w * p.h)), want = Math.min(this.cam.z * this.dpr, cap);
        if (p.base && p.baseScale > want * 2.2) { this._freeBase(p); p.el.classList.remove('rendered'); }
      }
    }
    this._enforceBudget();
  }

  // ───────────────────────── 필기 레이어 ─────────────────────────

  requestInk() {
    if (this._inkFrame) return;
    this._inkFrame = requestAnimationFrame(() => { this._inkFrame = 0; this.drawInk(); });
  }

  /**
   * 카메라가 움직일 때 필기 레이어 처리.
   * 가벼운 페이지는 매 프레임 벡터로 다시 그리고, 무거운 페이지(다시 그리기 > 10ms)는
   * 마지막으로 그린 비트맵을 CSS 변환으로 따라가게 한 뒤 움직임이 멈추면(또는 300ms마다) 선명하게 다시 그린다.
   */
  _inkFollowCamera() {
    if (!this.inkCost || this.inkCost < 10 || !this.drawnCam) { this.requestInk(); return; }
    const d = this.drawnCam, c = this.cam, k = c.z / d.z;
    const t = `translate(${c.tx - d.tx * k}px, ${c.ty - d.ty * k}px) scale(${k})`;
    this.hlCanvas.style.transform = t;
    this.inkCanvas.style.transform = t;
    if (this.surface && this.bgCanvas) this.bgCanvas.style.transform = t;
    this.inkOffset = true;
    clearTimeout(this._inkSettle);
    this._inkSettle = setTimeout(() => this.requestInk(), 90);
    if (performance.now() - this._lastFullInk > 300) this.requestInk();
  }

  /** 페이지 좌표계로 ctx 변환 (dpr 포함) */
  pageTransform(ctx, p) {
    const { tx, ty, z } = this.cam, d = this.dpr;
    ctx.setTransform(d * z, 0, 0, d * z, d * (p.x * z + tx), d * (p.y * z + ty));
  }

  drawInk() {
    const t0 = performance.now();
    this._drawInk();
    const dt = performance.now() - t0;
    this.inkCost = this.inkCost ? this.inkCost * 0.7 + dt * 0.3 : dt;
    this._lastFullInk = performance.now();
    this.drawnCam = { ...this.cam };
    if (this.inkOffset) { this.hlCanvas.style.transform = ''; this.inkCanvas.style.transform = ''; if (this.bgCanvas) this.bgCanvas.style.transform = ''; this.inkOffset = false; }
  }

  _drawInk() {
    const hl = this.hlCtx, ink = this.inkCtx;
    hl.setTransform(1, 0, 0, 1, 0, 0);
    ink.setTransform(1, 0, 0, 1, 0, 0);
    hl.clearRect(0, 0, this.hlCanvas.width, this.hlCanvas.height);
    ink.clearRect(0, 0, this.inkCanvas.width, this.inkCanvas.height);
    const bg = this.surface && this.bgCtx;
    if (bg) {
      bg.setTransform(1, 0, 0, 1, 0, 0);
      bg.clearRect(0, 0, this.bgCanvas.width, this.bgCanvas.height);
      if (this.surface && this.doc) this.surface.drawBackground(bg, this);
    }
    if (!this.doc) return;
    const sel = this.selection;
    for (const p of this.visiblePages(0.05)) {
      let items = layerSorted(this.doc.items(p.index)); // 레이어 순서대로
      // 편집 중 미리 보기 (체크리스트에 줄을 추가하면 저장 전에도 상자가 보이도록)
      if (this.preview) items = items.map((it) => (it.id === this.preview.id ? this.preview : it));
      if (!items.length) continue;
      // 화면에 보이는 페이지 영역 (페이지 좌표)
      const w0 = this.toWorld(0, 0), w1 = this.toWorld(this.vw, this.vh);
      const view = { x: w0.x - p.x, y: w0.y - p.y, w: w1.x - w0.x, h: w1.y - w0.y };
      for (const ctx of [hl, ink]) {
        ctx.save();
        this.pageTransform(ctx, p);
        ctx.beginPath();
        ctx.rect(0, 0, p.w, p.h);
        ctx.clip();
      }
      const folded = foldHidden(items); // 접힌 포스트잇 위의 필기는 숨김
      // 객체가 많으면 공간 인덱스로 보이는 영역의 객체만 (순서는 그대로). 끌어 옮기는 중에는 화면 밖에서 들어오는 것도 있어 전부
      const pick = items.length > 300 && !(sel?.m && sel.page === p.index) ? queryIndex(items, view) : null;
      const n = pick ? pick.length : items.length;
      for (let k = 0; k < n; k++) {
        const it = items[pick ? pick[k] : k];
        if (this.hidden && this.hidden.has(it.id)) continue;
        if (folded && folded.has(it.id)) continue;
        // 녹음 재생 중: 재생 위치보다 나중에 쓴 필기는 흐리게
        const later = this.replay && it.rt && it.rt.rec === this.replay.rec && it.rt.t > this.replay.t;
        if (later) {
          const ctx = isHighlighter(it) ? hl : ink;
          ctx.globalAlpha = 0.14;
          drawItem(ctx, it);
          ctx.globalAlpha = 1;
          continue;
        }
        const ctx = isHighlighter(it) ? hl : ink;
        const moving = sel && sel.page === p.index && sel.ids.has(it.id) && sel.m;
        if (moving) {
          const { s, ox, oy, dx, dy, r, cx, cy } = sel.m;
          // 회전 중: 상자 모양 개체는 똑바로 선 채 중심만 돌므로 확정 결과를 그대로 그린다
          if (r && OBJECT_TYPES.has(it.t)) { drawItem(ctx, transformItem(it, sel.m), { moving: true }); continue; } // 옮기는 중엔 GIF 도 캔버스에 (첫 장면)
          ctx.save();
          if (r) { ctx.translate(cx, cy); ctx.rotate(r); ctx.translate(-cx, -cy); }
          ctx.translate(ox + dx, oy + dy);
          ctx.scale(s, s);
          ctx.translate(-ox, -oy);
          drawItem(ctx, it);
          ctx.restore();
          continue;
        }
        if (!rectsIntersect(bbox(it), view)) continue;
        drawItem(ctx, it);
      }
      hl.restore();
      ink.restore();
    }
    if (this.search) this._drawSearch();
    this.emit('inkdrawn');
  }

  /** 검색 결과 강조: 형광펜 층(곱하기)에 노란 상자, 지금 결과는 주황 */
  _drawSearch() {
    const hl = this.hlCtx, { hits, cur } = this.search;
    for (const p of this.visiblePages(0.05)) {
      const list = hits.get(p.index);
      if (!list) continue;
      hl.save();
      this.pageTransform(hl, p);
      list.forEach((m, i) => {
        const now = cur && cur.page === p.index && cur.i === i;
        hl.fillStyle = now ? 'rgb(255,150,40)' : 'rgb(255,230,80)';
        for (const r of m.rects) hl.fillRect(r.x - 1, r.y - 1, r.w + 2, r.h + 2);
      });
      hl.restore();
    }
  }

  /** 페이지 사각형이 화면 가운데에 오게 (배율 그대로, 너무 작으면 읽을 만큼 확대) */
  revealRect(page, r) {
    const p = this.pages[page];
    if (!p) return;
    let z = this.cam.z;
    if (r.h * z < 10) z = Math.min(this.maxZ(), 14 / Math.max(r.h, 0.1));
    const cx = p.x + r.x + r.w / 2, cy = p.y + r.y + r.h / 2;
    this.setCamera(this.vw / 2 - cx * z, this.insetTop + (this.vh - this.insetTop) / 2 - cy * z, z);
  }

  /** 새 객체 하나만 현재 화면에 덧그린다. 전체 다시 그리기가 필요한 상태면 false */
  appendItem(page, item) {
    if (this._inkFrame || this.selection?.m || this.hidden || this.inkOffset || this.replay || this.search) return false;
    if (!onTopLayer(item)) return false; // 아래 레이어에 넣은 객체는 위 레이어 밑에 그려야 하므로 전체 다시 그림
    const p = this.pages[page];
    if (!p) return false;
    const ctx = isHighlighter(item) ? this.hlCtx : this.inkCtx;
    ctx.save();
    this.pageTransform(ctx, p);
    ctx.beginPath();
    ctx.rect(0, 0, p.w, p.h);
    ctx.clip();
    drawItem(ctx, item);
    ctx.restore();
    return true;
  }

  clearLive() {
    const c = this.liveCtx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.liveCanvas.width, this.liveCanvas.height);
  }
}
