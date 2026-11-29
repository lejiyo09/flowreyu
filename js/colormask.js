// 색 가리기(암기) 모드: 고른 색의 글자·필기를 회색 상자로 가림 — 타이핑형·Word 글, 펜 필기·도형·글상자, PDF 쪽 그림
// 색은 '색상(hue)'으로 비교해서 조금 다른 빨강(진한 빨강·주홍)도 같은 빨강으로 봄. 검정·회색 같은 무채색은 밝기로 비교.
// 보기만 바뀜: 저장·인쇄·내보내기는 그대로

export const mask = { on: false, targets: [], ver: 0 };

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split('').map((x) => x + x).join('') : m[1];
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}
function hsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, mx ? d / mx : 0, mx];
}

/** 가릴 색 설정 (hex 배열) */
export function setMask(on, colors) {
  mask.on = !!on && colors.length > 0;
  mask.targets = colors.map(hexToRgb).filter(Boolean).map(([r, g, b]) => { const [h, s, v] = hsv(r, g, b); return { h, s, v }; });
  mask.ver++;
}

/** (r,g,b) 가 가릴 색인지 */
export function matchRgb(r, g, b) {
  if (!mask.on) return false;
  const [h, s, v] = hsv(r, g, b);
  for (const t of mask.targets) {
    if (t.s >= 0.25) { // 유채색: 색상이 가깝고 충분히 진할 때
      if (s < 0.3 || v < 0.22) continue;
      const dh = Math.abs(h - t.h), d = Math.min(dh, 360 - dh);
      if (d <= 22) return true;
    } else if (s < 0.2 && Math.abs(v - t.v) < 0.16) return true; // 무채색: 밝기
  }
  return false;
}
const cache = new Map();
export function matchHex(hex) {
  if (!mask.on || !hex) return false;
  const k = mask.ver + hex;
  if (cache.has(k)) return cache.get(k);
  const c = hexToRgb(hex), r = c ? matchRgb(...c) : false;
  if (cache.size > 500) cache.clear();
  cache.set(k, r);
  return r;
}

/**
 * 그려진 쪽 그림(PDF) 에서 가릴 색 부분을 칸 단위 회색으로 덮음 (글자 모양이 비치지 않게 칸 크기로 뭉개고 한 칸씩 넓힘)
 * cell: 칸 크기(캔버스 px)
 */
export function maskCanvas(canvas, cell, cover = [201, 206, 214]) {
  if (!mask.on) return 0;
  return maskOnto(canvas, canvas, cell, cover);
}

/**
 * src 그림에서 가릴 색 부분을 찾아 dst 에 회색 칸으로 그림 (src 와 dst 가 같으면 그 자리에서 덮음).
 * dst 가 다르면 dst 는 먼저 지움 — 한글 엔진 화면 위 가림 층처럼 원본을 고칠 수 없을 때.
 */
export function maskOnto(src, dst, cell, cover = [201, 206, 214]) {
  const W = src.width, Hh = src.height;
  const dctx = dst.getContext('2d');
  if (dst !== src) dctx.clearRect(0, 0, dst.width, dst.height);
  if (!mask.on || !W || !Hh) return 0;
  let d;
  try { d = src.getContext('2d', { willReadFrequently: true })?.getImageData(0, 0, W, Hh).data; } catch { d = null; }
  if (!d) { // webgl 등 2d 로 못 읽는 캔버스: 복사해서 읽기
    const tmp = document.createElement('canvas'); tmp.width = W; tmp.height = Hh;
    const t = tmp.getContext('2d', { willReadFrequently: true }); t.drawImage(src, 0, 0);
    d = t.getImageData(0, 0, W, Hh).data;
  }
  const cw = Math.ceil(W / cell), ch = Math.ceil(Hh / cell);
  const hit = new Uint8Array(cw * ch);
  let n = 0;
  for (let y = 0; y < Hh; y++) {
    const row = y * W * 4, cy = ((y / cell) | 0) * cw;
    for (let x = 0; x < W; x++) {
      const i = row + x * 4;
      const r = d[i], g = d[i + 1], b = d[i + 2];
      if (d[i + 3] < 40 || (r > 235 && g > 235 && b > 235)) continue; // 투명·흰 바탕 빨리 건너뛰기
      if (matchRgb(r, g, b)) { const k = cy + ((x / cell) | 0); if (!hit[k]) { hit[k] = 1; n++; } }
    }
  }
  if (!n) return 0;
  // 한 칸씩 넓혀 글자 테두리(흐린 가장자리)까지 덮음
  const grow = new Uint8Array(hit);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) if (hit[y * cw + x]) {
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const yy = y + dy, xx = x + dx; if (yy >= 0 && yy < ch && xx >= 0 && xx < cw) grow[yy * cw + xx] = 1; }
  }
  const kx = dst.width / W, ky = dst.height / Hh;
  dctx.fillStyle = `rgb(${cover.join(',')})`;
  for (let y = 0; y < ch; y++) {
    let x = 0;
    while (x < cw) {
      if (!grow[y * cw + x]) { x++; continue; }
      let e = x; while (e < cw && grow[y * cw + e]) e++;
      dctx.fillRect(x * cell * kx, y * cell * ky, (e - x) * cell * kx, cell * ky);
      x = e;
    }
  }
  return n;
}

export const MASK_COLORS = [['#e53935', '빨강'], ['#fb8c00', '주황'], ['#2e7d32', '초록'], ['#1e63d6', '파랑'], ['#8e24aa', '보라'], ['#111111', '검정']];
