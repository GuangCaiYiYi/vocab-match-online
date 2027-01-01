import baseWordsJson from '../data/words.json' with { type: 'json' };
import juniorHighJson from '../data/juniorhigh.json' with { type: 'json' };
import highSchoolJson from '../data/highschool.json' with { type: 'json' };

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 10;
export const SIZES = [5, 8, 12];
export const LEVELS = ['简单', '中等', '困难', '全部'];
export const MATCH_COOLDOWN_MS = 0;
export const MISS_COOLDOWN_MS = 1500;
export const REACTIONS = [
  { id: '01', label: '微笑', src: '/online/stickers/01.png' },
  { id: '02', label: '大笑', src: '/online/stickers/02.png' },
  { id: '03', label: '流泪', src: '/online/stickers/03.png' },
  { id: '04', label: '大哭', src: '/online/stickers/04.png' },
  { id: '05', label: '脸红', src: '/online/stickers/05.png' },
  { id: '06', label: '眼泪汪汪', src: '/online/stickers/06.png' },
  { id: '07', label: '飞吻', src: '/online/stickers/07.png' },
  { id: '08', label: '呆呆', src: '/online/stickers/08.png' },
  { id: '09', label: '墨镜', src: '/online/stickers/09.png' },
  { id: '10', label: '惊讶', src: '/online/stickers/10.png' },
  { id: '11', label: '问号', src: '/online/stickers/11.png' },
  { id: '12', label: '挥手', src: '/online/stickers/12.png' },
  { id: '13', label: '点赞', src: '/online/stickers/13.png' },
  { id: '14', label: '思考', src: '/online/stickers/14.png' },
  { id: '15', label: '鼓掌', src: '/online/stickers/15.png' },
  { id: '16', label: '握手', src: '/online/stickers/16.png' },
  { id: '17', label: '抱抱', src: '/online/stickers/17.png' },
  { id: '18', label: '双手合十', src: '/online/stickers/18.png' },
  { id: '19', label: '花', src: '/online/stickers/19.png' },
  { id: '20', label: '舞动', src: '/online/stickers/20.png' },
  { id: '21', label: '日', src: '/online/stickers/21.png' },
  { id: '22', label: '月', src: '/online/stickers/22.png' },
  { id: '23', label: '礼花', src: '/online/stickers/23.png' },
  { id: '24', label: '爱心', src: '/online/stickers/24.png' }
];

const BASE_BANK_ID = 'builtin';
const JUNIOR_HIGH_BANK_ID = 'builtin-junior';
const HIGH_SCHOOL_BANK_ID = 'builtin-hs';
const ALL_LEVEL = '全部';

function cleanText(value, maxLen) {
  let s = String(value == null ? '' : value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (maxLen && s.length > maxLen) s = s.slice(0, maxLen);
  return s;
}

function normalizeLevel(raw) {
  const level = cleanText(raw, 20);
  return LEVELS.includes(level) ? level : ALL_LEVEL;
}

function normalizeWords(raw) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!item || typeof item !== 'object') continue;
    const word = cleanText(item.word, 120);
    const answer = cleanText(item.answer, 300);
    if (!word || !answer) continue;
    const key = word + '\u001F' + answer;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(Object.freeze({
      word,
      answer,
      ipa: cleanText(item.ipa, 120),
      pos: cleanText(item.pos, 80),
      level: normalizeLevel(item.level)
    }));
  }
  return out;
}

function countPairs(words) {
  return Math.min(
    new Set(words.map((w) => w.word)).size,
    new Set(words.map((w) => w.answer)).size
  );
}

function summarizeLevels(words) {
  const counts = { '简单': 0, '中等': 0, '困难': 0, '全部': 0 };
  for (const word of words) {
    const level = LEVELS.includes(word.level) ? word.level : ALL_LEVEL;
    counts[level]++;
  }
  return counts;
}

const baseWords = normalizeWords(baseWordsJson);
const juniorHighWords = normalizeWords(juniorHighJson.words || []);

const highSchoolScopes = new Map();
const highSchoolScopeGroups = [];
const highSchoolAllRaw = [];

for (let bi = 0; bi < (highSchoolJson.books || []).length; bi++) {
  const book = highSchoolJson.books[bi] || {};
  const bookName = cleanText(book.name, 80) || ('分册' + (bi + 1));
  const allBookRaw = [];
  const units = [];
  for (let ui = 0; ui < (book.units || []).length; ui++) {
    const unit = book.units[ui] || {};
    const unitName = cleanText(unit.name, 80) || ('Unit ' + (ui + 1));
    const unitWords = normalizeWords(unit.words || []);
    for (const word of unitWords) {
      allBookRaw.push({ word: word.word, answer: word.answer, ipa: word.ipa, pos: word.pos, level: ALL_LEVEL });
      highSchoolAllRaw.push({ word: word.word, answer: word.answer, ipa: word.ipa, pos: word.pos, level: ALL_LEVEL });
    }
    const scope = {
      id: 'unit:' + bi + ':' + ui,
      kind: 'unit',
      label: unitName,
      displayName: bookName + ' · ' + unitName,
      words: unitWords
    };
    highSchoolScopes.set(scope.id, scope);
    units.push(scope);
  }
  const bookWords = normalizeWords(allBookRaw);
  const bookScope = {
    id: 'book:' + bi,
    kind: 'book',
    label: '整册',
    displayName: bookName,
    words: bookWords
  };
  highSchoolScopes.set(bookScope.id, bookScope);
  highSchoolScopeGroups.push({
    name: bookName,
    book: bookScope,
    units
  });
}

const highSchoolAllScope = {
  id: 'all',
  kind: 'all',
  label: '全部',
  displayName: '全部',
  words: normalizeWords(highSchoolAllRaw)
};
highSchoolScopes.set('all', highSchoolAllScope);

const baseLevels = LEVELS.map((level) => {
  const words = level === ALL_LEVEL ? baseWords : baseWords.filter((w) => w.level === level);
  return { id: level, label: level, wordCount: words.length, pairCount: countPairs(words) };
});

const juniorHighLevels = LEVELS.map((level) => {
  const words = level === ALL_LEVEL ? juniorHighWords : juniorHighWords.filter((w) => w.level === level);
  return { id: level, label: level, wordCount: words.length, pairCount: countPairs(words) };
});

const highSchoolBooks = highSchoolScopeGroups.map((group) => ({
  id: group.book.id,
  name: group.name,
  wordCount: group.book.words.length,
  pairCount: countPairs(group.book.words),
  units: group.units.map((unit) => ({
    id: unit.id,
    name: unit.label,
    displayName: unit.displayName,
    wordCount: unit.words.length,
    pairCount: countPairs(unit.words)
  }))
}));

const metadata = {
  version: 3,
  minPlayers: MIN_PLAYERS,
  maxPlayers: MAX_PLAYERS,
  sizes: SIZES.slice(),
  cooldowns: {
    match: MATCH_COOLDOWN_MS,
    miss: MISS_COOLDOWN_MS
  },
  reactions: REACTIONS.map((item) => ({ id: item.id, label: item.label, src: item.src })),
  banks: [
    {
      id: BASE_BANK_ID,
      name: '基础词库',
      kind: 'base',
      totalWords: baseWords.length,
      pairCount: countPairs(baseWords),
      levels: baseLevels,
      scopes: null
    },
    {
      id: JUNIOR_HIGH_BANK_ID,
      name: cleanText(juniorHighJson.name, 80) || '人教版初中英语（2024新课标）基础词库',
      kind: 'base',
      totalWords: juniorHighWords.length,
      pairCount: countPairs(juniorHighWords),
      levels: juniorHighLevels,
      scopes: null
    },
    {
      id: HIGH_SCHOOL_BANK_ID,
      name: cleanText(highSchoolJson.name, 80) || '高中英语（人教版·新课标）',
      kind: 'textbook',
      totalWords: highSchoolAllScope.words.length,
      pairCount: countPairs(highSchoolAllScope.words),
      levels: [{ id: ALL_LEVEL, label: ALL_LEVEL, wordCount: highSchoolAllScope.words.length, pairCount: countPairs(highSchoolAllScope.words) }],
      scopes: {
        all: {
          id: 'all',
          name: '全部',
          displayName: '全部',
          wordCount: highSchoolAllScope.words.length,
          pairCount: countPairs(highSchoolAllScope.words)
        },
        books: highSchoolBooks
      }
    }
  ]
};

const banksById = new Map(metadata.banks.map((bank) => [bank.id, bank]));

function getBank(bankId) {
  return banksById.get(bankId) || metadata.banks[0];
}

function getPairCount(bankId, scopeId, level) {
  if (bankId === HIGH_SCHOOL_BANK_ID) {
    const scope = highSchoolScopes.get(scopeId || 'all');
    return scope ? countPairs(scope.words) : 0;
  }
  const levels = getBank(bankId).levels;
  const row = levels.find((item) => item.id === normalizeLevel(level));
  return row ? row.pairCount : 0;
}

function getPool(bankId, scopeId, level) {
  if (bankId === HIGH_SCHOOL_BANK_ID) {
    const scope = highSchoolScopes.get(scopeId || 'all');
    return scope ? scope.words : null;
  }
  const bankWords = bankId === JUNIOR_HIGH_BANK_ID ? juniorHighWords : baseWords;
  const wanted = normalizeLevel(level);
  if (wanted === ALL_LEVEL) return bankWords;
  return bankWords.filter((word) => word.level === wanted);
}

export function validateSettings(input, options) {
  const raw = input && typeof input === 'object' ? input : {};
  const bankId = raw.bankId === HIGH_SCHOOL_BANK_ID || raw.bankId === JUNIOR_HIGH_BANK_ID
    ? raw.bankId
    : BASE_BANK_ID;
  const bank = getBank(bankId);
  const size = Number(raw.size);
  if (!SIZES.includes(size)) {
    return { ok: false, error: '每块题板对数只能选 5、8 或 12。' };
  }
  const level = bankId === HIGH_SCHOOL_BANK_ID ? ALL_LEVEL : normalizeLevel(raw.level);
  let scopeId = 'all';
  let scopeName = '全部';
  if (bankId === HIGH_SCHOOL_BANK_ID) {
    scopeId = cleanText(raw.scopeId, 80) || 'all';
    const scope = highSchoolScopes.get(scopeId);
    if (!scope) return { ok: false, error: '高中英语词库的范围无效。' };
    scopeName = scope.displayName || scope.label;
  }
  const pairCount = getPairCount(bankId, scopeId, level);
  if (pairCount < size) {
    return { ok: false, error: '当前词库范围可用 ' + pairCount + ' 对，不够 ' + size + ' 对。' };
  }
  const label = bankId === HIGH_SCHOOL_BANK_ID
    ? bank.name + (scopeId === 'all' ? '' : ' · ' + scopeName)
    : bank.name + ' · ' + level;
  return {
    ok: true,
    settings: {
      bankId,
      scopeId,
      level,
      size,
      bankName: label,
      pairCount
    },
    bank,
    scopeName
  };
}

export function defaultSettings() {
  return {
    bankId: BASE_BANK_ID,
    scopeId: 'all',
    level: ALL_LEVEL,
    size: 8
  };
}

export function getMetadata() {
  return metadata;
}

function randomInt(max) {
  if (max <= 0) return 0;
  const limit = Math.floor(0x100000000 / max) * max;
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) return buf[0] % max;
  }
}

function shuffleCopy(list) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

function tryGreedy(pool, count) {
  const usedWords = new Set();
  const usedAnswers = new Set();
  const out = [];
  for (const entry of shuffleCopy(pool)) {
    if (usedWords.has(entry.word) || usedAnswers.has(entry.answer)) continue;
    usedWords.add(entry.word);
    usedAnswers.add(entry.answer);
    out.push(entry);
    if (out.length === count) return out;
  }
  return null;
}

function tryMatching(pool, count) {
  if (!pool.length) return null;
  const byWord = new Map();
  for (const entry of shuffleCopy(pool)) {
    if (!byWord.has(entry.word)) byWord.set(entry.word, []);
    byWord.get(entry.word).push(entry);
  }
  const visited = new Set();
  const matched = new Map();
  let steps = 0;
  const LIMIT = 1500000;
  function visit(word) {
    if (++steps > LIMIT) return false;
    for (const entry of byWord.get(word) || []) {
      if (visited.has(entry.answer)) continue;
      visited.add(entry.answer);
      const previous = matched.get(entry.answer);
      if (!previous || visit(previous.word)) {
        matched.set(entry.answer, entry);
        return true;
      }
    }
    return false;
  }
  for (const word of shuffleCopy(Array.from(byWord.keys()))) {
    visited.clear();
    visit(word);
    if (matched.size >= count) break;
  }
  if (matched.size < count) return null;
  return Array.from(matched.values()).slice(0, count);
}

function pickFromPool(pool, count) {
  if (!Array.isArray(pool) || pool.length < count) return null;
  for (let attempt = 0; attempt < 40; attempt++) {
    const picked = tryGreedy(pool, count);
    if (picked) return picked;
  }
  return tryMatching(pool, count);
}

export function pickBoard(settingsInput) {
  const checked = validateSettings(settingsInput);
  if (!checked.ok) throw new Error(checked.error);
  const { settings } = checked;
  const pool = getPool(settings.bankId, settings.scopeId, settings.level);
  const picked = pickFromPool(pool || [], settings.size);
  if (!picked) {
    throw new Error('当前词库无法抽出 ' + settings.size + ' 对互不重复的单词和释义。');
  }
  return {
    words: picked.map((word) => ({
      word: word.word,
      answer: word.answer,
      ipa: word.ipa,
      pos: word.pos
    })),
    bankName: settings.bankName,
    level: settings.level,
    size: settings.size
  };
}
