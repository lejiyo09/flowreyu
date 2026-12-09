#!/usr/bin/env node
// FlexNote 를 HTML 파일 하나로 만든다 (인터넷·서버 없이 파일을 더블클릭해 여는 판).
//   node tools/build-single.js [출력 경로]   → 기본: dist/FlexNote.html
//
// 바깥 도구 없이: 앱·라이브러리 모듈의 원본을 파일 안에 넣고, 열 때 의존 순서대로 blob: 주소 모듈로 이어 준다.
//  - 상대 import ('./x.js', '../vendor/…') → 그 모듈의 blob 주소
//  - import('./x.js') (처음 쓸 때 읽기) → 그때 blob 주소를 만들어 읽음
//  - new URL('../vendor/…', import.meta.url) → 파일 안 자료의 blob 주소 (PDF 워커·한글 엔진 워커·WASM·수식 CSS)
//  - PDF 글꼴·문자표: pdf.js 의 CMapReaderFactory / StandardFontDataFactory 로 파일 안에서 읽음 (main.js 의 __fxPdfOpts)
//  - 서비스 워커 없음 (파일 자체가 기기에 있으니 오프라인에서 그대로 열림), manifest 없음
// 큰 자료(한글 엔진 9MB 등)는 base64 로 들어 있고 처음 쓸 때 풀린다.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const out = path.resolve(process.argv[2] || path.join(root, 'dist', 'FlexNote.html'));
const read = (p) => fs.readFileSync(path.join(root, p));
const text = (p) => read(p).toString('utf8');
const walk = (dir) => fs.readdirSync(path.join(root, dir)).flatMap((f) => { const p = path.posix.join(dir, f); return fs.statSync(path.join(root, p)).isDirectory() ? walk(p) : [p]; });

// ── 모듈 (원본 글) ──
const MODS = {};
for (const f of fs.readdirSync(path.join(root, 'js'))) if (f.endsWith('.js')) MODS['js/' + f] = text('js/' + f);
for (const p of ['vendor/pdfjs/pdf.min.mjs', 'vendor/tiptap/tiptap.mjs', 'vendor/pdf-lib/pdf-lib.esm.min.js', 'vendor/fflate/fflate.mjs', 'vendor/hwpjs/hwpjs.mjs']) MODS[p] = text(p);
// file:// 페이지(origin null)에서는 blob: '모듈' 워커가 뜨지 않는다 → 한글 엔진 워커(import·export 없는 글)는 일반 워커로
{
  const before = MODS['vendor/hwpjs/hwpjs.mjs'];
  MODS['vendor/hwpjs/hwpjs.mjs'] = before.replace(/new Worker\(([^(),]+),\{type:"module"\}\)/g, 'new Worker($1)');
  if (MODS['vendor/hwpjs/hwpjs.mjs'] === before) throw new Error('hwpjs.mjs 의 워커 생성 부분을 찾지 못했습니다');
  if (/\b(import|export)\b[\s{*'"]/.test(text('vendor/hwpjs/worker.js').replace(/\/\/.*$/gm, ''))) console.warn('경고: hwpjs worker.js 에 모듈 문법이 있을 수 있음');
}

// ── 자료 (바이트) ──
const MIME = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm', '.css': 'text/css', '.bcmap': 'application/octet-stream', '.pfb': 'application/octet-stream', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png' };
const ASSETS = {};
const add = (p, buf, type) => { ASSETS[p] = { t: type || MIME[path.extname(p)] || 'application/octet-stream', b: Buffer.from(buf).toString('base64') }; };
add('vendor/pdfjs/pdf.worker.min.mjs', read('vendor/pdfjs/pdf.worker.min.mjs'));
for (const p of walk('vendor/pdfjs/cmaps')) if (p.endsWith('.bcmap')) add(p, read(p));
for (const p of walk('vendor/pdfjs/standard_fonts')) if (!/LICENSE/.test(p)) add(p, read(p));
add('vendor/hwpjs/worker.js', read('vendor/hwpjs/worker.js'));
add('vendor/hwpjs/hwpjs.wasm', read('vendor/hwpjs/hwpjs.wasm'));
// 수식(KaTeX) CSS: 글꼴은 woff2 만 data: 로 넣고 나머지 형식은 뺌 (파일 크기)
let katex = text('vendor/katex/katex.min.css');
katex = katex.replace(/,\s*url\(fonts\/[^)]+\.(woff|ttf)\)\s*format\("(woff|truetype)"\)/g, '');
katex = katex.replace(/url\(fonts\/([^)]+\.woff2)\)/g, (m, f) => `url(data:font/woff2;base64,${read('vendor/katex/fonts/' + f).toString('base64')})`);
add('vendor/katex/katex.min.css', Buffer.from(katex), 'text/css');

// ── 페이지 ──
let html = text('index.html');
const version = (/const APP_VERSION = '([^']+)'/.exec(MODS['js/main.js']) || [])[1] || '?';
html = html.replace(/<link rel="manifest"[^>]*>\n?/, '');
html = html.replace(/<link rel="icon" href="icons\/icon.svg"[^>]*>/, `<link rel="icon" href="data:image/svg+xml;base64,${read('icons/icon.svg').toString('base64')}">`);
html = html.replace(/<link rel="stylesheet" href="css\/app.css">/, () => `<style>\n${text('css/app.css')}\n</style>`);
html = html.replace(/src="icons\/icon.svg"/g, () => `src="data:image/svg+xml;base64,${read('icons/icon.svg').toString('base64')}"`);
// file:// 안내 스크립트는 빼기 (이 판은 file:// 로 여는 게 정상)
html = html.replace(/<script>\s*\/\/ file:\/\/[\s\S]*?<\/script>\n?/, '');
if (/location\.protocol === 'file:'/.test(html)) throw new Error('index.html 의 file:// 안내를 빼지 못했습니다');
const json = (o) => JSON.stringify(o).replace(/<\//g, '<\\/').replace(/<!--/g, '<\\!--');

const boot = `
// ── FlexNote 한 파일 판: 파일 안의 모듈·자료를 blob 주소로 (tools/build-single.js) ──
(() => {
  globalThis.__FX_SINGLE = ${JSON.stringify(version)};
  const MODS = JSON.parse(document.getElementById('fx-mods').textContent);
  const AS = JSON.parse(document.getElementById('fx-assets').textContent);
  const urls = new Map();
  const bytes = (b64) => { const s = atob(b64), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };
  const resolve = (from, spec) => decodeURIComponent(new URL(spec, 'https://fx.invalid/' + from).pathname.slice(1));
  function modUrl(p) {
    if (urls.has(p)) return urls.get(p);
    let src = MODS[p];
    if (src == null) throw new Error('한 파일 판에 없는 모듈: ' + p);
    // 정적 import/export … from '상대경로' · import '상대경로'
    src = src.replace(/(\\bfrom\\s*|\\bimport\\s*)(['"])(\\.{1,2}\\/[^'"\\n]+)\\2/g, (m, kw, q, spec) => kw + JSON.stringify(modUrl(resolve(p, spec))));
    // import('상대경로') → 처음 쓸 때
    src = src.replace(/\\bimport\\(\\s*(['"])(\\.{1,2}\\/[^'"\\n]+)\\1\\s*\\)/g, (m, q, spec) => 'import(globalThis.__fxURL(' + JSON.stringify(resolve(p, spec)) + ').href)');
    // new URL('상대경로', import.meta.url)
    src = src.replace(/new URL\\(\\s*(['"])(\\.{1,2}\\/[^'"\\n]+)\\1\\s*,\\s*import\\.meta\\.url\\s*\\)/g, (m, q, spec) => 'globalThis.__fxURL(' + JSON.stringify(resolve(p, spec)) + ')');
    const u = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    urls.set(p, u);
    return u;
  }
  /** 파일 안 자료·모듈의 주소 (폴더 경로면 표시용 가짜 주소) */
  globalThis.__fxURL = (p) => {
    if (p.endsWith('/')) return new URL('https://fx.invalid/' + p);
    if (urls.has(p)) return new URL(urls.get(p));
    if (MODS[p] != null) return new URL(modUrl(p));
    const a = AS[p];
    if (!a) throw new Error('한 파일 판에 없는 자료: ' + p);
    const u = URL.createObjectURL(new Blob([bytes(a.b)], { type: a.t }));
    urls.set(p, u);
    return new URL(u);
  };
  globalThis.__fxBytes = (p) => { const a = AS[p]; if (!a) throw new Error('한 파일 판에 없는 자료: ' + p); return bytes(a.b); };
  // PDF: 한글 문자표·표준 글꼴을 파일 안에서
  globalThis.__fxPdfOpts = {
    useWorkerFetch: false,
    CMapReaderFactory: class { constructor({ isCompressed } = {}) { this.isCompressed = isCompressed !== false; } async fetch({ name }) { return { cMapData: globalThis.__fxBytes('vendor/pdfjs/cmaps/' + name + '.bcmap'), isCompressed: true }; } },
    StandardFontDataFactory: class { async fetch({ filename }) { return globalThis.__fxBytes('vendor/pdfjs/standard_fonts/' + filename); } },
  };
  globalThis.__fxMain = modUrl('js/main.js');
})();
`;
html = html.replace(/<script type="module" src="js\/main.js"><\/script>/, () =>
  `<script type="application/json" id="fx-mods">${json(MODS)}</script>\n<script type="application/json" id="fx-assets">${json(ASSETS)}</script>\n<script>${boot}</script>\n<script type="module">import(globalThis.__fxMain);</script>`);
if (!html.includes('id="fx-mods"')) throw new Error('index.html 의 main.js 스크립트 줄을 찾지 못했습니다');

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, html);
console.log(`${path.relative(root, out) || out}: FlexNote ${version} 한 파일 판 ${(fs.statSync(out).size / 1048576).toFixed(1)}MB (모듈 ${Object.keys(MODS).length}개, 자료 ${Object.keys(ASSETS).length}개)`);
