// 자동 백업·동기화(크롬북 폴더, 1.6.0 이후 revision 방식): 폴더를 고르면 노트마다 불변 revision · 바뀐 노트만 새 revision ·
// 이름을 바꿔도 지우거나 덮어쓰지 않음 · 브라우저 저장소가 통째로 지워져도 빈 목록의 "백업 폴더에서 되살리기"로 원본·필기·그림·Word 본문까지 복구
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
    const walk = async (d, pre) => { for await (const [n, hd] of d.entries()) { if (hd.kind === 'directory') await walk(hd, pre + n + '/'); else out[pre + n] = (await hd.getFile()).lastModified; } };
    await walk(dir, '');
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
  const revs = (id) => Object.keys(files).filter((n) => n.startsWith(`FlexNote-sync/revs/${id}/`));
  const docIds = await E(async () => (await __flexnote.store.listDocs()).map((d) => d.id));
  check('choosing a folder writes one revision per note (+ objects, device file), no .flexnote overwrite', docIds.every((id) => revs(id).length === 1) && Object.keys(files).some((n) => n.startsWith('FlexNote-sync/objects/')) && Object.keys(files).some((n) => n.startsWith('FlexNote-sync/devices/')) && !Object.keys(files).some((n) => n.endsWith('.flexnote')), JSON.stringify(Object.keys(files)));
  check('status shows folder write and cloud state separately', /폴더 저장 완료/.test(await page.textContent('#backupStatus')) && /클라우드/.test(await page.textContent('#backupStatus')), await page.textContent('#backupStatus'));
  // 바뀐 것 없으면 아무것도 쓰지 않음
  await page.waitForTimeout(1100);
  await page.click('#btnBackupNow');
  await page.waitForTimeout(1500);
  const files2 = await listDir();
  check('unchanged notes: no new revision, nothing rewritten', Object.keys(files2).length === Object.keys(files).length && Object.keys(files).every((n) => files2[n] === files[n]));
  await page.keyboard.press('Escape');
  // 노트를 열었다 닫기만 함 (자동 저장·화면 위치·표지 갱신은 있어도 내용은 그대로) → 새 버전 없음
  await page.locator('.doc-card').first().click();
  await page.waitForSelector('#editor:not([hidden])');
  await page.waitForTimeout(1200);
  await E(() => __flexnote.viewer.setCamera(__flexnote.viewer.cam.tx, __flexnote.viewer.cam.ty - 300, __flexnote.viewer.cam.z));
  await page.waitForTimeout(800);
  await page.click('#btnBack');
  await page.waitForSelector('#library:not([hidden])');
  await page.waitForTimeout(1500);
  await page.click('#btnLibSettings');
  await page.click('#btnBackupNow');
  await page.waitForTimeout(1500);
  const files3 = await listDir();
  check('opening and closing a note without editing creates no new version', Object.keys(files3).filter((n) => n.includes('/revs/')).length === Object.keys(files).filter((n) => n.includes('/revs/')).length, String(Object.keys(files3).length));
  await page.keyboard.press('Escape');

  // 이름을 바꾸면 새 revision 이 더해지고, 지난 revision 은 그대로 남음
  const pdfId = await E(async () => (await __flexnote.store.listDocs()).find((d) => d.name === 'sample').id);
  await E((id) => __flexnote.store.patchDoc(id, { name: '이름바뀐노트', updated: Date.now() }), pdfId);
  await page.click('#btnLibSettings');
  await page.click('#btnBackupNow');
  await page.waitForTimeout(1500);
  const before1 = revs(pdfId);
  files = await listDir();
  check('rename adds a new revision; the old one is kept (past version)', revs(pdfId).length === 2 && before1.every((n) => files[n] === files2[n]), JSON.stringify(revs(pdfId)));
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
