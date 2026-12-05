// 여러 크롬북 동기화 (revision 기반). 사용자가 고른 폴더(크롬북 내 파일·구글 드라이브) 안의 FlexNote-sync/ 에:
//
//   revs/<noteId>/<revisionId>.json   불변 revision. 한 번 쓰면 고치지도 지우지도 않음 (과거 버전으로 계속 남음)
//                                      {format, noteId, revisionId(UUID), parents[], parentRevisionId, deviceId,
//                                       updatedAt, contentHash, deleted(tombstone), deletedAt, content}
//   objects/<sha256>                   원본(PDF·Word 본문·한글)·첨부(그림·녹음) 바이트. 내용 주소라 여러 revision 이 같이 씀
//   devices/<deviceId>.json            기기마다 자기 파일만 씀 (여러 기기가 같은 파일을 덮어쓰지 않음).
//                                      아는 head·폴더 목록 — 언제든 다시 만들 수 있는 인덱스일 뿐, 정답은 revs/ 를 훑은 결과
//
// 원칙: 무엇도 조용히 덮어쓰거나 지우지 않는다. 지우는 곳은 오래된 이전 버전 정리(gc) 하나뿐:
//   - 다른 버전으로 바뀐 지 KEEP_DAYS(30일) 지난 이전 revision. 단 현재 head, 이 기기·최근(60일 안) 다른 기기가 기준으로 쓰는 revision,
//     아직 합치지 않은 동시 수정(head 여럿)이 있는 노트는 건드리지 않음
//   - 휴지통(tombstone head) 노트: TRASH_DAYS(60일) 동안은 마지막 내용 revision 을 남김(다른 기기에서도 휴지통에서 꺼낼 수 있게),
//     지나면 tombstone 하나만 남김 (다른 기기가 지워진 노트로 알도록)
//   - 어느 revision 도 가리키지 않는 object, 읽을 수 없는(쓰다 끊긴) revision 파일: OBJECT_GRACE_DAYS(7일) 유예 뒤
//     (다른 기기가 object 를 막 올리고 revision 을 쓰기 직전일 수 있어서)
// - 같은 부모에서 두 기기가 고치면 head 가 둘 → 둘 다 파일로 남고, 구조적으로 병합한 새 revision(부모 둘)을 만든다
// - 병합: 쪽(페이지)·필기 객체(id) 단위 3-way. 같은 객체를 양쪽이 다르게 고쳤으면 둘 다 남김(충돌 사본 id~태그)
//         원본(PDF 구조·한글)을 양쪽이 다르게 바꿨으면 한쪽을 "충돌 사본" 노트로 통째로 보존
// - 삭제는 tombstone revision (휴지통). 삭제 vs 수정이면 수정을 살림
// - 쓰기는 objects → revision 순서(revision 이 커밋 지점). 쓴 뒤 다시 읽어 해시 확인. 읽을 때도 contentHash 를 다시 계산해
//   맞지 않거나(쓰다 끊김·드라이브 내려받는 중) 가리키는 object 가 없으면 그 revision 은 최신으로 인정하지 않음
// - 폴더가 끊겨도 로컬 노트는 그대로, 아직 못 올린 변경은 다음에 다시 (대기열 = 로컬 상태 비교로 늘 다시 계산되므로 잃지 않음)
//
// 이 모듈은 저장소·폴더를 바깥에서 받는다 (createSync(env)) → 브라우저 없이도 여러 기기를 흉내 내 시험할 수 있다.

export const ROOT = 'FlexNote-sync';
export const FORMAT = 'flexnote-rev';
export const KEEP_DAYS = 30; // 이전 버전 보관 (바뀐 뒤)
export const TRASH_DAYS = 60; // 휴지통 보관
export const OBJECT_GRACE_DAYS = 7;
const DAY = 864e5;
// 기기마다·열 때마다 바뀌는 값: 내용 해시·충돌 판단에서 뺌 (최신 값을 따름)
export const VOLATILE_META = new Set(['view', 'opened', 'thumb', 'updated', 'fileRev', 'galleryChecked', 'trashed']);

const enc = new TextEncoder();
const dec = new TextDecoder();

export async function sha256(data) {
  const buf = typeof data === 'string' ? enc.encode(data) : data instanceof Uint8Array ? data : new Uint8Array(data);
  const d = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 키 순서와 무관한 JSON (해시용) */
export function canonical(v) {
  if (v === undefined || v === null) return 'null';
  if (typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  return '{' + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
}
const stableMeta = (m) => { const o = {}; for (const k of Object.keys(m || {})) if (!VOLATILE_META.has(k)) o[k] = m[k]; return o; };
const pageKey = (p) => (p.block ? 'b' : 'p') + p.page;
const byPage = (a, b) => (a.block === b.block ? a.page - b.page : a.block ? 1 : -1);
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** 내용 → 해시 입력. content 가 null 이면 삭제(tombstone) */
export function hashInput(c) {
  if (!c) return canonical({ deleted: true });
  return canonical({
    meta: stableMeta(c.meta),
    file: c.file?.hash || null,
    pages: [...c.pages].filter((p) => p.items?.length).sort(byPage).map((p) => ({ page: p.page, block: !!p.block, items: p.items })),
    blobs: [...c.blobs].sort(byId).map((b) => ({ id: b.id, hash: b.hash })),
  });
}
export const contentHash = (c) => sha256(hashInput(c));

const same = (x, y) => x === y || canonical(x) === canonical(y);

/**
 * 3-way 병합. base: 공통 조상 내용(모르면 undefined, 삭제 상태면 null). a: 우리 쪽(기준), b: 상대 쪽. tag: 충돌 사본 id 꼬리.
 * → {content, conflicts: [{type, ...}], copy: 통째로 따로 보존할 상대 내용(있으면)}
 */
export function merge3(base, a, b, tag = 'c') {
  const conflicts = [];
  if (same(hashInput(a), hashInput(b))) return { content: a, conflicts };
  // 삭제(tombstone)
  if (!a && !b) return { content: null, conflicts };
  if (!a || !b) {
    const kept = a || b;
    if (base !== undefined && base && same(hashInput(base), hashInput(kept))) return { content: null, conflicts }; // 한쪽 삭제, 다른 쪽은 그대로 → 삭제
    conflicts.push({ type: 'delete-vs-edit' }); // 한쪽 삭제, 다른 쪽은 고침 → 고친 것을 살림
    return { content: kept, conflicts };
  }
  if (base === null) base = undefined; // 삭제됐다가 양쪽에서 되살아남: 조상 모름으로
  if (base) {
    if (same(hashInput(a), hashInput(base))) return { content: b, conflicts };
    if (same(hashInput(b), hashInput(base))) return { content: a, conflicts };
  }
  // 원본 파일
  const fA = a.file?.hash || null, fB = b.file?.hash || null, f0 = base ? base.file?.hash || null : undefined;
  let file = a.file;
  const pagesChanged = (x) => !base || !same(hashInput({ ...base, pages: x.pages, meta: {}, blobs: [], file: null }), hashInput({ ...base, meta: {}, blobs: [], file: null }));
  if (fA !== fB) {
    const chA = f0 === undefined || fA !== f0, chB = f0 === undefined || fB !== f0;
    const structural = !a.meta?.kind || a.meta.kind === 'hwp'; // PDF·한글: 원본이 바뀌면 쪽 번호·위치가 달라질 수 있음
    if (chA && chB) return { content: a, conflicts: [{ type: 'file' }], copy: b };
    const changedSide = chA ? a : b, other = chA ? b : a;
    if (structural && pagesChanged(other)) return { content: a, conflicts: [{ type: 'file-vs-ink' }], copy: b };
    file = changedSide.file;
  }
  // 메타: 칸마다 3-way, 휘발 값은 최신 쪽
  const meta = {};
  const newer = (b.meta?.updated || 0) > (a.meta?.updated || 0) ? b.meta : a.meta;
  for (const k of new Set([...Object.keys(a.meta || {}), ...Object.keys(b.meta || {})])) {
    const va = a.meta?.[k], vb = b.meta?.[k];
    if (VOLATILE_META.has(k)) { if (newer[k] !== undefined) meta[k] = newer[k]; continue; }
    let v;
    if (same(va, vb)) v = va;
    else if (base && same(base.meta?.[k], va)) v = vb;
    else if (base && same(base.meta?.[k], vb)) v = va;
    else { v = va; conflicts.push({ type: 'meta', key: k, theirs: vb }); }
    if (v !== undefined) meta[k] = v;
  }
  // 쪽·필기 객체
  const pa = new Map(a.pages.map((p) => [pageKey(p), p])), pb = new Map(b.pages.map((p) => [pageKey(p), p]));
  const p0 = base ? new Map(base.pages.map((p) => [pageKey(p), p])) : null;
  const pages = [];
  for (const k of new Set([...pa.keys(), ...pb.keys()])) {
    const x = pa.get(k), y = pb.get(k), z = p0 ? p0.get(k) : undefined;
    const proto = x || y;
    const items = mergeItems(p0 ? (z ? z.items : []) : undefined, x ? x.items : [], y ? y.items : [], tag, conflicts, k);
    if (items.length) pages.push({ page: proto.page, block: !!proto.block, items, rev: Math.max(x?.rev || 0, y?.rev || 0) });
  }
  pages.sort(byPage);
  // 첨부: id 로 합침 (같은 id 다른 내용은 우리 쪽, 기록만)
  const blobs = [...a.blobs];
  const ids = new Map(a.blobs.map((x) => [x.id, x]));
  for (const x of b.blobs) {
    const mine = ids.get(x.id);
    if (!mine) blobs.push(x);
    else if (mine.hash !== x.hash) conflicts.push({ type: 'blob', id: x.id });
  }
  return { content: { meta, file, pages, blobs }, conflicts };
}

/** 한 쪽의 필기 객체 3-way. base 를 모르면(undefined) 합집합 (지운 것을 판단할 수 없으니 지우지 않음) */
export function mergeItems(base, a, b, tag, conflicts = [], where = '') {
  const B0 = base ? new Map(base.map((x) => [x.id, x])) : null;
  const Bb = new Map(b.map((x) => [x.id, x]));
  const out = [], seen = new Set();
  for (const x of a) {
    seen.add(x.id);
    const y = Bb.get(x.id), z = B0 ? B0.get(x.id) : undefined;
    if (!y) {
      if (z && same(z, x)) continue; // 상대가 지움, 우리는 그대로 → 지움
      out.push(x); // 우리가 새로 넣었거나(상대 모름), 상대가 지웠지만 우리가 고침 → 살림
      if (z) conflicts.push({ type: 'delete-vs-edit', id: x.id, where });
      continue;
    }
    if (same(x, y)) { out.push(x); continue; }
    if (z && same(z, x)) { out.push(y); continue; }
    if (z && same(z, y)) { out.push(x); continue; }
    out.push(x); // 양쪽이 다르게 고침 → 둘 다 남김 (상대 것은 충돌 사본)
    const cid = `${x.id}~${tag}`;
    if (!a.some((q) => q.id === cid)) out.push({ ...y, id: cid });
    conflicts.push({ type: 'item', id: x.id, where });
  }
  for (const y of b) {
    if (seen.has(y.id)) continue;
    const z = B0 ? B0.get(y.id) : undefined;
    if (z) {
      if (same(z, y)) continue; // 우리가 지움, 상대는 그대로 → 지움
      conflicts.push({ type: 'delete-vs-edit', id: y.id, where });
    }
    out.push(y);
  }
  return out;
}

// ───────────────────────── 폴더 ─────────────────────────

const isGone = (e) => ['NotFoundError', 'NotAllowedError', 'SecurityError', 'InvalidStateError', 'NoModificationAllowedError', 'NetworkError', 'AbortError'].includes(e?.name);
async function sub(dir, name, create = true) { return dir.getDirectoryHandle(name, { create }); }
async function files(dir) { const out = []; for await (const [n, h] of dir.entries()) if (h.kind === 'file') out.push([n, h]); return out; }
async function dirs(dir) { const out = []; for await (const [n, h] of dir.entries()) if (h.kind === 'directory') out.push([n, h]); return out; }
async function readBytes(fh) { const f = await fh.getFile(); return new Uint8Array(await f.arrayBuffer()); }
/** 쓰고 다시 읽어 해시 확인 (안 맞으면 한 번 더, 그래도 안 되면 오류) */
async function writeVerified(dir, name, bytes, hash) {
  for (let t = 0; t < 2; t++) {
    const fh = await dir.getFileHandle(name, { create: true });
    const w = await fh.createWritable();
    await w.write(bytes);
    await w.close();
    const back = await readBytes(await dir.getFileHandle(name));
    if (back.length === bytes.length && (await sha256(back)) === hash) return;
  }
  const e = new Error(`쓴 파일을 다시 읽어 보니 내용이 다릅니다: ${name}`);
  e.name = 'VerifyError';
  throw e;
}

// ───────────────────────── 엔진 ─────────────────────────

/**
 * env: {
 *   store: { listDocs(includeTrashed), getDoc(id), readWholeDoc(id), countBlobs(id), replaceWholeDoc(id, {meta, file, pages, blobs}),
 *            addConflictCopy(content, name) → newId (내용 + 바이트 접근은 아래 getBytes 로), kvGet, kvSet },
 *   dir: 고른 폴더 핸들, deviceId, label, now(), uuid(), isOpen(noteId), folders(): 로컬 폴더 목록, addFolders(list)
 * }
 */
export function createSync(env) {
  const { store } = env;
  const now = env.now || (() => Date.now());
  const uuid = env.uuid || (() => crypto.randomUUID());
  let root, revsDir, objDir, devDir;
  let state = null; // kv syncState: {noteId: {base, hash, stamp, lastWritten}}
  let cache = null; // kv syncRevCache: {noteId: {fileName: {size, h: header|null}}}
  let hashCache = null; // kv syncHashCache: {key: sha}
  const tombs = () => store.kvGet('syncTombs').then((v) => v || {});

  async function open() {
    root = await sub(env.dir, ROOT);
    revsDir = await sub(root, 'revs');
    objDir = await sub(root, 'objects');
    devDir = await sub(root, 'devices');
    state = (await store.kvGet('syncState')) || {};
    cache = (await store.kvGet('syncRevCache')) || {};
    hashCache = (await store.kvGet('syncHashCache')) || {};
  }
  async function saveState() {
    await store.kvSet('syncState', state);
    await store.kvSet('syncRevCache', cache);
    const keys = Object.keys(hashCache);
    if (keys.length > 4000) for (const k of keys.slice(0, keys.length - 3000)) delete hashCache[k];
    await store.kvSet('syncHashCache', hashCache);
  }

  // ── object ──
  async function hasObject(hash, size) {
    try { const f = await (await objDir.getFileHandle(hash)).getFile(); return size == null || f.size === size; } catch (e) { if (isGone(e) && e.name !== 'NotFoundError') throw e; return false; }
  }
  async function putObject(hash, blob) {
    if (await hasObject(hash, blob.size)) return;
    await writeVerified(objDir, hash, new Uint8Array(await blob.arrayBuffer()), hash);
  }
  async function getObject(hash, type) {
    let bytes;
    try { bytes = await readBytes(await objDir.getFileHandle(hash)); } catch (e) { if (e?.name !== 'NotFoundError') throw e; const m = new Error('없는 object ' + hash.slice(0, 8)); m.name = 'MissingObject'; throw m; }
    if ((await sha256(bytes)) !== hash) { const e = new Error('손상된 object ' + hash.slice(0, 8)); e.name = 'CorruptObject'; throw e; }
    return new Blob([bytes], { type: type || '' });
  }

  // ── 로컬 내용 ──
  const stampOf = (meta, nBlobs) => (meta ? [meta.updated || 0, meta.fileRev || 0, nBlobs, meta.trashed || 0, meta.name].join('|') : 'none');
  async function hashBlob(key, blob) {
    if (hashCache[key]) return hashCache[key];
    const h = await sha256(new Uint8Array(await blob.arrayBuffer()));
    hashCache[key] = h;
    return h;
  }
  /** 로컬 노트 → {content(삭제면 null), raw} */
  async function localSnapshot(id) {
    const w = await store.readWholeDoc(id);
    if (!w) return null;
    const file = w.file ? { hash: await hashBlob(`f|${id}|${w.meta.fileRev || 0}|${w.file.size}`, w.file), type: w.file.type || '', size: w.file.size } : null;
    const blobs = [];
    for (const b of w.blobs) {
      const { data, docId, ...rest } = b;
      if (!data) continue;
      blobs.push({ ...rest, hash: await hashBlob(`b|${b.id}|${data.size}`, data), type: data.type || '', size: data.size });
    }
    const pages = w.pages.filter((p) => p.items?.length).map((p) => ({ page: p.page, block: !!p.block, items: p.items, rev: p.rev || 0 }));
    const content = { meta: w.meta, file, pages, blobs };
    return { content: w.meta.trashed ? null : content, full: content, raw: w };
  }

  // ── revision ──
  async function noteDir(id, create = false) { return sub(revsDir, id, create); }
  /** 노트의 revision 헤더들 (검증된 것만). 파일은 불변이므로 크기가 같으면 캐시 사용 */
  async function scanRevs(id) {
    const out = new Map();
    let d;
    try { d = await noteDir(id); } catch (e) { if (e?.name === 'NotFoundError' || e?.name === 'TypeMismatchError') return out; throw e; }
    const c = (cache[id] ||= {});
    const seenNames = new Set();
    for (const [name, fh] of await files(d)) {
      seenNames.add(name);
      if (!name.endsWith('.json')) continue;
      const f = await fh.getFile();
      let ent = c[name];
      if (!ent || ent.size !== f.size || (!ent.h && ent.at < now() - 60000)) { // 잘못된 파일은 1분 뒤 다시 봄 (드라이브가 내려받는 중일 수 있음)
        ent = { size: f.size, h: await readHeader(id, name, f), at: now() };
        c[name] = ent;
      }
      ent.mtime = f.lastModified || 0;
      if (ent.h && (ent.ok || (ent.ok = await complete(ent.h)))) out.set(ent.h.revisionId, ent.h); // object 는 불변이라 한 번 완전하면 계속 완전
    }
    for (const n of Object.keys(c)) if (!seenNames.has(n)) delete c[n]; // 정리된 파일
    return out;
  }
  async function readHeader(id, name, file) {
    try {
      const rev = JSON.parse(dec.decode(new Uint8Array(await file.arrayBuffer())));
      if (rev.format !== FORMAT || rev.noteId !== id || name !== rev.revisionId + '.json' || !Array.isArray(rev.parents)) return null;
      if ((await contentHash(rev.deleted ? null : rev.content)) !== rev.contentHash) return null; // 쓰다 끊긴 파일 등
      const objects = rev.content ? [...(rev.content.file ? [rev.content.file] : []), ...rev.content.blobs].map((o) => ({ hash: o.hash, size: o.size })) : [];
      return { revisionId: rev.revisionId, parents: rev.parents, deviceId: rev.deviceId, updatedAt: rev.updatedAt, contentHash: rev.contentHash, deleted: !!rev.deleted, objects };
    } catch { return null; }
  }
  /** 가리키는 object 가 다 있어야 완전한 revision (없으면 아직 내려받는 중이거나 쓰다 끊김) */
  async function complete(h) {
    for (const o of h.objects) if (!(await hasObject(o.hash, o.size))) return false;
    return true;
  }
  async function readRev(id, revId) {
    const fh = await (await noteDir(id)).getFileHandle(revId + '.json');
    const rev = JSON.parse(dec.decode(await readBytes(fh)));
    if ((await contentHash(rev.deleted ? null : rev.content)) !== rev.contentHash) throw new Error('revision 검증 실패');
    return rev.deleted ? null : rev.content;
  }
  function heads(revs) {
    const parents = new Set();
    for (const h of revs.values()) for (const p of h.parents) parents.add(p);
    return [...revs.keys()].filter((r) => !parents.has(r)).sort();
  }
  function ancestors(revs, id) {
    const seen = new Set(), st = [id];
    while (st.length) { const x = st.pop(); if (seen.has(x)) continue; seen.add(x); const h = revs.get(x); if (h) st.push(...h.parents); }
    return seen;
  }
  /** 여러 revision 집합과 r 의 가장 가까운 공통 조상 */
  function lca(revs, setIds, r) {
    const A = new Set(); for (const s of setIds) for (const x of ancestors(revs, s)) A.add(x);
    const common = [...ancestors(revs, r)].filter((x) => A.has(x) && revs.has(x));
    const best = common.filter((c) => !common.some((o) => o !== c && ancestors(revs, o).has(c)));
    best.sort((x, y) => (revs.get(y).updatedAt - revs.get(x).updatedAt) || (x < y ? -1 : 1));
    return best[0] || null;
  }
  /** r 부터 거슬러 올라가 삭제 표시가 아닌 가장 가까운 내용 */
  async function lastContent(revs, r, id) {
    const seen = new Set(), q = [r];
    while (q.length) { const x = q.shift(); if (seen.has(x) || !revs.has(x)) continue; seen.add(x); if (!revs.get(x).deleted) return readRev(id, x); q.push(...revs.get(x).parents); }
    return null;
  }
  async function writeRev(id, parents, snap, deletedAt) {
    const content = snap ? snap.content : null;
    if (content) {
      if (content.file) await putObject(content.file.hash, snap.raw.file);
      for (const b of content.blobs) await putObject(b.hash, snap.raw.blobs.find((x) => x.id === b.id).data);
    }
    const rev = {
      format: FORMAT, version: 1, noteId: id, revisionId: uuid(), parents, parentRevisionId: parents[0] || null,
      deviceId: env.deviceId, updatedAt: now(), contentHash: await contentHash(content),
      deleted: !content, ...(content ? {} : { deletedAt: deletedAt || now() }), content: content ? strip(content) : null,
    };
    const bytes = enc.encode(JSON.stringify(rev));
    await writeVerified(await noteDir(id, true), rev.revisionId + '.json', bytes, await sha256(bytes));
    (state[id] ||= {}).lastWriteAt = now(); // 10분 간격 계산용
    return rev;
  }
  const strip = (c) => ({ ...c, meta: { ...c.meta, trashed: undefined } });

  // ── 로컬에 적용 ──
  async function applyLocal(id, content, deletedAt) {
    const cur = await store.getDoc(id);
    if (!content) { // 삭제 → 휴지통 (실제 데이터는 남김)
      if (cur && !cur.trashed) await store.replaceWholeDoc(id, { meta: { ...cur, trashed: deletedAt || now() } });
      return;
    }
    const local = cur ? await localSnapshot(id) : null;
    let file;
    if (content.file && (!local?.full.file || local.full.file.hash !== content.file.hash)) file = await getObject(content.file.hash, content.file.type);
    const have = new Map((local?.full.blobs || []).map((b) => [b.id, b.hash]));
    const blobs = [];
    for (const b of content.blobs) {
      if (have.get(b.id) === b.hash) continue;
      const { hash, type, size, ...rest } = b;
      blobs.push({ ...rest, docId: id, data: await getObject(hash, type) });
    }
    const meta = { ...content.meta, id, trashed: undefined, view: cur?.view ?? content.meta.view, opened: cur?.opened ?? content.meta.opened ?? 0, updated: Math.max(content.meta.updated || 0, cur?.updated || 0, now()) };
    delete meta.trashed;
    await store.replaceWholeDoc(id, { meta, file, pages: content.pages, blobs, replacePages: true });
  }
  async function conflictCopy(id, content, fromTag) {
    // 상대 내용을 새 노트로 통째로 보존 (바이트는 object 에서)
    const nid = 'd' + uuid().replace(/-/g, '').slice(0, 14);
    const when = new Date(now()).toLocaleString('ko-KR');
    const name = fromTag === 'history' ? `${content.meta.name || '노트'} (이전 버전 ${when})` : `${content.meta.name || '노트'} (충돌 사본 ${when})`;
    const file = content.file ? await getObject(content.file.hash, content.file.type) : undefined;
    const blobs = [];
    for (const b of content.blobs) { const { hash, type, size, ...rest } = b; blobs.push({ ...rest, docId: nid, data: await getObject(hash, type) }); }
    await store.replaceWholeDoc(nid, { meta: { ...content.meta, id: nid, name, created: now(), updated: now(), conflictOf: id, conflictFrom: fromTag }, file, pages: content.pages, blobs, replacePages: true });
    return nid;
  }

  // ── 노트 하나 ──
  async function syncNote(id, sum, tombMap, opts = {}) {
    const st = (state[id] ||= {});
    const meta = await store.getDoc(id);
    const nBlobs = meta ? await store.countBlobs(id) : 0;
    const stamp = meta ? stampOf(meta, nBlobs) : tombMap[id] ? 'tomb' : 'none';
    let snap = null;
    const loadSnap = async () => (snap ||= meta ? await localSnapshot(id) : null);
    let localHash = null; // null: 로컬에 없음(또는 완전 삭제)
    const localGoneByUser = !meta && !!tombMap[id]; // 휴지통에서 영구 삭제
    if (meta) {
      if (stamp === st.stamp && st.localHash) localHash = st.localHash;
      else { await loadSnap(); localHash = await contentHash(snap.content); }
    } else if (localGoneByUser) localHash = await contentHash(null);
    const revs = await scanRevs(id);
    const hs = heads(revs);
    let base = st.base && revs.has(st.base) ? st.base : null;
    // 기준 revision 이 정리돼 없어졌어도, 로컬 내용이 어떤 revision 과 같으면 그것을 기준으로 (쓸데없는 새 버전을 만들지 않게)
    if (!base && localHash) for (const [rid, h] of revs) if (h.contentHash === localHash && (!base || h.updatedAt > revs.get(base).updatedAt)) base = rid;
    const baseHash = base ? revs.get(base).contentHash : null;
    const remember = (baseId, hash) => { st.base = baseId; st.localHash = hash; st.stamp = stamp; };

    if (!hs.length) { // 폴더에 아직 없음
      if (!meta) return;
      await loadSnap();
      const r = await writeRev(id, [], snap.content ? snap : null, meta.trashed);
      remember(r.revisionId, r.contentHash); st.lastWritten = r.revisionId; sum.written++;
      st.stamp = stampOf(await store.getDoc(id), nBlobs);
      return;
    }
    if (hs.length === 1 && hs[0] === base) { // 상대는 그대로
      if (localHash === null || localHash === baseHash) { st.stamp = stamp; if (localHash) st.localHash = localHash; return; }
      // 고치는 중이면 올리지 않음: 마지막 수정 뒤 minQuietMs 동안 더 고치지 않았을 때 한 번 (노트를 닫거나 "지금 동기화"면 force)
      const quiet = env.minQuietMs || 0;
      if (quiet && !opts.force && meta && (meta.updated || 0) > now() - quiet) { sum.waiting++; return; }
      const gap = env.minRevisionGapMs || 0;
      if (gap && !opts.force && st.lastWriteAt && now() - st.lastWriteAt < gap) { sum.waiting++; return; }
      await loadSnap();
      const r = await writeRev(id, [base], snap?.content ? snap : null, meta?.trashed || tombMap[id]);
      remember(r.revisionId, r.contentHash); st.lastWritten = r.revisionId; st.lastWriteAt = now(); sum.written++;
      return;
    }
    // 상대에 새 revision 이 있거나(내 base 이후) head 가 여럿(동시 수정)
    if (env.isOpen?.(id)) { sum.deferred++; return; } // 쓰는 중인 노트는 닫은 뒤에 (화면과 저장소가 어긋나지 않게)
    // 0) 우리 쪽 변경이 있으면 먼저 그대로 revision 으로 남김 (부모 = 우리 base) → 우리 버전도 불변 파일로 보존되고 head 의 하나가 됨
    const localChanged = localHash !== null && localHash !== baseHash && !(localGoneByUser && !base);
    if (localChanged) {
      await loadSnap();
      const r = await writeRev(id, base ? [base] : [], localGoneByUser ? null : snap.content ? snap : null, meta?.trashed || tombMap[id]);
      revs.set(r.revisionId, { revisionId: r.revisionId, parents: r.parents, deviceId: r.deviceId, updatedAt: r.updatedAt, contentHash: r.contentHash, deleted: r.deleted, objects: [] });
      if (!hs.includes(r.revisionId)) hs.push(r.revisionId);
      hs.sort();
      st.lastWritten = r.revisionId; sum.written++;
    }
    // 1) head 들을 차례로 병합 (정렬된 순서 → 어느 기기가 해도 같은 결과)
    let cur = await readRev(id, hs[0]);
    const merged = [hs[0]];
    for (const h of hs.slice(1)) {
      const anc = lca(revs, merged, h);
      const baseC = anc ? await readRev(id, anc) : undefined;
      const m = merge3(baseC, cur, await readRev(id, h), h.slice(0, 6));
      if (m.copy) { await conflictCopy(id, m.copy, h.slice(0, 6)); sum.copies++; }
      sum.conflicts.push(...m.conflicts.map((c) => ({ ...c, noteId: id })));
      cur = m.content;
      merged.push(h);
    }
    const final = cur;
    // 2) 로컬에 반영 (영구 삭제한 노트를 상대가 고쳤으면 되살림)
    const finalHash = await contentHash(final);
    if (finalHash !== localHash) {
      if (final || meta) { await applyLocal(id, final, null); sum.applied++; }
      else if (!localGoneByUser) {
        // 다른 기기에서 휴지통에 있는 노트를 처음 받음 → 마지막 내용을 이 기기 휴지통으로 (데이터를 꺼낼 수 있게)
        const last = await lastContent(revs, hs[0], id);
        if (last) { await applyLocal(id, last, null); await applyLocal(id, null, revs.get(hs[0]).updatedAt); sum.applied++; }
      }
    }
    // 3) head 가 여럿이면 병합 결과를 revision 으로 (부모 = 모든 head)
    const after = await store.getDoc(id);
    if (hs.length > 1) {
      snap = null; const s2 = after ? await localSnapshot(id) : null;
      const r = await writeRev(id, hs, final && s2 ? s2 : null, after?.trashed || (final ? 0 : now()));
      remember(r.revisionId, r.contentHash); st.lastWritten = r.revisionId; sum.written++;
    } else remember(hs[0], finalHash);
    if (after) { st.stamp = stampOf(after, await store.countBlobs(id)); const s3 = await localSnapshot(id); st.localHash = await contentHash(s3.content); }
    else st.stamp = localGoneByUser ? 'tomb' : 'none';
    if (localGoneByUser && final) { const t = await tombs(); delete t[id]; await store.kvSet('syncTombs', t); } // 되살렸으면 영구 삭제 표시 해제
  }

  /** 한 번 동기화 → 요약 */
  async function run(opts = {}) {
    const sum = { waiting: 0, written: 0, applied: 0, deferred: 0, copies: 0, conflicts: [], errors: [], pending: 0, confirmed: 0, writtenNotes: 0, at: now() };
    await open();
    const local = await store.listDocs(true);
    const tombMap = await tombs();
    const ids = new Set([...local.map((d) => d.id), ...Object.keys(tombMap)]);
    for (const [n] of await dirs(revsDir)) ids.add(n);
    for (const id of [...ids].sort()) {
      try { await syncNote(id, sum, tombMap, opts); }
      catch (e) {
        if (isGone(e)) throw e; // 폴더가 끊김: 전체 중단 (로컬은 그대로, 다음에 다시)
        sum.errors.push({ noteId: id, error: e?.message || String(e) });
      }
    }
    // 내 기기 파일 (나만 씀)
    const headsMap = {}; for (const [id, s] of Object.entries(state)) if (s.base) headsMap[id] = s.base;
    const folders = env.folders ? env.folders() : [];
    const dev = { format: 'flexnote-device', deviceId: env.deviceId, label: env.label || '', updatedAt: now(), heads: headsMap, folders };
    const devKey = await sha256(canonical({ ...dev, updatedAt: Math.floor(now() / (7 * DAY)) })); // 바뀐 것이 없어도 1주일에 한 번은 (살아 있는 기기로 보이게)
    // 바뀐 것이 있을 때만, 그리고 head 만 바뀐 경우는 devGap(30분)에 한 번까지 (폴더 목록이 바뀌면 바로)
    const foldersKey = await sha256(canonical(folders));
    const devGap = env.minDeviceGapMs || 0;
    const devDue = opts.forceDevice || !devGap || foldersKey !== (await store.kvGet('syncDevFolders')) || now() - ((await store.kvGet('syncDevAt')) || 0) >= devGap;
    if (devDue && (await store.kvGet('syncDevKey')) !== devKey) {
      const bytes = enc.encode(JSON.stringify(dev));
      await writeVerified(devDir, env.deviceId + '.json', bytes, await sha256(bytes));
      await store.kvSet('syncDevKey', devKey);
      await store.kvSet('syncDevFolders', foldersKey);
      await store.kvSet('syncDevAt', now());
    }
    // 다른 기기 파일: 폴더 목록 합치기 · 내가 올린 revision 을 다른 기기가 받았는지 (= 클라우드 동기화 확인)
    const others = [];
    for (const [n, fh] of await files(devDir)) {
      if (n === env.deviceId + '.json') continue;
      try { const o = JSON.parse(dec.decode(await readBytes(fh))); if (o.format === 'flexnote-device') others.push(o); } catch { /* 쓰는 중 */ }
    }
    if (env.addFolders) await env.addFolders(others.flatMap((o) => o.folders || []));
    for (const [id, s] of Object.entries(state)) {
      if (!s.lastWritten) continue;
      sum.writtenNotes++;
      const revs = await scanRevs(id).catch(() => new Map());
      if (others.some((o) => o.heads?.[id] && (o.heads[id] === s.lastWritten || ancestors(revs, o.heads[id]).has(s.lastWritten)))) sum.confirmed++;
    }
    sum.devices = others.length;
    // 대기 중 (아직 못 올린 변경): 지금 상태 기준으로 다시 셈
    for (const d of await store.listDocs(true)) { const s = state[d.id]; if (!s || s.stamp !== stampOf(d, await store.countBlobs(d.id))) sum.pending++; }
    // 오래된 이전 버전 정리: 하루에 한 번
    if (env.gc !== false && now() - ((await store.kvGet('syncGcAt')) || 0) > DAY) {
      sum.gc = await gc(others);
      await store.kvSet('syncGcAt', now());
    }
    await saveState();
    return sum;
  }

  /**
   * 오래된 이전 버전 정리 → {revs, objects, junk} 지운 개수.
   * 남기는 것: 현재 head · 이 기기와 최근 60일 안에 동기화한 다른 기기가 기준으로 쓰는 revision · 바뀐 지 30일이 안 된 이전 버전 ·
   *           합치지 않은 동시 수정이 있는 노트 전부 · 휴지통 60일 동안 마지막 내용
   */
  async function gc(others) {
    const out = { revs: 0, objects: 0, junk: 0 };
    const t = now();
    const pinned = new Set();
    for (const s of Object.values(state)) if (s.base) pinned.add(s.base);
    for (const o of others) if ((o.updatedAt || 0) > t - TRASH_DAYS * DAY) for (const r of Object.values(o.heads || {})) pinned.add(r);
    const referenced = new Set();
    const del = async (dir, name) => { try { await dir.removeEntry(name); return true; } catch (e) { if (e?.name === 'NotFoundError') return false; throw e; } };
    for (const [id, d] of await dirs(revsDir)) {
      const revs = await scanRevs(id);
      const hs = heads(revs);
      const keep = new Set(hs);
      const gone = new Set();
      for (const r of revs.keys()) if (pinned.has(r)) keep.add(r);
      if (hs.length === 1) {
        const head = revs.get(hs[0]);
        // 각 revision 이 다른 버전으로 바뀐 때 = 가장 이른 자식의 시각
        const replacedAt = new Map();
        for (const h of revs.values()) for (const p of h.parents) replacedAt.set(p, Math.min(replacedAt.get(p) ?? Infinity, h.updatedAt));
        if (head.deleted) {
          if (head.updatedAt > t - TRASH_DAYS * DAY) { // 휴지통 기간: 마지막 내용을 남김
            const seen = new Set(), q = [...head.parents];
            while (q.length) { const x = q.shift(); if (seen.has(x) || !revs.has(x)) continue; seen.add(x); if (!revs.get(x).deleted) { keep.add(x); break; } q.push(...revs.get(x).parents); }
          }
          for (const r of revs.keys()) if (!keep.has(r) && (head.updatedAt <= t - TRASH_DAYS * DAY || (replacedAt.get(r) ?? Infinity) <= t - KEEP_DAYS * DAY)) { if (await del(d, r + '.json')) { out.revs++; gone.add(r); } }
        } else {
          for (const r of revs.keys()) if (!keep.has(r) && (replacedAt.get(r) ?? Infinity) <= t - KEEP_DAYS * DAY) { if (await del(d, r + '.json')) { out.revs++; gone.add(r); } }
        }
      }
      // 남은 revision(아직 object 가 다 오지 않은 것도)이 가리키는 object · 오래된 깨진 파일
      for (const [name, ent] of Object.entries(cache[id] || {})) {
        if (ent.h) { if (!gone.has(ent.h.revisionId)) for (const o of ent.h.objects) referenced.add(o.hash); continue; }
        if ((ent.mtime || 0) && ent.mtime < t - OBJECT_GRACE_DAYS * DAY) { if (await del(d, name)) { out.junk++; delete cache[id][name]; } }
      }
      for (const r of gone) delete cache[id]?.[r + '.json'];
    }
    for (const [name, fh] of await files(objDir)) {
      if (referenced.has(name)) continue;
      const f = await fh.getFile();
      if ((f.lastModified || t) < t - OBJECT_GRACE_DAYS * DAY && await del(objDir, name)) out.objects++;
    }
    return out;
  }

  /** 이 노트의 revision 목록 (과거 버전) */
  async function history(id) { await open(); const revs = await scanRevs(id); return [...revs.values()].sort((a, b) => b.updatedAt - a.updatedAt); }
  /** 과거 revision 을 새 노트로 꺼내기 (지금 노트는 그대로) */
  async function restoreRevision(id, revId) { await open(); const c = await readRev(id, revId); if (!c) throw new Error('삭제 표시 revision 입니다'); return conflictCopy(id, c, 'history'); }

  return { run, history, restoreRevision, gc: async () => { await open(); return gc([]); }, _internal: { scanRevs, heads, open } };
}
