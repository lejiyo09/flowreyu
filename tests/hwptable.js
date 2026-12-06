// 한글 문서 표: 합친 칸(세로 2줄)의 빈 곳을 눌러도 그 칸에 커서 (마우스·펜·손가락) · 다른 칸도 누른 칸에
// 새로 만든 표도 바로 합치기 (앱이 저장·다시 불러오기 뒤 고른 칸을 되살려 합침) · 이미 합친 칸이 있는 표는 엔진 한계 안내
const h = require('./harness');
const fs = require('fs');
const { execFileSync } = require('child_process');
const results = [];
const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name} ${info}`);
(async () => {
  const { browser, page, cdp, logs } = await h.launch();
  page.on('dialog', (d) => d.accept());
  await page.goto(process.env.APP_URL || 'http://localhost:8080/');
  await page.waitForTimeout(500);
  const E = (f, a) => page.evaluate(f, a);
  const saveBytes = async (file) => { const b64 = await E(async () => { const { bytes } = await __flexnote.hwp.session.save(); let s = ''; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(s); }); fs.writeFileSync(file, Buffer.from(b64, 'base64')); };
  await page.click('#btnNewNote'); await page.click('#nnType button[value=typing]');
  await page.fill('#nnName', 'tbl'); await page.selectOption('#nnTFormat', 'hwpx');
  await page.click('#newNoteDlg button[value=ok]');
  await page.waitForFunction(() => __flexnote.hwp?.session, null, { timeout: 30000 }); await page.waitForTimeout(1000);
  const hb = await page.locator('#hwpHost').boundingBox();
  await page.mouse.click(hb.x + hb.width / 2, hb.y + 160); await page.waitForTimeout(400);
  await page.click('#hwpBar [data-hb=table]'); await page.waitForSelector('#hwpTableDlg[open]');
  await page.fill('#htRows', '3'); await page.fill('#htCols', '3');
  await page.click('#hwpTableDlg button[value=ok]'); await page.waitForTimeout(1500);
  // 표 위치: 투명 표 선(빨간 점선)
  const box = await E(() => { const cv = [...document.querySelectorAll('#hwpHost canvas')].sort((a, b) => b.width * b.height - a.width * a.height)[0]; const r = cv.getBoundingClientRect(); const k = cv.width / r.width; const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data; let x0 = 1e9, y0 = 1e9, x1 = 0, y1 = 0; for (let y = 0; y < cv.height; y++) for (let x = 0; x < cv.width; x++) { const i = (y * cv.width + x) * 4; if (d[i] > 180 && d[i + 1] < 90 && d[i + 2] < 90) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); } } return { l: r.left + x0 / k, t: r.top + y0 / k, r: r.left + x1 / k, b: r.top + y1 / k }; });
  const cw = (box.r - box.l) / 3, ch = (box.b - box.t) / 3;
  await page.mouse.click(box.l + cw * 0.5, box.t + ch * 0.5); await page.waitForTimeout(500);
  await page.click('#hwpBar [data-hb=blockDown]'); await page.waitForTimeout(600);
  await page.click('#hwpBar [data-hb=merge]'); await page.waitForTimeout(1200);
  check('a brand-new table can be merged right away (칸↓ → 합치기)', /셀을 합쳤습니다/.test(await page.textContent('#toast')), await page.textContent('#toast'));
  const tap = { mouse: (x, y) => page.mouse.click(x, y), pen: (x, y) => h.pen(cdp, [[x, y, 0.5]]), touch: async (x, y) => { await h.touch(cdp, 'touchStart', [[x, y, 1]]); await h.touch(cdp, 'touchEnd', [[x, y, 1]]); } };
  const plan = [['mouse', 0.5, 1.6, 'M'], ['pen', 0.3, 1.3, 'P'], ['touch', 0.6, 1.8, 'T'], ['mouse', 1.5, 1.5, 'B'], ['mouse', 2.5, 0.5, 'C']];
  for (const [kind, fx, fy, mark] of plan) { await tap[kind](box.l + cw * fx, box.t + ch * fy); await page.waitForTimeout(600); await page.keyboard.type(mark); await E(() => __flexnote.hwp.session.settle()); await page.waitForTimeout(300); }
  // 이미 합친 칸이 있는 표에서 또 합치기: 엔진 한계 → 알아들을 수 있는 안내 (문서는 그대로)
  const rB = await E(() => __flexnote.hwp.session.rev);
  await page.mouse.click(box.l + cw * 1.5, box.t + ch * 2.5); await page.waitForTimeout(500);
  await page.click('#hwpBar [data-hb=blockRight]'); await page.waitForTimeout(600);
  await page.click('#hwpBar [data-hb=merge]'); await page.waitForTimeout(1500);
  check('second merge in the same table: clear message about the engine limit, nothing changed', /이미 합친 칸이 있어/.test(await page.textContent('#toast')), await page.textContent('#toast'));
  await page.mouse.click(box.l + 5, box.b + 150); await page.waitForTimeout(300);
  await saveBytes(h.S + '/hwptable-out.hwpx');
  const xml = execFileSync('unzip', ['-p', h.S + '/hwptable-out.hwpx', 'Contents/section0.xml']).toString();
  const cell = (r, c) => { for (const tc of xml.match(/<hp:tc[^>]*>[\s\S]*?<\/hp:tc>/g) || []) { const a = /<hp:cellAddr colAddr="(\d+)" rowAddr="(\d+)"/.exec(tc); if (a && +a[1] === c && +a[2] === r) return (tc.match(/<hp:t>([^<]*)<\/hp:t>/g) || []).map((t) => t.replace(/<\/?hp:t>/g, '')).join(''); } return null; };
  const merged = cell(0, 0) || '';
  check('tapping the empty lower part of the merged cell puts text in it (mouse, pen, finger)', ['M', 'P', 'T'].every((m) => merged.includes(m)), JSON.stringify(merged));
  check('other cells get the text where they were tapped', (cell(1, 1) || '').includes('B') && (cell(0, 2) || '').includes('C'), JSON.stringify([cell(1, 1), cell(0, 2)]));
  check('neighbouring cells got nothing by mistake', !(cell(0, 1) || '') && !(cell(1, 2) || ''));
  const spans = [...xml.matchAll(/<hp:cellAddr colAddr="(\d+)" rowAddr="(\d+)"[^>]*\/>\s*<hp:cellSpan colSpan="(\d+)" rowSpan="(\d+)"/g)].map((m) => m.slice(1).join(','));
  check('saved file has the merge (left column, 2 rows tall)', spans.includes('0,0,1,2'), JSON.stringify(spans));
  for (const f of ['hwptable-out.hwpx']) fs.rmSync(h.S + '/' + f, { force: true });
  const errs = logs.filter((l) => l.startsWith('[pageerror]'));
  check('no page errors', !errs.length, errs.join('\n'));
  console.log(results.join('\n'));
  await browser.close();
  process.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0);
})().catch((e) => { console.log(results.join('\n')); console.error('Error', e); process.exit(1); });
