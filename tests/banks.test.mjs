import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import {
  getMetadata,
  validateSettings,
  pickBoard,
  defaultSettings
} from '../src/banks.js';

const meta = getMetadata();
const juniorHighData = JSON.parse(readFileSync(new URL('../data/juniorhigh.json', import.meta.url), 'utf8'));

function unitScopes() {
  const out = [];
  for (const book of meta.banks.find((b) => b.id === 'builtin-hs').scopes.books) {
    for (const unit of book.units) out.push(unit.id);
  }
  return out;
}

test('联机词库元数据与单机词库一致', () => {
  assert.equal(meta.minPlayers, 2);
  assert.equal(meta.maxPlayers, 10);
  assert.deepEqual(meta.sizes, [5, 8, 12]);
  const base = meta.banks.find((b) => b.id === 'builtin');
  const junior = meta.banks.find((b) => b.id === 'builtin-junior');
  const high = meta.banks.find((b) => b.id === 'builtin-hs');
  assert.equal(base.totalWords, 2366);
  assert.deepEqual(base.levels.map((l) => [l.id, l.wordCount]), [
    ['简单', 685], ['中等', 1157], ['困难', 524], ['全部', 2366]
  ]);
  assert.equal(meta.banks.length, 3);
  assert.equal(junior.name, '人教版初中英语（2024新课标）基础词库');
  assert.equal(junior.totalWords, 2286);
  assert.equal(junior.pairCount, 2259);
  assert.deepEqual(junior.levels.map((l) => [l.id, l.wordCount]), [
    ['简单', 1043], ['中等', 882], ['困难', 361], ['全部', 2286]
  ]);
  assert.equal(high.totalWords, 2590);
  assert.equal(high.pairCount, 2584);
  assert.equal(high.scopes.books.length, 7);
  assert.equal(unitScopes().length, 36);
  assert.equal(high.scopes.books.reduce((n, b) => n + b.units.length, 0), 36);
});

test('默认设置有效，非法设置会被拒绝', () => {
  const checked = validateSettings(defaultSettings());
  assert.equal(checked.ok, true);
  assert.equal(checked.settings.size, 8);
  assert.equal(validateSettings({ bankId: 'builtin', size: 7 }).ok, false);
  assert.equal(validateSettings({ bankId: 'builtin-hs', scopeId: 'unit:99:99', size: 8 }).ok, false);
  assert.equal(validateSettings({ bankId: 'builtin', level: '简单', size: 12 }).ok, true);
  assert.equal(validateSettings({ bankId: 'builtin-junior', level: '简单', size: 12 }).ok, true);
});

test('所有高中范围都能抽满 12 对且不重复', () => {
  const ids = ['all', ...unitScopes()];
  for (const scopeId of ids) {
    const checked = validateSettings({ bankId: 'builtin-hs', scopeId, level: '全部', size: 12 });
    assert.equal(checked.ok, true, scopeId + ' 应可抽 12 对：' + (checked.error || ''));
    const board = pickBoard({ bankId: 'builtin-hs', scopeId, level: '全部', size: 12 });
    assert.equal(board.words.length, 12);
    assert.equal(new Set(board.words.map((w) => w.word)).size, 12);
    assert.equal(new Set(board.words.map((w) => w.answer)).size, 12);
    for (const word of board.words) {
      assert.ok(word.word && word.answer);
    }
  }
});

test('基础词库各难度都能抽满 12 对且不重复', () => {
  for (const level of ['简单', '中等', '困难', '全部']) {
    for (const size of meta.sizes) {
      const checked = validateSettings({ bankId: 'builtin', level, size });
      assert.equal(checked.ok, true);
      const board = pickBoard({ bankId: 'builtin', level, size });
      assert.equal(board.words.length, size);
      assert.equal(new Set(board.words.map((w) => w.word)).size, size);
      assert.equal(new Set(board.words.map((w) => w.answer)).size, size);
    }
  }
});

test('初中英语词库各难度都能抽满 12 对且不重复', () => {
  const bank = meta.banks.find((b) => b.id === 'builtin-junior');
  assert.equal(bank.name, '人教版初中英语（2024新课标）基础词库');
  for (const level of ['简单', '中等', '困难', '全部']) {
    for (const size of meta.sizes) {
      const checked = validateSettings({ bankId: 'builtin-junior', level, size });
      assert.equal(checked.ok, true);
      const board = pickBoard({ bankId: 'builtin-junior', level, size });
      assert.equal(board.words.length, size);
      assert.equal(new Set(board.words.map((w) => w.word)).size, size);
      assert.equal(new Set(board.words.map((w) => w.answer)).size, size);
    }
  }
});

test('初中英语词库数据已整理，音标不混入中文释义', () => {
  const words = juniorHighData.words;
  assert.equal(words.length, 2286);
  assert.ok(words.every((w) => !/[ˈˌəʃʒθðŋɑæɔɛɪʊʌɚɝɜɹɡ]/.test(w.answer)));
  const byWord = new Map(words.map((w) => [w.word, w]));
  assert.equal(byWord.get('New York').answer, '纽约');
  assert.equal(byWord.get('according to').answer, '根据；依照');
  assert.equal(byWord.get('steamed chicken soup').answer, '汽锅鸡');
  assert.equal(byWord.get('fight against sb/sth').answer, '与……作战；与……作斗争');
  assert.equal(byWord.get('Guest-Greeting Pine').answer, '迎客松');
  assert.equal(byWord.get('Pete Roberts').answer, '皮特·罗伯茨');
});

test('联机规则：配对冷却和 24 张星布谷地表情包', () => {
  assert.deepEqual(meta.cooldowns, { match: 0, miss: 1500 });
  assert.equal(meta.reactions.length, 24);
  assert.deepEqual(meta.reactions.map((item) => item.id), Array.from({ length: 24 }, (_, i) => String(i + 1).padStart(2, '0')));
  const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
  for (const item of meta.reactions) {
    assert.match(item.label, /\S/);
    assert.equal(item.src, '/online/stickers/' + item.id + '.png');
    assert.equal(existsSync(join(publicDir, item.src)), true, item.src + ' 缺失');
  }
});
