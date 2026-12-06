// 타이핑형 노트: 키보드로 쓰는 쪽(페이지) 문서 편집기 (한글·Word 처럼)
//
// 구조
//  - 편집기(Tiptap/ProseMirror, vendor/tiptap)는 뷰어 월드(#world) 안의 종이 위에 놓인다.
//    → 확대·이동(카메라), 페이지 배치, 필기 도구(펜·형광펜·지우개·올가미·레이어·실행 취소)를 PDF 노트와 그대로 함께 쓴다.
//      필기는 페이지 좌표로 저장되어 글이 다시 흘러도 그 페이지 그 자리에 남는다(필기 위치 고정).
//  - 쪽 나눔: 블록(문단·제목·목록·그림)과 표의 행마다 위치를 재서, 쪽 경계에 걸치면 그 앞에 빈 칸(위젯)을 넣어 다음 쪽으로 민다.
//    표는 행 단위로 다음 쪽에 이어지고, 쪽 나누기(Ctrl+Enter)는 다음 블록을 새 쪽에서 시작한다.
//    한 문단이 한 쪽보다 길면 그 문단은 나누지 않는다(알려진 한계).
//  - 단위: 월드 1 = 1pt (PDF 노트와 같음). 글자 크기 "12px" 로 저장된 값은 12pt 와 같다.
import {
  Editor, Extension, Node, StarterKit, TextStyleKit, TextAlign, TableKit, Image, Highlight, Subscript, Superscript, Mathematics,
  Plugin, PluginKey, Decoration, DecorationSet, TextSelection,
} from '../vendor/tiptap/tiptap.mjs';
import { clamp } from './util.js';
import { pageGeom, GAP } from './typing-page.js';
import { mask, matchHex } from './colormask.js';
export { PAPER, MARGINS, FONTS, DEFAULT_PAGE, pageGeom } from './typing-page.js';

const SCREEN_MARGIN = 16; // 화면 가장자리 여백 (px)
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ───────────────────────────── 뷰어 엔진 (쪽 배치·카메라) ─────────────────────────────

export class TypingEngine {
  constructor(page) {
    this.kind = 'typing';
    this.count = 1;
    this.setPage(page);
    this.host = document.createElement('div');
    this.host.className = 'typing-host';
  }

  setPage(page) {
    this.g = pageGeom(page);
    this.W = this.g.W;
  }

  update() { return false; }

  layout(v) {
    const g = this.g;
    // 쪽 요소를 개수에 맞춤 (편집기 아래에 깔림)
    while (v.pages.length < this.count) {
      const el = document.createElement('div');
      el.className = 'page typing-page';
      v.pages.push({ index: v.pages.length, w: 0, h: 0, x: 0, y: 0, el, base: null, baseScale: 0, detail: null, detailKey: '', vt: null, sized: true, proxy: null });
    }
    while (v.pages.length > this.count) v.pages.pop().el.remove();
    const total = v.pages.length;
    v.pages.forEach((p, k) => {
      p.index = k; p.x = 0; p.y = k * g.stride; p.w = g.W; p.h = g.H;
      p.el.dataset.page = k;
      p.el.className = 'page typing-page';
      if (p.el.parentNode !== v.world) v.world.insertBefore(p.el, this.host.parentNode === v.world ? this.host : null);
      Object.assign(p.el.style, { left: '0px', top: p.y + 'px', width: g.W + 'px', height: g.H + 'px' });
      p.el.innerHTML = this.decor(k, total);
    });
    if (this.host.parentNode !== v.world) v.world.appendChild(this.host);
    Object.assign(this.host.style, { left: g.ml + 'px', top: g.mt + 'px', width: g.contentW + 'px', '--page-h': g.contentH + 'px' });
    v.contentW = g.W;
    v.contentH = total * g.stride - GAP;
    v.fitZ = this.fitZ(v);
  }

  /** 머리글·바닥글·쪽 번호 ({n} = 쪽, {total} = 전체 쪽) */
  decor(k, total) {
    const { page: p, ml, mr, mt, mb } = this.g;
    const sub = (s) => esc(s).replace(/\{n\}/g, k + 1).replace(/\{total\}/g, total);
    let html = '';
    if (p.header) html += `<div class="pg-hf pg-head" style="left:${ml}px;right:${mr}px;top:${mt * 0.4}px">${sub(p.header)}</div>`;
    const num = p.pageNum && p.pageNum !== 'none' ? `- ${k + 1} -` : '';
    const foot = [p.footer ? sub(p.footer) : '', num].filter(Boolean).join('　');
    if (foot) html += `<div class="pg-hf pg-foot" style="left:${ml}px;right:${mr}px;bottom:${mb * 0.4}px;text-align:${p.pageNum === 'right' ? 'right' : p.pageNum === 'left' ? 'left' : 'center'}">${foot}</div>`;
    return html;
  }

  setCount(v, n) {
    n = Math.max(1, n);
    if (n === this.count) return false;
    this.count = n;
    this.layout(v);
    v.clampCamera();
    v.applyCamera();
    v.emit('sized');
    return true;
  }

  fitZ(v) { return (v.vw - SCREEN_MARGIN * 2) / this.g.W; }
  minZ(v) { return Math.min(this.fitZ(v) * 0.25, ((v.vh - SCREEN_MARGIN * 2) / this.g.H) * 0.5); }
  maxZ(v) { return Math.max(this.fitZ(v) * 6, 6); }

  clamp(v, c) {
    c.z = clamp(c.z, this.minZ(v), this.maxZ(v));
    const cw = v.contentW * c.z, ch = v.contentH * c.z;
    if (cw + SCREEN_MARGIN * 2 <= v.vw) c.tx = (v.vw - cw) / 2;
    else c.tx = clamp(c.tx, v.vw - cw - SCREEN_MARGIN, SCREEN_MARGIN);
    const top = SCREEN_MARGIN + v.insetTop, bottom = v.vh - ch - SCREEN_MARGIN * 4;
    c.ty = clamp(c.ty, Math.min(bottom, top), top);
    return c;
  }

  anchor(v) {
    const w = v.toWorld(v.vw / 2, v.insetTop);
    return { kind: 'typing', y: w.y, fx: w.x / this.g.W, zr: v.cam.z / this.fitZ(v) };
  }

  restore(v, view) {
    const fz = Math.min(this.fitZ(v), 1.6); // 넓은 화면에서도 너무 크지 않게
    if (view?.kind === 'typing' && Number.isFinite(view.y) && Number.isFinite(view.zr)) {
      const z = clamp(view.zr * this.fitZ(v), this.minZ(v), this.maxZ(v));
      v.setCamera(v.vw / 2 - view.fx * this.g.W * z, v.insetTop - view.y * z, z);
    } else v.setCamera((v.vw - this.g.W * fz) / 2, SCREEN_MARGIN + v.insetTop, fz);
  }

  fit(v, mode) {
    const a = this.anchor(v);
    if (mode === 'page') {
      const z = Math.min(this.fitZ(v), (v.vh - v.insetTop - SCREEN_MARGIN * 2) / this.g.H);
      const i = clamp(Math.floor(a.y / this.g.stride + 0.5), 0, this.count - 1);
      v.setCamera((v.vw - this.g.W * z) / 2, SCREEN_MARGIN + v.insetTop - i * this.g.stride * z, z);
      return;
    }
    this.restore(v, { ...a, fx: 0.5, zr: 1 });
  }

  drawBackground() {}

  dispose() { this.host.remove(); }
}

// ───────────────────────────── 편집기 확장 ─────────────────────────────

/** 쪽 나누기 (Ctrl+Enter): 다음 블록을 새 쪽에서 시작 */
const PageBreak = Node.create({
  name: 'pageBreak',
  group: 'block',
  atom: true,
  selectable: true,
  parseHTML() { return [{ tag: 'div[data-page-break]' }, { tag: 'hr[data-page-break]' }]; },
  renderHTML() { return ['div', { 'data-page-break': '', class: 'pg-break', contenteditable: 'false' }]; },
  addCommands() {
    return {
      // 표 칸 안에서는 쪽을 나눌 수 없음 (본문에서만)
      setPageBreak: () => ({ editor, chain }) => !editor.isActive('table') && chain().insertContent([{ type: 'pageBreak' }, { type: 'paragraph' }]).run(),
    };
  },
  addKeyboardShortcuts() { return { 'Mod-Enter': () => this.editor.commands.setPageBreak() }; },
});

/** 문단 서식: 들여쓰기·내어쓰기·문단 뒤 간격·줄 간격 (문단·제목에 붙는 속성) */
const ParagraphFormat = Extension.create({
  name: 'paragraphFormat',
  addGlobalAttributes() {
    const num = (v) => (v == null || v === '' ? null : Number(v));
    return [{
      types: ['paragraph', 'heading'],
      attributes: {
        indent: { default: 0, parseHTML: (el) => num(el.dataset.indent) || 0, renderHTML: (a) => (a.indent ? { 'data-indent': a.indent, style: `margin-left:${a.indent}px` } : {}) },
        hanging: { default: 0, parseHTML: (el) => num(el.dataset.hanging) || 0, renderHTML: (a) => (a.hanging ? { 'data-hanging': a.hanging, style: `padding-left:${a.hanging}px;text-indent:-${a.hanging}px` } : {}) },
        spaceAfter: { default: null, parseHTML: (el) => num(el.dataset.spaceAfter), renderHTML: (a) => (a.spaceAfter != null ? { 'data-space-after': a.spaceAfter, style: `margin-bottom:${a.spaceAfter}px` } : {}) },
        // 숫자면 글자 크기의 배수, "12px" 처럼 단위가 있으면 고정 줄 높이 (DOCX 의 '고정' 줄 간격)
        lineHeight: { default: null, parseHTML: (el) => { const v = el.dataset.lineHeight; return v == null ? null : /px$/.test(v) ? v : num(v); }, renderHTML: (a) => (a.lineHeight ? { 'data-line-height': a.lineHeight, style: `line-height:${a.lineHeight}` } : {}) },
        spaceBefore: { default: null, parseHTML: (el) => num(el.dataset.spaceBefore), renderHTML: (a) => (a.spaceBefore ? { 'data-space-before': a.spaceBefore, style: `padding-top:${a.spaceBefore}px` } : {}) },
        firstLine: { default: 0, parseHTML: (el) => num(el.dataset.firstLine) || 0, renderHTML: (a) => (a.firstLine ? { 'data-first-line': a.firstLine, style: `text-indent:${a.firstLine}px` } : {}) },
        // 굵지 않은 제목 (가져온 문서의 제목 스타일이 굵지 않을 때): 편집기 기본 제목은 굵게 보이므로 따로 표시
        plain: { default: false, parseHTML: (el) => el.dataset.plain === '1', renderHTML: (a) => (a.plain ? { 'data-plain': '1', style: 'font-weight:normal' } : {}) },
        // 탭 채움선 (목차의 점선): 문단을 [앞 글] ……… [뒤 글] 로 그림
        tabLeader: { default: null, parseHTML: (el) => el.dataset.tabLeader || null, renderHTML: (a) => (a.tabLeader ? { 'data-tab-leader': a.tabLeader, class: 'tab-lead tab-lead-' + a.tabLeader } : {}) },
      },
    }];
  },
  addCommands() {
    const setAll = (attrs) => ({ commands }) => { commands.updateAttributes('paragraph', attrs); commands.updateAttributes('heading', attrs); return true; };
    const step = (dir) => ({ editor, commands }) => {
      if (editor.isActive('listItem')) return dir > 0 ? commands.sinkListItem('listItem') : commands.liftListItem('listItem');
      const cur = editor.getAttributes(editor.isActive('heading') ? 'heading' : 'paragraph').indent || 0;
      return setAll({ indent: Math.max(0, cur + dir * 20) })({ commands });
    };
    return {
      setParagraphFormat: (attrs) => setAll(attrs),
      indentMore: () => step(1),
      indentLess: () => step(-1),
    };
  },
  addKeyboardShortcuts() {
    // Word·한글처럼: 줄 중간에서 Tab = 그 자리에 탭(다음 탭 위치까지 띄움). 여러 문단을 고르면 들여쓰기,
    // 목록 항목 맨 앞이면 한 단계 안으로, 표 안이면 다음 칸(표 기본 동작)
    const atBlockStart = (sel) => sel.empty && sel.$from.parentOffset === 0;
    return {
      Tab: () => {
        const ed = this.editor, sel = ed.state.selection;
        if (ed.isActive('table')) return false;
        if (ed.isActive('listItem') && atBlockStart(sel)) return ed.commands.sinkListItem('listItem');
        if (!sel.empty && (!sel.$from.parent.isTextblock || !sel.$from.sameParent(sel.$to))) return ed.commands.indentMore(); // 여러 문단·전체 선택
        return ed.chain().insertContent({ type: 'tab' }).run();
      },
      'Shift-Tab': () => {
        const ed = this.editor, sel = ed.state.selection;
        if (ed.isActive('table')) return false;
        if (ed.isActive('listItem')) return ed.commands.liftListItem('listItem');
        const before = sel.empty ? sel.$from.nodeBefore : null;
        if (before?.type.name === 'tab') return ed.chain().deleteRange({ from: sel.from - 1, to: sel.from }).run(); // 바로 앞 탭 지우기
        return ed.commands.indentLess();
      },
    };
  },
});

/**
 * Shift+방향키·Home·End 로 선택 넓히기를 편집기가 직접 계산.
 * 브라우저 기본 동작에 맡기면, 편집기가 화면을 다시 그리는 순간과 겹칠 때 넓힌 선택이 되돌아가 버림(빠르게 누를 때)
 */
const SelectKeys = Extension.create({
  name: 'selectKeys',
  addKeyboardShortcuts() {
    let goalX = null; // 위·아래로 옮길 때 유지할 가로 위치
    const extend = (headFn, keepGoal = false) => () => {
      const view = this.editor.view, { state } = view, sel = state.selection;
      const head = headFn(view, sel.head);
      if (!keepGoal) goalX = null;
      if (head == null || head === sel.head) return true; // 끝에 닿음: 브라우저 동작도 막음
      const next = TextSelection.between(state.doc.resolve(sel.anchor), state.doc.resolve(head));
      view.dispatch(state.tr.setSelection(next).scrollIntoView());
      return true;
    };
    const clampPos = (view, p) => Math.max(0, Math.min(view.state.doc.content.size, p));
    const step = (dir) => (view, head) => {
      // 한 글자: 문단 경계면 다음 문단의 글자 자리로
      let p = clampPos(view, head + dir);
      const $p = view.state.doc.resolve(p);
      if (!$p.parent.inlineContent) { const near = TextSelection.findFrom($p, dir, true); if (near) p = near.head; }
      return p;
    };
    const coords = (view, pos) => { try { return view.coordsAtPos(pos); } catch { return null; } };
    const blockRect = (view, pos) => {
      let el = view.domAtPos(pos).node;
      if (el.nodeType !== 1) el = el.parentElement;
      el = el.closest('p, h1, h2, h3, h4, h5, h6, li, td, th, pre') || view.dom;
      return el.getBoundingClientRect();
    };
    const lineEdge = (end) => (view, head) => {
      const c = coords(view, head);
      if (!c) return null;
      const r = blockRect(view, head), y = (c.top + c.bottom) / 2;
      const hit = view.posAtCoords({ left: end ? r.right - 1 : r.left + 1, top: y });
      if (!hit) return null;
      const $h = view.state.doc.resolve(head);
      // 같은 문단 안으로 제한 (줄 끝 좌표가 옆 칸·다음 문단을 가리키지 않게)
      return Math.max($h.start(), Math.min($h.end(), hit.pos));
    };
    const vertical = (dir) => (view, head) => {
      const c = coords(view, head);
      if (!c) return null;
      if (goalX == null) goalX = c.left;
      const lh = Math.max(4, c.bottom - c.top);
      const hit = view.posAtCoords({ left: goalX, top: dir < 0 ? c.top - lh * 0.6 : c.bottom + lh * 0.6 });
      if (!hit) return dir < 0 ? 0 : view.state.doc.content.size; // 맨 위·아래 줄: 문서 처음·끝까지
      return hit.pos;
    };
    // ── 표: 칸 경계를 넘으면 칸 전체 선택 (Word 와 같음). 칸 선택 중이면 방향키마다 칸 단위로 넓힘 ──
    const cellAt = (state, pos) => { const $p = state.doc.resolve(pos); for (let d = $p.depth; d > 0; d--) { const n = $p.node(d).type.name; if (n === 'tableCell' || n === 'tableHeader') return $p.before(d); } return null; };
    /** 옆 칸(같은 줄 앞뒤) / 위아래 칸(가로 가운데가 겹치는 칸) */
    const neighbor = (view, cellPos, dir) => {
      const td = view.nodeDOM(cellPos);
      if (!td || td.nodeType !== 1) return null;
      let el = null;
      if (dir === 'left') el = td.previousElementSibling;
      else if (dir === 'right') el = td.nextElementSibling;
      else {
        const tr = td.parentElement, rows = [...tr.parentElement.children];
        const r = td.getBoundingClientRect(), cx = (r.left + r.right) / 2;
        for (let i = rows.indexOf(tr) + (dir === 'down' ? Math.max(1, td.rowSpan || 1) : -1); i >= 0 && i < rows.length; i += dir === 'down' ? 1 : -1) {
          // 위아래 줄에서 가로 가운데가 겹치는 칸 (합쳐진 칸 때문에 그 줄에 없으면 더 넘어감)
          el = [...rows[i].children].find((c) => { const q = c.getBoundingClientRect(); return q.left <= cx && cx <= q.right; }) || null;
          if (el) break;
        }
      }
      if (!el || !/^T[DH]$/.test(el.tagName)) return null;
      try { const p = view.posAtDOM(el, 0); return cellAt(view.state, p); } catch { return null; }
    };
    const tableArrow = (dir, textHead) => () => {
      const view = this.editor.view, { state } = view, sel = state.selection;
      if (sel.$anchorCell) { // 이미 칸 선택: 머리 칸을 옆으로
        const next = neighbor(view, sel.$headCell.pos, dir);
        if (next != null) this.editor.commands.setCellSelection({ anchorCell: sel.$anchorCell.pos, headCell: next });
        return true;
      }
      const aCell = cellAt(state, sel.anchor), hCell = cellAt(state, sel.head);
      if (aCell == null || hCell == null) return textHead(); // 표 밖: 글자 단위
      // 글자 단위로 옮긴 머리가 지금 칸을 벗어나면 → 칸 선택으로
      const head = (dir === 'left' ? step(-1) : dir === 'right' ? step(1) : vertical(dir === 'up' ? -1 : 1))(view, sel.head);
      if (head != null && cellAt(state, head) === hCell) return textHead();
      const next = neighbor(view, hCell, dir);
      if (next == null) return true; // 표 끝: 그대로
      goalX = null;
      this.editor.commands.setCellSelection({ anchorCell: aCell, headCell: next });
      return true;
    };
    return {
      'Shift-ArrowLeft': tableArrow('left', extend(step(-1))),
      'Shift-ArrowRight': tableArrow('right', extend(step(1))),
      'Shift-ArrowUp': tableArrow('up', extend(vertical(-1), true)),
      'Shift-ArrowDown': tableArrow('down', extend(vertical(1), true)),
      'Shift-Home': extend(lineEdge(false)),
      'Shift-End': extend(lineEdge(true)),
    };
  },
});

/**
 * 글자 찾기(Ctrl+F) 표시: 찾은 곳은 노랑, 지금 결과는 주황. 문서 내용은 바꾸지 않음 (장식만)
 */
const searchKey = new PluginKey('typingSearch');
const SearchHighlight = Extension.create({
  name: 'searchHighlight',
  addProseMirrorPlugins() {
    return [new Plugin({
      key: searchKey,
      state: {
        init: () => ({ hits: [], cur: -1, deco: DecorationSet.empty }),
        apply(tr, v, _old, st) {
          const m = tr.getMeta(searchKey);
          if (m) {
            const deco = DecorationSet.create(st.doc, m.hits.map((h, i) => Decoration.inline(h.from, h.to, { class: i === m.cur ? 'find-hit cur' : 'find-hit' })));
            return { hits: m.hits, cur: m.cur, deco };
          }
          if (tr.docChanged) return { ...v, deco: v.deco.map(tr.mapping, tr.doc) };
          return v;
        },
      },
      props: { decorations: (st) => searchKey.getState(st).deco },
    })];
  },
});

/**
 * 문서에서 글 찾기 → [{from, to}] (공백·대소문자 무시: PDF 찾기와 같은 규칙. 문단을 넘어가지는 않음)
 * q 는 search.js prepQuery 로 다듬은 검색어
 */
export function findText(doc, q) {
  const out = [];
  if (!q) return out;
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const chars = []; // [글자, 문서 위치]
    node.forEach((child, off) => {
      const at = pos + 1 + off;
      if (child.isText) { let i = 0; for (const ch of child.text) { if (!/\s/.test(ch)) chars.push([ch.normalize('NFC').toLowerCase(), at + i, ch.length]); i += ch.length; } }
    });
    // 글자마다 길이가 1 이 아닐 수 있어(서로게이트) 글자 단위로 비교
    const qs = [...q], hs = chars.map((c) => c[0]);
    for (let i = 0; i + qs.length <= hs.length; i++) {
      let ok = true;
      for (let k = 0; k < qs.length; k++) if (hs[i + k] !== qs[k]) { ok = false; break; }
      if (ok) { const last = chars[i + qs.length - 1]; out.push({ from: chars[i][1], to: last[1] + last[2] }); i += qs.length - 1; }
    }
    return false;
  });
  return out;
}
/** 찾은 곳 표시 (cur = 지금 결과 번호, 없으면 -1). hits 가 비면 표시 지움 */
export function setSearchHits(editor, hits, cur = -1) {
  editor.view.dispatch(editor.state.tr.setMeta(searchKey, { hits, cur }).setMeta('addToHistory', false));
}

/** 색 가리기: 고른 색 글자를 회색 상자로 (장식만, 문서는 그대로) */
const maskKey = new PluginKey('typingMask');
function maskDecos(doc) {
  if (!mask.on) return DecorationSet.empty;
  const out = [];
  doc.descendants((node, pos) => {
    if (!node.isText) return true;
    const c = node.marks.find((m) => m.type.name === 'textStyle')?.attrs.color;
    if (c && matchHex(String(c).trim())) out.push(Decoration.inline(pos, pos + node.nodeSize, { class: 'mask-hit' }));
    return false;
  });
  return DecorationSet.create(doc, out);
}
const MaskColors = Extension.create({
  name: 'maskColors',
  addProseMirrorPlugins() {
    return [new Plugin({
      key: maskKey,
      state: {
        init: (_c, st) => maskDecos(st.doc),
        apply: (tr, v, _o, st) => (tr.docChanged || tr.getMeta(maskKey) ? maskDecos(st.doc) : v),
      },
      props: { decorations: (st) => maskKey.getState(st) },
    })];
  },
});
/** 가릴 색이 바뀐 뒤 다시 그리기 */
export function refreshMask(editor) { editor.view.dispatch(editor.state.tr.setMeta(maskKey, true).setMeta('addToHistory', false)); }

/** 탭 문자 (가져온 문서의 탭. 채움선 문단에서는 남은 폭을 채움) */
const Tab = Node.create({
  name: 'tab',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: false,
  parseHTML() { return [{ tag: 'span.doc-tab' }]; },
  renderHTML() { return ['span', { class: 'doc-tab' }, '\t']; },
  renderText: () => '\t',
});

/** 표 서식: 표 배치(가운데·너비)는 style, 칸은 배경·세로 정렬·테두리/안쪽 여백(cstyle) — 가져온 DOCX 모양 유지 */
/**
 * 표 칸을 눌렀는데 커서가 다른 칸에 가는 것 바로잡기: 합쳐진(여러 줄·칸) 칸의 빈 곳을 누르면 브라우저가 "그 높이에서 가장 가까운 글줄"을 고르는데
 * 그게 옆 칸일 수 있음. 누른 칸(td)과 커서 칸이 다르면 누른 칸 안으로 — 글줄보다 위를 눌렀으면 처음, 아니면 끝.
 * → 고친 위치(그대로면 null)
 */
export function posInClickedCell(view, td, y, pos) {
  if (!td || !view.dom.contains(td)) return null;
  let inner;
  try { inner = view.posAtDOM(td, 0); } catch { return null; }
  const doc = view.state.doc, $c = doc.resolve(Math.min(inner, doc.content.size));
  let d = $c.depth;
  while (d > 0 && !/^table(Cell|Header)$/.test($c.node(d).type.name)) d--;
  if (!d) return null;
  const start = $c.start(d), end = $c.end(d);
  if (pos != null && pos >= start && pos <= end) return null; // 이미 그 칸 안
  const first = TextSelection.findFrom(doc.resolve(start), 1, true)?.head ?? start;
  const last = TextSelection.findFrom(doc.resolve(end), -1, true)?.head ?? first;
  try { const r = view.coordsAtPos(first); if (y < r.top) return first; } catch { /* */ }
  return last;
}
const CellClick = Extension.create({
  name: 'cellClick',
  addProseMirrorPlugins() {
    return [new Plugin({
      key: new PluginKey('cellClick'),
      props: {
        handleClick(view, pos, event) {
          const td = event.target?.closest?.('td, th');
          // 비교는 지금 커서로 (pos 는 맞아도 브라우저가 마우스를 누를 때 이미 옆 칸 글줄에 커서를 놓았을 수 있음)
          const sel = view.state.selection;
          if (!sel.empty) return false; // 끌어서 고른 것은 그대로
          const fixed = posInClickedCell(view, td, event.clientY, sel.head);
          if (fixed == null) return false;
          view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, fixed)).scrollIntoView());
          return true;
        },
      },
    })];
  },
});

const TableFormat = Extension.create({
  name: 'tableFormat',
  addGlobalAttributes() {
    return [
      { types: ['table'], attributes: { style: { default: null, parseHTML: (el) => el.getAttribute('style'), renderHTML: (a) => (a.style ? { style: a.style } : {}) } } },
      {
        types: ['tableCell', 'tableHeader'],
        attributes: {
          background: { default: null, parseHTML: (el) => el.dataset.bg || null, renderHTML: (a) => (a.background ? { 'data-bg': a.background, style: `background-color:${a.background}` } : {}) },
          valign: { default: null, parseHTML: (el) => el.dataset.valign || null, renderHTML: (a) => (a.valign ? { 'data-valign': a.valign, style: `vertical-align:${a.valign}` } : {}) },
          cstyle: { default: null, parseHTML: (el) => el.dataset.cstyle || null, renderHTML: (a) => (a.cstyle ? { 'data-cstyle': a.cstyle, style: a.cstyle } : {}) },
        },
      },
    ];
  },
});

/** 예전 문서(그림이 블록이던 때)를 지금 스키마로: 맨 위 그림을 문단으로 감쌈 */
export function migrateContent(doc) {
  if (!doc || !Array.isArray(doc.content)) return doc;
  return { ...doc, content: doc.content.map((n) => (n.type === 'image' ? { type: 'paragraph', content: [n] } : n)) };
}

// ───────────────────────────── 쪽 나눔 ─────────────────────────────

const pgKey = new PluginKey('pagination');

function gapWidget(h, cols) {
  return () => {
    const el = document.createElement(cols ? 'tr' : 'div');
    el.className = 'pg-gap';
    el.contentEditable = 'false';
    // 칸 수는 표와 똑같이 (더 크게 잡으면 고정 배치 표가 그만큼 열을 나눠 칸이 좁아짐)
    if (cols) { const td = document.createElement('td'); td.colSpan = cols; td.style.height = h + 'px'; el.appendChild(td); }
    else el.style.height = h + 'px';
    return el;
  };
}

function buildGaps(doc, gaps) {
  return DecorationSet.create(doc, gaps.map((g) => Decoration.widget(g.pos, gapWidget(g.h, g.row), { side: -1, ignoreSelection: true, key: `g${g.pos}:${g.h}:${g.row || 'b'}` })));
}

/**
 * 블록·표 행 위치를 재서 쪽 경계에 걸치는 것 앞에 빈 칸을 넣는다.
 * 재는 값은 지금 들어 있는 빈 칸 높이를 빼고 계산하므로 몇 번 반복해도 같은 결과로 수렴한다.
 */
function paginationPlugin(geom, onPages) {
  return new Plugin({
    key: pgKey,
    state: {
      init: () => ({ gaps: [], set: DecorationSet.empty }),
      apply(tr, old) {
        const gaps = tr.getMeta(pgKey);
        if (gaps) return { gaps, set: buildGaps(tr.doc, gaps) };
        if (!tr.docChanged) return old;
        return { gaps: old.gaps.map((g) => ({ ...g, pos: tr.mapping.map(g.pos, -1) })), set: old.set.map(tr.mapping, tr.doc) };
      },
    },
    props: { decorations: (state) => pgKey.getState(state).set },
    view(view) {
      let raf = 0;
      const run = () => { raf = 0; measure(view, geom(), onPages); };
      const schedule = () => { if (!raf) raf = requestAnimationFrame(run); };
      schedule();
      // 그림을 다 읽으면 높이가 바뀜
      const onLoad = (e) => { if (e.target.tagName === 'IMG') schedule(); };
      view.dom.addEventListener('load', onLoad, true);
      return { update: schedule, destroy() { cancelAnimationFrame(raf); view.dom.removeEventListener('load', onLoad, true); } };
    },
  });
}

export function measure(view, g, onPages) {
  const root = view.dom;
  if (!root.isConnected || !root.offsetHeight) return;
  const r0 = root.getBoundingClientRect();
  const scale = r0.height / root.offsetHeight || 1;
  const rel = (el) => { const r = el.getBoundingClientRect(); return { t: (r.top - r0.top) / scale, h: r.height / scale }; };
  const gapEls = [...root.querySelectorAll('.pg-gap')].map((el) => rel(el));
  const items = [];
  view.state.doc.forEach((node, offset) => {
    const dom = view.nodeDOM(offset);
    if (!(dom instanceof HTMLElement)) return;
    if (node.type.name === 'table') {
      let cols = 0;
      node.firstChild?.forEach((cell) => { cols += cell.attrs.colspan || 1; });
      node.forEach((row, rOff) => { const pos = offset + 1 + rOff; const el = view.nodeDOM(pos); if (el instanceof HTMLElement) items.push({ pos, el, row: Math.max(1, cols) }); });
    } else items.push({ pos: offset, el: dom, brk: node.type.name === 'pageBreak' });
  });
  const { stride, contentH } = g;
  let shift = 0, bottom = 0, forceNext = false;
  const want = [];
  for (const it of items) {
    const { t, h } = rel(it.el);
    const above = gapEls.reduce((n, gp) => n + (gp.t < t - 0.5 ? gp.h : 0), 0);
    let top = t - above + shift;
    const k = Math.floor((top + 0.01) / stride), start = k * stride, end = start + contentH, next = start + stride;
    let push = 0;
    if (forceNext) { if (top > start + 0.5) push = next - top; forceNext = false; }
    else if (top >= end - 0.5) push = next - top; // 쪽 아래 여백에서 시작
    else if (top + h > end + 0.5 && h <= contentH && top > start + 0.5) push = next - top; // 쪽 경계에 걸침
    if (it.brk) forceNext = true;
    if (push > 0.5) { push = Math.round(push * 100) / 100; want.push({ pos: it.pos, h: push, row: it.row || 0 }); shift += push; top += push; }
    bottom = Math.max(bottom, top + h);
  }
  const cur = pgKey.getState(view.state).gaps;
  const same = cur.length === want.length && cur.every((c, i) => c.pos === want[i].pos && c.row === want[i].row && Math.abs(c.h - want[i].h) < 0.6);
  if (!same) view.dispatch(view.state.tr.setMeta(pgKey, want).setMeta('addToHistory', false));
  onPages?.(Math.max(1, Math.floor(Math.max(0, bottom - 0.5) / stride) + 1));
}

// ───────────────────────────── 편집기 만들기 ─────────────────────────────

let katexCss = false;
function loadKatexCss() {
  if (katexCss) return;
  katexCss = true;
  const l = document.createElement('link');
  l.rel = 'stylesheet';
  l.href = new URL('../vendor/katex/katex.min.css', import.meta.url).href;
  document.head.appendChild(l);
}

/**
 * @param host  TypingEngine.host
 * @param o {content, page, onPages(n), onUpdate(), onSelection(), onMathEdit(node,pos,kind)}
 */
export function createEditor(host, o) {
  loadKatexCss();
  let g = pageGeom(o.page);
  const editor = new Editor({
    element: host,
    content: o.content || '<p></p>',
    extensions: [
      StarterKit.configure({ link: { openOnClick: false, autolink: true, defaultProtocol: 'https' } }), // 끝에 늘 빈 문단 (표·그림 뒤에도 이어 쓰기)
      TextStyleKit,
      TextAlign.configure({ types: ['heading', 'paragraph'], alignments: ['left', 'center', 'right', 'justify'] }),
      Highlight.configure({ multicolor: true }),
      Subscript, Superscript,
      TableKit.configure({ table: { resizable: true, cellMinWidth: 24 } }),
      // 그림은 글 안(문단 안)에 놓인다: 문단 정렬로 가운데·오른쪽, 글과 한 줄에도 (DOCX 의 '글자처럼 취급' 그림)
      Image.configure({ inline: true, allowBase64: true, resize: { enabled: true, alwaysPreserveAspectRatio: true, minWidth: 16, minHeight: 16 } }),
      Mathematics.configure({
        katexOptions: { throwOnError: false },
        inlineOptions: { onClick: (node, pos) => o.onMathEdit?.(node, pos, 'inline') },
        blockOptions: { onClick: (node, pos) => o.onMathEdit?.(node, pos, 'block') },
      }),
      PageBreak, ParagraphFormat, Tab, TableFormat, CellClick, SelectKeys, SearchHighlight, MaskColors,
      Extension.create({ name: 'pagination', addProseMirrorPlugins: () => [paginationPlugin(() => g, (n) => o.onPages?.(n))] }),
    ],
    // data-gramm 등: Grammarly 같은 확장이 붙지 않게 — 문서가 확대·이동(CSS 변환)되므로 확장이 그리는 밑줄이 엉뚱한 곳에 뜸
    editorProps: { attributes: { class: 'typing-doc', spellcheck: 'false', 'data-gramm': 'false', 'data-gramm_editor': 'false', 'data-enable-grammarly': 'false' } },
    // 글이 바뀌거나 커서가 움직였을 때만 (쪽 나눔 빈 칸만 바뀐 경우는 화면을 커서로 끌고 가지 않도록 구분)
    onUpdate: () => { o.onUpdate?.(); o.onSelection?.(true); },
    onSelectionUpdate: () => o.onSelection?.(true),
    onTransaction: ({ transaction }) => { if (!transaction.docChanged && !transaction.selectionSet) o.onSelection?.(false); },
  });
  applyPageStyle(host, g);
  return {
    editor,
    setPage(page) { g = pageGeom(page); applyPageStyle(host, g); measure(editor.view, g, o.onPages); },
    remeasure() { measure(editor.view, g, o.onPages); },
    destroy() { editor.destroy(); },
  };
}

function applyPageStyle(host, g) {
  host.style.fontFamily = g.page.font;
  host.style.fontSize = g.page.fontSize + 'px';
  host.style.lineHeight = String(g.page.lineHeight || 1.6);
  host.style.setProperty('--page-h', g.contentH + 'px');
}

/** 그림 파일 → data URL (긴 변 1600px 이하로 줄임: 문서 저장이 무거워지지 않게) */
export async function imageToDataUrl(file, max = 1600) {
  const bmp = await createImageBitmap(file);
  if (file.type === 'image/gif' && file.size <= 12 * 1024 * 1024) { // 움직이는 GIF 는 다시 그리지 않고 그대로 (다시 그리면 멈춘 그림이 됨)
    const w = bmp.width, h = bmp.height;
    bmp.close?.();
    const src = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(file); });
    const k = Math.min(1, max / Math.max(w, h));
    return { src, w: Math.round(w * k), h: Math.round(h * k) };
  }
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  return { src: c.toDataURL(file.type === 'image/png' ? 'image/png' : 'image/jpeg', 0.9), w: c.width, h: c.height };
}
