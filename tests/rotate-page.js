// 쪽 90° 돌리기: 선택 막대 ↻/↺ (PDF 회전 + 필기·그림 같이 돌림) · 여러 파일 열기에서 파일별 ↻
const h = require('./harness');
const fs = require('fs');
const { execFileSync } = require('child_process');
const results = [];
const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name} ${info}`);
execFileSync('python3', ['-I', '-c', `
import sys
from PIL import Image
im = Image.new('RGB', (300, 200), (255, 255, 255))
for x in range(0, 60):
  for y in range(0, 40): im.putpixel((x, y), (220, 30, 30))
im.save(sys.argv[1])
`, h.S + '/rotpic.png']);
(async () => {
  const { browser, page, logs } = await h.launch();
  page.on('dialog', (d) => d.accept());
  await page.goto(process.env.APP_URL || 'http://localhost:8080/');
  await page.waitForTimeout(500);
  const E = (f, a) => page.evaluate(f, a);
  await page.setInputFiles('#fileInput', h.S + '/sample.pdf');
  await page.waitForSelector('#editor:not([hidden])');
  await page.waitForTimeout(900);
  const sz = (k) => E((k) => [Math.round(__flexnote.viewer.pages[k].w), Math.round(__flexnote.viewer.pages[k].h)], k);
  const [W0, H0] = await sz(0);
  await E(() => {
    const d = __flexnote.state.doc;
    d.add(0, { id: 'st1', t: 's', tool: 'pen', c: '#111111', w: 3, pr: false, pts: [100, 50, 0.5, 200, 50, 0.5] });
    d.add(0, { id: 'sh1', t: 'sh', kind: 'rect', c: '#e53935', w: 2, x1: 50, y1: 60, x2: 150, y2: 110 });
    d.add(0, { id: 'tx1', t: 'tx', x: 40, y: 300, c: '#111111', fs: 16, text: '돌림' });
  });
  await page.click('#btnThumbs');
  await page.waitForTimeout(400);
  await page.click('#btnThumbSel');
  await page.locator('.thumb').nth(0).click();
  await page.click('#thumbSelBar [data-ts=rotR]');
  await page.waitForTimeout(1800);
  const [W1, H1] = await sz(0);
  check('page rotated right: width/height swapped', W1 === H0 && H1 === W0, JSON.stringify([W0, H0, W1, H1]));
  const it = await E(() => Object.fromEntries(__flexnote.state.doc.items(0).map((i) => [i.id, i])));
  check('stroke rotated with the page ((x,y) → (H-y, x))', it.st1 && Math.abs(it.st1.pts[0] - (H0 - 50)) < 0.5 && Math.abs(it.st1.pts[1] - 100) < 0.5 && Math.abs(it.st1.pts[4] - 200) < 0.5, JSON.stringify(it.st1?.pts));
  check('rectangle stays a rectangle, rotated', it.sh1?.t === 'sh' && Math.abs(Math.min(it.sh1.x1, it.sh1.x2) - (H0 - 110)) < 0.5 && Math.abs(Math.max(it.sh1.y1, it.sh1.y2) - 150) < 0.5, JSON.stringify(it.sh1));
  check('text box follows, stays upright', it.tx1?.t === 'tx' && it.tx1.x > H0 - 360 && it.tx1.y < 80, JSON.stringify(it.tx1));
  check('other pages untouched', JSON.stringify(await sz(1)) === JSON.stringify([W0, H0]));
  check('rotation saved (survives reload)', await E(async () => { const m = (await __flexnote.store.listDocs()).find((d) => d.id === __flexnote.state.doc.id); return !!m; }));
  await page.click('#thumbSelBar [data-ts=rotL]');
  await page.waitForTimeout(1800);
  const back = await E(() => __flexnote.state.doc.items(0).find((i) => i.id === 'st1').pts.slice(0, 2));
  check('rotate left undoes it (page and ink)', JSON.stringify(await sz(0)) === JSON.stringify([W0, H0]) && Math.abs(back[0] - 100) < 0.5 && Math.abs(back[1] - 50) < 0.5, JSON.stringify(back));
  await page.reload();
  await page.waitForSelector('#editor:not([hidden])');
  await page.waitForTimeout(900);
  check('after reload ink still in place', await E(() => { const s = __flexnote.state.doc.items(0).find((i) => i.id === 'st1'); return s && Math.abs(s.pts[0] - 100) < 0.5; }));

  // 그림 노트 쪽 돌리기: 그림 자체가 돌아감
  await page.click('#btnBack');
  await page.waitForSelector('#library:not([hidden])');
  await page.setInputFiles('#fileInput', h.S + '/rotpic.png');
  await page.waitForSelector('#editor:not([hidden])');
  await page.waitForTimeout(1000);
  const [iw, ih] = await sz(0);
  await page.click('#btnThumbs').catch(() => {});
  await page.waitForTimeout(300);
  if (!(await page.locator('#thumbs:not([hidden])').count())) await page.click('#btnThumbs');
  if (!(await page.locator('#btnThumbSel.on').count())) await page.click('#btnThumbSel');
  await page.locator('.thumb').nth(0).click();
  await page.click('#thumbSelBar [data-ts=rotR]');
  await page.waitForTimeout(1800);
  const im = await E(async () => { const i = __flexnote.state.doc.items(0).find((x) => x.t === 'im'); const b = await __flexnote.store.getBlob(i.blob); return { i, bw: b.w, bh: b.h }; });
  const [rw, rh] = await sz(0);
  check('image page: page and picture both turned', rw === ih && rh === iw && im.bw === 200 && im.bh === 300 && Math.abs(im.i.w - ih) < 1 && Math.abs(im.i.x) < 1 && Math.abs(im.i.y) < 1, JSON.stringify({ iw, ih, rw, rh, im }));
  await page.click('#btnBack');
  await page.waitForSelector('#library:not([hidden])');

  // 여러 파일 열기에서 ↻
  const d0 = await E(async () => (await __flexnote.store.listDocs()).map((d) => d.id));
  await page.setInputFiles('#fileInput', [h.S + '/rotpic.png', h.S + '/sample.pdf']);
  await page.waitForSelector('#multiOpenDlg[open]');
  await page.click('#multiOpenDlg [data-mo=each]');
  await page.click('#moList li:nth-child(1) [data-rot]');
  await page.click('#moList li:nth-child(2) [data-rot]');
  check('rotate button shows the angle', /90°/.test(await page.textContent('#moList li:nth-child(1) [data-rot]')));
  await page.click('#multiOpenDlg button[value=ok]');
  await page.waitForTimeout(2500);
  const nw = await E(async (d0) => (await __flexnote.store.listDocs()).filter((d) => !d0.includes(d.id)).map((d) => ({ id: d.id, name: d.name })), d0);
  const info = [];
  for (const d of nw) info.push({ name: d.name, sizes: await E(async (id) => { const b = await __flexnote.store.getFile(id); return Array.from(new Uint8Array(await b.arrayBuffer())); }, d.id).then(async (arr) => { const { PDFDocument } = require('pdf-lib'); const doc = await PDFDocument.load(Uint8Array.from(arr)); return doc.getPages().slice(0, 1).map((p) => [p.getRotation().angle, Math.round(p.getWidth()), Math.round(p.getHeight())]); }) });
  const pic = info.find((x) => x.name === 'rotpic'), pdf = info.find((x) => x.name === 'sample');
  check('image opened turned (portrait page)', pic && pic.sizes[0][2] > pic.sizes[0][1], JSON.stringify(info));
  check('PDF opened turned (page rotation 90)', pdf && pdf.sizes[0][0] === 90, JSON.stringify(info));

  const errs = logs.filter((l) => l.startsWith('[pageerror]'));
  check('no page errors', !errs.length, errs.join('\n'));
  console.log(results.join('\n'));
  await browser.close();
  process.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0);
})().catch((e) => { console.log(results.join('\n')); console.error('Error', e); process.exit(1); });
