#!/usr/bin/env node
/**
 * test-reconcile.mjs — reconcile 的离线回归测试（不碰浏览器、不发任何请求）
 *
 * 用例 1 直接取自 2026-10-09 那次事故的形状：脚本声称成功 7 条，平台侧只有 2 条。
 * 这个形状固定下来，以后谁改判定逻辑，先过这一关。
 *
 * 运行：node test-reconcile.mjs
 * 退出码：0 全部通过 / 1 有失败
 */
import { reconcile, renderMarkdown } from '../reconcile.mjs';

let pass = 0;
const fails = [];

function eq(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fails.push(name); console.log(`  ✗ ${name}\n      期望 ${e}\n      实际 ${a}`); }
}

// —— 造一份"结果文件"：7 条脚本声称成功
const results = Array.from({ length: 7 }, (_, i) => ({
  id: `A${i + 1}`, name: `候选人${i + 1}`, title: 'Java 后端', status: 'succeeded',
}));

// —— 造一份"平台核验"：2 条送达、3 条明确未送达、2 条卡片已不在
const verify = {
  rows: [
    { id: 'A1', verdict: 'SENT' },
    { id: 'A2', verdict: 'SENT' },
    { id: 'A3', verdict: 'NOT_SENT' },
    { id: 'A4', verdict: 'NOT_SENT' },
    { id: 'A5', verdict: 'NOT_SENT' },
    { id: 'A6', verdict: 'CARD_GONE' },
    { id: 'A7', verdict: 'CARD_GONE' },
  ],
};

console.log('用例 1：7 声称 / 2 送达（2026-10-09 事故形状）');
{
  const r = reconcile(results, verify);
  eq('声称成功 7 条', r.claimedCount, 7);
  eq('平台确认 2 条', r.verifiedCount, 2);
  eq('一致 2 条', r.agree.length, 2);
  eq('假成功 3 条', r.fakeSuccess.length, 3);
  eq('未核实 2 条（卡片已不在，不判假成功也不判成功）', r.unverified.length, 2);
  eq('漏报 0 条', r.missedReport.length, 0);
  eq('差异 = 假成功 + 漏报 = 3', r.diff, 3);
}

console.log('用例 2：平台说送达、脚本没记成成功 → 漏报（重跑会二次打扰）');
{
  const r = reconcile(
    [{ id: 'B1', name: '张三', status: 'unverified' }],
    { rows: [{ id: 'B1', verdict: 'SENT' }, { id: 'B2', verdict: 'SENT' }] },
  );
  eq('漏报 2 条（B1 脚本判未确认、B2 脚本没记录）', r.missedReport.length, 2);
  eq('B1 的脚本状态标成 unverified', r.missedReport.find((x) => x.id === 'B1').scriptStatus, 'unverified');
  eq('B2 标明脚本无记录', r.missedReport.find((x) => x.id === 'B2').scriptStatus, '（脚本无记录）');
  eq('已确认送达的不再重复列进"未确认"清单', r.pending.length, 0);
  eq('差异计 2', r.diff, 2);
}

console.log('用例 3：完全一致 → 差异为 0');
{
  const r = reconcile(
    [{ id: 'C1', status: 'succeeded' }, { id: 'C2', status: 'succeeded' }],
    { rows: [{ id: 'C1', verdict: 'SENT' }, { id: 'C2', verdict: 'SENT' }] },
  );
  eq('差异 0', r.diff, 0);
  eq('一致 2', r.agree.length, 2);
  const md = renderMarkdown(r, { date: '2026-12-08' });
  eq('报告结论写明没有冲突', md.includes('两份数据没有冲突'), true);
}

console.log('用例 4：结果文件是 {results:[...]} 包装、核验里缺这个人 → 未核实而不是假成功');
{
  const r = reconcile({ results: [{ id: 'D1', status: 'succeeded' }] }, { rows: [] });
  eq('缺记录算未核实', r.unverified.length, 1);
  eq('不武断判成假成功', r.fakeSuccess.length, 0);
  eq('未核实里的判定是 MISSING', r.unverified[0].verdict, 'MISSING');
}

console.log('用例 5：报告里两张表都要能被渲染出来');
{
  const r = reconcile(results, verify);
  const md = renderMarkdown(r, { date: '2026-12-08' });
  eq('含假成功小节', md.includes('假成功'), true);
  eq('含未核实小节', md.includes('未核实'), true);
  eq('表格行数够（每条假成功一行）', md.split('\n').filter((l) => l.startsWith('| 候选')).length >= 3, true);
}

console.log(`\n结果：通过 ${pass} / 失败 ${fails.length}`);
if (fails.length) { for (const f of fails) console.log(`  - ${f}`); process.exit(1); }
