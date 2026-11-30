// 노트 화면 어디서든 쪽 옮기기: 손가락 꾹 누르기(기본) 후 끌기 · 펜 꾹 누르기에 지정 · Esc 취소 · 쪽 패널 단추 줄 넘침
const h = require('./harness');
const results = [];
const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name} ${info}`);
(async () => {
  const { browser, page, cdp, logs } = await h.launch();
  await page.goto(process.env.APP_URL || 'http://localhost:8080/');
  await page.waitForTimeout(500);
  const E = (f, a) => page.evaluate(f, a);
  check('finger hold defaults to moving pages', await E(() => __flexnote.settings.get('gestures').fingerHold) === 'movePage');
  await page.setInputFiles('#fileInput', h.S + '/sample.pdf');
  await page.waitForSelector('#editor:not([hidden])');
  await page.waitForTimeout(900);
  const titles = () => E(async () => { const out = []; for (let i = 1; i <= __flexnote.viewer.pages.length; i++) { const tc = await __flexnote.viewer.pdf.getPage(i).then((p) => p.getTextContent()); out.push((tc.items.find((x) => /Page/.test(x.str)) || {}).str || '?'); } return out; });
  await E(() => __flexnote.state.doc.add(0, { id: 'mk', t: 'tx', x: 100, y: 100, c: '#111111', fs: 16, text: '첫쪽표시' }));
  // 작게 보여 세 쪽이 한 화면에
  await E(() => { const v = __flexnote.viewer; v.setCamera(v.cam.tx, v.cam.ty, 0.3); });
  await page.waitForTimeout(500);
  const vp = await page.locator('#viewport').boundingBox();
  const S = async (k, fx, fy) => { const p = await E(([k, fx, fy]) => { const v = __flexnote.viewer, P = v.pages[k]; return v.pageToScreen(k, P.w * fx, P.h * fy); }, [k, fx, fy]); return [vp.x + p.x, vp.y + p.y]; };
  const [x0, y0] = await S(0, 0.5, 0.5), [, y1] = await S(2, 0.5, 0.8);
  await h.touch(cdp, 'touchStart', [[x0, y0, 1]]);
  await page.waitForTimeout(800);
  check('drag started: ghost and drop line shown', await E(() => !!document.querySelector('.page-ghost') && !!document.querySelector('.page-drop-line')));
  for (let k = 1; k <= 12; k++) { await h.touch(cdp, 'touchMove', [[x0, y0 + (y1 - y0) * k / 12, 1]]); await page.waitForTimeout(30); }
  await h.touch(cdp, 'touchEnd', [[x0, y1, 1]]);
  await page.waitForTimeout(1600);
  let t = await titles();
  const mark = await E(() => [...__flexnote.state.doc.pages].find(([, it]) => it.some((i) => i.text === '첫쪽표시'))?.[0]);
  check('finger hold + drag on the page itself moves page 1 after page 3 (with ink)', /Page 2/.test(t[0]) && /Page 1/.test(t[2]) && mark === 2, `${JSON.stringify(t.slice(0, 4))} ink@${mark}`);
  check('drag UI cleaned up', await E(() => !document.querySelector('.page-ghost, .page-drop-line, .page-dragging')));

  // 펜 꾹 누르기에도 지정 → 펜으로 끌어 위로
  await E(() => __flexnote.settings.set('gestures', { ...__flexnote.settings.get('gestures'), penHold: 'movePage' }));
  const nItems = await E(() => [...__flexnote.state.doc.pages].reduce((a, [, it]) => a + it.length, 0));
  {
    const [px, py] = await S(2, 0.5, 0.5), [, py1] = await S(0, 0.5, 0.2);
    const M = (type, x, y, buttons = 1) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1, pointerType: 'pen', force: buttons ? 0.5 : 0 });
    await M('mouseMoved', px, py, 0);
    await M('mousePressed', px, py);
    await page.waitForTimeout(1000); // 꾹
    for (let k = 1; k <= 12; k++) { await M('mouseMoved', px, py + (py1 - py) * k / 12); await page.waitForTimeout(30); }
    await M('mouseReleased', px, py1, 0);
  }
  await page.waitForTimeout(1600);
  t = await titles();
  check('pen hold (when assigned) drags page 3 to the front', /Page 1/.test(t[0]) && /Page 2/.test(t[1]), JSON.stringify(t.slice(0, 4)));
  check('pen drag left no stroke behind', await E(() => [...__flexnote.state.doc.pages].reduce((a, [, it]) => a + it.length, 0)) === nItems);

  // Esc 로 취소
  const before = await titles();
  const [cx, cy] = await S(0, 0.5, 0.5), [, cy1] = await S(2, 0.5, 0.8);
  await h.touch(cdp, 'touchStart', [[cx, cy, 1]]);
  await page.waitForTimeout(800);
  await h.touch(cdp, 'touchMove', [[cx, (cy + cy1) / 2, 1]]);
  await page.keyboard.press('Escape');
  await h.touch(cdp, 'touchEnd', [[cx, cy1, 1]]);
  await page.waitForTimeout(1000);
  check('Escape cancels the drag', JSON.stringify(await titles()) === JSON.stringify(before) && await E(() => !document.querySelector('.page-ghost')));

  // 쪽 패널 단추 줄이 좁은 화면에서도 안 넘침
  await page.setViewportSize({ width: 560, height: 800 });
  await page.waitForTimeout(300);
  await page.click('#btnThumbs');
  await page.waitForTimeout(400);
  const fit = await E(() => { const a = document.querySelector('#thumbs').getBoundingClientRect(), b = document.querySelector('#btnThumbSel').getBoundingClientRect(); return { panel: Math.round(a.right), btn: Math.round(b.right) }; });
  check('page panel buttons fit inside the panel', fit.btn <= fit.panel, JSON.stringify(fit));

  const errs = logs.filter((l) => l.startsWith('[pageerror]'));
  check('no page errors', !errs.length, errs.join('\n'));
  console.log(results.join('\n'));
  await browser.close();
  process.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0);
})().catch((e) => { console.log(results.join('\n')); console.error('Error', e); process.exit(1); });
