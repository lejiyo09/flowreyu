// 쪽 그림 메모리: 크게 확대 → 축소·스크롤해도 쪽 그림 픽셀이 예산 안 · 캔버스가 비워졌다 되살아나면 필기·쪽 다시 그림 · 흑백 반전 굽기
const h = require('./harness');
const results = [];
const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name} ${info}`);
(async () => {
  const { browser, page, logs } = await h.launch();
  await page.goto(process.env.APP_URL || 'http://localhost:8080/');
  await page.waitForTimeout(500);
  const E = (f, a) => page.evaluate(f, a);
  await page.setInputFiles('#fileInput', h.S + '/big.pdf');
  await page.waitForSelector('#editor:not([hidden])');
  await page.waitForTimeout(1500);
  await E(() => __flexnote.settings.set('paperDark', true));
  const budget = await E(() => ((navigator.deviceMemory || 4) <= 4 ? 16e6 : 30e6));
  let peak = 0;
  const sample = async () => { const v = await E(() => __flexnote.viewer.pagePixels()); peak = Math.max(peak, v); return v; };
  // 크게 확대해서 여러 쪽 훑기 → 축소해서 훑기
  const zoomTo = (z) => E((z) => { const v = __flexnote.viewer; v.setCamera(v.cam.tx, v.cam.ty, z); v.scheduleRender?.(0); }, z);
  const scrollBy = (dy) => E((dy) => { const v = __flexnote.viewer; v.setCamera(v.cam.tx, v.cam.ty - dy, v.cam.z); v.scheduleRender?.(0); }, dy);
  await zoomTo(3);
  for (let i = 0; i < 12; i++) { await scrollBy(900); await page.waitForTimeout(350); await sample(); }
  await zoomTo(0.25);
  for (let i = 0; i < 12; i++) { await scrollBy(700); await page.waitForTimeout(350); await sample(); }
  await page.waitForTimeout(800);
  const end = await sample();
  check('page pictures stay within the memory budget while zooming/scrolling', peak <= budget * 1.15, `peak ${(peak / 1e6).toFixed(1)}M / budget ${(budget / 1e6).toFixed(0)}M, end ${(end / 1e6).toFixed(1)}M`);
  check('visible pages are drawn', await E(() => __flexnote.viewer.visiblePages().every((p) => p.base)));
  // 흑백 반전은 쪽 그림에 구워짐 (CSS filter 레이어 없음)
  check('dark paper baked (no CSS filter)', await E(() => [...document.querySelectorAll('.page canvas')].every((c) => !getComputedStyle(c).filter.includes('invert'))));

  // 캔버스가 비워졌다 되살아남 (크롬 메모리 부족 흉내): 필기·쪽 그림 다시 그림
  const cur = await E(() => __flexnote.viewer.currentPage());
  await E((k) => __flexnote.state.doc.add(k, { id: 'mm', t: 's', tool: 'pen', c: '#e53935', w: 20, pr: false, pts: [100, 100, 0.5, 400, 100, 0.5] }), cur);
  await zoomTo(1);
  await E((k) => { const v = __flexnote.viewer; const p = v.pages[k]; v.setCamera(v.vw / 2 - (p.x + 250) * v.cam.z, v.vh / 2 - (p.y + 100) * v.cam.z, v.cam.z); v.scheduleRender(0); }, cur);
  await page.waitForTimeout(900);
  const inkPx = () => E(() => { const c = document.querySelector('#cvInk'); const d = c.getContext('2d').getImageData(c.width / 2 - 2, c.height / 2 - 2, 4, 4).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 100) n++; return n; });
  check('ink visible before', (await inkPx()) > 0);
  await E(() => { const c = document.querySelector('#cvInk'); c.getContext('2d').clearRect(0, 0, c.width, c.height); c.dispatchEvent(new Event('contextrestored')); });
  await page.waitForTimeout(300);
  check('ink redrawn after the canvas is restored', (await inkPx()) > 0);
  const base = await E((k) => { const p = __flexnote.viewer.pages[k]; const c = p.base; c.dispatchEvent(new Event('contextrestored')); return !!c; }, cur);
  await page.waitForTimeout(1200);
  check('page picture re-rendered after its canvas is restored', base && await E((k) => !!__flexnote.viewer.pages[k].base && __flexnote.viewer.pages[k].el.classList.contains('rendered'), cur));

  const errs = logs.filter((l) => l.startsWith('[pageerror]'));
  check('no page errors', !errs.length, errs.join('\n'));
  console.log(results.join('\n'));
  await browser.close();
  process.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0);
})().catch((e) => { console.log(results.join('\n')); console.error('Error', e); process.exit(1); });
