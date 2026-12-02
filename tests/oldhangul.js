// 옛한글(중세국어) 입력: 2벌식 키(영문 상태) → 첫가끝 조합, 순경음·겹자음·아래아·방점, 지우기, DOCX 저장 (화면 자판 없음)
const h = require('./harness');
const fs = require('fs');
const results = [];
const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name} ${info}`);
const hexs = (s) => [...s].map((c) => c.codePointAt(0).toString(16)).join(' ');
(async () => {
  const { browser, page, logs } = await h.launch();
  await page.goto(process.env.APP_URL || 'http://localhost:8080/');
  await page.waitForTimeout(500);
  const E = (f, a) => page.evaluate(f, a);
  await page.click('#btnNewNote');
  await page.click('#nnType button[value=typing]');
  await page.click('#newNoteDlg button[value=ok]');
  await page.waitForSelector('.typing-doc');
  await page.waitForTimeout(400);
  await page.click('.typing-doc');
  await page.click('#fbOld');
  await page.waitForTimeout(300);
  check('old-Hangul mode: button on, no on-screen keypad', await page.locator('#fbOld.on').count() === 1 && await page.locator('#ohPad').count() === 0);
  const text = () => E(() => document.querySelector('.typing-doc').editor.state.doc.textContent);
  // 키보드(2벌식 자리): 나랏말ᄊᆞ미 → s k f k t a k f T(ㅆ) Shift+K(ㆍ) a l
  const keys = async (seq) => { for (const k of seq) await page.keyboard.press(k); };
  await keys(['KeyS', 'KeyK', 'KeyF', 'KeyK', 'KeyT', 'KeyA', 'KeyK', 'KeyF', 'Shift+KeyT', 'Shift+KeyK', 'KeyA', 'KeyL']);
  await page.waitForTimeout(150);
  let t = await text();
  check('keyboard: 나랏말ᄊᆞ미', t === '나랏말ᄊᆞ미', hexs(t));
  // 띄어쓰기 + 방점: 서ᄫᅮᆯ〮 (ㅂ+ㅇ = 순경음 ㅸ)
  await keys(['Space', 'KeyT', 'KeyJ', 'KeyQ', 'KeyD', 'KeyN', 'KeyF', 'Backslash']);
  t = await text();
  check('keyboard: 순경음 ㅸ + 방점 (서ᄫᅮᆯ〮)', t.endsWith(' 서ᄫᅮᆯ〮'), hexs(t));
  // 첫소리 겹자음 ㅺ + 옛이응 받침: ᄭᅮᇰ → t r n Shift+D
  await keys(['Space', 'KeyT', 'KeyR', 'KeyN', 'Shift+KeyD']);
  t = await text();
  check('keyboard: ㅺ + ㆁ 받침 (ᄭᅮᇰ)', t.endsWith(' ᄭᅮᇰ'), hexs(t));
  // 조합 중 지우기: 받침 ㆁ 지우면 ᄭᅮ
  await page.keyboard.press('Backspace');
  t = await text();
  check('Backspace while composing removes the last jamo', t.endsWith(' ᄭᅮ'), hexs(t));
  // 현대 글자는 완성형으로: 한글
  await keys(['Space', 'KeyG', 'KeyK', 'KeyS', 'KeyR', 'KeyM', 'KeyF']);
  t = await text();
  check('modern syllables stay precomposed (한글)', t.endsWith(' 한글'), hexs(t));
  // 아래아: ㅎ Shift+K ㄴ ㅏ → ᄒᆞ나
  await keys(['Space', 'KeyG', 'Shift+KeyK', 'KeyS', 'KeyK']);
  t = await text();
  check('아래아 (ᄒᆞ나)', t.endsWith(' \u1112\u119e나'), hexs(t));
  // 쌍이응 ㆀ (Shift+S): 낱말 가운데서도 ᄒᆡᅇᅧ · 쌍히읗 ㆅ (Shift+F)
  await keys(['Space', 'KeyG', 'Shift+KeyK', 'KeyL', 'Shift+KeyS', 'KeyU', 'Space', 'Shift+KeyF', 'KeyU']);
  t = await text();
  check('쌍이응 ㆀ·쌍히읗 ㆅ (ᄒᆡᅇᅧ ᅘᅧ)', t.endsWith(' \u1112\u11a1\u1147\u1167 \u1158\u1167'), hexs(t.slice(-8)));
  // 방점: 옛 글자 없는 음절 뒤에 Shift+₩ (상성) → 앞 음절도 같은 글꼴 (점이 따로 떨어지지 않게)
  await page.click('#fbOld'); await page.keyboard.press('Enter'); await E(() => document.querySelector('.typing-doc').editor.chain().unsetFontFamily().run()); await page.keyboard.type('말'); await page.click('#fbOld'); // 옛한글 글꼴 없는 새 문단의 '말'
  await page.keyboard.press('Shift+Backslash');
  const tm = await E(() => { let r = null; document.querySelector('.typing-doc').editor.state.doc.descendants((n) => { if (n.isText && n.text.includes('말\u302f')) r = n.marks.find((m) => m.type.name === 'textStyle')?.attrs.fontFamily || null; }); return r; });
  check('Shift+₩ = 방점 둘, and the syllable before it gets the same font', !!tm && /함초롬/.test(tm), String(tm));
  // ` = 음절 끊기: ㄴ 끊고 ㄱ ㅏ → ㄴ가 (받침으로 안 붙음)
  await keys(['Space', 'KeyK', 'Backquote', 'KeyR', 'KeyK']);
  t = await text();
  check('` cuts the syllable', t.endsWith(' ㅏ가'), hexs(t.slice(-3)));
  // 옛한글 글꼴이 붙음
  const font = await E(() => { let f = null; document.querySelector('.typing-doc').editor.state.doc.descendants((n) => { if (n.isText && /[ᄀ-ᇿ]/.test(n.text)) f = n.marks.find((m) => m.type.name === 'textStyle')?.attrs.fontFamily || f; }); return f; });
  check('old-Hangul text gets a font that can compose it', /Noto Sans CJK|함초롬/.test(font || ''), font);
  // 화면에서 실제로 모아 써지는지: 첫가끝 ᄒᆞ 의 폭이 낱자 두 개보다 좁아야 (한 음절 칸)
  const w = await E(() => { const sp = document.createElement('span'); sp.style.cssText = `font: 32px ${document.querySelector('.typing-doc').editor.state.doc.firstChild ? "'Noto Sans CJK SC'" : ''}; position:absolute; white-space:pre`; document.body.appendChild(sp); sp.textContent = 'ᄒᆞ'; const a = sp.getBoundingClientRect().width; sp.textContent = '한'; const b = sp.getBoundingClientRect().width; sp.remove(); return { a, b }; });
  check('composed old syllable takes one syllable width (font shaping)', Math.abs(w.a - w.b) < 2, JSON.stringify(w));
  await page.locator('.typing-page').first().screenshot({ path: h.S + '/oldhangul.png' });
  // 다른 곳을 누르면 조합 끝: 다음 자모가 앞 음절에 붙지 않음
  await keys(['KeyR']);
  await E(() => { const ed = document.querySelector('.typing-doc').editor; ed.commands.setTextSelection(1); });
  await keys(['KeyK']);
  t = await text();
  check('moving the caret ends composition', t.startsWith('ㅏ나랏'), hexs(t.slice(0, 4)));
  // 끄기
  await page.click('#fbOld');
  check('button toggles it off', await page.locator('#fbOld.on').count() === 0);
  await page.keyboard.type('a');
  t = await text();
  check('normal typing back (a)', t.startsWith('ㅏa') || t.includes('a'), hexs(t.slice(0, 4)));
  // DOCX 저장에 옛한글이 그대로
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#fmtBar [data-fb=saveDocx]')]);
  await dl.saveAs(h.S + '/oldhangul.docx');
  const xml = require('child_process').execFileSync('unzip', ['-p', h.S + '/oldhangul.docx', 'word/document.xml']).toString('utf8');
  check('DOCX keeps the old-Hangul text and font', xml.includes('ᄒᆞ') && xml.includes('함초롬바탕'), '');

  const errs = logs.filter((l) => l.startsWith('[pageerror]'));
  check('no page errors', !errs.length, errs.join('\n'));
  console.log(results.join('\n'));
  await browser.close();
  process.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0);
})().catch((e) => { console.log(results.join('\n')); console.error('Error', e); process.exit(1); });
