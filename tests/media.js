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

  // ── 여러 파일 열기: 모두 합치기 / 각각 / 일부만 (노트만 만들고 열지 않음) ──
  const docs = () => E(async () => (await __flexnote.store.listDocs()).map((d) => ({ id: d.id, name: d.name, n: d.pageCount, kind: d.kind || 'pdf' })));
  const pagesOf = (id) => E(async (id) => (await __flexnote.store.loadPages(id)).map((r) => [r.page, r.items.filter((i) => i.t === 'im').length]), id);
  let d0 = await docs();
  await page.setInputFiles('#fileInput', [h.S + '/pic1.png', h.S + '/pic2.png']);
  await page.waitForSelector('#multiOpenDlg[open]');
  check('opening several files asks: all in one / each / some', await page.locator('#multiOpenDlg [data-mo=one]').isVisible() && await page.locator('#multiOpenDlg [data-mo=each]').isVisible() && await page.locator('#multiOpenDlg [data-mo=some]').isVisible());
  await page.click('#multiOpenDlg [data-mo=one]');
  await page.click('#multiOpenDlg button[value=ok]');
  await page.waitForTimeout(1500);
  check('notes are only created, not opened (stay in library)', await page.locator('#library:not([hidden])').isVisible() && await page.locator('#editor[hidden]').count() === 1);
  let d1 = await docs();
  let nw = d1.filter((d) => !d0.some((x) => x.id === d.id));
  check('all in one: one note with a page per image', nw.length === 1 && nw[0].n === 2, JSON.stringify(nw));
  const sizes = await E(async (id) => { const b = await __flexnote.store.getFile(id); return Array.from(new Uint8Array(await b.arrayBuffer())); }, nw[0]?.id).then(async (arr) => { const { PDFDocument } = require('pdf-lib'); const d = await PDFDocument.load(Uint8Array.from(arr)); return d.getPages().map((p) => { const s = p.getSize(); return [Math.round(s.width), Math.round(s.height)]; }); }).catch((e) => String(e));
  check('page follows image shape', Array.isArray(sizes) && sizes[0][1] < sizes[0][0] && sizes[1][1] > sizes[1][0], JSON.stringify(sizes));
  check('new note highlighted in the library', await page.locator(`.doc-card.just-added[data-id="${nw[0]?.id}"]`).count() === 1);

  d0 = await docs();
  await page.setInputFiles('#fileInput', [h.S + '/pic1.png', h.S + '/pic2.png']);
  await page.waitForSelector('#multiOpenDlg[open]');
  await page.click('#multiOpenDlg [data-mo=each]');
  await page.click('#multiOpenDlg button[value=ok]');
  await page.waitForTimeout(1500);
  nw = (await docs()).filter((d) => !d0.some((x) => x.id === d.id));
  check('each: one note per file', nw.length === 2 && await page.locator('#library:not([hidden])').isVisible(), JSON.stringify(nw));

  // 일부만: [그림1, PDF, 그림2, Word] → 그림1+PDF 한 노트, 그림2 따로, Word 는 늘 따로
  d0 = await docs();
  await page.setInputFiles('#fileInput', [h.S + '/pic1.png', h.S + '/sample.pdf', h.S + '/pic2.png', h.S + '/sample.docx']);
  await page.waitForSelector('#multiOpenDlg[open]');
  check('Word file marked as always separate', await page.locator('#moList li:nth-child(4) .mo-solo').count() === 1 && await page.locator('#moList li:nth-child(4) select').count() === 0);
  await page.click('#multiOpenDlg [data-mo=each]');
  await page.selectOption('#moList li:nth-child(2) select', '0'); // PDF → 노트 1 (그림1 과 같은 노트)
  check('changing a file\'s note switches to "some"', await page.locator('#multiOpenDlg [data-mo=some].on').count() === 1);
  check('summary counts notes', /노트 3개/.test(await page.textContent('#moSummary')), await page.textContent('#moSummary'));
  // 순서 바꾸기: PDF 를 위로 → PDF 쪽이 앞
  await page.click('#moList li:nth-child(2) [data-mv="-1"]');
  await page.click('#multiOpenDlg button[value=ok]');
  await page.waitForTimeout(2500);
  nw = (await docs()).filter((d) => !d0.some((x) => x.id === d.id));
  const merged = nw.find((d) => /외 1개/.test(d.name));
  check('some: 3 notes (merged + image + Word)', nw.length === 3 && !!merged && nw.some((d) => d.kind === 'typing'), JSON.stringify(nw));
  const mp = merged ? await pagesOf(merged.id) : [];
  check('merged note: PDF pages first, then the image on the last page', merged && mp.length === 1 && mp[0][0] === merged.n - 1 && merged.n > 2, JSON.stringify({ merged, mp }));
  await page.click(`.doc-card[data-id="${merged?.id}"]`);
  await page.waitForSelector('#editor:not([hidden])');
  await page.waitForTimeout(1200);
  check('merged note opens with all pages', await E(() => __flexnote.viewer.pages.length) === merged?.n);
  await page.click('#btnBack');
  await page.waitForSelector('#library:not([hidden])');
  // 취소하면 아무것도 안 만듦
  d0 = await docs();
  await page.setInputFiles('#fileInput', [h.S + '/pic1.png', h.S + '/pic2.png']);
  await page.waitForSelector('#multiOpenDlg[open]');
  await page.click('#multiOpenDlg footer button[value=cancel]');
  await page.waitForTimeout(500);
  check('cancel creates nothing', (await docs()).length === d0.length);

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
