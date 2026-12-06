// 한글 내보내기(한글 저장)에서 그림이 빠지지 않음: 넣은 그림이 .hwp/.hwpx 안에 · 다시 열어 고쳐 저장해도 남음 ·
// 그림 붙여넣기(이미지 복사)·웹 조각(글+그림) 붙여넣기·그림 파일 끌어 놓기도 문서 안으로 (엔진은 글만 받으므로 앱이 넣음)
const h = require('./harness');
const fs = require('fs');
const { execFileSync } = require('child_process');
const results = [];
const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name} ${info}`);
const hwpHasImage = (f) => { const b = fs.readFileSync(f); return b.includes(Buffer.from('BinData', 'utf16le')) && b.includes(Buffer.from('BIN0001', 'utf16le')); };
const hwpxImages = (f) => (execFileSync('unzip', ['-l', f]).toString().match(/BinData\/\S+/g) || []);
(async () => {
  const { browser, page, context, logs } = await h.launch();
  const url = process.env.APP_URL || 'http://localhost:8080/';
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(url).origin });
  page.on('dialog', (d) => d.accept());
  await page.goto(url);
  await page.waitForTimeout(500);
  const E = (f, a) => page.evaluate(f, a);
  const newHwp = async (fmt) => {
    await page.click('#btnNewNote'); await page.click('#nnType button[value=typing]');
    await page.fill('#nnName', 'img-' + fmt); await page.selectOption('#nnTFormat', fmt);
    await page.click('#newNoteDlg button[value=ok]');
    await page.waitForFunction(() => __flexnote.hwp?.session, null, { timeout: 30000 }); await page.waitForTimeout(1000);
    const hb = await page.locator('#hwpHost').boundingBox();
    await page.mouse.click(hb.x + hb.width / 2, hb.y + 160); await page.waitForTimeout(400);
    await page.keyboard.type('그림 시험 '); await E(() => __flexnote.hwp.session.settle()); await page.waitForTimeout(300);
  };
  const save = async (name) => { const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#hwpBar [data-hb=save]')]); await dl.saveAs(h.S + '/' + name); return h.S + '/' + name; };
  const back = async () => { await page.click('#btnBack'); await page.waitForSelector('#library:not([hidden])'); };

  // 1) "그림" 단추로 넣고 한글 저장 (hwp5 · hwpx)
  await newHwp('hwp5');
  await page.setInputFiles('#hwpImageInput', h.S + '/img.png'); await page.waitForTimeout(1500);
  const f5 = await save('hwpimg.hwp');
  check('.hwp save contains the inserted picture', hwpHasImage(f5));
  await back();
  await newHwp('hwpx');
  await page.setInputFiles('#hwpImageInput', h.S + '/anim.gif').catch(() => page.setInputFiles('#hwpImageInput', h.S + '/img.png')); // GIF → PNG 로 바꿔 넣음
  await page.waitForTimeout(1500);
  const fx = await save('hwpimg.hwpx');
  check('.hwpx save contains the inserted picture (GIF converted)', hwpxImages(fx).length === 1, hwpxImages(fx).join());
  await back();
  // 2) 다시 열어 글을 고쳐 저장해도 그림이 남음
  for (const f of [f5, fx]) {
    await page.setInputFiles('#fileInput', f);
    await page.waitForFunction(() => __flexnote.hwp?.session, null, { timeout: 30000 }); await page.waitForTimeout(1500);
    const hb = await page.locator('#hwpHost').boundingBox();
    await page.mouse.click(hb.x + hb.width / 2, hb.y + 160); await page.waitForTimeout(300); await page.keyboard.press('End'); await page.keyboard.type(' 고침'); await page.waitForTimeout(600);
    const out = await save('rt-' + f.split('/').pop());
    check(`reopen + edit + save keeps the picture (${f.split('.').pop()})`, f.endsWith('.hwp') ? hwpHasImage(out) : hwpxImages(out).length === 1);
    await back();
  }
  // 3) 붙여넣기·끌어 놓기
  await newHwp('hwpx');
  const r0 = await E(() => __flexnote.hwp.session.rev);
  await E(async () => { const b = await (await fetch('tests/fixtures/img.png')).blob(); await navigator.clipboard.write([new ClipboardItem({ 'image/png': b })]); });
  await page.keyboard.press('Control+v'); await page.waitForTimeout(1500);
  check('pasting a copied image puts it in the document', (await E(() => __flexnote.hwp.session.rev)) !== r0 && /그림을 넣었습니다/.test(await page.textContent('#toast')));
  check('pasted image does not also land on the pen layer', (await E(() => [...__flexnote.state.doc.pages.values()].flat().filter((i) => i.t === 'im').length)) === 0);
  await E(async () => { const html = '<p>웹 글</p><img src="' + location.origin + '/tests/fixtures/checktable.png">'; await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob(['웹 글'], { type: 'text/plain' }) })]); });
  await page.keyboard.press('Control+v'); await page.waitForTimeout(2500);
  check('pasting a web fragment keeps its text and its picture', /붙여넣은 그림 1개/.test(await page.textContent('#toast')), await page.textContent('#toast'));
  // 끌어 놓기
  const hb = await page.locator('#hwpHost').boundingBox();
  const dt = await page.evaluateHandle(async () => { const d = new DataTransfer(); const b = await (await fetch('tests/fixtures/img.png')).blob(); d.items.add(new File([b], 'drop.png', { type: 'image/png' })); return d; });
  await page.dispatchEvent('#hwpHost', 'drop', { dataTransfer: dt, clientX: hb.x + 200, clientY: hb.y + 200 });
  await page.waitForTimeout(1500);
  const fp = await save('hwpimg-paste.hwpx');
  const imgs = hwpxImages(fp);
  check('saved file has all three pictures (pasted image, web picture, dropped file)', imgs.length === 3, imgs.join());
  check('pasted text is there too', execFileSync('unzip', ['-p', fp, 'Contents/section0.xml']).toString().includes('웹 글'));

  for (const f of ['hwpimg.hwp', 'hwpimg.hwpx', 'rt-hwpimg.hwp', 'rt-hwpimg.hwpx', 'hwpimg-paste.hwpx']) fs.rmSync(h.S + '/' + f, { force: true });
  const errs = logs.filter((l) => l.startsWith('[pageerror]'));
  check('no page errors', !errs.length, errs.join('\n'));
  console.log(results.join('\n'));
  await browser.close();
  process.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0);
})().catch((e) => { console.log(results.join('\n')); console.error('Error', e); process.exit(1); });
