#!/usr/bin/env node
/**
 * reconcile.mjs — 触达对账：把「脚本自称成功」和「平台侧核验」摆到一张纸上
 *
 * 为什么需要它：2026-10-09 那次，脚本日志一路 ✅ 声称送达 7 人，平台侧实际只有 2 人。
 * 单看任何一份数据都不会暴露问题 —— 必须把两份对起来看，差异才是事实。
 *
 * 输入（都只读）：
 *   --results <f>  greet-batch 的结果文件（数组，或 {results:[...]}）
 *   --verify  <f>  verify-greets --out 的输出（{rows:[{id,verdict}],summary}）
 *
 * 四类结论：
 *   一致    脚本说成功、平台确认送达
 *   假成功  脚本说成功、平台明确未送达      ← 最危险，等同那次事故
 *   漏报    平台说送达、脚本没记成成功      ← 会导致重复打扰
 *   未核实  平台侧读不到状态（卡片已不在/帧缺失/读取失败） —— 不是差异，但必须点名
 *
 * 用法：
 *   node scripts/reconcile.mjs --results out.json --verify verify.json
 *   node scripts/reconcile.mjs --results out.json --verify verify.json --out 对账.md
 *   node scripts/reconcile.mjs ... --strict     # 有假成功/漏报时退出 3
 *
 * 退出码：0 无差异 / 3 存在差异（仅 --strict 时非 0）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const invokedDirectly = !!(process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href);

function opt(name, def = null) {
  const i = process.argv.indexOf('--' + name);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}
const flag = (n) => process.argv.includes('--' + n);

const CLAIM_OK = new Set(['succeeded']);          // 业务状态确认成功的
const CLAIM_PENDING = new Set(['unverified']);    // 点了但没看到业务变化
const VERIFY_OK = 'SENT';
const VERIFY_BAD = 'NOT_SENT';                    // 明确没送达
const VERIFY_UNKNOWN = new Set(['CARD_GONE', 'FRAME_MISSING', 'UNKNOWN', 'ERROR', 'MISSING']);

function asArray(x) {
  if (Array.isArray(x)) return x;
  if (x && Array.isArray(x.results)) return x.results;
  return [];
}

/**
 * 纯函数：两份数据 → 四类清单 + 计数。方便离线测试，不碰文件系统。
 * @param {Array} results greet-batch 结果
 * @param {{rows?:Array}} verify verify-greets 输出
 */
export function reconcile(results, verify) {
  const claimed = new Map();
  const pending = new Map();
  for (const r of asArray(results)) {
    if (!r || r.id == null) continue;
    const id = String(r.id);
    const st = String(r.status || '');
    if (CLAIM_OK.has(st)) claimed.set(id, r);
    else if (CLAIM_PENDING.has(st)) pending.set(id, r);
  }

  const verified = new Map();
  for (const row of (verify && verify.rows) || []) {
    if (!row || row.id == null) continue;
    verified.set(String(row.id), row);
  }

  const agree = [];
  const fakeSuccess = [];
  const unverified = [];
  const missedReport = [];
  const pendingRows = [];

  for (const [id, r] of claimed) {
    const row = verified.get(id);
    const v = row ? String(row.verdict || 'UNKNOWN') : 'MISSING';
    const base = { id, name: r.name || row?.name || '', title: r.title || row?.title || '', verdict: v };
    if (v === VERIFY_OK) agree.push(base);
    else if (v === VERIFY_BAD) fakeSuccess.push(base);
    else if (VERIFY_UNKNOWN.has(v)) unverified.push(base);
    else unverified.push({ ...base, verdict: v }); // 未知新状态，一律归"未核实"，不猜
  }

  for (const [id, r] of pending) {
    const row = verified.get(id);
    const v = row ? String(row.verdict) : 'MISSING';
    // 平台已确认送达的，已经在"漏报"里点过名，这里不再重复列
    if (v === VERIFY_OK) continue;
    pendingRows.push({ id, name: r.name || '', title: r.title || '', verdict: v });
  }

  for (const [id, row] of verified) {
    if (String(row.verdict) !== VERIFY_OK) continue;
    const r = claimed.get(id);
    if (!r) missedReport.push({ id, name: row.name || '', title: row.title || '', scriptStatus: pending.has(id) ? 'unverified' : '（脚本无记录）' });
  }
  return {
    claimedCount: claimed.size,
    verifiedCount: [...verified.values()].filter((r) => String(r.verdict) === VERIFY_OK).length,
    agree, fakeSuccess, missedReport, unverified, pending: pendingRows,
    diff: fakeSuccess.length + missedReport.length,
  };
}

// ─────────────────────────────────────────────────────────── 报告

const pad = (s, n) => String(s ?? '').padEnd(n).slice(0, n);

export function renderMarkdown(rep, meta = {}) {
  const L = [];
  L.push(`# 触达对账 · ${meta.date || new Date().toISOString().slice(0, 10)}`);
  L.push('');
  L.push('| 项 | 条数 |');
  L.push('|---|---|');
  L.push(`| 脚本声称成功 | ${rep.claimedCount} |`);
  L.push(`| 平台确认送达 | ${rep.verifiedCount} |`);
  L.push(`| 一致 | ${rep.agree.length} |`);
  L.push(`| **假成功**（脚本说发了 / 平台说没发） | **${rep.fakeSuccess.length}** |`);
  L.push(`| **漏报**（平台说发了 / 脚本没记成成功） | **${rep.missedReport.length}** |`);
  L.push(`| 未核实（读不到状态，需人看） | ${rep.unverified.length} |`);
  L.push(`| 脚本判"未确认" | ${rep.pending.length} |`);
  L.push('');

  const block = (title, rows, cols, note) => {
    if (!rows.length) return;
    L.push(`## ${title}`);
    if (note) L.push('', note);
    L.push('');
    L.push(`| ${cols.map((c) => c.label || c.key).join(' | ')} |`);
    L.push(`|${cols.map(() => '---').join('|')}|`);
    for (const r of rows) L.push(`| ${cols.map((c) => pad(r[c.key], c.w)).join(' | ')} |`);
    L.push('');
  };

  block('假成功 —— 这几条最危险', rep.fakeSuccess, [
    { key: 'name', w: 10, label: '姓名' }, { key: 'title', w: 22, label: '岗位' },
    { key: 'id', w: 14, label: 'ID' }, { key: 'verdict', w: 12, label: '平台判定' },
  ], '脚本说发出去了，平台侧明确没有。不要相信脚本日志里的 ✅，以这张表为准。');

  block('漏报 —— 平台说发了，脚本没记成成功', rep.missedReport, [
    { key: 'name', w: 10, label: '姓名' }, { key: 'title', w: 22, label: '岗位' },
    { key: 'id', w: 14, label: 'ID' }, { key: 'scriptStatus', w: 14, label: '脚本状态' },
  ], '这些其实已经打扰过对方，重跑会造成第二次触达。续跑前必须先剔掉。');

  block('未核实 —— 平台侧读不到状态', rep.unverified, [
    { key: 'name', w: 10, label: '姓名' }, { key: 'title', w: 22, label: '岗位' },
    { key: 'id', w: 14, label: 'ID' }, { key: 'verdict', w: 14, label: '平台判定' },
  ], '卡片已不在 / 帧缺失 / 读取失败：既不能算成功也不能算失败，需要人工到沟通页按时间核一遍。');

  if (rep.pending.length) {
    block('脚本自己判"未确认"', rep.pending, [
      { key: 'name', w: 10, label: '姓名' }, { key: 'title', w: 22, label: '岗位' },
      { key: 'id', w: 14, label: 'ID' }, { key: 'verdict', w: 12, label: '平台判定' },
    ], '点了两次都没看到业务变化，平台侧也没给确认——这几条要跟上表一起看。');
  }

  L.push('---');
  L.push('');
  L.push(rep.diff === 0
    ? '结论：两份数据没有冲突。'
    : `结论：**有 ${rep.diff} 条对不上。** 先处理"假成功"（会让人以为发过了），再处理"漏报"（会重复打扰）。`);
  return L.join('\n') + '\n';
}

// ─────────────────────────────────────────────────────────── 主流程

function readJson(p, label) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); }
  catch (e) { console.error(`读取 ${label} 失败：${p}\n  ${e.message}`); process.exit(1); }
}

function main() {
  const resultsFile = opt('results');
  const verifyFile = opt('verify');
  if (!resultsFile || !verifyFile) {
    console.error('用法：node reconcile.mjs --results <结果.json> --verify <核验.json> [--out 对账.md] [--strict] [--json]');
    process.exit(1);
  }
  const results = readJson(String(resultsFile), '结果文件');
  const verify = readJson(String(verifyFile), '核验文件');
  const rep = reconcile(results, verify);

  if (flag('json')) {
    console.log(JSON.stringify({ ts: new Date().toISOString(), resultsFile, verifyFile, ...rep }, null, 2));
  } else {
    const md = renderMarkdown(rep, { date: new Date().toISOString().slice(0, 10) });
    if (opt('out') && opt('out') !== true) {
      const out = path.resolve(String(opt('out')));
      fs.writeFileSync(out, md, 'utf8');
      console.log(`对账报告已写入 ${out}`);
      console.log(`一致 ${rep.agree.length} / 假成功 ${rep.fakeSuccess.length} / 漏报 ${rep.missedReport.length} / 未核实 ${rep.unverified.length}`);
    } else {
      console.log(md);
    }
  }

  process.exit(flag('strict') && rep.diff > 0 ? 3 : 0);
}

if (invokedDirectly) main();
