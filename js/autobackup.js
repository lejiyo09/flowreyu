// 자동 백업: 사용자가 고른 폴더(크롬북의 내 파일·구글 드라이브 폴더 등)에 노트마다 파일 하나(.flexnote)로 저장.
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
    backup.dir = (await store.kvGet(KV_DIR)) || null;
    backup.last = (await store.kvGet(KV_LAST)) || 0;
    backup.perm = backup.dir ? await backup.dir.queryPermission({ mode: 'readwrite' }) : 'none';
  } catch { backup.perm = backup.dir ? 'prompt' : 'none'; }
  return backup;
}

/** 폴더 고르기 (사용자 클릭 안에서) */
export async function chooseFolder() {
  const dir = await window.showDirectoryPicker({ id: 'flexnote-backup', mode: 'readwrite', startIn: 'documents' });
  await store.kvSet(KV_DIR, dir);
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

/**
 * 바뀐 노트를 폴더에 저장. 권한이 없으면 아무것도 안 함 (state 만 갱신).
 * opts.force: 전부 다시. opts.extra: 같이 쓸 파일 {이름: 문자열} (폴더 목록 등)
 * → 이번에 쓴 노트 수
 */
export async function runBackup({ force = false, extra = null } = {}) {
  if (!backup.dir || backup.busy) return 0;
  try { backup.perm = await backup.dir.queryPermission({ mode: 'readwrite' }); } catch { backup.perm = 'prompt'; }
  if (backup.perm !== 'granted') return 0;
  backup.busy = true;
  let wrote = 0;
  try {
    const stamps = force ? {} : (await store.kvGet(KV_STAMPS)) || {};
    // 폴더에 있는 백업 파일: 노트 id → 파일 이름들 (이름이 바뀐 노트의 옛 파일 정리용)
    const existing = new Map();
    for await (const [name, h] of backup.dir.entries()) {
      if (h.kind !== 'file') continue;
      const id = idOfName(name);
      if (id) { if (!existing.has(id)) existing.set(id, []); existing.get(id).push(name); }
    }
    const docs = await store.listDocs();
    for (const meta of docs) {
      const name = fileNameOf(meta);
      const st = await stampOf(meta);
      const has = existing.get(meta.id) || [];
      if (!force && stamps[meta.id] === st && (has.includes(name) || has.includes(asciiNameOf(meta)))) continue;
      const bytes = await packNote(meta.id);
      if (!bytes) continue;
      const written = await writeFile(backup.dir, name, bytes, asciiNameOf(meta));
      for (const old of has) if (old !== written) await backup.dir.removeEntry(old).catch(() => {});
      stamps[meta.id] = st;
      wrote++;
    }
    for (const [name, text] of Object.entries(extra || {})) await writeFile(backup.dir, name, text);
    await store.kvSet(KV_STAMPS, stamps);
    backup.last = Date.now();
    backup.count = docs.length;
    await store.kvSet(KV_LAST, backup.last);
    backup.error = null;
  } catch (e) {
    backup.error = e?.message || String(e);
    if (e?.name === 'NotAllowedError' || e?.name === 'SecurityError') backup.perm = 'prompt';
    if (e?.name === 'NotFoundError') backup.error = '백업 폴더를 찾을 수 없습니다 (지워졌거나 옮겨짐)';
  } finally { backup.busy = false; }
  return wrote;
}

/**
 * 폴더의 백업에서 이 기기에 없는 노트를 되살림 (있는 노트는 건드리지 않음).
 * dir 이 없으면 지금 백업 폴더. → {added, skipped, failed, folders}
 */
export async function restoreFromFolder(dir = backup.dir) {
  if (!dir) throw new Error('백업 폴더가 없습니다');
  if ((await dir.queryPermission({ mode: 'read' })) !== 'granted' && (await dir.requestPermission({ mode: 'read' })) !== 'granted') throw new Error('폴더를 읽을 권한이 없습니다');
  const have = new Set((await store.listDocs()).map((d) => d.id));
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
