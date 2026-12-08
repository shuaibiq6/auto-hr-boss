#!/usr/bin/env node
/**
 * plan-export.mjs — 把 screen-talent 的结果导出成「一页纸」，发之前人扫一眼
 *
 * 为什么要它：筛人结果里本来就有 accepted/rejected/review/deferred 和每条的 reasons，
 * 但只打印在控制台里，一关终端就没了。而这套工具最大的风险不是发得慢，
 * 是「发给了一个不该发的人」——把名单摊成一页纸，30 秒就能拦掉明显不合适的那几条。
 *
 * 只读：不点页面、不碰登录态、不改任何结果文件。
 *
 * 用法：
 *   node scripts/plan-export.mjs --in screen.json
 *   node scripts/plan-export.mjs --in screen.json --out 今日计划.md --limit 30
 *   node scripts/plan-export.mjs --in screen.json --per-greet 152   # 估时用的单条耗时（秒）
 *
 * 退出码：0 正常 / 1 输入不可读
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

// 理由归类：只做「关键词 → 类别」的粗归，目的是让人一眼看到「今天主要是被什么挡掉的」
// 顺序有意义：先判薪资，再判额度——「薪资高于预算上限」是薪资问题，不是额度用尽
const BUCKETS = [
  ['薪资/预算', /薪资|期望薪|预算|待遇/],
  ['额度/配额', /额度|配额|上限|用尽|已满/],
  ['异地/城市', /异地|城市|地点|距离|通勤|不在/],
  ['学历', /学历|本科|大专|硕士|博士|院校|统招/],
  ['经验年限', /经验|年限|工作年|应届|实习经历/],
  ['活跃度', /活跃|僵尸|长期未|未登录|最近登录/],
  ['重复/冷却', /重复|已触达|冷却|发过|去重/],
  ['方向不符', /方向|岗位不符|销售|司机|保洁|客服|不匹配的岗位/],
  ['技能不匹配', /技能|关键词|不匹配|命中/],
];

/** 把若干条 reasons 归成「类别 → 条数」，未命中的落到"其他"。 */
export function classifyReasons(items) {
  const counter = new Map();
  let total = 0;
  for (const it of items || []) {
    for (const reason of it.reasons || []) {
      total += 1;
      const hit = BUCKETS.find(([, re]) => re.test(String(reason)));
      const key = hit ? hit[0] : '其他';
      counter.set(key, (counter.get(key) || 0) + 1);
    }
  }
  return {
    total,
    buckets: [...counter.entries()].sort((a, b) => b[1] - a[1]),
  };
}

/** 纯函数：screen-talent 结果 → 一页纸需要的全部字段。 */
export function summarizeScreen(result, { perGreet = 152 } = {}) {
  const accepted = Array.isArray(result?.accepted) ? result.accepted : [];
  const rejected = Array.isArray(result?.rejected) ? result.rejected : [];
  const review = Array.isArray(result?.review) ? result.review : [];
  const deferred = Array.isArray(result?.deferred) ? result.deferred : [];
  const skip = [...rejected, ...review, ...deferred];
  return {
    generatedAt: result?.generatedAt || '',
    position: result?.position || {},
    batch: result?.batch || {},
    counts: { accepted: accepted.length, review: review.length, rejected: rejected.length, deferred: deferred.length },
    accepted,
    review,
    skipReasons: classifyReasons(skip),
    etaMinutes: Math.round((accepted.length * perGreet) / 60),
    warnings: Array.isArray(result?.warnings) ? result.warnings : [],
  };
}

const pad = (s, n) => String(s ?? '').padEnd(n).slice(0, n);
const padv = (s, n) => String(s ?? '').padStart(n).slice(0, n);

export function renderMarkdown(sum, { limit = 40, perGreet = 152 } = {}) {
  const L = [];
  const p = sum.position || {};
  L.push(`# 今日触达计划 · ${(sum.generatedAt || new Date().toISOString()).slice(0, 10)}`);
  L.push('');
  L.push(`岗位：${p.positionTitle || '-'}　城市：${p.city || '-'}`);
  if (sum.batch && Object.keys(sum.batch).length) {
    L.push(`今日已触达：${sum.batch.todayTouched ?? '-'} / 上限 ${sum.batch.dailyMax ?? '-'}`);
  }
  L.push(`候选 ${sum.counts.accepted + sum.counts.review + sum.counts.rejected + sum.counts.deferred}　`
    + `通过 **${sum.counts.accepted}**　待核 ${sum.counts.review}　否决 ${sum.counts.rejected}　暂缓 ${sum.counts.deferred}`);
  L.push('');
  L.push(`预计耗时：**约 ${sum.etaMinutes} 分钟**（按单条 ${perGreet} 秒估，含间隔等待；九成时间是在等，不是干活）`);
  L.push('');

  if (sum.accepted.length) {
    L.push('## 建议触达（按匹配度降序）');
    L.push('');
    L.push('| # | 分 | 姓名 | 岗位 | 命中技能 | 经验/学历 | 期望薪资 | 活跃 |');
    L.push('|---|---|---|---|---|---|---|---|');
    sum.accepted.slice(0, limit).forEach((t, i) => {
      const edu = [t.experience, t.degree].filter(Boolean).join(' / ') || '-';
      L.push(`| ${i + 1} | ${padv(t.rankScore, 3)} | ${pad(t.name, 8)} | ${pad(t.title, 16)} | `
        + `${pad((t.matchedSkills || []).join('/') || '-', 18)} | ${pad(edu, 14)} | ${pad(t.expectSalary || '-', 10)} | ${pad(t.activeStatus || '-', 8)} |`);
    });
    if (sum.accepted.length > limit) L.push(`| … | | 还有 ${sum.accepted.length - limit} 人未列出 | | | | | |`);
    L.push('');
    L.push('> 发之前扫一眼这张表：有「明显不该发」的，直接从名单里剔掉再执行。'
      + '投诉是平台处置的直接输入，人看一眼是最便宜的保险。');
    L.push('');
  } else {
    L.push('## 建议触达');
    L.push('');
    L.push('今天没有通过筛选的人。**不要为了凑额度放宽标准**——招聘端发不准是在拉低回复率，反而压曝光。');
    L.push('');
  }

  if (sum.review.length) {
    L.push('## 待核（信息量不足，须打开详情读完再定）');
    L.push('');
    for (const t of sum.review.slice(0, limit)) {
      L.push(`- ${t.name || '(未具名)'} · ${t.title || '-'}`);
      for (const r of t.reasons || []) L.push(`  - ${r}`);
    }
    L.push('');
  }

  if (sum.skipReasons.buckets.length) {
    L.push('## 被挡掉的原因（按关键词粗归）');
    L.push('');
    L.push('| 类别 | 出现次数 |');
    L.push('|---|---|');
    for (const [k, v] of sum.skipReasons.buckets) L.push(`| ${k} | ${v} |`);
    L.push('');
    L.push(`> 共 ${sum.skipReasons.total} 条理由。次数最多的那一类，通常就是当天最该调的阈值。`);
    L.push('');
  }

  if (sum.warnings.length) {
    L.push('## 脚本给的提醒');
    L.push('');
    for (const w of sum.warnings) L.push(`- ${w}`);
    L.push('');
  }

  return L.join('\n') + '\n';
}

function main() {
  const inFile = opt('in');
  if (!inFile || inFile === true) {
    console.error('用法：node plan-export.mjs --in <screen 结果.json> [--out 计划.md] [--limit 40] [--per-greet 152]');
    process.exit(1);
  }
  let result;
  try { result = JSON.parse(fs.readFileSync(path.resolve(String(inFile)), 'utf8')); }
  catch (e) { console.error(`读取失败：${inFile}\n  ${e.message}`); process.exit(1); }

  const perGreet = Number(opt('per-greet', 152)) || 152;
  const limit = Number(opt('limit', 40)) || 40;
  const sum = summarizeScreen(result, { perGreet });
  const md = renderMarkdown(sum, { limit, perGreet });

  if (flag('json')) { console.log(JSON.stringify(sum, null, 2)); process.exit(0); }

  if (opt('out') && opt('out') !== true) {
    const out = path.resolve(String(opt('out')));
    fs.writeFileSync(out, md, 'utf8');
    console.log(`计划已写入 ${out}`);
    console.log(`通过 ${sum.counts.accepted} / 待核 ${sum.counts.review} / 否决 ${sum.counts.rejected} / 暂缓 ${sum.counts.deferred}　预计 ${sum.etaMinutes} 分钟`);
  } else {
    console.log(md);
  }
}

if (invokedDirectly) main();
