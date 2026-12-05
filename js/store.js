// IndexedDB 저장소
// docs : 문서 메타데이터 {id, name, size, pageCount, created, updated, opened, view, thumb}
//         kind: 없음(PDF 노트) | 'canvas'(무한 캔버스) | 'scroll'(무한 스크롤) — 뒤의 둘은 files 에 PDF 가 없고
//         bg(배경 무늬)·size(스크롤 폭) 를 가진다. 필기는 pages 에 블록 레코드(page < 0)로 저장 (block-manager.js)
//         'typing'(타이핑형 노트): files 에 문서 본문(ProseMirror JSON, application/json Blob), page(쪽 설정).
//         필기 주석은 PDF 노트처럼 pages 에 쪽별로. noteType: 'handwriting' | 'typing' (없으면 필기형)
// files: PDF 원본 {id, data: Blob}
// pages: 페이지별 필기 {docId, page, items, rev, saved}  (키: [docId, page])
// kv   : 기타 {k, v}  (예: lastDoc)
// blobs: 첨부 그림 {id, docId, data: Blob, w, h}  (필기 레코드에는 id 만 저장 → 자동 저장이 가볍다)

const DB_NAME = 'flexnote';
const DB_VERSION = 2; // 2: blobs 스토어 추가 (기존 데이터 유지)
let dbPromise = null;

function req2p(req) {
  return new Promise((res, rej) => {
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}
function tx2p(tx) {
  return new Promise((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error || new Error('transaction error'));
    tx.onabort = () => rej(tx.error || new Error('transaction aborted'));
  });
}

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) { reject(new Error('이 브라우저는 IndexedDB를 지원하지 않습니다.')); return; }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('docs')) db.createObjectStore('docs', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('pages')) {
        const s = db.createObjectStore('pages', { keyPath: ['docId', 'page'] });
        s.createIndex('byDoc', 'docId');
      }
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv', { keyPath: 'k' });
      if (!db.objectStoreNames.contains('blobs')) {
        const b = db.createObjectStore('blobs', { keyPath: 'id' });
        b.createIndex('byDoc', 'docId');
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbPromise = null; };
      db.onclose = () => { dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => { dbPromise = null; reject(req.error); };
    req.onblocked = () => console.warn('IndexedDB open blocked');
  });
  return dbPromise;
}

async function store(names, mode = 'readonly') {
  const db = await openDB();
  return db.transaction(names, mode);
}

/** 노트 목록. 휴지통(trashed)은 빼고 (includeTrashed 면 포함) */
export async function listDocs(includeTrashed = false) {
  const tx = await store('docs');
  const all = (await req2p(tx.objectStore('docs').getAll())).filter((d) => includeTrashed || !d.trashed);
  return all.sort((a, b) => (b.opened || b.updated || 0) - (a.opened || a.updated || 0));
}

export async function getDoc(id) {
  const tx = await store('docs');
  return req2p(tx.objectStore('docs').get(id));
}

export async function putDoc(doc) {
  const tx = await store('docs', 'readwrite');
  tx.objectStore('docs').put(doc);
  return tx2p(tx);
}

/** 문서 메타 일부만 갱신 (다른 필드는 보존) */
export async function patchDoc(id, patch) {
  const tx = await store('docs', 'readwrite');
  const s = tx.objectStore('docs');
  const cur = await req2p(s.get(id));
  if (cur) s.put({ ...cur, ...patch });
  return tx2p(tx);
}

/** PDF 원본과 메타데이터를 하나의 트랜잭션으로 저장 (둘 중 하나만 남는 상황 방지) */
export async function addDocWithFile(doc, blob) {
  const tx = await store(['docs', 'files'], 'readwrite');
  tx.objectStore('files').put({ id: doc.id, data: blob });
  tx.objectStore('docs').put(doc);
  return tx2p(tx);
}

/** 원본(파일) 내용만 바꾸기: 타이핑형 노트의 문서 본문(JSON) 자동 저장 */
export async function putFile(id, blob, docPatch) {
  const tx = await store(['files', 'docs'], 'readwrite');
  tx.objectStore('files').put({ id, data: blob });
  const ds = tx.objectStore('docs');
  const cur = await req2p(ds.get(id));
  if (cur) ds.put({ ...cur, ...(docPatch || {}), updated: Date.now(), fileRev: (cur.fileRev || 0) + 1 }); // fileRev: 원본이 바뀐 횟수 (동기화가 원본 해시를 다시 계산할 때만)
  return tx2p(tx);
}

export async function getFile(id) {
  const tx = await store('files');
  const rec = await req2p(tx.objectStore('files').get(id));
  return rec ? rec.data : null;
}

export async function loadPages(docId) {
  const tx = await store('pages');
  const idx = tx.objectStore('pages').index('byDoc');
  return req2p(idx.getAll(IDBKeyRange.only(docId)));
}

/** 변경된 페이지들을 한 번에 저장. records: [{docId, page, items, rev}] */
export async function savePages(docId, records, docPatch) {
  const tx = await store(['pages', 'docs'], 'readwrite');
  const ps = tx.objectStore('pages');
  const t = Date.now();
  for (const r of records) {
    if (r.items.length === 0) ps.delete([docId, r.page]);
    else ps.put({ docId, page: r.page, items: r.items, rev: r.rev, saved: t, v: 1 });
  }
  const ds = tx.objectStore('docs');
  const cur = await req2p(ds.get(docId));
  if (cur) ds.put({ ...cur, ...(docPatch || {}), updated: t });
  return tx2p(tx);
}

/** 무한 캔버스·스크롤 문서의 블록 저장: 바뀐 블록만 쓰고 줄어든 뒤쪽 블록은 지운다 (block-manager.js) */
export async function saveBlocks(docId, put, del) {
  const tx = await store(['pages', 'docs'], 'readwrite');
  const ps = tx.objectStore('pages');
  const t = Date.now();
  for (const r of put) ps.put({ docId, page: r.page, items: r.items, rev: 0, saved: t, v: 1, block: true });
  for (const page of del) ps.delete([docId, page]);
  const ds = tx.objectStore('docs');
  const cur = await req2p(ds.get(docId));
  if (cur) ds.put({ ...cur, updated: t });
  return tx2p(tx);
}

/** PDF 원본 없이 문서 만들기 (무한 캔버스·무한 스크롤) */
export async function addSurfaceDoc(doc) {
  const tx = await store('docs', 'readwrite');
  tx.objectStore('docs').put(doc);
  return tx2p(tx);
}

/**
 * 페이지 구조 변경(추가/삭제) 저장: PDF 원본 교체 + 필기 레코드 전체 재작성 + 메타 갱신을 한 트랜잭션으로.
 * 중간에 실패하면 아무것도 바뀌지 않는다 (PDF 와 필기 페이지 번호가 어긋나는 일 방지).
 */
export async function replaceDocStructure(docId, blob, records, docPatch) {
  const tx = await store(['docs', 'files', 'pages'], 'readwrite');
  tx.objectStore('files').put({ id: docId, data: blob });
  const ps = tx.objectStore('pages');
  const keys = await req2p(ps.index('byDoc').getAllKeys(IDBKeyRange.only(docId)));
  for (const k of keys) ps.delete(k);
  const t = Date.now();
  for (const r of records) if (r.items.length) ps.put({ docId, page: r.page, items: r.items, rev: r.rev, saved: t, v: 1 });
  const ds = tx.objectStore('docs');
  const cur = await req2p(ds.get(docId));
  if (cur) ds.put({ ...cur, ...docPatch, updated: t, fileRev: (cur.fileRev || 0) + 1 });
  return tx2p(tx);
}

export async function putBlob(rec) {
  const tx = await store('blobs', 'readwrite');
  tx.objectStore('blobs').put(rec);
  return tx2p(tx);
}

/** 문서의 첨부 목록 (kind: 'audio' 등). Blob 내용은 필요할 때만 읽힌다 */
export async function listBlobs(docId, kind) {
  const tx = await store('blobs');
  const all = await req2p(tx.objectStore('blobs').index('byDoc').getAll(IDBKeyRange.only(docId)));
  return all.filter((r) => !kind || r.kind === kind);
}

export async function deleteBlob(id) {
  const tx = await store('blobs', 'readwrite');
  tx.objectStore('blobs').delete(id);
  return tx2p(tx);
}

export async function getBlob(id) {
  const tx = await store('blobs');
  return req2p(tx.objectStore('blobs').get(id));
}

/**
 * 노트 사본 만들기: 메타·PDF·필기·첨부(그림·녹음)를 한 트랜잭션으로 복사한다.
 * 첨부는 새 id 로 복사하고 필기 안의 참조(그림 blob, 녹음 rt.rec)도 새 id 로 바꾼다 (원본을 지워도 사본이 멀쩡하도록).
 * newBlobId(rec) → 새 첨부 id. 원본이 없으면 null.
 */
export async function duplicateDoc(id, newId, name, newBlobId) {
  const tx = await store(['docs', 'files', 'pages', 'blobs'], 'readwrite');
  const ds = tx.objectStore('docs'), fs = tx.objectStore('files'), ps = tx.objectStore('pages'), bs = tx.objectStore('blobs');
  const meta = await req2p(ds.get(id));
  const file = await req2p(fs.get(id));
  if (!meta || (!file && !meta.kind)) { tx.abort(); return null; } // 무한 캔버스·스크롤 문서는 PDF 원본이 없음
  const pages = await req2p(ps.index('byDoc').getAll(IDBKeyRange.only(id)));
  const blobs = await req2p(bs.index('byDoc').getAll(IDBKeyRange.only(id)));
  const map = new Map(blobs.map((b) => [b.id, newBlobId(b)]));
  const t = Date.now();
  const source = meta.source?.blob && map.has(meta.source.blob) ? { ...meta.source, blob: map.get(meta.source.blob) } : meta.source; // 가져온 원본(Word·한글) 첨부도 사본 쪽으로
  ds.put({ ...meta, id: newId, name, created: t, updated: t, opened: 0, ...(source ? { source } : {}) });
  if (file) fs.put({ ...file, id: newId });
  for (const b of blobs) bs.put({ ...b, id: map.get(b.id), docId: newId });
  for (const p of pages) {
    const items = p.items.map((it) => {
      let out = it;
      if (it.blob && map.has(it.blob)) out = { ...out, blob: map.get(it.blob) };
      if (it.rt?.rec && map.has(it.rt.rec)) out = { ...out, rt: { ...it.rt, rec: map.get(it.rt.rec) } };
      return out;
    });
    ps.put({ ...p, docId: newId, items });
  }
  await tx2p(tx);
  return newId;
}

/** 노트 하나를 통째로 읽기 (자동 백업): 메타·원본·필기 레코드·첨부(그림·녹음 등)를 한 트랜잭션에서 */
export async function readWholeDoc(id) {
  const tx = await store(['docs', 'files', 'pages', 'blobs']);
  const meta = await req2p(tx.objectStore('docs').get(id));
  if (!meta) return null;
  const file = await req2p(tx.objectStore('files').get(id));
  const pages = await req2p(tx.objectStore('pages').index('byDoc').getAll(IDBKeyRange.only(id)));
  const blobs = await req2p(tx.objectStore('blobs').index('byDoc').getAll(IDBKeyRange.only(id)));
  return { meta, file: file ? file.data : null, pages, blobs };
}

/** 첨부 개수만 (자동 백업: 바뀐 노트 찾기) */
export async function countBlobs(docId) {
  const tx = await store('blobs');
  return req2p(tx.objectStore('blobs').index('byDoc').count(IDBKeyRange.only(docId)));
}

/** 백업에서 노트 하나를 통째로 되살리기 (한 트랜잭션: 중간에 실패하면 아무것도 남지 않음) */
export async function writeWholeDoc({ meta, file, pages, blobs }) {
  const tx = await store(['docs', 'files', 'pages', 'blobs'], 'readwrite');
  tx.objectStore('docs').put(meta);
  if (file) tx.objectStore('files').put({ id: meta.id, data: file });
  for (const p of pages) tx.objectStore('pages').put({ ...p, docId: meta.id });
  for (const b of blobs) tx.objectStore('blobs').put({ ...b, docId: meta.id });
  return tx2p(tx);
}

/**
 * 동기화로 받은 노트 내용을 통째로 반영 (한 트랜잭션). file 이 없으면 원본은 그대로, blobs 는 새로 받은 것만(있던 첨부는 지우지 않음).
 * replacePages: 그 노트의 필기 레코드를 모두 받은 것으로 바꿈
 */
export async function replaceWholeDoc(id, { meta, file, pages, blobs, replacePages }) {
  const tx = await store(['docs', 'files', 'pages', 'blobs'], 'readwrite');
  if (meta) tx.objectStore('docs').put({ ...meta, id });
  if (file) tx.objectStore('files').put({ id, data: file });
  if (replacePages) {
    const ps = tx.objectStore('pages');
    const keys = await req2p(ps.index('byDoc').getAllKeys(IDBKeyRange.only(id)));
    for (const k of keys) ps.delete(k);
    const t = Date.now();
    for (const p of pages || []) if (p.items?.length) ps.put({ docId: id, page: p.page, items: p.items, rev: p.rev || 0, saved: t, v: 1, ...(p.block ? { block: true } : {}) });
  }
  for (const b of blobs || []) tx.objectStore('blobs').put({ ...b, docId: id });
  return tx2p(tx);
}

/** 휴지통으로 (실제 데이터는 남김). 동기화되면 다른 기기에서도 휴지통으로 */
export async function trashDoc(id) { return patchDoc(id, { trashed: Date.now() }); }
export async function untrashDoc(id) {
  const tx = await store('docs', 'readwrite');
  const s = tx.objectStore('docs');
  const cur = await req2p(s.get(id));
  if (cur) { const { trashed, ...rest } = cur; s.put({ ...rest, updated: Date.now() }); }
  return tx2p(tx);
}
export async function listTrash() { return (await listDocs(true)).filter((d) => d.trashed).sort((a, b) => b.trashed - a.trashed); }

export async function deleteDoc(id) {
  const tx = await store(['docs', 'files', 'pages', 'kv', 'blobs'], 'readwrite');
  const bkeys = await req2p(tx.objectStore('blobs').index('byDoc').getAllKeys(IDBKeyRange.only(id)));
  for (const k of bkeys) tx.objectStore('blobs').delete(k);
  tx.objectStore('docs').delete(id);
  tx.objectStore('files').delete(id);
  const idx = tx.objectStore('pages').index('byDoc');
  const keys = await req2p(idx.getAllKeys(IDBKeyRange.only(id)));
  for (const k of keys) tx.objectStore('pages').delete(k);
  const last = await req2p(tx.objectStore('kv').get('lastDoc'));
  if (last && last.v === id) tx.objectStore('kv').delete('lastDoc');
  return tx2p(tx);
}

export async function kvGet(k) {
  const tx = await store('kv');
  const r = await req2p(tx.objectStore('kv').get(k));
  return r ? r.v : undefined;
}
export async function kvSet(k, v) {
  const tx = await store('kv', 'readwrite');
  tx.objectStore('kv').put({ k, v });
  return tx2p(tx);
}
export async function kvDel(k) {
  const tx = await store('kv', 'readwrite');
  tx.objectStore('kv').delete(k);
  return tx2p(tx);
}

export async function storageInfo() {
  const out = { usage: NaN, quota: NaN, persisted: null };
  try {
    if (navigator.storage?.estimate) Object.assign(out, await navigator.storage.estimate());
    if (navigator.storage?.persisted) out.persisted = await navigator.storage.persisted();
  } catch { /* 지원 안 함 */ }
  return out;
}

export async function requestPersist() {
  try {
    if (navigator.storage?.persist) return await navigator.storage.persist();
  } catch { /* 무시 */ }
  return false;
}

export function describeError(err) {
  const name = err?.name || '';
  if (name === 'QuotaExceededError') return '저장 공간이 부족합니다';
  if (name === 'InvalidStateError') return '저장소 연결이 끊어졌습니다';
  if (name === 'UnknownError') return '브라우저 저장소 오류';
  return err?.message || String(err);
}
