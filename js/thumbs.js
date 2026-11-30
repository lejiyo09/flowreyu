// 페이지 썸네일 패널: 보이는 썸네일만 지연 렌더링, 필기도 함께 표시
import { drawItem, isHighlighter, foldHidden, layerSorted } from './ink.js';
import { debounce } from './util.js';

const THUMB_W = 130;

export class ThumbPanel {
  /**
   * onPick(page): 쪽으로 이동. hooks.onMove(pages, dropIndex): 쪽 옮기기(꾹 눌러 끌기). hooks.onSelect(set): 선택 바뀜
   */
  constructor(panel, list, viewer, onPick, hooks = {}) {
    this.panel = panel;
    this.list = list;
    this.viewer = viewer;
    this.onPick = onPick;
    this.hooks = hooks;
    this.sel = new Set(); // 선택한 쪽 (여러 쪽 한꺼번에 옮기기·복제·삭제·내보내기)
    this.selMode = false; // 선택 모드: 탭 = 넣고 빼기
    this.drag = null;
    // 끄는 중에는 목록이 스크롤되지 않게 (터치)
    list.addEventListener('touchmove', (e) => { if (this.drag?.on) e.preventDefault(); }, { passive: false });
    this.items = [];
    this.pdfCache = new Map(); // page -> canvas(PDF만)
    this.queue = new Set();
    this.busy = false;
    this.cur = -1;
    this.io = new IntersectionObserver((ents) => {
      for (const e of ents) {
        const i = +e.target.dataset.page;
        if (e.isIntersecting) { this.queue.add(i); } else this.queue.delete(i);
      }
      this.pump();
    }, { root: list, rootMargin: '300px 0px' });
    this.dirtyInk = new Set();
    this._inkSoon = debounce(() => { for (const p of this.dirtyInk) this.drawInk(p); this.dirtyInk.clear(); }, 400);
  }

  get open() { return !this.panel.hidden; }

  build() {
    this.io.disconnect();
    this.list.innerHTML = '';
    this.items = [];
    this.pdfCache.clear();
    this.queue.clear();
    const frag = document.createDocumentFragment();
    for (const p of this.viewer.pages) {
      const el = document.createElement('div');
      el.className = 'thumb';
      el.dataset.page = p.index;
      const box = document.createElement('div');
      box.className = 'tcv';
      box.style.height = Math.round(THUMB_W * p.h / p.w) + 'px';
      const label = document.createElement('span');
      label.textContent = p.index + 1;
      const tick = document.createElement('i');
      tick.className = 'tsel';
      el.append(box, label, tick);
      el.addEventListener('click', (e) => {
        if (this.dragJustEnded) return;
        if (this.selMode || e.ctrlKey || e.metaKey) { this.toggle(p.index); return; }
        if (e.shiftKey && this.sel.size) { const a = Math.min(...this.sel, p.index), b = Math.max(...this.sel, p.index); for (let k = a; k <= b; k++) this.sel.add(k); this.renderSel(); return; }
        this.onPick(p.index);
      });
      this.bindDrag(el, p.index);
      frag.appendChild(el);
      this.items.push({ el, box, canvas: null });
    }
    this.list.appendChild(frag);
    if (this.open) for (const it of this.items) this.io.observe(it.el);
    for (const k of [...this.sel]) if (k >= this.items.length) this.sel.delete(k);
    this.renderSel();
  }

  // ── 여러 쪽 선택 ──
  toggle(i) { if (this.sel.has(i)) this.sel.delete(i); else this.sel.add(i); this.renderSel(); }
  setSelection(list) { this.sel = new Set(list); this.renderSel(); }
  setSelMode(on) { this.selMode = on; if (!on) this.sel.clear(); this.panel.classList.toggle('sel-mode', on); this.renderSel(); }
  renderSel() {
    this.items.forEach((it, i) => it.el.classList.toggle('sel', this.sel.has(i)));
    this.hooks.onSelect?.(this.sel);
  }

  /** 꾹 눌러(0.4초) 끌면 쪽 옮기기. 선택한 쪽 중 하나를 끌면 선택한 쪽 모두 */
  bindDrag(el, index) {
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const d = this.drag = { index, el, x: e.clientX, y: e.clientY, id: e.pointerId, on: false, timer: 0 };
      d.timer = setTimeout(() => this.startDrag(d), 400);
    });
    el.addEventListener('pointermove', (e) => {
      const d = this.drag;
      if (!d || d.id !== e.pointerId) return;
      if (!d.on) { if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8) { clearTimeout(d.timer); this.drag = null; } return; } // 먼저 움직이면 스크롤
      e.preventDefault();
      this.moveDrag(e.clientY);
    });
    const end = (e) => {
      const d = this.drag;
      if (!d || d.id !== e.pointerId) return;
      clearTimeout(d.timer);
      this.drag = null;
      if (!d.on) return;
      this.endDrag(d, e.type === 'pointerup');
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('contextmenu', (e) => e.preventDefault()); // 길게 눌러 메뉴 대신 끌기
  }
  startDrag(d) {
    d.on = true;
    try { d.el.setPointerCapture(d.id); } catch { /* */ }
    d.pages = this.sel.has(d.index) ? [...this.sel].sort((a, b) => a - b) : [d.index];
    for (const k of d.pages) this.items[k]?.el.classList.add('dragging');
    d.mark = document.createElement('div');
    d.mark.className = 'thumb-drop';
    this.list.appendChild(d.mark);
    navigator.vibrate?.(15);
    this.moveDrag(d.y);
  }
  moveDrag(y) {
    const d = this.drag;
    if (!d) return;
    // 목록 가장자리에선 자동 스크롤
    const lr = this.list.getBoundingClientRect();
    if (y < lr.top + 40) this.list.scrollTop -= 12; else if (y > lr.bottom - 40) this.list.scrollTop += 12;
    let drop = this.items.length;
    for (let i = 0; i < this.items.length; i++) { const r = this.items[i].el.getBoundingClientRect(); if (y < r.top + r.height / 2) { drop = i; break; } }
    d.drop = drop;
    const ref = this.items[Math.min(drop, this.items.length - 1)].el;
    const top = drop < this.items.length ? ref.offsetTop - 4 : ref.offsetTop + ref.offsetHeight + 2;
    d.mark.style.top = top + 'px';
  }
  endDrag(d, ok) {
    for (const it of this.items) it.el.classList.remove('dragging');
    d.mark?.remove();
    this.dragJustEnded = true;
    setTimeout(() => { this.dragJustEnded = false; }, 50);
    if (!ok || d.drop == null) return;
    const before = d.pages.filter((k) => k < d.drop).length;
    const target = d.drop - before; // 옮긴 쪽들을 뺀 목록에서 넣을 자리
    const rest = this.items.map((_, i) => i).filter((i) => !d.pages.includes(i));
    const order = [...rest.slice(0, target), ...d.pages, ...rest.slice(target)];
    if (order.every((v, i) => v === i)) return; // 제자리
    this.hooks.onMove?.(order, d.pages, target);
  }

  show(v) {
    this.panel.hidden = !v;
    if (v) {
      for (const it of this.items) this.io.observe(it.el);
      this.setCurrent(this.viewer.currentPage(), true);
    } else this.io.disconnect();
  }

  /** 페이지 크기 정보가 나중에 갱신되면 높이 보정 */
  resizeBoxes() {
    for (const p of this.viewer.pages) {
      const it = this.items[p.index];
      if (it) it.box.style.height = Math.round(THUMB_W * p.h / p.w) + 'px';
    }
  }

  setCurrent(i, scroll) {
    if (i === this.cur && !scroll) return;
    this.items[this.cur]?.el.classList.remove('cur');
    this.cur = i;
    const it = this.items[i];
    if (!it) return;
    it.el.classList.add('cur');
    if (scroll && this.open) it.el.scrollIntoView({ block: 'center' });
  }

  async pump() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.queue.size && this.open) {
        if (this.viewer.renderPaused) { await new Promise((r) => setTimeout(r, 200)); continue; }
        const i = this.queue.values().next().value;
        this.queue.delete(i);
        if (this.pdfCache.has(i) || !this.viewer.pdf) continue;
        await this.renderPdf(i);
        this.drawInk(i);
      }
    } catch (e) { console.warn('thumb', e); }
    finally { this.busy = false; }
  }

  async renderPdf(i) {
    const p = this.viewer.pages[i];
    const page = await this.viewer.pdf.getPage(i + 1);
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const scale = (THUMB_W / p.w) * dpr;
    const vp = page.getViewport({ scale });
    const c = document.createElement('canvas');
    c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
    await page.render({ canvasContext: c.getContext('2d'), viewport: vp, background: '#ffffff' }).promise;
    this.pdfCache.set(i, c);
  }

  markInk(page) {
    if (!this.open || !this.pdfCache.has(page)) return;
    this.dirtyInk.add(page);
    this._inkSoon();
  }

  drawInk(i) {
    const it = this.items[i], base = this.pdfCache.get(i);
    if (!it || !base) return;
    if (!it.canvas) { it.canvas = document.createElement('canvas'); it.box.appendChild(it.canvas); }
    const c = it.canvas;
    c.width = base.width; c.height = base.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(base, 0, 0);
    const items = layerSorted(this.viewer.doc?.items(i) || []);
    if (!items.length) return;
    const s = c.width / this.viewer.pages[i].w;
    ctx.setTransform(s, 0, 0, s, 0, 0);
    ctx.globalCompositeOperation = 'multiply';
    const folded = foldHidden(items);
    const vis = folded ? items.filter((it) => !folded.has(it.id)) : items;
    for (const item of vis) if (isHighlighter(item)) drawItem(ctx, item, { print: true });
    ctx.globalCompositeOperation = 'source-over';
    for (const item of vis) if (!isHighlighter(item)) drawItem(ctx, item, { print: true });
  }

  clear() { this.io.disconnect(); this.list.innerHTML = ''; this.items = []; this.pdfCache.clear(); this.queue.clear(); this.cur = -1; }
}
