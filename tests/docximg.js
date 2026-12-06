// Word(DOCX) 내보내기에서 그림이 빠지지 않음: 외부 주소 그림은 내려받아 파일 안에, 못 받으면 "연결된 그림"으로 · WebP 는 PNG 로 바꿔 넣기
const h = require('./harness');
const { execFileSync } = require('child_process');
const results = [];
const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name} ${info}`);
(async () => {
  const { browser, page, logs } = await h.launch();
  page.on('dialog', (d) => d.accept());
  const url = process.env.APP_URL || 'http://localhost:8080/';
  await page.goto(url);
  await page.waitForTimeout(500);
  await page.click('#btnNewNote');
  await page.click('#nnType button[value=typing]');
  await page.click('#newNoteDlg button[value=ok]');
  await page.waitForSelector('.typing-doc');
  await page.waitForTimeout(400);
  const ext = new URL('fixtures/checktable.png', url.replace(/\/?$/, '/tests/')).href; // 내려받을 수 있는 외부 주소 그림 (http://…)
  await page.evaluate(async ([ext]) => {
    const ed = document.querySelector('.typing-doc').editor;
    const c = document.createElement('canvas'); c.width = 40; c.height = 30; const x = c.getContext('2d'); x.fillStyle = '#e53935'; x.fillRect(0, 0, 40, 30);
    const webp = c.toDataURL('image/webp');
    ed.chain().focus('end').insertContent([
      { type: 'paragraph', content: [{ type: 'text', text: '외부 그림' }] }, { type: 'image', attrs: { src: ext } },
      { type: 'paragraph', content: [{ type: 'text', text: '막힌 주소' }] }, { type: 'image', attrs: { src: 'http://127.0.0.1:9/never.png', width: 120, height: 80 } },
      { type: 'paragraph', content: [{ type: 'text', text: 'WebP' }] }, { type: 'image', attrs: { src: webp } },
    ]).run();
  }, [ext]);
  await page.waitForTimeout(800);
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.click('#fmtBar [data-fb=saveDocx]')]);
  await dl.saveAs(h.S + '/docximg.docx');
  const list = execFileSync('unzip', ['-l', h.S + '/docximg.docx']).toString();
  const media = (list.match(/word\/media\/\S+/g) || []);
  const doc = execFileSync('unzip', ['-p', h.S + '/docximg.docx', 'word/document.xml']).toString();
  const rels = execFileSync('unzip', ['-p', h.S + '/docximg.docx', 'word/_rels/document.xml.rels']).toString();
  check('reachable outside-address image is embedded in the file', media.length >= 2, media.join());
  check('WebP image converted and embedded (not dropped)', media.some((m) => /\.png$/.test(m)) && media.length === 2, media.join());
  check('unreachable image kept as a linked picture (not dropped)', /TargetMode="External"/.test(rels) && rels.includes('http://127.0.0.1:9/never.png') && /r:link=/.test(doc), '');
  check('all three pictures are in the document', (doc.match(/<w:drawing>/g) || []).length === 3);
  // 다시 열어도 그림 셋
  await page.click('#btnBack');
  await page.waitForSelector('#library:not([hidden])');
  await page.setInputFiles('#fileInput', h.S + '/docximg.docx');
  await page.waitForSelector('.typing-doc');
  await page.waitForTimeout(1000);
  check('reopening the DOCX shows the pictures', (await page.locator('.typing-doc img').count()) >= 2);
  const errs = logs.filter((l) => l.startsWith('[pageerror]'));
  check('no page errors', !errs.length, errs.join('\n'));
  console.log(results.join('\n'));
  await browser.close();
  process.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0);
})().catch((e) => { console.log(results.join('\n')); console.error('Error', e); process.exit(1); });
