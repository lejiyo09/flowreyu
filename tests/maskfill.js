// 채운 도형(채우기·반투명: 화면·저장·PDF 내보내기) + 색 가리기(암기: PDF 글자·필기·타이핑 글을 회색 상자로, 끄면 원래대로)
const h = require('./harness');
const fs = require('fs');
const { execFileSync } = require('child_process');
const results = [];
const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name} ${info}`);
(async () => {
  const { browser, page, cdp, logs } = await h.launch();
  await page.goto(process.env.APP_URL || 'http://localhost:8080/');
  await page.waitForTimeout(500);
  await page.setInputFiles('#fileInput', h.S + '/sample.pdf');
  await page.waitForSelector('#editor:not([hidden])');
  await page.waitForTimeout(900);
  const E = (f, a) => page.evaluate(f, a);
  const vp = await page.locator('#viewport').boundingBox();
  const S = async (x, y) => { const p = await E(([x, y]) => __flexnote.viewer.pageToScreen(0, x, y), [x, y]); return [vp.x + p.x, vp.y + p.y]; };
  const inkPx = async (x, y) => { const [sx, sy] = await S(x, y); return E(([sx, sy]) => { const cv = document.querySelector('#cvInk'), r = cv.getBoundingClientRect(), k = cv.width / r.width; return [...cv.getContext('2d').getImageData(Math.round((sx - r.left) * k), Math.round((sy - r.top) * k), 1, 1).data]; }, [sx, sy]); };
  const last = () => E(() => __flexnote.state.doc.items(0).slice(-1)[0]);

  // ── 채운 도형 ──
  await page.click('#toolbar [data-tool=shape]');
  await page.click('#toolbar [data-tool=shape]'); // 설정 창
  await page.waitForTimeout(200);
  check('shape popup offers fill: 없음 / 채우기 / 반투명', JSON.stringify(await page.$$eval('#toolPopup .shape-fill button', (b) => b.map((x) => x.textContent))) === '["없음","채우기","반투명"]');
  await page.click('#toolPopup .shape-fill button[value=solid]');
  await page.keyboard.press('Escape');
  await page.mouse.click(vp.x + 5, vp.y + 5).catch(() => {});
  await E(() => __flexnote.settings.set('shape', { ...__flexnote.settings.get('shape'), kind: 'rect', color: '#1e63d6', fill: 'solid' }));
  let [a, b] = await S(120, 150), [c, d] = await S(220, 220);
  await h.pen(cdp, h.line(a, b, c, d, 8));
  await page.waitForTimeout(300);
  let it = await last();
  const inner = await inkPx(170, 185);
  check('solid filled rectangle: inside painted', it.t === 'sh' && it.fill === 'solid' && inner[2] > 180 && inner[0] < 80 && inner[3] > 240, JSON.stringify(inner));
  await E(() => __flexnote.settings.set('shape', { ...__flexnote.settings.get('shape'), kind: 'ellipse', color: '#e53935', fill: 'soft' }));
  [a, b] = await S(260, 150); [c, d] = await S(380, 230);
  await h.pen(cdp, h.line(a, b, c, d, 8));
  await page.waitForTimeout(300);
  it = await last();
  const soft = await inkPx(320, 190);
  check('translucent filled circle: inside lightly tinted', it.kind === 'ellipse' && it.fill === 'soft' && soft[3] > 40 && soft[3] < 140, JSON.stringify(soft));
  // 안쪽을 올가미 탭으로 선택 가능
  await page.click('#toolbar [data-tool=lasso]');
  [a, b] = await S(170, 185);
  await h.pen(cdp, [[a, b, 0.5]]);
  await page.waitForTimeout(250);
  check('filled shape selectable by tapping inside', await E(() => __flexnote.tools.selection?.ids.size === 1));
  await page.keyboard.press('Escape');
  // 회전해도 채우기·테두리 유지 (반투명 포함)
  const rot = await E(async () => { const m = await import('./js/ink.js'); const it = __flexnote.state.doc.items(0).find((x) => x.fill === 'soft'); return m.transformItem(it, { s: 1, ox: 0, oy: 0, dx: 0, dy: 0, r: 0.6, cx: 320, cy: 190 }); });
  check('rotating a translucent filled shape keeps fill and border', rot.t === 'fp' && rot.op > 0.2 && rot.op < 0.4 && rot.ow === 2 && rot.pts.length > 40, JSON.stringify({ t: rot.t, op: rot.op, ow: rot.ow }));
  const rot2 = await E(async () => { const m = await import('./js/ink.js'); const it = __flexnote.state.doc.items(0).find((x) => x.fill === 'solid'); return m.transformItem(it, { s: 1, ox: 0, oy: 0, dx: 0, dy: 0, r: 0.3, cx: 170, cy: 185 }); });
  check('rotating a solid filled shape keeps fill and border', rot2.t === 'fp' && !rot2.op && rot2.ow === 2);
  // PDF 내보내기에 채우기
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btnExport')]);
  const out = h.S + '/fill-export.pdf';
  await dl.saveAs(out);
  execFileSync('pdftoppm', ['-r', '72', '-f', '1', '-l', '1', '-png', out, h.S + '/fill-export']);
  const pngFile = fs.readdirSync(h.S).find((f) => /^fill-export-0*1\.png$/.test(f));
  const pix = await E(async (b64) => { const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode(); const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height; const ctx = cv.getContext('2d'); ctx.drawImage(img, 0, 0); return [[...ctx.getImageData(170, 185, 1, 1).data], [...ctx.getImageData(320, 190, 1, 1).data]]; }, fs.readFileSync(h.S + '/' + pngFile).toString('base64'));
  check('PDF export keeps solid fill', pix[0][2] > 170 && pix[0][0] < 90, JSON.stringify(pix[0]));
  check('PDF export keeps translucent fill', pix[1][0] > 230 && pix[1][1] > 150 && pix[1][1] < 235, JSON.stringify(pix[1]));

  // ── 색 가리기 ──
  await E(() => { __flexnote.state.doc.setItems(0, []); __flexnote.settings.set('pen', { ...__flexnote.settings.get('pen'), mode: 'free', width: 4, color: '#e53935' }); });
  await page.click('#toolbar [data-tool=pen]');
  await page.keyboard.press('Escape');
  [a, b] = await S(120, 300); [c, d] = await S(320, 300);
  await h.pen(cdp, h.line(a, b, c, d, 10));
  await page.waitForTimeout(350);
  await E(() => __flexnote.settings.set('pen', { ...__flexnote.settings.get('pen'), color: '#111111' }));
  [a, b] = await S(120, 340); [c, d] = await S(320, 340);
  await h.pen(cdp, h.line(a, b, c, d, 10));
  await page.waitForTimeout(350);
  // PDF 의 빨간 테두리 (sample.pdf: 빨간 사각 테두리) 위치의 화면 색
  // 빨간 테두리 위치 찾기 (왼쪽 변: y=400 줄에서 빨간 점)
  let frameX = 60;
  for (let x = 20; x < 120; x += 1) { const [sx, sy] = await S(x, 400); const px = await E(([sx, sy]) => { const pg = document.querySelector('.page'), cv = pg.querySelector('canvas.pdf-detail') || pg.querySelector('canvas.pdf-base'); const r = cv.getBoundingClientRect(), k = cv.width / r.width; return [...cv.getContext('2d').getImageData(Math.round((sx - r.left) * k), Math.round((sy - r.top) * k), 1, 1).data]; }, [sx, sy]); if (px[0] > 180 && px[1] < 120) { frameX = x; break; } }
  const pagePx = async () => { const [sx, sy] = await S(frameX, 400); return E(([sx, sy]) => { const pg = document.querySelector('.page'), cv = pg.querySelector('canvas.pdf-detail') || pg.querySelector('canvas.pdf-base'); const r = cv.getBoundingClientRect(), k = cv.width / r.width; return [...cv.getContext('2d').getImageData(Math.round((sx - r.left) * k), Math.round((sy - r.top) * k), 1, 1).data]; }, [sx, sy]); };
  const frameBefore = await pagePx();
  await page.click('#btnMask');
  check('mask panel opens with colors', await page.locator('#maskPanel').isVisible() && (await page.locator('#maskColors button').count()) >= 6);
  if (!(await page.locator('#maskColors button.on:has-text("빨강")').count())) await page.click('#maskColors button:has-text("빨강")'); // 빨강은 기본으로 골라져 있음
  await page.waitForTimeout(150);
  if (!(await E(() => __flexnote.settings.get('maskOn')))) await page.click('#maskOn');
  await page.waitForTimeout(1500);
  const red = await inkPx(220, 300), black = await inkPx(220, 340);
  check('red ink covered by a gray block', Math.abs(red[0] - red[1]) < 20 && red[0] > 150 && red[0] < 230, JSON.stringify(red));
  check('other ink unchanged', black[0] < 60 && black[3] > 200, JSON.stringify(black));
  const frameAfter = await pagePx();
  check('red text/lines in the PDF page covered', frameBefore[0] > 150 && frameBefore[1] < 120 && Math.abs(frameAfter[0] - frameAfter[1]) < 25, `${JSON.stringify(frameBefore)} → ${JSON.stringify(frameAfter)}`);
  check('mask button shows on', await page.locator('#btnMask.on').count() === 1);
  // 끄면 원래대로
  await page.click('#maskOn');
  await page.waitForTimeout(1500);
  const red2 = await inkPx(220, 300), frame2 = await pagePx();
  check('turning off restores red ink and PDF colors', red2[0] > 180 && red2[1] < 100 && frame2[0] > 150 && frame2[1] < 120, `${JSON.stringify(red2)} ${JSON.stringify(frame2)}`);
  await page.mouse.click(vp.x + 5, vp.y + vp.height / 2);
  await page.click('#btnBack');
  await page.waitForSelector('#library:not([hidden])');

  // ── 타이핑 글 가리기 ──
  await page.click('#btnNewNote');
  await page.click('#nnType button[value=typing]');
  await page.click('#newNoteDlg button[value=ok]');
  await page.waitForSelector('.typing-doc');
  await page.waitForTimeout(500);
  await E(() => { const ed = document.querySelector('.typing-doc').editor; ed.commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '보통 ' }, { type: 'text', text: '빨간답', marks: [{ type: 'textStyle', attrs: { color: '#c62828' } }] }, { type: 'text', text: ' 파란글', marks: [{ type: 'textStyle', attrs: { color: '#1e63d6' } }] }] }] }); });
  await E(() => { __flexnote.settings.set('maskColors', ['#e53935']); __flexnote.settings.set('maskOn', true); });
  await page.waitForTimeout(300);
  const hits = await E(() => [...document.querySelectorAll('.typing-doc .mask-hit')].map((x) => x.textContent));
  check('typing: red text hidden, other colors visible', JSON.stringify(hits) === '["빨간답"]', JSON.stringify(hits));
  check('typing: hidden text drawn transparent on gray', await E(() => { const el = document.querySelector('.typing-doc .mask-hit'); const cs = getComputedStyle(el); return cs.color === 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'rgba(0, 0, 0, 0)'; }));
  await E(() => __flexnote.settings.set('maskOn', false));
  await page.waitForTimeout(200);
  check('typing: mask off shows text again', (await E(() => document.querySelectorAll('.typing-doc .mask-hit').length)) === 0);

  // ── 한글 문서 글 가리기 (엔진 화면 위 가림 층) ──
  await page.click('#btnBack');
  await page.waitForSelector('#library:not([hidden])');
  await page.click('#btnNewNote');
  await page.click('#nnType button[value=typing]');
  await page.selectOption('#nnTFormat', 'hwp5');
  await page.click('#newNoteDlg button[value=ok]');
  await page.waitForFunction(() => __flexnote.hwp?.session, null, { timeout: 30000 });
  await page.waitForTimeout(1000);
  const hb = await page.locator('#hwpHost').boundingBox();
  await page.mouse.click(hb.x + hb.width / 2, hb.y + 160);
  await page.waitForTimeout(300);
  await E(() => __flexnote.hwp.session.setFormat('color', '#e53935')); // 커서: 다음에 칠 글자 색
  await E(() => __flexnote.hwp.session.setFormat('size', 20));
  await page.keyboard.type('빨간글씨빨간글씨빨간글씨');
  await E(() => __flexnote.hwp.session.settle());
  await page.keyboard.press('End');
  await page.waitForTimeout(500);
  const maskPx = () => E(() => { const cv = document.querySelector('.hwp-mask'); if (!cv || cv.hidden) return 0; const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data; let n = 0; for (let i = 3; i < d.length; i += 16) if (d[i] > 200) n++; return n; });
  check('한글: nothing covered while hiding is off', (await maskPx()) === 0);
  await E(() => { __flexnote.settings.set('maskColors', ['#e53935']); __flexnote.settings.set('maskOn', true); });
  await page.waitForTimeout(1000);
  const covered = await maskPx();
  check('한글: red text covered by the overlay', covered > 50, String(covered));
  await E(() => __flexnote.settings.set('maskOn', false));
  await page.waitForTimeout(800);
  check('한글: overlay cleared when hiding is off', (await maskPx()) === 0);

  const errs = logs.filter((l) => l.startsWith('[pageerror]'));
  check('no page errors', !errs.length, errs.join('\n'));
  console.log(results.join('\n'));
  await browser.close();
  process.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0);
})().catch((e) => { console.log(results.join('\n')); console.error('Error', e); process.exit(1); });
