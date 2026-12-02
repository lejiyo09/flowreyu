// 캔버스 열기·닫기: PDF 노트 보기 모드(펜·마우스는 넘기기만, 노트마다 기억) · Word·한글은 닫힌 채로 시작
const h = require('./harness');
const fs = require('fs');
const results = [];
const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name} ${info}`);
(async () => {
  const { browser, page, cdp, logs } = await h.launch();
  await page.goto(process.env.APP_URL || 'http://localhost:8080/');
  await page.waitForTimeout(500);
  const E = (f, a) => page.evaluate(f, a);
  const closed = () => E(() => document.querySelector('#editor').classList.contains('canvas-closed'));
  const nItems = () => E(() => __flexnote.state.doc.items(0).length);

  // ── PDF: 기본은 열림 → 닫으면 보기 모드 ──
  await page.setInputFiles('#fileInput', h.S + '/sample.pdf');
  await page.waitForSelector('#editor:not([hidden])');
  await page.waitForTimeout(900);
  check('PDF note opens with the canvas open', !(await closed()) && await page.locator('#toolbar [data-tool=pen]').isVisible());
  await page.click('#btnCanvas');
  await page.waitForTimeout(200);
  check('closing the canvas = view mode (no toolbar at all)', await closed() && await E(() => document.querySelector('#editor').classList.contains('view-mode')) && await page.locator('#toolbar').isHidden());
  const vp = await page.locator('#viewport').boundingBox();
  const n0 = await nItems(), ty0 = await E(() => __flexnote.viewer.cam.ty);
  await h.pen(cdp, h.line(vp.x + 400, vp.y + 500, vp.x + 400, vp.y + 250, 12));
  await page.waitForTimeout(300);
  const ty1 = await E(() => __flexnote.viewer.cam.ty);
  check('pen in view mode scrolls instead of drawing', (await nItems()) === n0 && ty1 < ty0 - 100, `${ty0} → ${ty1}`);
  await page.mouse.move(vp.x + 500, vp.y + 300); await page.mouse.down(); await page.mouse.move(vp.x + 500, vp.y + 450, { steps: 6 }); await page.mouse.up();
  await page.waitForTimeout(200);
  check('mouse drag scrolls too', (await nItems()) === n0 && (await E(() => __flexnote.viewer.cam.ty)) > ty1 + 80);
  // 노트마다 기억
  await page.reload();
  await page.waitForSelector('#editor:not([hidden])');
  await page.waitForTimeout(900);
  check('view mode remembered for this note after reload', await closed());
  // 도구를 고르면 캔버스가 열림 (제스처·단축 등)
  await E(() => __flexnote.input.app.runAction('tool:hl', 100, 100, 'test'));
  await page.waitForTimeout(200);
  check('choosing a tool opens the canvas', !(await closed()) && await E(() => __flexnote.settings.get('tool')) === 'hl');
  await E(() => __flexnote.settings.set('tool', 'pen'));
  await h.pen(cdp, h.line(vp.x + 300, vp.y + 400, vp.x + 500, vp.y + 420, 10));
  await page.waitForTimeout(300);
  check('canvas open: pen draws again', await E(() => [...__flexnote.state.doc.pages].reduce((a, [, it]) => a + it.length, 0)) > 0);
  await page.click('#btnBack');
  await page.waitForSelector('#library:not([hidden])');

  // ── Word: 닫힌 채로 시작 (입력 도구) ──
  await page.setInputFiles('#fileInput', h.S + '/sample.docx');
  await page.waitForSelector('.typing-doc');
  await page.waitForTimeout(800);
  await page.keyboard.press('Escape').catch(() => {});
  check('Word document opens with the canvas closed (typing, no toolbar at all)', await closed() && await E(() => __flexnote.settings.get('tool')) === 'type' && await page.locator('#toolbar').isHidden());
  // 캔버스가 닫혀 있어도(보기 모드여도) Word 는 타자로 글을 씀
  await page.click('.typing-doc');
  await page.keyboard.press('Control+End');
  await page.keyboard.type('닫힌캔버스타자');
  await page.waitForTimeout(200);
  check('Word with the canvas closed still takes typing', await E(() => document.querySelector('.typing-doc').textContent.includes('닫힌캔버스타자')));
  check('Word with the canvas closed: no layer chip, canvas icon shows closed', await page.locator('#layerChip').isHidden() && (await page.getAttribute('#btnCanvas use', 'href')) === '#i-canvas-off');
  await page.click('#btnCanvas');
  await page.waitForTimeout(200);
  check('opening the canvas on Word gives the pen tools', !(await closed()) && await E(() => __flexnote.settings.get('tool')) !== 'type' && await page.locator('#toolbar [data-tool=pen]').isVisible());
  check('canvas open: layer chip back, icon highlighted', await page.locator('#layerChip').isVisible() && await page.locator('#btnCanvas.on').count() === 1 && (await page.getAttribute('#btnCanvas use', 'href')) === '#i-canvas');
  await page.click('#btnCanvas');
  await page.waitForTimeout(200);
  check('closing it again goes back to typing', await closed() && await E(() => __flexnote.settings.get('tool')) === 'type');
  // 캔버스를 연 채로 나갔다가 다시 열어도 닫힌 채로 시작
  await page.click('#btnCanvas');
  await page.click('#btnBack');
  await page.waitForSelector('#library:not([hidden])');
  await page.locator('.doc-card', { hasText: 'sample' }).first().click().catch(() => {});
  await page.waitForTimeout(1200);
  if (await E(() => !!document.querySelector('.typing-doc'))) check('Word reopens closed even if left open', await closed());

  // Word 를 두 개 열고 탭을 오가도: 도구가 이미 '입력'이면 닫힌 채 (도구 모음이 보이는데 닫힌 것으로 아는 일 없음) · 한 번 누르면 바로 열리고/닫힘 · 줄 수 그대로
  {
    if (await page.locator('#btnBack').isVisible()) { await page.click('#btnBack'); await page.waitForSelector('#library:not([hidden])'); }
    await page.setViewportSize({ width: 642, height: 757 });
    for (let k = 0; k < 2; k++) {
      await page.click('#btnNewNote'); await page.click('#nnType button[value=typing]'); await page.click('#newNoteDlg button[value=ok]');
      await page.waitForSelector('.typing-doc'); await page.waitForTimeout(600);
      if (!k) { await page.click('#btnBack'); await page.waitForSelector('#library:not([hidden])'); }
    }
    const shown = () => E(() => getComputedStyle(document.querySelector('#toolbar')).display !== 'none');
    check('second Word note opens closed (no toolbar)', await closed() && !(await shown()));
    const tabs = await page.locator('#tabBar .tab').count();
    await page.click(`#tabBar .tab:nth-child(${tabs - 1})`); await page.waitForTimeout(1200);
    check('switching Word tabs stays closed', await closed() && !(await shown()));
    const lines = [];
    for (let k = 0; k < 4; k++) {
      await page.click('#btnCanvas'); await page.waitForTimeout(300);
      const open = !(await closed()) && await shown();
      if (open) lines.push(await E(() => document.querySelector('#toolbar').style.getPropertyValue('--lines') + '/' + Math.round(document.querySelector('#toolbar').getBoundingClientRect().height)));
      check(`one click toggles (${k + 1})`, open === (k % 2 === 0));
    }
    check('toolbar has the same rows every time it opens', lines.length === 2 && lines[0] === lines[1], JSON.stringify(lines));
    await page.setViewportSize({ width: 1280, height: 800 });
  }

  // ── 한글 ──
  if (fs.existsSync(h.S + '/test.hwp')) {
    if (await page.locator('#btnBack').isVisible()) { await page.click('#btnBack'); await page.waitForSelector('#library:not([hidden])'); }
    await page.setInputFiles('#fileInput', h.S + '/test.hwp');
    await page.waitForFunction(() => __flexnote.hwp?.session, null, { timeout: 30000 });
    await page.waitForTimeout(1200);
    check('HWP opens with the canvas closed (editing)', await closed() && await E(() => !__flexnote.hwp.ink?.mode));
    await page.click('#btnCanvas');
    await page.waitForTimeout(300);
    check('opening the canvas on HWP turns on pen annotation', !(await closed()) && await E(() => __flexnote.hwp.ink?.mode === 'pen'));
    await page.click('#btnCanvas');
    await page.waitForTimeout(300);
    check('closing it returns to editing', await closed() && await E(() => !__flexnote.hwp.ink?.mode));
  }

  const errs = logs.filter((l) => l.startsWith('[pageerror]'));
  check('no page errors', !errs.length, errs.join('\n'));
  console.log(results.join('\n'));
  await browser.close();
  process.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0);
})().catch((e) => { console.log(results.join('\n')); console.error('Error', e); process.exit(1); });
