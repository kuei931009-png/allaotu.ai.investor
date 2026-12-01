#!/usr/bin/env node
// 推送前後比對：帳本只能追加、已登錄的 inbox 原始決策不可修改。
//   node scripts/check-history.mjs <before-commit-sha>
// 在 GitHub Actions 中以 github.event.before 呼叫；失敗時網站不更新，維持上一個正確版本。
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { assertAppendOnly, assertInboxImmutable } from '../lib/history.mjs';

const before = process.argv[2];
if (!before || /^0+$/.test(before)) { console.log('沒有可比對的前一版，略過歷史檢查'); process.exit(0); }
const git = (...a) => execFileSync('git', a, { encoding: 'utf8' });
let oldLedger = null;
try { oldLedger = JSON.parse(git('show', `${before}:data/ledger.json`)); } catch { console.log('前一版沒有帳本，略過'); process.exit(0); }
const newLedger = JSON.parse(fs.readFileSync(new URL('../data/ledger.json', import.meta.url), 'utf8'));
const { added } = assertAppendOnly(oldLedger, newLedger);
const changes = git('diff', '--name-status', '--no-renames', before, 'HEAD').trim().split('\n').filter(Boolean)
  .map((l) => { const [status, path] = l.split('\t'); return { status, path }; });
const processed = new Set(oldLedger.events.filter((e) => e.type === 'DECISION' && e.input_file).map((e) => e.input_file));
assertInboxImmutable(changes, processed);
console.log(`歷史檢查通過：帳本新增 ${added} 筆，既有紀錄未被修改`);
