// 자동 백업(크롬북 폴더): 폴더를 고르면 노트마다 .flexnote 파일 · 바뀐 노트만 다시 · 이름 바꾸면 옛 파일 정리 ·
// 브라우저 저장소가 통째로 지워져도 빈 목록의 "백업 폴더에서 되살리기"로 원본·필기·그림·Word 본문·폴더까지 복구
// (테스트에서는 폴더 고르기 창 대신 브라우저 전용 폴더(OPFS)를 그 폴더로 씀)
const h = require('./harness');
const results = [];
const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name} ${info}`);
(async () => {
  const { browser, page, cdp, logs } = await h.launch();
  const url = process.env.APP_URL || 'http://localhost:8080/';
  const stubPicker = () => page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('flexnote-backup-test', { create: true });
    window.showDirectoryPicker = async () => dir;
  });
  const listDir = () => page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('flexnote-backup-test', { create: true });
    const out = {};
    for await (const [n, hd] of dir.entries()) out[n] = (await hd.getFile()).lastModified;
    return out;
  });
  await page.goto(url);
  await page.waitForTimeout(500);
  await page.evaluate(async () => { const root = await navigator.storage.getDirectory(); await root.removeEntry('flexnote-backup-test', { recursive: true }).catch(() => {}); });
  const E = (f, a) => page.evaluate(f, a);

  // 노트 두 개: PDF(필기+그림) · 타이핑
  await page.setInputFiles('#fileInput', h.S + '/sample.pdf');
  await page.waitForSelector('#editor:not([hidden])');
  await page.waitForTimeout(800);
  await E(() => __flexnote.state.doc.add(0, { id: 'bk1', t: 's', tool: 'pen', c: '#e53935', w: 3, pr: false, pts: [100, 100, 0.5, 300, 120, 0.5] }));
  await page.setInputFiles('#imageInput', h.S + '/pic1.png').catch(() => {});
  await page.waitForTimeout(800);
  await page.click('#btnBack');
  await page.waitForSelector('#library:not([hidden])');
  await page.click('#btnNewNote');
  await page.click('#nnType button[value=typing]');
  await page.click('#newNoteDlg button[value=ok]');
  await page.waitForSelector('.typing-doc');
  await page.waitForTimeout(400);
  await page.click('.typing-doc');
  await page.keyboard.type('백업될 글');
  await page.waitForTimeout(1500);
  await page.click('#btnBack');
  await page.waitForSelector('#library:not([hidden])');
  await page.waitForTimeout(500);

  // 폴더 고르기
  await stubPicker();
  await page.click('#btnLibSettings');
  await page.waitForTimeout(300);
  check('settings: auto backup off at first', /꺼짐/.test(await page.textContent('#backupStatus')));
  await page.click('#btnBackupDir');
  await page.waitForTimeout(2500);
  let files = await listDir();
  const notes = Object.keys(files).filter((n) => n.endsWith('.flexnote'));
  check('choosing a folder backs up every note (one file each) + folder list', notes.length === 2 && Object.keys(files).some((n) => n.startsWith('_FlexNote')), JSON.stringify(Object.keys(files)));
  check('status shows the folder and last backup time', /폴더: flexnote-backup-test/.test(await page.textContent('#backupStatus')) && /마지막 백업/.test(await page.textContent('#backupStatus')), await page.textContent('#backupStatus'));
  // 바뀐 것 없으면 다시 쓰지 않음
  await page.waitForTimeout(1100);
  await page.click('#btnBackupNow');
  await page.waitForTimeout(1500);
  const files2 = await listDir();
  check('unchanged notes are not rewritten', notes.every((n) => files2[n] === files[n]));
  await page.keyboard.press('Escape');

  // 이름 바꾸면 옛 파일 정리
  const pdfId = await E(async () => (await __flexnote.store.listDocs()).find((d) => d.name === 'sample').id);
  await E((id) => __flexnote.store.patchDoc(id, { name: '이름바뀐노트', updated: Date.now() }), pdfId);
  await page.click('#btnLibSettings');
  await page.click('#btnBackupNow');
  await page.waitForTimeout(1500);
  files = await listDir();
  check('renamed note: new file written, old one removed', Object.keys(files).some((n) => n.includes(`[${pdfId}]`) && (n.startsWith('이름바뀐노트 [') || n.startsWith('note ['))) && !Object.keys(files).some((n) => n.startsWith('sample [')), JSON.stringify(Object.keys(files))); // 한글 이름을 못 쓰는 폴더면 note [id]
  await page.keyboard.press('Escape');

  // 저장소가 통째로 지워짐 (브라우저가 공간 부족으로 지운 상황 흉내)
  const before = await E(async (id) => ({ ink: (await __flexnote.store.loadPages(id)).reduce((a, r) => a + r.items.length, 0), blobs: (await __flexnote.store.listBlobs(id)).length }), pdfId);
  await page.goto(url + '?nosw');
  await E(() => new Promise((res) => { indexedDB.databases ? null : null; const r = indexedDB.deleteDatabase('flexnote'); r.onsuccess = r.onerror = r.onblocked = () => res(); }));
  await page.reload();
  await page.waitForTimeout(1200);
  check('after wipe: library empty, restore button shown', (await page.locator('.doc-card').count()) === 0 && await page.locator('#btnEmptyRestore').isVisible());
  await stubPicker();
  await page.click('#btnEmptyRestore');
  await page.waitForTimeout(2500);
  const after = await E(async () => { const ds = await __flexnote.store.listDocs(); const out = {}; for (const d of ds) out[d.name] = { kind: d.kind || 'pdf', ink: (await __flexnote.store.loadPages(d.id)).reduce((a, r) => a + r.items.length, 0), blobs: (await __flexnote.store.listBlobs(d.id)).length, file: !!(await __flexnote.store.getFile(d.id)) }; return out; });
  check('restored both notes from the folder', Object.keys(after).length === 2 && (await page.locator('.doc-card').count()) === 2, JSON.stringify(after));
  check('PDF note back with its original, ink and picture', after['이름바뀐노트']?.file && after['이름바뀐노트'].ink === before.ink && after['이름바뀐노트'].blobs === before.blobs, JSON.stringify({ before, after: after['이름바뀐노트'] }));
  await page.locator('.doc-card', { hasText: '이름바뀐노트' }).click();
  await page.waitForSelector('#editor:not([hidden])');
  await page.waitForTimeout(1000);
  check('restored PDF opens with its pages', (await E(() => __flexnote.viewer.pages.length)) > 1);
  await page.click('#btnBack');
  await page.waitForSelector('#library:not([hidden])');
  const typ = Object.keys(after).find((n) => after[n].kind === 'typing');
  await page.locator('.doc-card', { hasText: typ }).click();
  await page.waitForSelector('.typing-doc');
  await page.waitForTimeout(800);
  check('restored Word-type note has its text', (await page.textContent('.typing-doc')).includes('백업될 글'));
  // 다시 되살리기: 이미 있는 노트는 건드리지 않음
  await page.click('#btnBack');
  await page.waitForSelector('#library:not([hidden])');

  const errs = logs.filter((l) => l.startsWith('[pageerror]'));
  check('no page errors', !errs.length, errs.join('\n'));
  console.log(results.join('\n'));
  await browser.close();
  process.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0);
})().catch((e) => { console.log(results.join('\n')); console.error('Error', e); process.exit(1); });
