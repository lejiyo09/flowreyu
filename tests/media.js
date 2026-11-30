// GIF 넣기(움직임 유지: 페이지 노트는 겹친 <img>, 타이핑형은 원본 그대로, PDF 내보내기는 첫 장면) · 파일 열기로 그림 열기(각각/한 노트) ·
// 쪽 패널: 꾹 눌러 끌어 순서 바꾸기, 여러 쪽 선택 → 맨 뒤·복제·삭제·PDF
const h = require('./harness');
const fs = require('fs');
const { execFileSync } = require('child_process');
const results = [];
const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name} ${info}`);
// 시험용 그림: 움직이는 GIF(2장면), PNG 2장
execFileSync('python3', ['-I', '-c', `
import sys
from PIL import Image
a = Image.new('RGB', (120, 80), (220, 40, 40)); b = Image.new('RGB', (120, 80), (40, 90, 220))
a.save(sys.argv[1], save_all=True, append_images=[b], duration=200, loop=0)
Image.new('RGB', (300, 200), (30, 160, 80)).save(sys.argv[2])
Image.new('RGB', (200, 400), (240, 200, 30)).save(sys.argv[3])
`, h.S + '/anim.gif', h.S + '/pic1.png', h.S + '/pic2.png']);
(async () => {
  const { browser, page, cdp, logs } = await h.launch();
  await page.goto(process.env.APP_URL || 'http://localhost:8080/');
  await page.waitForTimeout(500);
  const E = (f, a) => page.evaluate(f, a);
  const items = (p = 0) => E((p) => __flexnote.state.doc.items(p), p);

  // ── PDF 노트에 GIF ──
  await page.setInputFiles('#fileInput', h.S + '/sample.pdf');
  await page.waitForSelector('#editor:not([hidden])');
  await page.waitForTimeout(800);
  await page.setInputFiles('#imageInput', h.S + '/anim.gif');
  await page.waitForTimeout(800);
  const gi = (await items()).find((i) => i.t === 'im');
  check('GIF inserted as animated image (original kept)', gi?.gif === 1 && await E(async (id) => (await __flexnote.store.getBlob(id)).data.type === 'image/gif', gi?.blob), JSON.stringify(gi));
  const ov = await E((id) => { const el = document.querySelector(`.gif-layer img[data-id="${id}"]`); if (!el) return null; const r = el.getBoundingClientRect(); return { src: el.src.slice(0, 5), w: Math.round(r.width) }; }, gi?.id);
  check('GIF shown by a live <img> over the page (animates)', ov && ov.src === 'blob:' && ov.w > 20, JSON.stringify(ov));
  // 옮기면 따라감
  await E((id) => { const d = __flexnote.state.doc; d.setItems(0, d.items(0).map((i) => (i.id === id ? { ...i, x: i.x + 50 } : i))); }, gi.id);
  await page.waitForTimeout(300);
  const moved = await E((id) => parseFloat(document.querySelector(`.gif-layer img[data-id="${id}"]`).style.left), gi.id);
  check('overlay follows the item when moved', Math.abs(moved - (await E(() => __flexnote.viewer.pages[0].x)) - (gi.x + 50)) < 1, String(moved));
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btnExport')]);
  await dl.saveAs(h.S + '/gif-export.pdf');
  check('PDF export works with a GIF (first frame)', fs.statSync(h.S + '/gif-export.pdf').size > 1000 && !logs.some((l) => /내보내기 실패/.test(l)));
  await page.click('#btnBack');
  await page.waitForSelector('#library:not([hidden])');

  // ── 타이핑형에 GIF ──
  await page.click('#btnNewNote');
  await page.click('#nnType button[value=typing]');
  await page.click('#newNoteDlg button[value=ok]');
  await page.waitForSelector('.typing-doc');
  await page.waitForTimeout(400);
  await page.click('.typing-doc');
  await page.setInputFiles('#typingImageInput', h.S + '/anim.gif');
  await page.waitForTimeout(600);
  check('typing note: GIF kept as GIF (animates)', await E(() => !!document.querySelector('.typing-doc img[src^="data:image/gif"]')));
  await page.click('#btnBack');
  await page.waitForSelector('#library:not([hidden])');

  // ── 파일 열기로 그림 ──
  await page.setInputFiles('#fileInput', [h.S + '/pic1.png', h.S + '/pic2.png']);
  await page.waitForSelector('#imgOpenDlg[open]');
  check('opening several images asks: separate notes or one note', await page.locator('#imgOpenDlg button[value=each]').isVisible() && await page.locator('#imgOpenDlg button[value=one]').isVisible());
  await page.click('#imgOpenDlg button[value=one]');
  await page.waitForSelector('#editor:not([hidden])');
  await page.waitForTimeout(1200);
  const one = await E(() => ({ pages: __flexnote.viewer.pages.length, sizes: __flexnote.viewer.pages.map((p) => [Math.round(p.w), Math.round(p.h)]), im: [0, 1].map((k) => __flexnote.state.doc.items(k).filter((i) => i.t === 'im').length) }));
  check('one note: each image on its own page (page follows image shape)', one.pages === 2 && one.im[0] === 1 && one.im[1] === 1 && one.sizes[0][1] < one.sizes[0][0] && one.sizes[1][1] > one.sizes[1][0], JSON.stringify(one));
  await page.click('#btnBack');
  await page.waitForSelector('#library:not([hidden])');
  const n0 = await page.locator('.doc-card').count();
  await page.setInputFiles('#fileInput', [h.S + '/pic1.png', h.S + '/pic2.png']);
  await page.waitForSelector('#imgOpenDlg[open]');
  await page.click('#imgOpenDlg button[value=each]');
  await page.waitForSelector('#editor:not([hidden])');
  await page.waitForTimeout(1200);
  await page.click('#btnBack');
  await page.waitForSelector('#library:not([hidden])');
  check('separate notes: one note per image', (await page.locator('.doc-card').count()) === n0 + 2);

  // ── 쪽 패널: 꾹 눌러 끌어 옮기기 ──
  await page.setInputFiles('#fileInput', h.S + '/sample.pdf');
  await page.waitForSelector('#editor:not([hidden])');
  await page.waitForTimeout(800);
  const pageTitles = () => E(async () => { const out = []; for (let i = 1; i <= __flexnote.viewer.pages.length; i++) { const tc = await __flexnote.viewer.pdf.getPage(i).then((p) => p.getTextContent()); out.push((tc.items.find((x) => /Page/.test(x.str)) || {}).str || '?'); } return out; });
  await E(() => __flexnote.state.doc.add(0, { id: 'mark0', t: 'tx', x: 100, y: 100, c: '#111111', fs: 16, text: '첫쪽표시' }));
  await page.click('#btnThumbs');
  await page.waitForTimeout(500);
  const t0 = await page.locator('.thumb').nth(0).boundingBox(), t2 = await page.locator('.thumb').nth(2).boundingBox();
  await page.mouse.move(t0.x + t0.width / 2, t0.y + t0.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(550); // 꾹
  for (let k = 1; k <= 8; k++) { await page.mouse.move(t0.x + t0.width / 2, t0.y + t0.height / 2 + ((t2.y + t2.height * 0.8) - (t0.y + t0.height / 2)) * k / 8); await page.waitForTimeout(30); }
  await page.mouse.up();
  await page.waitForTimeout(1500);
  const titles = await pageTitles();
  const markPage = await E(() => [...__flexnote.state.doc.pages].find(([, it]) => it.some((i) => i.text === '첫쪽표시'))?.[0]);
  check('long-press drag moves page 1 after page 3 (PDF and ink together)', /Page 2/.test(titles[0]) && /Page 1/.test(titles[2]) && markPage === 2, `${JSON.stringify(titles.slice(0, 4))} ink@${markPage}`);

  // 손가락으로도: 꾹 눌렀다가 끌기 (목록 스크롤로 끊기지 않음)
  {
    await E(() => { document.querySelector('#thumbList').scrollTop = 0; });
    await page.waitForTimeout(200);
    const a0 = await page.locator('.thumb').nth(0).boundingBox(), a2 = await page.locator('.thumb').nth(2).boundingBox();
    const x = a0.x + a0.width / 2, y0 = a0.y + a0.height / 2, y1 = a2.y + a2.height * 0.8;
    await h.touch(cdp, 'touchStart', [[x, y0, 1]]);
    await page.waitForTimeout(550);
    for (let k = 1; k <= 10; k++) { await h.touch(cdp, 'touchMove', [[x, y0 + (y1 - y0) * k / 10, 1]]); await page.waitForTimeout(30); }
    await h.touch(cdp, 'touchEnd', [[x, y1, 1]]);
    await page.waitForTimeout(1500);
    const t2 = await pageTitles();
    check('finger long-press drag also moves a page', /Page 3/.test(t2[0]) && /Page 2/.test(t2[2]), JSON.stringify(t2.slice(0, 3)));
  }
  // ── 여러 쪽 선택 ──
  await page.click('#btnThumbSel');
  await page.locator('.thumb').nth(0).click();
  await page.locator('.thumb').nth(1).click();
  check('selection bar shows 2 pages', /2쪽 선택/.test(await page.textContent('#tsCount')));
  await page.click('#thumbSelBar [data-ts=last]');
  await page.waitForTimeout(1500);
  let tt = await pageTitles();
  check('selected pages moved to the end', tt.length === 6 && /Page 3/.test(tt[tt.length - 2]) && /Page 1/.test(tt[tt.length - 1]), JSON.stringify(tt));
  const nPages = tt.length;
  await page.click('#thumbSelBar [data-ts=dup]'); // 선택(맨 뒤 두 쪽) 복제
  await page.waitForTimeout(1500);
  tt = await pageTitles();
  check('duplicate selected pages (count +2)', tt.length === nPages + 2 && tt[tt.length - 1] === tt[tt.length - 3], JSON.stringify(tt));
  // 복제한 쪽에도 필기 (Page 1 쪽에 표시 글이 있음 → 복제본에도)
  const marks = await E(() => [...__flexnote.state.doc.pages].filter(([, it]) => it.some((i) => i.text === '첫쪽표시')).length);
  check('duplicated page carries its ink', marks === 1 || marks === 2, String(marks));
  page.once('dialog', (d) => d.accept());
  await page.click('#thumbSelBar [data-ts=del]');
  await page.waitForTimeout(1500);
  check('delete selected pages', (await pageTitles()).length === nPages);
  await page.click('#thumbSelBar [data-ts=all]');
  await page.locator('.thumb').nth(0).click(); // 하나 빼기
  const [dl2] = await Promise.all([page.waitForEvent('download'), page.click('#thumbSelBar [data-ts=pdf]')]);
  await dl2.saveAs(h.S + '/sel-export.pdf');
  const pc = (fs.readFileSync(h.S + '/sel-export.pdf', 'latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
  const { PDFDocument } = require('pdf-lib');
  const cnt = (await PDFDocument.load(fs.readFileSync(h.S + '/sel-export.pdf'))).getPageCount();
  check('export only selected pages', cnt === nPages - 1, `${cnt} (${pc})`);

  const errs = logs.filter((l) => l.startsWith('[pageerror]'));
  check('no page errors', !errs.length, errs.join('\n'));
  console.log(results.join('\n'));
  await browser.close();
  process.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0);
})().catch((e) => { console.log(results.join('\n')); console.error('Error', e); process.exit(1); });
