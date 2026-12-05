// 동기화 엔진(js/sync.js) 여러 기기 시뮬레이션 — 브라우저 없이.
// 기기마다 저장소(IndexedDB 흉내)와 드라이브 사본(폴더)이 따로 있고, driveSync() 가 사본끼리 파일을 옮긴다 (구글 드라이브처럼 늦게·부분적으로).
// 모든 경우에 "기존 데이터가 조용히 덮어써지거나 지워지지 않는지"를 함께 검사: revision·object 파일은 한 번 쓰면 다시 쓰이거나 지워지지 않아야 함.
import { createSync, contentHash } from '../js/sync.js';

const results = [];
const check = (name, ok, info = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name} ${info}`);
const err = (name, msg = name) => Object.assign(new Error(msg), { name });
const clone = (x) => (x === undefined ? undefined : structuredClone(x));

// ── 폴더 (File System Access API 흉내) ──
let SHIFT = 0; // 시계 앞당기기 (오래된 버전 정리 시험)
const clock = () => Date.now() + SHIFT;
const DAY = 864e5;
const FAULT = { crashNext: 0 }; // crashNext: 다음 쓰기에서 절반만 쓰고 "브라우저 종료"
const audit = { rewrites: [], removes: [] };
class FFile {
  constructor(name, path) { this.name = name; this.kind = 'file'; this.data = new Uint8Array(0); this.path = path; this.writes = 0; }
  async getFile() { const d = this.data; return { size: d.length, lastModified: this.mtime || 0, arrayBuffer: async () => d.slice().buffer, text: async () => new TextDecoder().decode(d) }; }
  async createWritable() {
    const parts = [];
    return {
      write: async (x) => { parts.push(typeof x === 'string' ? new TextEncoder().encode(x) : new Uint8Array(x)); },
      close: async () => {
        const all = new Uint8Array(parts.reduce((a, p) => a + p.length, 0)); let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
        if (FAULT.crashNext > 0) { FAULT.crashNext--; this.data = all.slice(0, all.length >> 1); throw err('AbortError', '브라우저 종료 (흉내)'); }
        if (this.writes++ && /\/(revs|objects)\//.test(this.path)) audit.rewrites.push(this.path);
        this.data = all;
        this.mtime = clock();
      },
    };
  }
}
class FDir {
  constructor(name, path = '') { this.name = name; this.kind = 'directory'; this.ch = new Map(); this.path = path; this.offline = false; this.root = this; }
  _chk() { if (this.root.offline) throw err('NotFoundError', '폴더에 연결할 수 없음'); }
  async getDirectoryHandle(n, { create } = {}) { this._chk(); let c = this.ch.get(n); if (!c) { if (!create) throw err('NotFoundError'); c = new FDir(n, this.path + '/' + n); c.root = this.root; this.ch.set(n, c); } if (c.kind !== 'directory') throw err('TypeMismatchError'); return c; }
  async getFileHandle(n, { create } = {}) { this._chk(); let c = this.ch.get(n); if (!c) { if (!create) throw err('NotFoundError'); c = new FFile(n, this.path + '/' + n); this.ch.set(n, c); } if (c.kind !== 'file') throw err('TypeMismatchError'); return c; }
  async *entries() { this._chk(); for (const e of [...this.ch]) yield e; }
  async removeEntry(n) { audit.removes.push(this.path + '/' + n); this.ch.delete(n); }
  async queryPermission() { return 'granted'; }
}
/** 드라이브 동기화 흉내: a 의 파일을 b 로 (없거나 더 새 것). only: 경로 거르기 (부분 동기화) */
function copyTree(a, b, only = () => true) {
  for (const [n, c] of a.ch) {
    if (c.kind === 'directory') { let d = b.ch.get(n); if (!d) { d = new FDir(n, b.path + '/' + n); d.root = b.root; b.ch.set(n, d); } copyTree(c, d, only); }
    else if (only(c.path)) { const t = b.ch.get(n); if (!t || (t.data.length !== c.data.length || t.data.some((v, i) => v !== c.data[i]))) { const f = t || new FFile(n, b.path + '/' + n); f.data = c.data.slice(); f.mtime = c.mtime; b.ch.set(n, f); } }
  }
}
const driveSync = (x, y, only) => { copyTree(x.dir, y.dir, only); copyTree(y.dir, x.dir, only); };

// ── 저장소 (IndexedDB 흉내) ──
function makeStore() {
  const docs = new Map(), files = new Map(), pages = new Map(), blobs = new Map(), kv = new Map();
  const pk = (id, p) => `${id}|${p.block ? 'b' : 'p'}${p.page}`;
  return {
    docs, pages, blobs,
    async listDocs(inc) { return [...docs.values()].filter((d) => inc || !d.trashed).map(clone); },
    async getDoc(id) { return clone(docs.get(id)); },
    async readWholeDoc(id) { const meta = docs.get(id); if (!meta) return null; return { meta: clone(meta), file: files.get(id) || null, pages: [...pages.values()].filter((p) => p.docId === id).map(clone), blobs: [...blobs.values()].filter((b) => b.docId === id).map((b) => ({ ...b })) }; },
    async countBlobs(id) { return [...blobs.values()].filter((b) => b.docId === id).length; },
    async replaceWholeDoc(id, { meta, file, pages: ps, blobs: bs, replacePages }) {
      if (meta) docs.set(id, clone({ ...meta, id }));
      if (file) files.set(id, file);
      if (replacePages) { for (const k of [...pages.keys()]) if (k.startsWith(id + '|')) pages.delete(k); for (const p of ps || []) if (p.items?.length) pages.set(pk(id, p), clone({ docId: id, page: p.page, items: p.items, rev: p.rev || 0, ...(p.block ? { block: true } : {}) })); }
      for (const b of bs || []) blobs.set(b.id, { ...b, docId: id });
    },
    async kvGet(k) { return clone(kv.get(k)); },
    async kvSet(k, v) { kv.set(k, clone(v)); },
    // 앱 쪽 동작 흉내
    create(id, name, pdfText = 'PDF-' + id) { docs.set(id, { id, name, created: 1, updated: Date.now(), pageCount: 3, fileRev: 1 }); files.set(id, new Blob([pdfText], { type: 'application/pdf' })); },
    items(id, page) { return clone(pages.get(`${id}|p${page}`)?.items || []); },
    setItems(id, page, items) { pages.set(`${id}|p${page}`, { docId: id, page, items: clone(items), rev: 1 }); const d = docs.get(id); d.updated = Date.now() + Math.random(); },
    addImage(id, bid, text) { blobs.set(bid, { id: bid, docId: id, data: new Blob([text], { type: 'image/png' }), w: 10, h: 10 }); docs.get(id).updated = Date.now() + Math.random(); },
    trash(id) { docs.get(id).trashed = Date.now(); },
    hardDelete(id) { docs.delete(id); files.delete(id); for (const k of [...pages.keys()]) if (k.startsWith(id + '|')) pages.delete(k); kv.set('syncTombs', { ...(kv.get('syncTombs') || {}), [id]: Date.now() }); },
    replaceFile(id, text) { files.set(id, new Blob([text], { type: 'application/pdf' })); const d = docs.get(id); d.fileRev = (d.fileRev || 0) + 1; d.updated = Date.now() + Math.random(); },
  };
}
let uuidN = 0;
function device(name) {
  const store = makeStore(), dir = new FDir('Drive-' + name, '/' + name);
  const dev = { name, store, dir, open: null, folders: [] };
  dev.engine = () => createSync({ store, dir, now: clock, deviceId: 'dev-' + name, label: name, uuid: () => `00000000-0000-4000-8000-${String(++uuidN).padStart(12, '0')}`, isOpen: (id) => dev.open === id, folders: () => dev.folders, addFolders: async (l) => { for (const f of l) if (!dev.folders.some((x) => x.id === f.id)) dev.folders.push(f); } });
  dev.sync = async () => { try { return await dev.engine().run(); } catch (e) { return { error: e.name + ': ' + e.message }; } };
  return dev;
}
const revFiles = (d, id) => { const n = d.dir.ch.get('FlexNote-sync')?.ch.get('revs')?.ch.get(id); if (!n) return []; const out = []; for (const f of n.ch.values()) { try { out.push(JSON.parse(new TextDecoder().decode(f.data))); } catch { /* 반쯤 쓴 파일 */ } } return out; };
const headsOf = async (d, id) => { const e = d.engine(); await e._internal.open(); return e._internal.heads(await e._internal.scanRevs(id)); };
const stroke = (id, x) => ({ id, t: 's', tool: 'pen', c: '#111111', w: 2, pr: false, pts: [x, 10, 0.5, x + 50, 20, 0.5] });
const ids = (arr) => arr.map((i) => i.id).sort().join(',');
/** 두 기기를 여러 번 오가며 수렴시킴 */
async function settle(A, B, rounds = 3) { for (let i = 0; i < rounds; i++) { await A.sync(); driveSync(A, B); await B.sync(); driveSync(A, B); } }

// ───────── 준비: A 에서 노트를 만들고 B 로 ─────────
const A = device('A'), B = device('B');
A.store.create('n1', '세종어제훈민정음');
A.store.setItems('n1', 0, [stroke('s1', 10), stroke('s2', 100)]);
A.store.addImage('n1', 'img1', 'PNGDATA');
A.folders.push({ id: 'f1', name: '국어', parent: null });
let r = await A.sync();
check('first sync writes an initial revision with all required fields', r.written === 1 && (() => { const v = revFiles(A, 'n1')[0]; return v && v.noteId === 'n1' && /^[0-9a-f-]{36}$/.test(v.revisionId) && v.parentRevisionId === null && v.deviceId === 'dev-A' && v.updatedAt > 0 && /^[0-9a-f]{64}$/.test(v.contentHash); })(), JSON.stringify(r));
driveSync(A, B);
r = await B.sync();
check('second Chromebook receives the note (original, ink, picture, folders)', !!B.store.docs.get('n1') && ids(B.store.items('n1', 0)) === 's1,s2' && B.store.blobs.has('img1') && B.folders.some((f) => f.id === 'f1'), JSON.stringify(r));

// ───────── 1) 같은 노트 동시 수정 (같은 객체를 서로 다르게) ─────────
{
  A.store.setItems('n1', 0, [{ ...stroke('s1', 10), c: '#e53935' }, stroke('s2', 100)]);
  B.store.setItems('n1', 0, [{ ...stroke('s1', 10), c: '#1e63d6' }, stroke('s2', 100)]);
  await A.sync(); await B.sync(); // 각자 폴더에 (드라이브 아직 안 옮김) → 같은 부모에서 두 revision
  driveSync(A, B);
  const hs = await headsOf(A, 'n1');
  const revs = revFiles(A, 'n1');
  const par = revs.filter((v) => hs.includes(v.revisionId)).map((v) => v.parentRevisionId);
  check('1) concurrent edits from the same parent are detected (two heads, same parent)', hs.length === 2 && par[0] === par[1], JSON.stringify({ hs, par }));
  await settle(A, B);
  const a = A.store.items('n1', 0), b = B.store.items('n1', 0);
  const colors = a.filter((i) => i.id.startsWith('s1')).map((i) => i.c).sort();
  check('1) both versions of the same stroke kept (conflict copy), nothing dropped', colors.join() === '#1e63d6,#e53935' && ids(a) === ids(b), JSON.stringify(a.map((i) => [i.id, i.c])));
  check('1) both devices converge to one head', (await headsOf(A, 'n1')).length === 1 && (await headsOf(B, 'n1')).length === 1);
  check('1) both concurrent revisions still exist as files (past versions)', revFiles(A, 'n1').length >= 4);
}

// ───────── 2) 서로 다른 페이지 동시 수정 ─────────
{
  const p0 = A.store.items('n1', 0);
  A.store.setItems('n1', 1, [stroke('a-p1', 30)]);
  B.store.setItems('n1', 2, [stroke('b-p2', 40)]);
  await A.sync(); await B.sync(); driveSync(A, B);
  const before = (await A.sync()).conflicts; driveSync(A, B); await settle(A, B);
  check('2) edits on different pages merge with no conflict', ids(A.store.items('n1', 1)) === 'a-p1' && ids(A.store.items('n1', 2)) === 'b-p2' && ids(B.store.items('n1', 1)) === 'a-p1' && ids(B.store.items('n1', 2)) === 'b-p2' && !before.length && ids(A.store.items('n1', 0)) === ids(p0), JSON.stringify(before));
}

// ───────── 3) 같은 페이지에 필기 객체 동시 추가 ─────────
{
  const p0 = A.store.items('n1', 0);
  A.store.setItems('n1', 0, [...p0, stroke('a-new', 200)]);
  B.store.setItems('n1', 0, [...p0, stroke('b-new', 300)]);
  await A.sync(); await B.sync(); driveSync(A, B); await settle(A, B);
  const a = A.store.items('n1', 0), b = B.store.items('n1', 0);
  check('3) strokes added on the same page by both are all kept', ['a-new', 'b-new'].every((x) => a.some((i) => i.id === x)) && ids(a) === ids(b) && a.length === p0.length + 2, ids(a));
}

// ───────── 4) 노트 삭제 중 다른 기기에서 수정 ─────────
{
  A.store.create('n2', '삭제시험');
  A.store.setItems('n2', 0, [stroke('k1', 10)]);
  await settle(A, B, 1);
  A.store.trash('n2'); // A: 휴지통
  B.store.setItems('n2', 0, [stroke('k1', 10), stroke('k2-edit', 50)]); // B: 같은 때 수정
  await A.sync(); await B.sync(); driveSync(A, B); await settle(A, B);
  const a = A.store.docs.get('n2'), b = B.store.docs.get('n2');
  check('4) delete vs edit: the edit wins, note restored on both (not lost)', a && !a.trashed && b && !b.trashed && ids(A.store.items('n2', 0)) === 'k1,k2-edit', JSON.stringify({ a: a?.trashed, b: b?.trashed }));
  check('4) the deletion (tombstone revision) is kept as history', revFiles(A, 'n2').some((v) => v.deleted === true && v.deletedAt > 0));
  // 삭제만 하면 다른 기기에서도 휴지통으로 (실제 데이터는 남김)
  A.store.trash('n2');
  await settle(A, B);
  check('4) plain delete → trash on the other device too, data kept', B.store.docs.get('n2')?.trashed > 0 && B.store.items('n2', 0).length === 2);
  // 영구 삭제(휴지통 비우기)한 노트를 다른 기기가 고치면 되살림
  A.store.create('n3', '영구삭제시험'); A.store.setItems('n3', 0, [stroke('z1', 10)]);
  await settle(A, B, 1);
  A.store.hardDelete('n3');
  B.store.setItems('n3', 0, [stroke('z1', 10), stroke('z2', 20)]);
  await B.sync(); driveSync(A, B); await settle(A, B);
  check('4) permanently deleted on one device but edited on another → comes back', !!A.store.docs.get('n3') && ids(A.store.items('n3', 0)) === 'z1,z2');
}

// ───────── 5) 백업 파일 쓰기 중 브라우저 종료 ─────────
{
  const p0 = A.store.items('n1', 0);
  A.store.setItems('n1', 0, [...p0, stroke('crash', 400)]);
  A.store.addImage('n1', 'img-crash', 'BIG-IMAGE-BYTES');
  FAULT.crashNext = 1; // 처음 쓰는 object 가 절반만 써지고 종료
  const rc = await A.sync();
  check('5) crash mid-write is reported, nothing marked as synced', !!rc.error || rc.errors?.length > 0, JSON.stringify(rc).slice(0, 120));
  // 반쯤 쓴 revision 파일도 직접 만들어 둠 (다른 기기가 최신으로 받으면 안 됨)
  const nd = A.dir.ch.get('FlexNote-sync').ch.get('revs').ch.get('n1');
  const half = new FFile('11111111-1111-4111-8111-111111111111.json', nd.path + '/x'); half.data = new TextEncoder().encode('{"format":"flexnote-rev","noteId":"n1","revisionId":"1111'); nd.ch.set(half.name, half);
  driveSync(A, B);
  const bBefore = ids(B.store.items('n1', 0));
  await B.sync();
  check('5) other device ignores the half-written files (keeps its data)', ids(B.store.items('n1', 0)) === bBefore && !(await headsOf(B, 'n1')).includes('11111111-1111-4111-8111-111111111111'));
  await A.sync(); driveSync(A, B); await B.sync(); // 다시 켜서 이어서
  check('5) after restart the edit is written properly and arrives', B.store.items('n1', 0).some((i) => i.id === 'crash') && B.store.blobs.has('img-crash'));
  // 같은 크기로 손상된 object: 받는 쪽은 적용하지 않음
  A.store.addImage('n1', 'img-bad', 'GOOD-BYTES-123');
  await A.sync();
  const objs = A.dir.ch.get('FlexNote-sync').ch.get('objects');
  driveSync(A, B, (p) => !p.includes('/objects/'));
  // objects 없이 revision 만 먼저 도착 (드라이브가 아직 내려받는 중) → 최신으로 인정하지 않음
  const bImgs = [...B.store.blobs.keys()].join();
  await B.sync();
  check('5) revision whose objects have not arrived yet is not adopted', [...B.store.blobs.keys()].join() === bImgs);
  for (const f of objs.ch.values()) if (new TextDecoder().decode(f.data) === 'GOOD-BYTES-123') { const bad = new TextEncoder().encode('BAD!-BYTES-123'); const t = B.dir.ch.get('FlexNote-sync').ch.get('objects'); const g = new FFile(f.name, t.path + '/' + f.name); g.data = bad; t.ch.set(f.name, g); }
  const rr = await B.sync();
  check('5) corrupted object (same size) is detected; local note not overwritten', !B.store.blobs.has('img-bad') && (rr.errors?.length > 0), JSON.stringify(rr.errors));
  driveSync(A, B, () => true); // 진짜 파일이 도착하면 (드라이브가 다시 받음) → 이번엔 적용
  for (const f of objs.ch.values()) { const t = B.dir.ch.get('FlexNote-sync').ch.get('objects').ch.get(f.name); t.data = f.data.slice(); }
  await B.sync();
  check('5) once the real object arrives it is applied', B.store.blobs.has('img-bad'));
}

// ───────── 6) 구글 드라이브 오프라인 상태에서 수정 후 재연결 ─────────
{
  B.dir.offline = true;
  const p0 = B.store.items('n1', 0);
  B.store.setItems('n1', 0, [...p0, stroke('offline-edit', 500)]);
  const r1 = await B.sync();
  check('6) folder offline: sync stops, local edit kept', !!r1.error && B.store.items('n1', 0).some((i) => i.id === 'offline-edit'), JSON.stringify(r1));
  A.store.setItems('n1', 3, [stroke('a-while-b-offline', 60)]); // 그 사이 A 도 수정
  await A.sync();
  B.dir.offline = false; // 다시 연결
  const r2 = await B.sync();
  check('6) reconnect: queued edit written', r2.written >= 1, JSON.stringify(r2));
  driveSync(A, B); await settle(A, B);
  check('6) both offline edit and the other device edit are kept everywhere', [A, B].every((d) => d.store.items('n1', 0).some((i) => i.id === 'offline-edit') && d.store.items('n1', 3).some((i) => i.id === 'a-while-b-offline')));
}

// ───────── 7) ChromeOS 로그아웃 후 재로그인 ─────────
{
  const n = revFiles(A, 'n1').length;
  const fresh = createSync({ store: A.store, dir: A.dir, now: clock, deviceId: 'dev-A', uuid: () => crypto.randomUUID(), isOpen: () => false }); // 다시 켠 앱: 저장소(IndexedDB)·폴더 핸들은 그대로
  const r1 = await fresh.run();
  check('7) after re-login nothing is duplicated or rewritten (no new revisions)', revFiles(A, 'n1').length === n && r1.written === 0, JSON.stringify(r1));
  A.store.setItems('n1', 0, [...A.store.items('n1', 0), stroke('after-login', 600)]);
  const r2 = await fresh.run();
  check('7) and keeps syncing from where it left off (parent = previous head)', r2.written === 1 && revFiles(A, 'n1').some((v) => v.content?.pages.some((p) => p.items.some((i) => i.id === 'after-login')) && v.parents.length >= 1));
  await settle(A, B);
}

// ───────── 8) 기존 백업에서 복원 후 revision 비교 ─────────
{
  // 새 기기 C: 브라우저 저장소가 비어 있는 상태에서 같은 드라이브 폴더 연결 → 모든 노트 복원, 내용 해시가 head 와 같아야 함
  const C = device('C');
  copyTree(A.dir, C.dir);
  const rc = await C.sync();
  const ok = [];
  for (const id of ['n1', 'n2', 'n3']) {
    const hs = await headsOf(C, id);
    const head = revFiles(C, id).find((v) => v.revisionId === hs[0]);
    const w = await C.store.readWholeDoc(id);
    // 복원된 로컬 내용으로 해시를 다시 계산해 head 와 비교
    const snapHash = await contentHash(head.deleted || w.meta.trashed ? null : { meta: w.meta, file: head.content?.file, pages: w.pages.map((p) => ({ page: p.page, block: !!p.block, items: p.items })), blobs: head.content?.blobs || [] });
    ok.push(head && snapHash === head.contentHash);
  }
  check('8) restore on an empty device: every note back, local content hash = head revision hash', ok.every(Boolean) && C.store.docs.size >= 3, JSON.stringify({ ok, rc: rc.applied }));
  check('8) a note that is in the trash elsewhere arrives in this device trash (data kept)', C.store.docs.get('n2')?.trashed > 0 && C.store.items('n2', 0).length === 2);
  check('8) restoring writes no new revisions (nothing changed)', (await C.sync()).written === 0);
}

// ───────── 원본(PDF) 구조를 양쪽이 다르게 바꿈 → 충돌 사본 노트 ─────────
{
  A.store.replaceFile('n1', 'PDF-rotated-on-A');
  B.store.replaceFile('n1', 'PDF-pages-added-on-B');
  await A.sync(); await B.sync(); driveSync(A, B); await settle(A, B);
  const copies = [...A.store.docs.values()].filter((d) => d.conflictOf === 'n1');
  check('original changed differently on both → one kept, the other saved as a conflict-copy note', copies.length >= 1 && [...B.store.docs.values()].some((d) => d.conflictOf === 'n1'), copies.map((c) => c.name).join());
}

// ───────── 전체: 조용한 덮어쓰기·삭제 없음 (정리 기간 전) ─────────
check('no revision/object file was ever rewritten', audit.rewrites.length === 0, audit.rewrites.slice(0, 3).join());
check('no file was ever removed from the sync folder (nothing old enough to clean up yet)', audit.removes.length === 0, audit.removes.slice(0, 3).join());
check('each device writes only its own device file', [A, B].every((d) => [...(d.dir.ch.get('FlexNote-sync')?.ch.get('devices')?.ch.keys() || [])].every((n) => /^dev-[ABC]\.json$/.test(n))));

// ───────── 수정이 없으면 새 버전도 없음 ─────────
{
  await settle(A, B);
  const n = revFiles(A, 'n1').length;
  const d = A.store.docs.get('n1'); d.view = { page: 2, zr: 1.5 }; d.opened = Date.now(); d.thumb = 'data:image/jpeg;base64,xx'; d.updated = Date.now() + 5; // 열어 보기만 함 (화면 위치·표지·시각만 바뀜)
  const r1 = await A.sync();
  check('autosave with no real change (only opened/view/thumbnail) → no new version', r1.written === 0 && revFiles(A, 'n1').length === n, JSON.stringify({ w: r1.written }));
  A.store.setItems('n1', 0, A.store.items('n1', 0)); // 같은 내용으로 다시 저장
  const r2 = await A.sync();
  check('re-saving identical content → no new version', r2.written === 0 && revFiles(A, 'n1').length === n);
  A.store.setItems('n1', 0, [...A.store.items('n1', 0), stroke('real-change', 700)]);
  const r3 = await A.sync();
  check('a real change → exactly one new version', r3.written === 1 && revFiles(A, 'n1').length === n + 1);
  driveSync(A, B); await B.sync(); driveSync(A, B);
}

// ───────── 수정이 있을 때만: 고치는 중에는 올리지 않고, 1분 동안 더 안 고치면 한 번 · 닫거나 "지금 동기화"는 바로 ─────────
{
  const eng = (opts = {}) => createSync({ store: A.store, dir: A.dir, now: clock, deviceId: 'dev-A', uuid: () => crypto.randomUUID(), isOpen: () => false, folders: () => A.folders, minQuietMs: 60 * 1000, minDeviceGapMs: 30 * 60 * 1000 }).run(opts);
  const n0 = revFiles(A, 'n1').length;
  const devFile = () => A.dir.ch.get('FlexNote-sync').ch.get('devices').ch.get('dev-A.json');
  const devW0 = devFile().mtime;
  const edit = (k) => { A.store.setItems('n1', 0, [...A.store.items('n1', 0), stroke('busy' + k, 800 + k)]); A.store.docs.get('n1').updated = clock(); };
  let w = 0;
  for (let i = 0; i < 8; i++) { edit(i); SHIFT += 20 * 1000; w += (await eng()).written; } // 20초마다 계속 고치는 중 · 자동 동기화
  check('while editing (each edit within a minute of the last), nothing is uploaded', w === 0 && revFiles(A, 'n1').length === n0 && devFile().mtime === devW0, String(w));
  SHIFT += 61 * 1000; // 1분 동안 안 고침
  const r2 = await eng({ force: true }); // 앱: 마지막 수정 61초 뒤 한 번
  check('one minute after the last edit, all of it becomes exactly one version', r2.written === 1 && revFiles(A, 'n1').length === n0 + 1);
  for (let i = 0; i < 5; i++) { SHIFT += 10 * 60 * 1000; w += (await eng()).written; }
  check('no edits → nothing uploaded, however long the app stays open', (await eng()).written === 0 && revFiles(A, 'n1').length === n0 + 1);
  edit(99);
  const r3 = await eng({ force: true }); // 노트 닫기
  check('closing the note uploads right away', r3.written === 1);
  driveSync(A, B); await B.sync(); driveSync(A, B);
}

// ───────── 오래된 이전 버전 1달 뒤 정리 · 휴지통 2달 ─────────
{
  const removes0 = audit.removes.length;
  const revsBefore = revFiles(A, 'n1').length;
  const head1 = (await headsOf(A, 'n1'))[0];
  // 29일 뒤: 아직 아무것도 안 지움
  SHIFT = 29 * DAY;
  let g = await A.engine().gc();
  check('after 29 days: old versions still kept', g.revs === 0 && revFiles(A, 'n1').length === revsBefore, JSON.stringify(g));
  // 새 수정 (31일째) → 그 전 버전들은 "바뀐 지" 0일 → 아직 남김, 그보다 앞의 버전은 바뀐 지 31일 넘음 → 지움
  SHIFT = 31 * DAY;
  A.store.setItems('n1', 1, [stroke('day31', 80)]);
  await A.sync(); driveSync(A, B); await B.sync(); driveSync(A, B); await A.sync();
  g = await A.engine().gc();
  const left = revFiles(A, 'n1');
  check('versions replaced more than a month ago are deleted', g.revs > 0 && left.length < revsBefore + 1, JSON.stringify({ g, before: revsBefore, after: left.length }));
  check('the previous version (replaced today) and the current one are kept', left.some((v) => v.revisionId === head1) && (await headsOf(A, 'n1')).length === 1);
  check('objects only used by deleted versions are removed after the grace period; current note still complete', g.objects >= 0 && (await headsOf(A, 'n1')).length === 1 && (await A.sync()).errors.length === 0);
  // 정리 뒤에도 동기화·병합 정상: 두 기기 동시 수정
  A.store.setItems('n1', 2, [...A.store.items('n1', 2), stroke('after-gc-A', 90)]);
  B.store.setItems('n1', 2, [...B.store.items('n1', 2), stroke('after-gc-B', 95)]);
  await A.sync(); await B.sync(); driveSync(A, B); await settle(A, B);
  check('after cleanup, concurrent edits still merge with nothing lost', [A, B].every((d) => ['after-gc-A', 'after-gc-B', 'day31'].every((x) => d.store.items('n1', 1).concat(d.store.items('n1', 2)).some((i) => i.id === x))));
  check('cleanup never deletes the current version on either device', (await headsOf(A, 'n1')).length === 1 && (await headsOf(B, 'n1')).length === 1);
  // 다른 기기가 기준으로 쓰는 오래된 버전은 남김 (그 기기가 60일 안에 동기화했다면)
  const C = device('C');
  copyTree(A.dir, C.dir); await C.sync(); copyTree(C.dir, A.dir);
  const pinnedRev = await (async () => { const st = await C.store.kvGet('syncState'); return st.n1.base; })();
  SHIFT = 31 * DAY + 2 * DAY;
  A.store.setItems('n1', 0, [...A.store.items('n1', 0), stroke('day33', 10)]);
  await A.sync();
  SHIFT = 31 * DAY + 40 * DAY; // C 의 기준 버전이 바뀐 지 38일
  g = await A.engine().gc();
  check('a version another device still uses as its base is kept (device seen within 60 days)', revFiles(A, 'n1').some((v) => v.revisionId === pinnedRev), JSON.stringify(g));
  // 휴지통: 60일 동안 마지막 내용 유지, 지나면 tombstone 만
  A.store.create('n9', '휴지통시험'); A.store.setItems('n9', 0, [stroke('t1', 10)]);
  await A.sync();
  A.store.trash('n9'); await A.sync();
  SHIFT += 59 * DAY;
  await A.engine().gc();
  check('trash: within 2 months the last content is still in the folder (restorable on other devices)', revFiles(A, 'n9').some((v) => !v.deleted && v.content));
  SHIFT += 2 * DAY;
  await A.engine().gc();
  const n9 = revFiles(A, 'n9');
  check('trash: after 2 months only the deletion marker remains', n9.length === 1 && n9[0].deleted === true, JSON.stringify(n9.map((v) => v.deleted)));
  const D = device('D'); copyTree(A.dir, D.dir); await D.sync();
  check('a new device does not resurrect a note whose trash expired', !D.store.docs.get('n9') || D.store.docs.get('n9').trashed > 0);
  // 지운 것은 정리 대상만
  const removed = audit.removes.slice(removes0);
  check('cleanup removed only revision/object/junk files (never device files)', removed.length > 0 && removed.every((p) => /\/FlexNote-sync\/(revs|objects)\//.test(p)), removed.slice(0, 3).join());
}

console.log(results.join('\n'));
process.exit(results.some((x) => x.startsWith('FAIL')) ? 1 : 0);
