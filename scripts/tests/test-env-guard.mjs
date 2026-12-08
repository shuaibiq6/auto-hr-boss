#!/usr/bin/env node
/**
 * test-env-guard.mjs — env-guard 的离线回归测试
 *
 * 只测两件纯逻辑，不真的去读网卡/调 netsh：
 *   1) 动作模板自检能报出"缺了就会静默失败"的项
 *   2) 指纹比对只把网络相关的变化算成风险
 *
 * 运行：node test-env-guard.mjs
 * 退出码：0 全部通过 / 1 有失败
 */
import { checkActionTemplate, compareFingerprint } from '../env-guard.mjs';

let pass = 0;
const fails = [];
function ok(name, cond, extra = '') {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fails.push(name); console.log(`  ✗ ${name}${extra ? '\n      ' + extra : ''}`); }
}

const GOOD = {
  site: 'zhipin.com',
  entryUrl: 'https://www.zhipin.com/web/chat/recommend',
  card: { root: '.card[data-id="{id}"]', inner: '.inner[data-id="{id}"]', name: '.name' },
  greetBtn: '.btn-greet',
  continueBtn: '.btn-continue',
  successSignals: { continueTexts: ['继续沟通'], modalAppearsMeansSent: true },
  verify: { continueBtn: '.btn-continue' },
  preClick: { hover: true },
  riskProbe: { captcha: '.verify' },
};

console.log('模板自检');
ok('完整模板通过', checkActionTemplate(GOOD).length === 0, checkActionTemplate(GOOD).join(' / '));

{
  const bad = { ...GOOD };
  delete bad.verify;
  ok('缺 verify 段能报出来', checkActionTemplate(bad).some((p) => p.includes('verify')));
}
{
  const bad = JSON.parse(JSON.stringify(GOOD));
  bad.card.root = '.card';   // 少了 {id}
  ok('card.root 缺 {id} 占位能报出来', checkActionTemplate(bad).some((p) => p.includes('{id}')));
}
{
  const bad = JSON.parse(JSON.stringify(GOOD));
  bad.successSignals.continueTexts = [];
  ok('成功判据为空能报出来', checkActionTemplate(bad).some((p) => p.includes('continueTexts')));
}
{
  const bad = JSON.parse(JSON.stringify(GOOD));
  bad.continueBtn = '.btn-greet';   // 复制粘贴事故：两个用途同一个选择器
  ok('两个按钮选择器相同能报出来', checkActionTemplate(bad).some((p) => p.includes('完全相同')));
}
{
  const bad = JSON.parse(JSON.stringify(GOOD));
  bad.greetBtn = '   ';
  ok('空白选择器能报出来', checkActionTemplate(bad).some((p) => p.includes('greetBtn')));
}
ok('null 模板不崩', checkActionTemplate(null).length === 1);

console.log('指纹比对');
const base = {
  host: 'PC', tz: 'Asia/Shanghai', node: 'v22.0.0',
  subnets: ['WLAN|aa:bb|192.168.1', '以太网|cc:dd|10.0.0'],
  wlan: { ssid: 'HomeWiFi', bssid: '11:22' },
  proxy: {},
};
ok('完全一致 → 无变化', compareFingerprint(base, JSON.parse(JSON.stringify(base))).networkChanged === false);
{
  const cur = JSON.parse(JSON.stringify(base));
  cur.subnets = ['WLAN|aa:bb|192.168.31', '以太网|cc:dd|10.0.0'];
  cur.wlan = { ssid: '公司WiFi', bssid: '99:88' };
  const r = compareFingerprint(base, cur);
  ok('换 WiFi（网段+SSID 都变）→ 判为环境变化', r.networkChanged === true);
  ok('原因里点名 WiFi', r.reasons.some((x) => x.includes('WiFi')));
}
{
  const cur = JSON.parse(JSON.stringify(base));
  cur.wlan = { ssid: 'HomeWiFi', bssid: '55:66' };   // 同名不同接入点
  const r = compareFingerprint(base, cur);
  ok('SSID 相同但 BSSID 变 → 仍判为变化', r.networkChanged === true);
}
{
  const cur = JSON.parse(JSON.stringify(base));
  cur.proxy = { HTTPS_PROXY: 'http://127.0.0.1:7890' };
  ok('开代理 → 判为变化', compareFingerprint(base, cur).networkChanged === true);
}
{
  const cur = JSON.parse(JSON.stringify(base));
  cur.host = 'OTHER-PC';
  cur.node = 'v20.0.0';
  const r = compareFingerprint(base, cur);
  ok('只换主机名/Node 版本 → 不算网络变化', r.networkChanged === false);
  ok('但会给出提示', r.notes.length >= 1);
}
ok('首次运行（无基线）不报错', compareFingerprint(null, base).networkChanged === false);

console.log(`\n结果：通过 ${pass} / 失败 ${fails.length}`);
if (fails.length) { for (const f of fails) console.log(`  - ${f}`); process.exit(1); }
