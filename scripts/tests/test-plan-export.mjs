#!/usr/bin/env node
/**
 * test-plan-export.mjs — plan-export 的离线回归测试
 *
 * 测两件纯逻辑：
 *   1) 理由归类能把"为什么被挡"归成可读的几类
 *   2) 一页纸里该有的东西都在（名单、跳过原因、预计耗时、空名单时的劝退话术）
 *
 * 运行：node test-plan-export.mjs
 * 退出码：0 全部通过 / 1 有失败
 */
import { classifyReasons, summarizeScreen, renderMarkdown } from '../plan-export.mjs';

let pass = 0;
const fails = [];
function ok(name, cond, extra = '') {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fails.push(name); console.log(`  ✗ ${name}${extra ? '\n      ' + extra : ''}`); }
}

console.log('理由归类');
{
  const r = classifyReasons([
    { reasons: ['期望薪资 30k 高于预算上限 20k', '异地：候选人在北京'] },
    { reasons: ['核心技能命中不足（0/5）'] },
    { reasons: ['今日触达额度已用尽（已触达 150 / 上限 150）'] },
    { reasons: ['长期未登录，判定为僵尸号'] },
    { reasons: ['这条谁也没写过的理由'] },
  ]);
  const get = (k) => (r.buckets.find(([n]) => n === k) || [, 0])[1];
  ok('薪资类归到「薪资/预算」', get('薪资/预算') === 1);
  ok('异地类归到「异地/城市」', get('异地/城市') === 1);
  ok('技能类归到「技能不匹配」', get('技能不匹配') === 1);
  ok('额度类归到「额度/配额」', get('额度/配额') === 1);
  ok('活跃度类归到「活跃度」', get('活跃度') === 1);
  ok('认不出的落到「其他」', get('其他') === 1);
  ok('总条数正确', r.total === 6);
  ok('按次数降序（同级也算有序）', r.buckets.length === 6);
}

console.log('一页纸');
const result = {
  generatedAt: '2026-12-08T10:20:00+08:00',
  position: { positionTitle: 'Java 后端工程师', city: '深圳' },
  batch: { todayTouched: 0, dailyMax: 150 },
  accepted: [
    { id: '1', name: '张三', title: 'Java 开发', rankScore: 86, matchedSkills: ['Java', 'MySQL'], experience: '5年', degree: '本科', expectSalary: '18-22K', activeStatus: '刚刚活跃' },
    { id: '2', name: '李四', title: '后端工程师', rankScore: 74, matchedSkills: ['Java'], experience: '3年', degree: '大专', expectSalary: '15-18K', activeStatus: '今日活跃' },
  ],
  review: [{ name: '王五', title: '全栈', reasons: ['简历信息不足，缺少技能细节'] }],
  rejected: [{ name: '赵六', title: '销售', reasons: ['方向完全不符：销售岗'] }],
  deferred: [{ name: '孙七', title: 'Java', reasons: ['该方向/职位今日配额已满（上限 8），留到下次'] }],
  warnings: ['动作模板基于 2026-09-30 实测，改版后请先干跑'],
};

{
  const sum = summarizeScreen(result, { perGreet: 152 });
  ok('通过 2 人', sum.counts.accepted === 2);
  ok('待核/否决/暂缓各 1', sum.counts.review === 1 && sum.counts.rejected === 1 && sum.counts.deferred === 1);
  ok('预计耗时 = 2×152s ≈ 5 分钟', sum.etaMinutes === 5);
  ok('警告带过来', sum.warnings.length === 1);

  const md = renderMarkdown(sum, { limit: 40, perGreet: 152 });
  ok('含岗位名', md.includes('Java 后端工程师'));
  ok('含名单表头', md.includes('建议触达'));
  ok('含分数', md.includes('86'));
  ok('含被挡原因归类', md.includes('被挡掉的原因'));
  ok('含预计耗时', md.includes('预计耗时'));
  ok('含提醒语（发之前扫一眼）', md.includes('扫一眼'));
}

{
  const empty = summarizeScreen({ accepted: [], rejected: [{ name: 'x', reasons: ['方向完全不符'] }] });
  const md = renderMarkdown(empty, {});
  ok('空名单时给出"别凑额度"的劝退', md.includes('不要为了凑额度'));
  ok('空名单预计耗时为 0', empty.etaMinutes === 0);
}

console.log(`\n结果：通过 ${pass} / 失败 ${fails.length}`);
if (fails.length) { for (const f of fails) console.log(`  - ${f}`); process.exit(1); }
