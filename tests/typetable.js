// Word(타이핑형) 표: Shift+방향키가 칸 경계를 넘으면 칸 전체 선택(Word 와 같음) · 칸 선택 중 방향키마다 칸 단위로 넓힘 ·
// 합쳐진 칸 여러 개를 골라 "분할"하면 모두 나눔 (한 번에 실행 취소) · 누른 칸에 커서 (마우스·펜·손가락, 확대·스크롤)
const h = require('./harness');
const results = [];
const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name} ${info}`);
(async () => {
  const { browser, page, cdp, logs } = await h.launch();
  page.on('dialog', (d) => d.accept());
  await page.goto(process.env.APP_URL || 'http://localhost:8080/');
  await page.waitForTimeout(500);
  const E = (f, a) => page.evaluate(f, a);
  await page.click('#btnNewNote'); await page.click('#nnType button[value=typing]'); await page.click('#newNoteDlg button[value=ok]');
  await page.waitForSelector('.typing-doc'); await page.waitForTimeout(400);
  await page.click('.typing-doc');
  await E(() => document.querySelector('.typing-doc').editor.chain().focus().insertTable({ rows: 3, cols: 4, withHeaderRow: false }).run());
  await page.waitForTimeout(400);
  const cells = () => page.$$eval('.typing-doc td', (els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, l: r.left, w: r.width }; }));
  const selInfo = () => E(() => { const s = document.querySelector('.typing-doc').editor.state.selection; if (!s.$anchorCell) return { cells: 0, text: s.from !== s.to }; let n = 0; s.forEachCell(() => n++); return { cells: n }; });
  const where = () => E(() => { const ed = document.querySelector('.typing-doc').editor; const $p = ed.state.selection.$from; for (let d = $p.depth; d > 0; d--) { if ($p.node(d).type.name === 'tableCell') { const row = $p.node(d - 1), tbl = $p.node(d - 2); let ri = 0; tbl.forEach((r, o, i) => { if (r === row) ri = i; }); return `r${ri}c${$p.index(d - 1)}`; } } return 'none'; });

  // ── 누른 칸에 커서 ──
  let c = await cells();
  let wrong = [];
  for (const k of [0, 1, 2, 5]) for (const fx of [0.08, 0.5, 0.92]) {
    const x = c[k].l + c[k].w * fx, y = c[k].y, want = `r${Math.floor(k / 4)}c${k % 4}`;
    await page.mouse.click(x, y); await page.waitForTimeout(100); if ((await where()) !== want) wrong.push(`mouse ${want}@${fx}→${await where()}`);
    await h.pen(cdp, [[x, y, 0.5]]); await page.waitForTimeout(150); if ((await where()) !== want) wrong.push(`pen ${want}@${fx}→${await where()}`);
    await h.touch(cdp, 'touchStart', [[x, y, 1]]); await h.touch(cdp, 'touchEnd', [[x, y, 1]]); await page.waitForTimeout(300); if ((await where()) !== want) wrong.push(`touch ${want}@${fx}→${await where()}`);
  }
  check('tapping a cell puts the caret in that cell (mouse, pen, finger; left/middle/right of the cell)', !wrong.length, wrong.slice(0, 4).join(' | '));

  // ── Shift+방향키 ──
  await page.mouse.click(c[0].x, c[0].y);
  await page.keyboard.type('ab');
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+ArrowRight');
  check('Shift+Right inside a cell selects text first', (await selInfo()).text === true && (await selInfo()).cells === 0);
  await page.keyboard.press('Shift+ArrowRight'); await page.keyboard.press('Shift+ArrowRight');
  check('crossing the cell edge selects whole cells (this + next)', (await selInfo()).cells === 2, JSON.stringify(await selInfo()));
  await page.keyboard.press('Shift+ArrowRight');
  check('next Shift+Right adds one more whole cell', (await selInfo()).cells === 3);
  await page.keyboard.press('Shift+ArrowDown');
  check('Shift+Down extends the cell block one row', (await selInfo()).cells === 6, JSON.stringify(await selInfo()));
  await page.keyboard.press('Shift+ArrowLeft');
  check('Shift+Left shrinks it back by one column', (await selInfo()).cells === 4);
  // 표 밖에서는 예전처럼 글자 단위
  await page.keyboard.press('Control+End'); await page.keyboard.type('표 밖 글'); await page.keyboard.press('Shift+ArrowLeft');
  check('outside tables Shift+Arrow still selects characters', (await selInfo()).cells === 0 && (await selInfo()).text === true);

  // ── 합쳐진 칸 여러 개 한 번에 나누기 ──
  c = await cells();
  const block = async (a, b) => { await page.mouse.move(c[a].x, c[a].y); await page.mouse.down(); await page.mouse.move(c[b].x, c[b].y, { steps: 6 }); await page.mouse.up(); await page.waitForTimeout(200); };
  await block(4, 5); await page.click('#fmtBar [data-fb=merge]'); await page.waitForTimeout(300);
  c = await cells();
  await block(5, 6); await page.click('#fmtBar [data-fb=merge]'); await page.waitForTimeout(300); // 둘째 줄: [4+5] [6+7]
  const rowCells = () => E(() => [...document.querySelectorAll('.typing-doc tr')].map((tr) => tr.children.length));
  check('two merges make the row two cells', (await rowCells())[1] === 2, JSON.stringify(await rowCells()));
  c = await cells();
  await block(4, 5); // 합쳐진 두 칸을 함께 선택
  await page.click('#fmtBar [data-fb=split]'); await page.waitForTimeout(400);
  check('splitting with both merged cells selected undoes every merge', JSON.stringify(await rowCells()) === '[4,4,4]', JSON.stringify(await rowCells()) + ' ' + await page.textContent('#toast'));
  await page.keyboard.press('Control+z'); await page.waitForTimeout(300);
  check('one undo brings both merges back', (await rowCells())[1] === 2, JSON.stringify(await rowCells()));

  // ── 합쳐진 칸의 빈 곳을 눌러도 그 칸에 커서 (예전: 옆 칸 글줄에 커서가 감) ──
  {
    await page.keyboard.press('Control+End'); await page.keyboard.press('Enter');
    await E(() => document.querySelector('.typing-doc').editor.chain().focus('end').insertTable({ rows: 4, cols: 3, withHeaderRow: false }).run());
    await page.waitForTimeout(400);
    const tcells = () => page.$$eval('.typing-doc table', (ts) => [...ts[ts.length - 1].querySelectorAll('td')].map((e) => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, l: r.left, t: r.top, w: r.width, h: r.height }; }));
    const merge = async (a, b) => { const t = await tcells(); await page.mouse.move(t[a].x, t[a].y); await page.mouse.down(); await page.mouse.move(t[b].x, t[b].y, { steps: 6 }); await page.mouse.up(); await page.waitForTimeout(200); await page.click('#fmtBar [data-fb=merge]'); await page.waitForTimeout(300); };
    await merge(0, 3);   // 왼쪽 열 위 두 칸 (세로)
    await merge(1, 2);   // 첫 줄 오른쪽 두 칸 (가로)
    let t = await tcells();
    const last = t.length; await merge(last - 5, last - 1); // 아래 2x2 (마지막 두 줄의 오른쪽 두 칸)
    t = await tcells();
    const bad = [];
    for (let i = 0; i < t.length; i++) for (const fy of [0.5, 0.85]) {
      const x = t[i].x, y = t[i].t + t[i].h * fy;
      const check1 = async (how) => { const r = await E(([x, y]) => { const tbl = [...document.querySelectorAll('.typing-doc table')].pop(); const all = [...tbl.querySelectorAll('td')]; const hit = document.elementFromPoint(x, y)?.closest('td'); const ed = document.querySelector('.typing-doc').editor; let dom = ed.view.domAtPos(ed.state.selection.from).node; if (dom.nodeType !== 1) dom = dom.parentElement; return [all.indexOf(hit), all.indexOf(dom.closest('td')), hit?.colSpan + 'x' + hit?.rowSpan]; }, [x, y]); if (r[0] !== r[1]) bad.push(`${how} td${r[0]}(${r[2]})@${fy}→td${r[1]}`); };
      await page.mouse.click(x, y); await page.waitForTimeout(120); await check1('mouse');
      await h.pen(cdp, [[x, y, 0.5]]); await page.waitForTimeout(150); await check1('pen');
      await h.touch(cdp, 'touchStart', [[x, y, 1]]); await h.touch(cdp, 'touchEnd', [[x, y, 1]]); await page.waitForTimeout(300); await check1('touch');
    }
    check('merged cells: tapping anywhere in a merged cell puts the caret in it (mouse, pen, finger)', !bad.length, bad.slice(0, 4).join(' | '));
    await page.mouse.click(t[0].x, t[0].y); await page.keyboard.type('합친칸');
    check('typing after the tap goes into the merged cell', await E(() => [...document.querySelectorAll('.typing-doc table')].pop().querySelector('td').textContent.includes('합친칸')));
  }

  const errs = logs.filter((l) => l.startsWith('[pageerror]'));
  check('no page errors', !errs.length, errs.join('\n'));
  console.log(results.join('\n'));
  await browser.close();
  process.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0);
})().catch((e) => { console.log(results.join('\n')); console.error('Error', e); process.exit(1); });
