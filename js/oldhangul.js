// 옛한글(중세국어) 입력: 2벌식 자판으로 치면 첫가끝(조합형 자모, U+1100~11FF)으로 음절을 조합한다.
// - 자음을 이어 치면 첫소리 겹자음(ㅄ ㅺ ㅼ ㅽ ㅴ ㅵ …)·순경음(ㅸ ㅱ ㆄ ㅹ)·겹받침이 된다
// - 옛 글자: Shift+K ㆍ(아래아) · Shift+A ㅿ(반치음) · Shift+D ㆁ(옛이응) · Shift+G ㆆ(여린히읗) · Shift+S ㆀ(쌍이응) · Shift+F ㆅ(쌍히읗)
//   (ㆀ·ㆅ 는 낱말 맨 앞이면 ㅇㅇ·ㅎㅎ 를 이어 쳐도 됨. 낱말 가운데는 앞 받침과 나뉘므로 전용 키로)
// - 방점: ₩(한국어 자판의 \ 자리) 거성(점 하나 〮) · Shift+₩ 상성(점 둘 〯) — 음절 뒤에 붙고 화면에는 음절 왼쪽에 찍힌다
// - ` : 음절 끊기 (받침으로 붙지 않게)
// 현대 글자만으로 된 음절은 완성형(가~힣)으로 내보낸다 (검색·글꼴 호환)
// 화면에 제대로 모아 쓰려면 옛한글 조합을 지원하는 글꼴이 필요하다 (OLD_HANGUL_FONT)

/** 옛한글을 모아 쓸 수 있는 글꼴 (먼저 있는 것): 함초롬(한컴오피스), Noto/본 CJK(크롬북·안드로이드 기본), 맑은 고딕(윈도 8 이후) */
export const OLD_HANGUL_FONT = "'함초롬바탕', 'HCR Batang', 'Noto Serif CJK KR', 'Noto Sans CJK KR', 'Source Han Serif K', 'Source Han Sans K', 'Noto Sans CJK', 'Malgun Gothic', '맑은 고딕', 'Noto Sans CJK SC', serif";

// 2벌식 (e.code → [기본, Shift])
const KEYS = {
  KeyQ: ['ㅂ', 'ㅃ'], KeyW: ['ㅈ', 'ㅉ'], KeyE: ['ㄷ', 'ㄸ'], KeyR: ['ㄱ', 'ㄲ'], KeyT: ['ㅅ', 'ㅆ'],
  KeyY: ['ㅛ', 'ㅛ'], KeyU: ['ㅕ', 'ㅕ'], KeyI: ['ㅑ', 'ㅑ'], KeyO: ['ㅐ', 'ㅒ'], KeyP: ['ㅔ', 'ㅖ'],
  KeyA: ['ㅁ', 'ㅿ'], KeyS: ['ㄴ', 'ㆀ'], KeyD: ['ㅇ', 'ㆁ'], KeyF: ['ㄹ', 'ㆅ'], KeyG: ['ㅎ', 'ㆆ'],
  KeyH: ['ㅗ', 'ㅗ'], KeyJ: ['ㅓ', 'ㅓ'], KeyK: ['ㅏ', 'ㆍ'], KeyL: ['ㅣ', 'ㅣ'],
  KeyZ: ['ㅋ', 'ㅋ'], KeyX: ['ㅌ', 'ㅌ'], KeyC: ['ㅊ', 'ㅊ'], KeyV: ['ㅍ', 'ㅍ'], KeyB: ['ㅠ', 'ㅠ'], KeyN: ['ㅜ', 'ㅜ'], KeyM: ['ㅡ', 'ㅡ'],
};
// 방점: 거성 · 상성. ₩ 키 (한국어·영어 자판의 Backslash 자리, 일부 자판의 IntlYen)
export const TONE = { Backslash: ['\u302E', '\u302F'], IntlYen: ['\u302E', '\u302F'] };

const CONS = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎㅿㆁㆆㆀㆅ';
const VOW = 'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅛㅜㅠㅡㅣㆍ';
export const isCons = (j) => CONS.includes(j);
export const isVowel = (j) => VOW.includes(j);

// 첫소리: 자모 묶음 → 조합형 첫소리 (U+1100~)
const L = {
  'ㄱ': 0x1100, 'ㄲ': 0x1101, 'ㄴ': 0x1102, 'ㄷ': 0x1103, 'ㄸ': 0x1104, 'ㄹ': 0x1105, 'ㅁ': 0x1106, 'ㅂ': 0x1107, 'ㅃ': 0x1108,
  'ㅅ': 0x1109, 'ㅆ': 0x110A, 'ㅇ': 0x110B, 'ㅈ': 0x110C, 'ㅉ': 0x110D, 'ㅊ': 0x110E, 'ㅋ': 0x110F, 'ㅌ': 0x1110, 'ㅍ': 0x1111, 'ㅎ': 0x1112,
  'ㄱㄱ': 0x1101, 'ㄷㄷ': 0x1104, 'ㅂㅂ': 0x1108, 'ㅅㅅ': 0x110A, 'ㅈㅈ': 0x110D,
  'ㄴㄱ': 0x1113, 'ㄴㄴ': 0x1114, 'ㄴㄷ': 0x1115, 'ㄴㅂ': 0x1116, 'ㄷㄱ': 0x1117, 'ㄹㄴ': 0x1118, 'ㄹㄹ': 0x1119, 'ㄹㅎ': 0x111A, 'ㄹㅇ': 0x111B,
  'ㅁㅂ': 0x111C, 'ㅁㅇ': 0x111D, 'ㅂㄱ': 0x111E, 'ㅂㄴ': 0x111F, 'ㅂㄷ': 0x1120, 'ㅂㅅ': 0x1121, 'ㅂㅅㄱ': 0x1122, 'ㅂㅅㄷ': 0x1123,
  'ㅂㅅㅂ': 0x1124, 'ㅂㅅㅅ': 0x1125, 'ㅂㅅㅈ': 0x1126, 'ㅂㅈ': 0x1127, 'ㅂㅊ': 0x1128, 'ㅂㅌ': 0x1129, 'ㅂㅍ': 0x112A, 'ㅂㅇ': 0x112B,
  'ㅂㅂㅇ': 0x112C, 'ㅃㅇ': 0x112C, 'ㅅㄱ': 0x112D, 'ㅅㄴ': 0x112E, 'ㅅㄷ': 0x112F, 'ㅅㄹ': 0x1130, 'ㅅㅁ': 0x1131, 'ㅅㅂ': 0x1132,
  'ㅅㅂㄱ': 0x1133, 'ㅅㅅㅅ': 0x1134, 'ㅅㅇ': 0x1135, 'ㅅㅈ': 0x1136, 'ㅅㅊ': 0x1137, 'ㅅㅋ': 0x1138, 'ㅅㅌ': 0x1139, 'ㅅㅍ': 0x113A, 'ㅅㅎ': 0x113B,
  'ㅿ': 0x1140, 'ㅇㄱ': 0x1141, 'ㅇㄷ': 0x1142, 'ㅇㅁ': 0x1143, 'ㅇㅂ': 0x1144, 'ㅇㅅ': 0x1145, 'ㅇㅿ': 0x1146, 'ㅇㅇ': 0x1147, 'ㆀ': 0x1147,
  'ㅇㅈ': 0x1148, 'ㅇㅊ': 0x1149, 'ㅇㅌ': 0x114A, 'ㅇㅍ': 0x114B, 'ㆁ': 0x114C, 'ㅈㅇ': 0x114D, 'ㅊㅋ': 0x1152, 'ㅊㅎ': 0x1153,
  'ㅍㅂ': 0x1156, 'ㅍㅇ': 0x1157, 'ㅎㅎ': 0x1158, 'ㆅ': 0x1158, 'ㆆ': 0x1159, 'ㄱㄷ': 0x115A, 'ㄴㅅ': 0x115B, 'ㄴㅈ': 0x115C, 'ㄴㅎ': 0x115D, 'ㄷㄹ': 0x115E,
};
// 가운뎃소리 (U+1161~)
const V = {
  'ㅏ': 0x1161, 'ㅐ': 0x1162, 'ㅑ': 0x1163, 'ㅒ': 0x1164, 'ㅓ': 0x1165, 'ㅔ': 0x1166, 'ㅕ': 0x1167, 'ㅖ': 0x1168, 'ㅗ': 0x1169,
  'ㅛ': 0x116D, 'ㅜ': 0x116E, 'ㅠ': 0x1172, 'ㅡ': 0x1173, 'ㅣ': 0x1175, 'ㆍ': 0x119E,
  'ㅏㅣ': 0x1162, 'ㅑㅣ': 0x1164, 'ㅓㅣ': 0x1166, 'ㅕㅣ': 0x1168,
  'ㅗㅏ': 0x116A, 'ㅗㅐ': 0x116B, 'ㅗㅏㅣ': 0x116B, 'ㅗㅣ': 0x116C, 'ㅜㅓ': 0x116F, 'ㅜㅔ': 0x1170, 'ㅜㅓㅣ': 0x1170, 'ㅜㅣ': 0x1171, 'ㅡㅣ': 0x1174,
  'ㅏㅗ': 0x1176, 'ㅏㅜ': 0x1177, 'ㅑㅗ': 0x1178, 'ㅑㅛ': 0x1179, 'ㅓㅗ': 0x117A, 'ㅓㅜ': 0x117B, 'ㅓㅡ': 0x117C, 'ㅕㅗ': 0x117D, 'ㅕㅜ': 0x117E,
  'ㅗㅓ': 0x117F, 'ㅗㅔ': 0x1180, 'ㅗㅖ': 0x1181, 'ㅗㅗ': 0x1182, 'ㅗㅜ': 0x1183, 'ㅛㅑ': 0x1184, 'ㅛㅒ': 0x1185, 'ㅛㅕ': 0x1186, 'ㅛㅗ': 0x1187, 'ㅛㅣ': 0x1188,
  'ㅜㅏ': 0x1189, 'ㅜㅐ': 0x118A, 'ㅜㅓㅡ': 0x118B, 'ㅜㅖ': 0x118C, 'ㅜㅜ': 0x118D, 'ㅠㅏ': 0x118E, 'ㅠㅓ': 0x118F, 'ㅠㅔ': 0x1190, 'ㅠㅕ': 0x1191,
  'ㅠㅖ': 0x1192, 'ㅠㅜ': 0x1193, 'ㅠㅣ': 0x1194, 'ㅡㅜ': 0x1195, 'ㅡㅡ': 0x1196, 'ㅡㅣㅜ': 0x1197, 'ㅣㅏ': 0x1198, 'ㅣㅑ': 0x1199, 'ㅣㅗ': 0x119A,
  'ㅣㅜ': 0x119B, 'ㅣㅡ': 0x119C, 'ㅣㆍ': 0x119D, 'ㆍㅓ': 0x119F, 'ㆍㅜ': 0x11A0, 'ㆍㅣ': 0x11A1, 'ㆍㆍ': 0x11A2,
};
// 끝소리 (U+11A8~)
const T = {
  'ㄱ': 0x11A8, 'ㄲ': 0x11A9, 'ㄱㄱ': 0x11A9, 'ㄱㅅ': 0x11AA, 'ㄴ': 0x11AB, 'ㄴㅈ': 0x11AC, 'ㄴㅎ': 0x11AD, 'ㄷ': 0x11AE, 'ㄹ': 0x11AF,
  'ㄹㄱ': 0x11B0, 'ㄹㅁ': 0x11B1, 'ㄹㅂ': 0x11B2, 'ㄹㅅ': 0x11B3, 'ㄹㅌ': 0x11B4, 'ㄹㅍ': 0x11B5, 'ㄹㅎ': 0x11B6, 'ㅁ': 0x11B7, 'ㅂ': 0x11B8,
  'ㅂㅅ': 0x11B9, 'ㅅ': 0x11BA, 'ㅆ': 0x11BB, 'ㅅㅅ': 0x11BB, 'ㅇ': 0x11BC, 'ㅈ': 0x11BD, 'ㅊ': 0x11BE, 'ㅋ': 0x11BF, 'ㅌ': 0x11C0, 'ㅍ': 0x11C1, 'ㅎ': 0x11C2,
  'ㄱㄹ': 0x11C3, 'ㄱㅅㄱ': 0x11C4, 'ㄴㄱ': 0x11C5, 'ㄴㄷ': 0x11C6, 'ㄴㅅ': 0x11C7, 'ㄴㅿ': 0x11C8, 'ㄴㅌ': 0x11C9, 'ㄷㄱ': 0x11CA, 'ㄷㄹ': 0x11CB,
  'ㄹㄱㅅ': 0x11CC, 'ㄹㄴ': 0x11CD, 'ㄹㄷ': 0x11CE, 'ㄹㄷㅎ': 0x11CF, 'ㄹㄹ': 0x11D0, 'ㄹㅁㄱ': 0x11D1, 'ㄹㅁㅅ': 0x11D2, 'ㄹㅂㅅ': 0x11D3,
  'ㄹㅂㅎ': 0x11D4, 'ㄹㅂㅇ': 0x11D5, 'ㄹㅅㅅ': 0x11D6, 'ㄹㅿ': 0x11D7, 'ㄹㅋ': 0x11D8, 'ㄹㆆ': 0x11D9, 'ㅁㄱ': 0x11DA, 'ㅁㄹ': 0x11DB, 'ㅁㅂ': 0x11DC,
  'ㅁㅅ': 0x11DD, 'ㅁㅅㅅ': 0x11DE, 'ㅁㅿ': 0x11DF, 'ㅁㅊ': 0x11E0, 'ㅁㅎ': 0x11E1, 'ㅁㅇ': 0x11E2, 'ㅂㄹ': 0x11E3, 'ㅂㅍ': 0x11E4, 'ㅂㅎ': 0x11E5,
  'ㅂㅇ': 0x11E6, 'ㅅㄱ': 0x11E7, 'ㅅㄷ': 0x11E8, 'ㅅㄹ': 0x11E9, 'ㅅㅂ': 0x11EA, 'ㅿ': 0x11EB, 'ㆁㄱ': 0x11EC, 'ㆁ': 0x11F0, 'ㆁㅅ': 0x11F1,
  'ㆁㅿ': 0x11F2, 'ㅍㅂ': 0x11F3, 'ㅍㅇ': 0x11F4, 'ㅎㄴ': 0x11F5, 'ㅎㄹ': 0x11F6, 'ㅎㅁ': 0x11F7, 'ㅎㅂ': 0x11F8, 'ㆆ': 0x11F9, 'ㆀ': 0x11EE, // ㆀ 받침 자리(다음 모음이 오면 통째로 첫소리로 넘어감)
};
const LIGHT = new Set(['ㅂㅇ', 'ㅁㅇ', 'ㅍㅇ', 'ㅃㅇ', 'ㅂㅂㅇ']); // 순경음
const MOD_L = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
const MOD_V = [0x1161, 0x1162, 0x1163, 0x1164, 0x1165, 0x1166, 0x1167, 0x1168, 0x1169, 0x116A, 0x116B, 0x116C, 0x116D, 0x116E, 0x116F, 0x1170, 0x1171, 0x1172, 0x1173, 0x1174, 0x1175];
const MOD_T = [0, 0x11A8, 0x11A9, 0x11AA, 0x11AB, 0x11AC, 0x11AD, 0x11AE, 0x11AF, 0x11B0, 0x11B1, 0x11B2, 0x11B3, 0x11B4, 0x11B5, 0x11B6, 0x11B7, 0x11B8, 0x11B9, 0x11BA, 0x11BB, 0x11BC, 0x11BD, 0x11BE, 0x11BF, 0x11C0, 0x11C1, 0x11C2];

/** 음절 하나 {l:[], v:[], t:[]} (호환 자모 배열) → 글자 */
export function render(s) {
  const lk = s.l.join(''), vk = s.v.join(''), tk = s.t.join('');
  const lc = lk ? L[lk] : null, vc = vk ? V[vk] : null, tc = tk ? T[tk] : null;
  // 자음만·모음만: 호환 자모 그대로 (현대 글자) 또는 조합형 + 채움
  if (!vk) {
    if (lk.length === 1 && MOD_L.includes(lk)) return lk;
    return lc ? String.fromCharCode(lc, 0x1160) : lk;
  }
  if (!lk && !tk && vk.length === 1 && vk !== 'ㆍ') return vk;
  const li = lk.length === 1 ? MOD_L.indexOf(lk) : -1;
  const vi = MOD_V.indexOf(vc), ti = tk ? MOD_T.indexOf(tc) : 0;
  if (li >= 0 && vi >= 0 && ti >= 0) {
    return String.fromCharCode(0xAC00 + (li * 21 + vi) * 28 + ti); // 현대 음절 → 완성형
  }
  return String.fromCharCode(lc || 0x115F, vc || 0x1160) + (tc ? String.fromCharCode(tc) : '');
}

/**
 * 조합기. feed(자모) → {commit: 확정된 글, comp: 조합 중인 글}.
 * 확정되면 앞 음절은 바꾸지 않는다 (문서에 이미 들어간 글자는 그대로 두고 조합 중인 부분만 갈아 끼우는 방식).
 */
export class Composer {
  constructor() { this.reset(); }
  reset() { this.s = null; }
  get composing() { return !!this.s; }
  text() { return this.s ? render(this.s) : ''; }
  /** 자모 하나 넣기 → 앞에서 확정된 글자(있으면) */
  feed(j) {
    let out = '';
    const s = this.s;
    if (isCons(j)) {
      if (!s) this.s = { l: [j], v: [], t: [] };
      else if (!s.v.length) { // 첫소리만: 겹자음이 되면 묶고, 아니면 새 음절
        if (L[s.l.join('') + j]) s.l.push(j);
        else { out = render(s); this.s = { l: [j], v: [], t: [] }; }
      } else if (!s.t.length) {
        if (T[j]) s.t.push(j);
        else { out = render(s); this.s = { l: [j], v: [], t: [] }; }
      } else if (T[s.t.join('') + j]) s.t.push(j);
      else { out = render(s); this.s = { l: [j], v: [], t: [] }; }
    } else if (isVowel(j)) {
      if (!s) this.s = { l: [], v: [j], t: [] };
      else if (!s.t.length) {
        if (!s.v.length) s.v.push(j);
        else if (V[s.v.join('') + j]) s.v.push(j);
        else { out = render(s); this.s = { l: [], v: [j], t: [] }; }
      } else {
        // 받침이 다음 음절 첫소리로 넘어감: 마지막 자음 하나만 (닭+이 → 닭이, 업+서).
        // 순경음(ㅸ ㅱ ㆄ ㅹ)만은 통째로 (서+ㅂㅇ+ㅜ → 서ᄫᅮ). 다른 첫소리 겹자음(ㅺ ㅄ …)을 낱말 가운데 쓸 때는 \ 로 끊고 치기
        let k = 1;
        for (let n = Math.min(3, s.t.length); n >= 2; n--) {
          const suf = s.t.slice(-n).join(''), rest = s.t.slice(0, -n).join('');
          if (LIGHT.has(suf) && (!rest || T[rest])) { k = n; break; }
        }
        const moved = s.t.splice(s.t.length - k, k);
        out = render(s);
        this.s = { l: moved, v: [j], t: [] };
      }
    }
    return out;
  }
  /** 마지막 자모 지우기. 다 지워지면 false (편집기 기본 지우기에 맡김) */
  back() {
    const s = this.s;
    if (!s) return false;
    if (s.t.length) s.t.pop(); else if (s.v.length) s.v.pop(); else s.l.pop();
    if (!s.l.length && !s.v.length && !s.t.length) this.s = null;
    return true;
  }
  /** 조합 끝 → 확정 글 */
  flush() { const t = this.text(); this.s = null; return t; }
}

/** 키 → 자모 / 방점 / 동작 (없으면 null). shift 는 e.shiftKey */
export function keyToInput(code, shift) {
  if (KEYS[code]) return { jamo: KEYS[code][shift ? 1 : 0] };
  if (TONE[code]) return { tone: TONE[code][shift ? 1 : 0] };
  if (code === 'Backquote') return { cut: true };
  return null;
}
