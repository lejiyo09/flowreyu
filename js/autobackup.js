// 자동 백업·동기화: 사용자가 고른 폴더(크롬북의 내 파일·구글 드라이브 폴더 등). 실제 동기화는 js/sync.js (revision 기반).
// 이 파일: 폴더 핸들 보관·권한, 기기 id, 예전 방식(1.6.0) .flexnote 파일 읽기(되살리기 전용).
// ── 아래는 예전 방식 설명 (형식 호환을 위해 남김) ──
// 예전: 노트마다 파일 하나(.flexnote)로 저장.
// - 노트 전체: 메타(이름·폴더·쪽 설정 …)·원본(PDF·Word 본문·한글 원본)·필기 레코드·첨부(그림·녹음)
// - 바뀐 노트만 다시 씀 (마지막 백업 때의 상태 표식과 비교). 이름을 바꾸면 옛 이름의 파일은 지움 (같은 노트 id)
// - 지운 노트의 백업 파일은 남겨 둠 (실수로 지웠을 때 되살릴 수 있게)
// - 브라우저 저장소가 통째로 지워져도 그 폴더를 다시 고르면 되살릴 수 있음 (restoreFromFolder)
// 파일 형식(.flexnote) = zip: note.json + file(원본) + blobs/<id>(첨부)
// 폴더 권한: 크롬은 새로 켜면 다시 허용을 받아야 할 수 있음 (사용자가 한 번 눌러야 함 → regrant)

import * as store from './store.js';
import { zipSync, unzipSync, strToU8, strFromU8 } from '../vendor/fflate/fflate.mjs';

const KV_DIR = 'backupDir', KV_STAMPS = 'backupStamps', KV_LAST = 'backupLast';
const EXT = '.flexnote';
export const FOLDERS_FILE = '_FlexNote-folders.json';

export const backup = { dir: null, perm: 'none', last: 0, count: 0, busy: false, error: null };

export const supported = () => typeof window !== 'undefined' && 'showDirectoryPicker' in window;

export async function initBackup() {
  try {
    backup.dir = (typeof window !== 'undefined' && window.__flexnoteTestDir) || (await store.kvGet(KV_DIR)) || null; // __flexnoteTestDir: 시험용 폴더
    backup.last = (await store.kvGet(KV_LAST)) || 0;
    backup.perm = backup.dir ? await backup.dir.queryPermission({ mode: 'readwrite' }) : 'none';
  } catch { backup.perm = backup.dir ? 'prompt' : 'none'; }
  return backup;
}

/** 폴더 고르기 (사용자 클릭 안에서) */
export async function chooseFolder() {
  const dir = await window.showDirectoryPicker({ id: 'flexnote-backup', mode: 'readwrite', startIn: 'documents' });
  try { await store.kvSet(KV_DIR, dir); } catch { /* 저장할 수 없는 핸들(시험용) */ }
  await store.kvSet(KV_STAMPS, {}); // 새 폴더: 전부 다시
  backup.dir = dir;
  backup.perm = 'granted';
  backup.error = null;
  return dir;
}

/** 다시 허용 (사용자 클릭 안에서). 허용되면 true */
export async function regrant() {
  if (!backup.dir) return false;
  try { backup.perm = await backup.dir.requestPermission({ mode: 'readwrite' }); } catch { backup.perm = 'prompt'; }
  return backup.perm === 'granted';
}

export async function stopBackup() {
  await store.kvDel(KV_DIR);
  await store.kvDel(KV_STAMPS);
  backup.dir = null; backup.perm = 'none';
}

const safeName = (s) => (String(s || '노트').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80) || '노트');
const fileNameOf = (meta) => `${safeName(meta.name)} [${meta.id}]${EXT}`;
const asciiNameOf = (meta) => `note [${meta.id}]${EXT}`; // 한글 이름을 못 쓰는 폴더일 때
const idOfName = (name) => (name.endsWith(EXT) ? /\[([\w-]+)\]\.flexnote$/.exec(name)?.[1] || null : null);

/** 노트 하나 → .flexnote(zip) 바이트 */
export async function packNote(id) {
  const w = await store.readWholeDoc(id);
  if (!w) return null;
  const files = {};
  const blobs = [];
  for (const b of w.blobs) {
    const { data, ...rest } = b;
    if (data) files['blobs/' + b.id] = [new Uint8Array(await data.arrayBuffer()), { level: 0 }];
    blobs.push({ ...rest, type: data?.type || '' });
  }
  if (w.file) files.file = [new Uint8Array(await w.file.arrayBuffer()), { level: w.file.type === 'application/json' ? 6 : 0 }];
  const note = { format: 'flexnote-note', version: 1, saved: new Date().toISOString(), meta: w.meta, file: w.file ? { type: w.file.type || '' } : null, pages: w.pages, blobs };
  files['note.json'] = strToU8(JSON.stringify(note));
  return zipSync(files, { level: 6 });
}

/** .flexnote 바이트 → {meta, file, pages, blobs} (Blob 으로) */
export function unpackNote(bytes) {
  const z = unzipSync(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  if (!z['note.json']) throw new Error('FlexNote 백업 파일이 아닙니다');
  const note = JSON.parse(strFromU8(z['note.json']));
  if (note.format !== 'flexnote-note' || !note.meta?.id) throw new Error('FlexNote 백업 파일이 아닙니다');
  const file = note.file && z.file ? new Blob([z.file], { type: note.file.type || '' }) : null;
  const blobs = (note.blobs || []).map(({ type, ...b }) => ({ ...b, data: z['blobs/' + b.id] ? new Blob([z['blobs/' + b.id]], { type: type || '' }) : null })).filter((b) => b.data);
  return { meta: note.meta, file, pages: note.pages || [], blobs };
}

/** 파일 쓰기. 이름을 쓸 수 없는 폴더(한글 파일 이름 등)면 fallback 이름으로 → 실제로 쓴 이름 */
async function writeFile(dir, name, data, fallback) {
  const put = async (n) => { const fh = await dir.getFileHandle(n, { create: true }); const wr = await fh.createWritable(); await wr.write(data); await wr.close(); return n; };
  try { return await put(name); } catch (e) { if (!fallback || e?.name === 'NotAllowedError' || e?.name === 'QuotaExceededError') throw e; return put(fallback); }
}

async function stampOf(meta) {
  const n = await store.countBlobs(meta.id).catch(() => 0);
  return [meta.updated || 0, meta.name, meta.folder || '', meta.pageCount || 0, n, meta.viewMode ? 1 : 0].join('|');
}

/** 이 기기 id (동기화 revision 에 기록). 저장소에 보관 — 다시 로그인해도 같음 */
export async function deviceId() {
  let id = await store.kvGet('deviceId');
  if (!id) { id = 'dev-' + crypto.randomUUID(); await store.kvSet('deviceId', id); }
  return id;
}

/**
 * 동기화 한 번 (js/sync.js). 권한이 없거나 폴더가 끊기면 로컬은 그대로 두고 대기 (다음에 다시).
 * hooks: {isOpen(id), folders(), addFolders(list)} → 요약 (backup.sync 에도 보관)
 * 예전 방식(.flexnote 덮어쓰기)은 더 이상 쓰지 않음 — 기존 .flexnote 파일은 지우지도 고치지도 않고 되살리기에서 읽기만
 */
export async function runBackup(hooks = {}, opts = {}) {
  if (!backup.dir || backup.busy) return null;
  try { backup.perm = await backup.dir.queryPermission({ mode: 'readwrite' }); } catch { backup.perm = 'prompt'; }
  if (backup.perm !== 'granted') { backup.state = 'paused'; return null; }
  backup.busy = true;
  try {
    const { createSync } = await import('./sync.js');
    const eng = createSync({
      store, dir: backup.dir, deviceId: await deviceId(),
      label: (navigator.userAgentData?.platform || navigator.platform || '') + ' ' + new Date().toLocaleDateString('ko-KR'),
      isOpen: hooks.isOpen, folders: hooks.folders, addFolders: hooks.addFolders,
      minQuietMs: 60 * 1000, // 고치는 중에는 올리지 않고, 1분 동안 더 고치지 않으면 그때 한 번 (닫거나 "지금 동기화"면 바로)
      minDeviceGapMs: 30 * 60 * 1000, // 기기 파일은 30분에 한 번까지
    });
    const sum = await eng.run(opts);
    backup.sync = sum;
    backup.last = sum.at;
    backup.count = (await store.listDocs()).length;
    await store.kvSet(KV_LAST, backup.last);
    backup.error = sum.errors.length ? `${sum.errors.length}개 노트를 이번에 동기화하지 못함 (${sum.errors[0].error})` : null;
    backup.state = 'ok';
    return sum;
  } catch (e) {
    backup.error = e?.name === 'NotFoundError' ? '폴더에 연결할 수 없음 (드라이브 오프라인이거나 폴더가 옮겨짐) — 로컬 노트는 그대로, 연결되면 이어서' : (e?.message || String(e));
    backup.state = 'offline';
    if (e?.name === 'NotAllowedError' || e?.name === 'SecurityError') { backup.perm = 'prompt'; backup.state = 'paused'; }
    return null;
  } finally { backup.busy = false; }
}

/** 과거 버전 목록·꺼내기 (동기화 폴더의 revision) */
export async function noteHistory(id) { const { createSync } = await import('./sync.js'); return createSync({ store, dir: backup.dir, deviceId: await deviceId() }).history(id); }
export async function restoreRevision(id, revId) { const { createSync } = await import('./sync.js'); return createSync({ store, dir: backup.dir, deviceId: await deviceId() }).restoreRevision(id, revId); }

/**
 * 폴더의 백업에서 이 기기에 없는 노트를 되살림 (있는 노트는 건드리지 않음).
 * dir 이 없으면 지금 백업 폴더. → {added, skipped, failed, folders}
 */
export async function restoreFromFolder(dir = backup.dir) {
  if (!dir) throw new Error('백업 폴더가 없습니다');
  if ((await dir.queryPermission({ mode: 'read' })) !== 'granted' && (await dir.requestPermission({ mode: 'read' })) !== 'granted') throw new Error('폴더를 읽을 권한이 없습니다');
  const have = new Set((await store.listDocs(true)).map((d) => d.id));
  for (const id of Object.keys((await store.kvGet('syncTombs')) || {})) have.add(id); // 영구 삭제한 노트는 다시 들이지 않음
  try { const revs = await (await dir.getDirectoryHandle('FlexNote-sync')).getDirectoryHandle('revs'); for await (const [n, h] of revs.entries()) if (h.kind === 'directory') have.add(n); } catch { /* 동기화 폴더 없음 */ } // revision 이 있으면 그쪽이 정답 (동기화가 받음)
  let added = 0, skipped = 0, failed = 0, folders = null;
  for await (const [name, h] of dir.entries()) {
    if (h.kind !== 'file') continue;
    if (name === FOLDERS_FILE) { try { folders = JSON.parse(await (await h.getFile()).text()); } catch { /* */ } continue; }
    const id = idOfName(name);
    if (!id) continue;
    if (have.has(id)) { skipped++; continue; }
    try {
      const note = unpackNote(await (await h.getFile()).arrayBuffer());
      if (have.has(note.meta.id)) { skipped++; continue; }
      await store.writeWholeDoc(note);
      have.add(note.meta.id);
      added++;
    } catch (e) { console.warn('백업 복원 실패', name, e); failed++; }
  }
  return { added, skipped, failed, folders: Array.isArray(folders) ? folders : null };
}
