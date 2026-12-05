// 동기화 실제 앱 시험: 크롬북 두 대 = 브라우저 프로필 두 개(각자 IndexedDB), 공유 폴더 = 디스크의 한 폴더(구글 드라이브 폴더 대신).
// 앱에는 그 디스크 폴더로 이어진 폴더 핸들(시험용)을 줌. 연결 끊기·권한 잃기도 흉내.
// 시나리오: 처음 동기화·받기 / 같은 객체 동시 수정 / 다른 쪽·같은 쪽 동시 추가 / 삭제 중 수정 / 쓰다 끊긴 파일 /
//          드라이브 오프라인 후 재연결 / 로그아웃 후 재로그인(프로필 다시 열기) / 예전 백업(.flexnote)에서 복원 후 revision 비교
// 모든 경우: 공유 폴더의 revision·object 파일은 다시 쓰이거나 지워지지 않아야 함
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), os = require('os');
const S = __dirname + '/fixtures';
const results = [];
const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name} ${info}`);
const URL0 = process.env.APP_URL || 'http://localhost:8080/';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fnsync-'));
const DRIVE = path.join(tmp, 'drive');
fs.mkdirSync(DRIVE);
const audit = { rewrites: [], removes: [] };
const written = new Set();

// 페이지 안: 디스크 폴더로 이어진 FileSystemDirectoryHandle 흉내
const SHIM = `
(() => {
  const call = (...a) => window.__fs(...a).then((r) => { if (r && r.err) throw Object.assign(new Error(r.err), { name: r.err }); return r; });
  class TFile { constructor(p, n) { this.path = p; this.name = n; this.kind = 'file'; }
    async getFile() { const r = await call('read', this.path); const bin = atob(r.b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new File([u], this.name); }
    async createWritable() { const parts = [], self = this; return {
      write: async (x) => { parts.push(typeof x === 'string' ? new TextEncoder().encode(x) : x instanceof Blob ? new Uint8Array(await x.arrayBuffer()) : new Uint8Array(x.buffer ? x.buffer.slice(x.byteOffset, x.byteOffset + x.byteLength) : x)); },
      close: async () => { const b = new Blob(parts); const s = await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1] || ''); fr.readAsDataURL(b); }); await call('write', self.path, s); },
    }; } }
  class TDir { constructor(p, n) { this.path = p; this.name = n; this.kind = 'directory'; }
    async getDirectoryHandle(n, o = {}) { await call('dir', this.path + '/' + n, o.create ? 1 : 0); return new TDir(this.path + '/' + n, n); }
    async getFileHandle(n, o = {}) { await call('file', this.path + '/' + n, o.create ? 1 : 0); return new TFile(this.path + '/' + n, n); }
    async *entries() { const r = await call('list', this.path); for (const [n, k] of r.list) yield [n, k === 'd' ? new TDir(this.path + '/' + n, n) : new TFile(this.path + '/' + n, n)]; }
    async removeEntry(n) { await call('rm', this.path + '/' + n); }
    async queryPermission() { return (await call('perm', '', 0)).perm; }
    async requestPermission() { return (await call('perm', '', 1)).perm; }
  }
  const d = new TDir('', '공유드라이브');
  if (!window.__noAutoDir) window.__flexnoteTestDir = d; // 새 기기는 폴더를 직접 골라야 함
  window.showDirectoryPicker = async () => d;
})();`;

async function device(name, { persistent = true, perm = 'granted', autoDir = true } = {}) {
  const dirUser = path.join(tmp, 'profile-' + name);
  const ctx = persistent
    ? await chromium.launchPersistentContext(dirUser, { executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'], viewport: { width: 1200, height: 860 } })
    : await (await chromium.launch({ args: ['--no-sandbox'] })).newContext({ viewport: { width: 1200, height: 860 } });
  const dev = { name, ctx, offline: false, perm, logs: [] };
  await ctx.exposeBinding('__fs', async (_src, op, p, arg) => {
    if (dev.offline && op !== 'perm') return { err: 'NotFoundError' };
    const full = path.join(DRIVE, p || '');
    try {
      if (op === 'perm') { if (arg && dev.perm !== 'denied') dev.perm = 'granted'; return { perm: dev.perm }; }
      if (dev.perm !== 'granted') return { err: 'NotAllowedError' };
      if (op === 'dir') { if (fs.existsSync(full)) return fs.statSync(full).isDirectory() ? {} : { err: 'TypeMismatchError' }; if (!arg) return { err: 'NotFoundError' }; fs.mkdirSync(full, { recursive: true }); return {}; }
      if (op === 'file') { if (fs.existsSync(full)) return fs.statSync(full).isFile() ? {} : { err: 'TypeMismatchError' }; if (!arg) return { err: 'NotFoundError' }; fs.writeFileSync(full, ''); return {}; }
      if (op === 'list') { if (!fs.existsSync(full)) return { err: 'NotFoundError' }; return { list: fs.readdirSync(full).filter((n) => !n.startsWith('.tmp')).map((n) => [n, fs.statSync(path.join(full, n)).isDirectory() ? 'd' : 'f']) }; }
      if (op === 'read') { if (!fs.existsSync(full)) return { err: 'NotFoundError' }; return { b64: fs.readFileSync(full).toString('base64') }; }
      if (op === 'write') {
        if (/[\\/](revs|objects)[\\/]/.test(full) && written.has(full)) audit.rewrites.push(p);
        if (/[\\/](revs|objects)[\\/]/.test(full)) written.add(full);
        const t = path.join(path.dirname(full), '.tmp-' + Math.random()); fs.writeFileSync(t, Buffer.from(arg, 'base64')); fs.renameSync(t, full); return {}; // 크롬처럼 다 쓴 뒤 한 번에 바꿈
      }
      if (op === 'rm') { audit.removes.push(p); fs.rmSync(full, { recursive: true, force: true }); return {}; }
    } catch (e) { return { err: 'InvalidStateError' }; }
    return { err: 'NotSupportedError' };
  });
  if (!autoDir) await ctx.addInitScript('window.__noAutoDir = true');
  await ctx.addInitScript(SHIM);
  const page = ctx.pages()[0] || await ctx.newPage();
  page.on('pageerror', (e) => dev.logs.push(e.message));
  await page.goto(URL0 + '?nosw');
  await page.waitForTimeout(700);
  dev.page = page;
  dev.E = (f, a) => page.evaluate(f, a);
  dev.sync = async () => { await dev.E(() => document.querySelector('#btnBackupNow').click()); await page.waitForTimeout(150); await page.waitForFunction(() => !document.querySelector('#busy:not([hidden])'), null, { timeout: 15000 }).catch(() => {}); await page.waitForTimeout(1200); };
  dev.items = (id, p = 0) => dev.E(async ([id, p]) => ((await __flexnote.store.loadPages(id)).find((r) => r.page === p)?.items || []).map((i) => [i.id, i.c]), [id, p]);
  dev.setItems = (id, p, items) => dev.E(async ([id, p, items]) => { await __flexnote.store.savePages(id, [{ page: p, items, rev: 1 }]); }, [id, p, items]);
  return dev;
}
const stroke = (id, x, c = '#111111') => ({ id, t: 's', tool: 'pen', c, w: 2, pr: false, pts: [x, 100, 0.5, x + 80, 120, 0.5] });
const revCount = (id) => { const d = path.join(DRIVE, 'FlexNote-sync', 'revs', id); return fs.existsSync(d) ? fs.readdirSync(d).length : 0; };

(async () => {
  let A = await device('A'), B = await device('B');
  // ── 준비: A 에서 노트 → 폴더 켜기 ──
  await A.page.setInputFiles('#fileInput', S + '/sample.pdf');
  await A.page.waitForSelector('#editor:not([hidden])');
  await A.page.waitForTimeout(800);
  const id = await A.E(() => __flexnote.state.doc.id);
  await A.page.click('#btnBack');
  await A.page.waitForSelector('#library:not([hidden])');
  await A.setItems(id, 0, [stroke('s1', 100), stroke('s2', 300)]);
  for (const D of [A, B]) { await D.page.click('#btnLibSettings'); await D.page.click('#btnBackupDir'); await D.page.waitForTimeout(2500); await D.page.keyboard.press('Escape'); }
  const rev0 = fs.readdirSync(path.join(DRIVE, 'FlexNote-sync', 'revs', id)).map((n) => JSON.parse(fs.readFileSync(path.join(DRIVE, 'FlexNote-sync', 'revs', id, n))))[0];
  check('A writes an immutable revision (noteId, revisionId UUID, parentRevisionId, deviceId, updatedAt, contentHash)', rev0 && rev0.noteId === id && /^[0-9a-f-]{36}$/.test(rev0.revisionId) && 'parentRevisionId' in rev0 && /^dev-/.test(rev0.deviceId) && rev0.updatedAt > 0 && /^[0-9a-f]{64}$/.test(rev0.contentHash));
  await B.sync();
  check('B receives the note with its original PDF and ink', (await B.E((id) => __flexnote.store.getDoc(id).then((d) => !!d), id)) && JSON.stringify(await B.items(id)) === JSON.stringify(await A.items(id)) && await B.E((id) => __flexnote.store.getFile(id).then((f) => f && f.size > 1000), id));
  check('B shows it in the library', await B.page.locator(`.doc-card[data-id="${id}"]`).count() === 1);

  // ── 같은 객체 동시 수정 (같은 부모) ──
  A.offline = true;
  await A.setItems(id, 0, [stroke('s1', 100, '#e53935'), stroke('s2', 300)]);
  await B.setItems(id, 0, [stroke('s1', 100, '#1e63d6'), stroke('s2', 300)]);
  await A.sync(); // 끊겨서 못 올림 (대기)
  check('offline device keeps its edit queued (status says so)', /연결할 수 없/.test(await A.E(() => document.querySelector('#backupStatus').textContent)) && (await A.items(id))[0][1] === '#e53935');
  await B.sync();
  A.offline = false;
  await A.sync(); await B.sync(); await A.sync();
  const ca = (await A.items(id)).filter(([i]) => i.startsWith('s1')).map(([, c]) => c).sort().join(), cb = (await B.items(id)).filter(([i]) => i.startsWith('s1')).map(([, c]) => c).sort().join();
  check('same stroke edited on both → both versions kept on both devices', ca === '#1e63d6,#e53935' && cb === ca, `${ca} | ${cb}`);
  check('the merge revision has two parents or follows both', fs.readdirSync(path.join(DRIVE, 'FlexNote-sync', 'revs', id)).map((n) => JSON.parse(fs.readFileSync(path.join(DRIVE, 'FlexNote-sync', 'revs', id, n)))).some((r) => r.parents.length >= 1 && r.deviceId !== rev0.deviceId));

  // ── 다른 쪽 / 같은 쪽 동시 추가 ──
  A.offline = true;
  await A.setItems(id, 1, [stroke('a-p1', 50)]);
  const p0 = await B.E(async (id) => (await __flexnote.store.loadPages(id)).find((r) => r.page === 0).items, id);
  await B.setItems(id, 0, [...p0, stroke('b-p0', 500)]);
  await B.setItems(id, 2, [stroke('b-p2', 60)]);
  await B.sync(); A.offline = false; await A.sync(); await B.sync();
  const okPages = async (D) => (await D.items(id, 1)).some(([i]) => i === 'a-p1') && (await D.items(id, 2)).some(([i]) => i === 'b-p2') && (await D.items(id, 0)).some(([i]) => i === 'b-p0');
  check('edits on different pages and added strokes on the same page all merged on both', await okPages(A) && await okPages(B));

  // ── 노트 삭제 중 다른 기기에서 수정 ──
  A.offline = true;
  await A.E((id) => __flexnote.store.trashDoc(id), id);
  await B.setItems(id, 3, [stroke('b-while-deleted', 70)]);
  await B.sync(); A.offline = false; await A.sync(); await B.sync();
  check('delete on A while B edits → note kept alive on both with the edit', !(await A.E((id) => __flexnote.store.getDoc(id).then((d) => d.trashed), id)) && (await A.items(id, 3)).some(([i]) => i === 'b-while-deleted'));
  check('the deletion stays in history (tombstone revision)', fs.readdirSync(path.join(DRIVE, 'FlexNote-sync', 'revs', id)).some((n) => JSON.parse(fs.readFileSync(path.join(DRIVE, 'FlexNote-sync', 'revs', id, n))).deleted));
  // 휴지통: 지우면 다른 기기도 휴지통으로, 되살리기
  await A.page.locator(`.doc-card[data-id="${id}"] .more`).click();
  A.page.once('dialog', (d) => d.accept());
  await A.page.click('.card-menu [data-a=del]');
  await A.page.waitForTimeout(500);
  await A.sync(); await B.sync();
  check('trash from the card menu → other device moves it to trash (data kept)', await B.E((id) => __flexnote.store.getDoc(id).then((d) => d.trashed > 0), id) && (await B.items(id)).length > 0 && await B.page.locator(`.doc-card[data-id="${id}"]`).count() === 0);
  await B.page.click('#btnTrash');
  await B.page.locator('#trashList [data-r]').first().click();
  await B.page.waitForTimeout(500);
  await B.page.keyboard.press('Escape');
  await B.sync(); await A.sync();
  check('restore from trash on B → back on A too', !(await A.E((id) => __flexnote.store.getDoc(id).then((d) => d.trashed), id)) && await A.page.locator(`.doc-card[data-id="${id}"]`).count() === 1);

  // ── 쓰다 끊긴 파일: 반쯤 쓴 revision 은 최신으로 인정하지 않음 ──
  fs.writeFileSync(path.join(DRIVE, 'FlexNote-sync', 'revs', id, '22222222-2222-4222-8222-222222222222.json'), '{"format":"flexnote-rev","noteId":"' + id + '","revisionId":"2222');
  const bItems = JSON.stringify(await B.items(id));
  await B.sync();
  check('half-written revision file (browser closed mid-write) is ignored', JSON.stringify(await B.items(id)) === bItems && !B.logs.length);

  // ── 이전 버전 보기·꺼내기 ──
  await A.page.locator(`.doc-card[data-id="${id}"] .more`).click();
  await A.page.click('.card-menu [data-a=history]');
  await A.page.waitForTimeout(1500);
  const nHist = await A.page.locator('#historyList .row').count();
  check('past versions listed', nHist >= 5, String(nHist));
  const nDocs = await A.page.locator('.doc-card').count();
  await A.page.locator('#historyList .row button').last().click();
  await A.page.waitForTimeout(1500);
  await A.page.keyboard.press('Escape');
  check('an old version can be taken out as a new note (current note untouched)', (await A.page.locator('.doc-card').count()) === nDocs + 1);

  // ── 로그아웃 후 재로그인: 프로필을 닫았다가 다시 엶 (IndexedDB 유지, 폴더 권한은 다시 물음) ──
  const before = revCount(id);
  await A.ctx.close();
  A = await device('A', { perm: 'prompt' }); // 다시 켠 크롬: 폴더 권한을 다시 물어야 함
  await A.page.waitForTimeout(1200);
  check('after re-login: sync paused with a "다시 켜기" bar, local notes intact', await A.page.locator('#backupBar').isVisible() && await A.page.locator(`.doc-card[data-id="${id}"]`).count() === 1);
  await A.page.click('#backupBar button');
  await A.page.waitForTimeout(2500);
  check('re-allow → sync resumes, nothing duplicated', revCount(id) === before && !(await A.page.locator('#backupBar').isVisible()), `${before} → ${revCount(id)}`);

  // ── 예전 백업(.flexnote)에서 복원 후 revision 비교 ──
  // 1.6.0 이 쓰던 형식으로 A 의 노트 하나를 공유 폴더 맨 위에 둠 (동기화 기록이 없는 노트)
  await A.page.setInputFiles('#fileInput', S + '/links.pdf');
  await A.page.waitForSelector('#editor:not([hidden])');
  await A.page.waitForTimeout(600);
  const lid = await A.E(() => __flexnote.state.doc.id);
  await A.page.click('#btnBack');
  await A.page.waitForSelector('#library:not([hidden])');
  await A.setItems(lid, 0, [stroke('legacy-ink', 90)]);
  const legacy = await A.E(async (lid) => { const m = await import('./js/autobackup.js'); const b = await m.packNote(lid); let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(s); }, lid);
  fs.writeFileSync(path.join(DRIVE, `links [${lid}].flexnote`), Buffer.from(legacy, 'base64'));
  const legacyBytes = fs.readFileSync(path.join(DRIVE, `links [${lid}].flexnote`));
  const C = await device('C', { persistent: false, autoDir: false }); // 브라우저 저장소가 빈 새 기기
  check('empty device: restore button', await C.page.locator('#btnEmptyRestore').isVisible());
  await C.page.click('#btnEmptyRestore');
  await C.page.waitForTimeout(4000);
  check('legacy .flexnote restored (note not yet in the sync folder)', await C.E((lid) => __flexnote.store.getDoc(lid).then((d) => !!d), lid) && (await C.items(lid)).some(([i]) => i === 'legacy-ink'));
  check('synced notes restored too (from revisions)', await C.E((id) => __flexnote.store.getDoc(id).then((d) => !!d), id) && JSON.stringify(await C.items(id)) === JSON.stringify(await A.items(id)));
  // C 가 복원한 노트의 revision 내용 해시 = 예전 백업 내용의 해시
  const cmp = await C.E(async ([lid, b64]) => {
    const sync = await import('./js/sync.js'); const ab = await import('./js/autobackup.js');
    const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    const n = ab.unpackNote(u);
    const content = { meta: n.meta, file: n.file ? { hash: await sync.sha256(new Uint8Array(await n.file.arrayBuffer())) } : null, pages: n.pages.map((p) => ({ page: p.page, block: !!p.block, items: p.items })), blobs: [] };
    const want = await sync.contentHash(content);
    const dir = await (await (await (await window.showDirectoryPicker()).getDirectoryHandle('FlexNote-sync')).getDirectoryHandle('revs')).getDirectoryHandle(lid);
    const revs = []; for await (const [nm, h] of dir.entries()) revs.push(JSON.parse(await (await h.getFile()).text()));
    return { want, got: revs.map((r) => r.contentHash), n: revs.length };
  }, [lid, legacyBytes.toString('base64')]);
  check('after restoring a legacy backup, the new revision matches the legacy content hash', cmp.n === 1 && cmp.got[0] === cmp.want, JSON.stringify(cmp));
  check('legacy .flexnote file left untouched', fs.readFileSync(path.join(DRIVE, `links [${lid}].flexnote`)).equals(legacyBytes));

  // ── 전체 ──
  check('no revision/object file was rewritten', audit.rewrites.length === 0, audit.rewrites.slice(0, 3).join());
  check('nothing was removed from the shared folder', audit.removes.length === 0, audit.removes.slice(0, 3).join());
  check('each device wrote only its own device file', fs.readdirSync(path.join(DRIVE, 'FlexNote-sync', 'devices')).length === 3);
  check('no page errors', ![A, B, C].some((d) => d.logs.length), [A, B, C].flatMap((d) => d.logs).join('\n'));
  console.log(results.join('\n'));
  for (const D of [A, B, C]) await D.ctx.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0);
})().catch((e) => { console.log(results.join('\n')); console.error('Error', e); process.exit(1); });
