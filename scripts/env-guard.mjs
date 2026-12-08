#!/usr/bin/env node
/**
 * env-guard.mjs — 开工前的「环境指纹 + 动作模板」体检（纯只读，默认只告警）
 *
 * 解决两件事（都已真实踩过）：
 *   1) 换网络（换 WiFi / 插网线 / 开代理）导致账号被踢下线、禁扫码。
 *      本脚本不查公网 IP、不外呼任何服务，只用本机特征：活动网卡的 MAC + /24 网段、
 *      Windows 的 WiFi SSID/BSSID、代理环境变量。与上次快照比对，变了就提醒。
 *   2) 站点改版后动作模板（templates/actions/*.json）缺字段，跑到第 N 个人才发现点不中。
 *      本脚本在开工前把模板结构过一遍，缺什么直接点出来。
 *
 * 设计纪律（别破坏）：
 *   - 只读。除了自己的快照文件，不写任何东西；不点页面、不开标签、不碰登录态。
 *   - 默认只告警（退出码 0）。加 --strict 才在「环境变了 / 模板有问题」时拒绝开工（退出码 4）。
 *     默认不阻断，是为了不干扰已经跑通的生产节奏。
 *
 * 用法：
 *   node scripts/env-guard.mjs                        # 体检 + 与上次比对，写入当前快照
 *   node scripts/env-guard.mjs --strict               # 有问题就退出 4（可接在 greet 前面当门禁）
 *   node scripts/env-guard.mjs --action <f> --json    # 指定动作模板 / 机器可读输出
 *   node scripts/env-guard.mjs --no-save              # 只体检，不更新基线
 *   node scripts/env-guard.mjs --reset                # 把当前环境记为基线（换网络后第一次用）
 *
 * 退出码：0 正常 / 4 有阻断项（仅 --strict）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const invokedDirectly = !!(process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href);

function opt(name, def = null) {
  const i = process.argv.indexOf('--' + name);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}
const flag = (n) => process.argv.includes('--' + n);

// ─────────────────────────────────────────────────────────── 指纹采集

/** 读 Windows 的 WiFi 名称与 BSSID；非 Windows 或读不到就返回 null（不报错）。 */
function readWlan() {
  if (process.platform !== 'win32') return null;
  try {
    const out = execFileSync('netsh', ['wlan', 'show', 'interfaces'], {
      encoding: 'utf8', timeout: 4000, windowsHide: true,
    });
    const pick = (re) => { const m = out.match(re); return m ? m[1].trim() : ''; };
    // 中英文系统的字段名都带 SSID / BSSID，可直接正则
    const ssid = pick(/^\s*SSID\s*:\s*(.+)$/m);
    const bssid = pick(/^\s*BSSID\s*:\s*(.+)$/m);
    if (!ssid && !bssid) return null;
    return { ssid, bssid };
  } catch {
    return null; // 没开 WiFi、被沙箱拦截、命令不存在 —— 一律降级，不影响开工
  }
}

function proxyEnv() {
  const keys = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy'];
  const hit = {};
  for (const k of keys) if (process.env[k]) hit[k] = String(process.env[k]);
  return hit;
}

/** 采集当前环境指纹（只含本机特征，不含任何账号信息）。 */
export function collectFingerprint() {
  const adapters = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      adapters.push({
        name,
        mac: String(a.mac || '').toLowerCase(),
        // 只留 /24 网段：同一网络的 DHCP 换 IP 不算环境变化
        subnet: String(a.address).split('.').slice(0, 3).join('.'),
      });
    }
  }
  adapters.sort((x, y) => (x.name + x.mac).localeCompare(y.name + y.mac));
  return {
    ts: new Date().toISOString(),
    host: os.hostname(),
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    platform: `${process.platform}/${process.arch}`,
    node: process.version,
    adapters,
    subnets: adapters.map((a) => `${a.name}|${a.mac}|${a.subnet}`),
    wlan: readWlan(),
    proxy: proxyEnv(),
  };
}

/**
 * 比对两次指纹。只把「网络相关」的变化算成风险，其他（主机名/时区/Node 版本）只提示。
 * @returns {{networkChanged:boolean, reasons:string[], notes:string[]}}
 */
export function compareFingerprint(prev, cur) {
  const reasons = [];
  const notes = [];
  if (!prev || typeof prev !== 'object') return { networkChanged: false, reasons, notes: ['首次运行，已把当前环境记为基线'] };

  const a = new Set(prev.subnets || []);
  const b = new Set(cur.subnets || []);
  const added = [...b].filter((x) => !a.has(x));
  const removed = [...a].filter((x) => !b.has(x));
  if (added.length || removed.length) {
    reasons.push(`活动网卡变化：新增 ${added.length} 项 / 消失 ${removed.length} 项（换网卡、插拔网线、开关热点都会这样）`);
  }

  const ps = prev.wlan?.ssid || '';
  const cs = cur.wlan?.ssid || '';
  if (ps && cs && ps !== cs) reasons.push(`WiFi 变了：「${ps}」→「${cs}」`);
  else if (ps && cs && prev.wlan?.bssid && cur.wlan?.bssid && prev.wlan.bssid !== cur.wlan.bssid) {
    reasons.push('WiFi 名字没变但接入点（BSSID）变了——同一名字的两个路由器，平台侧算不同网络');
  }

  const pk = Object.keys(prev.proxy || {}).sort().join(',');
  const ck = Object.keys(cur.proxy || {}).sort().join(',');
  if (pk !== ck) reasons.push(`代理开关状态变化：${pk || '无'} → ${ck || '无'}`);

  if (prev.host !== cur.host) notes.push(`主机名变了：${prev.host} → ${cur.host}`);
  if (prev.tz !== cur.tz) notes.push(`时区变了：${prev.tz} → ${cur.tz}`);
  if (prev.node !== cur.node) notes.push(`Node 版本变了：${prev.node} → ${cur.node}`);

  return { networkChanged: reasons.length > 0, reasons, notes };
}

// ─────────────────────────────────────────────────────────── 模板自检

const REQUIRED_SECTIONS = ['site', 'entryUrl', 'card', 'greetBtn', 'continueBtn', 'successSignals', 'verify', 'preClick', 'riskProbe'];

/**
 * 动作模板结构自检：只查「缺了就会静默失败」的项，不评价选择器对不对（那要干跑验）。
 * @returns {string[]} 问题清单，空数组 = 通过
 */
export function checkActionTemplate(action) {
  const problems = [];
  if (!action || typeof action !== 'object') return ['模板不是 JSON 对象'];

  for (const k of REQUIRED_SECTIONS) {
    if (action[k] == null || action[k] === '') problems.push(`缺少必填段：${k}`);
  }

  const named = [
    ['card.root', action?.card?.root],
    ['card.inner', action?.card?.inner],
    ['greetBtn', action?.greetBtn],
    ['continueBtn', action?.continueBtn],
  ];
  for (const [k, v] of named) {
    if (typeof v !== 'string' || !v.trim()) problems.push(`${k} 为空或不是字符串——这一项空了，定位/判定必然失效`);
  }

  for (const k of ['root', 'inner']) {
    const v = action?.card?.[k];
    if (typeof v === 'string' && v.trim() && !v.includes('{id}')) {
      problems.push(`card.${k} 没有 {id} 占位——无法按人定位到某一张卡`);
    }
  }

  const words = action?.successSignals?.continueTexts;
  if (!Array.isArray(words) || !words.length) {
    problems.push('successSignals.continueTexts 为空——成功判据会退化，等于「永远判不出成功」');
  }

  if (!action?.verify || typeof action.verify !== 'object' || !Object.keys(action.verify).length) {
    problems.push('verify 段为空——事后核验会没有依据');
  }

  // 同一个选择器被塞进两个不同用途，是最常见的复制粘贴事故
  const pairs = [['greetBtn', action?.greetBtn], ['continueBtn', action?.continueBtn]];
  const seen = new Map();
  for (const [k, v] of pairs) {
    if (typeof v !== 'string' || !v.trim()) continue;
    if (seen.has(v)) problems.push(`${k} 与 ${seen.get(v)} 的选择器完全相同——按钮切换会判不出来`);
    else seen.set(v, k);
  }

  return problems;
}

/** 列出 templates/actions 下的全部模板；--action 指定时只用那一个。 */
export function resolveActionFiles(argvAction) {
  if (argvAction && argvAction !== true) return [path.resolve(String(argvAction))];
  const dir = path.join(ROOT, 'templates', 'actions');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => path.join(dir, f));
}

// ─────────────────────────────────────────────────────────── 主流程

function statePath() {
  const home = process.env.BOSS_MCP_HOME || path.join(os.homedir(), '.boss-hr-outreach');
  return path.resolve(String(opt('state', path.join(home, 'env-fingerprint.json'))));
}

function main() {
  const asJson = flag('json');
  const strict = flag('strict');
  const cur = collectFingerprint();
  const sp = statePath();

  let prev = null;
  try { prev = JSON.parse(fs.readFileSync(sp, 'utf8')); } catch { /* 首次运行 */ }
  if (flag('reset')) prev = null;

  const cmp = compareFingerprint(prev, cur);

  const tmplProblems = [];
  for (const f of resolveActionFiles(opt('action'))) {
    try {
      const action = JSON.parse(fs.readFileSync(f, 'utf8'));
      for (const p of checkActionTemplate(action)) tmplProblems.push(`${path.basename(f)}：${p}`);
    } catch (e) {
      tmplProblems.push(`${path.basename(f)}：读取/解析失败 —— ${e.message}`);
    }
  }

  const blocking = cmp.networkChanged || tmplProblems.length > 0;

  if (asJson) {
    console.log(JSON.stringify({
      ts: cur.ts, statePath: sp, networkChanged: cmp.networkChanged,
      reasons: cmp.reasons, notes: cmp.notes, templateProblems: tmplProblems,
      blocking: strict && blocking, fingerprint: cur,
    }, null, 2));
  } else {
    console.log('===== 开工前体检 =====');
    console.log(`主机 ${cur.host}　时区 ${cur.tz}　Node ${cur.node}`);
    const net = cur.wlan?.ssid ? `WiFi「${cur.wlan.ssid}」` : (cur.adapters.length ? `${cur.adapters.length} 个活动网卡` : '未发现活动网卡');
    console.log(`网络 ${net}　${Object.keys(cur.proxy).length ? '已开代理：' + Object.keys(cur.proxy).join(',') : '未设代理'}`);
    console.log(`基线 ${prev ? prev.ts : '（无）'}　${sp}`);
    console.log('');

    if (!prev) console.log('· 首次运行：已把当前环境记为基线。');
    else if (!cmp.networkChanged) console.log('✅ 网络环境与基线一致。');
    for (const r of cmp.reasons) console.log(`⚠ ${r}`);
    for (const n of cmp.notes) if (!n.startsWith('首次运行')) console.log(`· ${n}`);
    if (cmp.networkChanged) {
      console.log('  → 平台侧把「账号 + 设备 + 网络」当一组凭据。换网后开工，等于让账号从另一套环境进来。');
      console.log('  → 建议：先在这个网络下登录一次并确认页面正常，再执行触达；确认无误后跑 --reset 更新基线。');
    }

    console.log('');
    if (!resolveActionFiles(opt('action')).length) console.log('· 没找到 templates/actions/*.json，跳过模板自检。');
    else if (!tmplProblems.length) console.log('✅ 动作模板结构完整。');
    for (const p of tmplProblems) console.log(`⚠ ${p}`);

    console.log('');
    if (strict && blocking) console.log('⛔ --strict：存在阻断项，拒绝开工（退出码 4）。');
    else if (blocking) console.log('提示：本次只告警，不阻断。确认环境无误后可用 --reset 更新基线。');
    else console.log('结论：可以开工。');
  }

  // 只在「基线不存在」「环境没变」「显式 --reset」时更新基线。
  // 变了还自动覆盖，等于把提醒关掉——所以变了就不写，让提醒一直留到人确认后 --reset。
  const shouldSave = !prev || !cmp.networkChanged || flag('reset');
  if (!flag('no-save') && shouldSave) {
    try {
      fs.mkdirSync(path.dirname(sp), { recursive: true });
      fs.writeFileSync(sp, JSON.stringify(cur, null, 2), 'utf8');
    } catch (e) {
      if (!asJson) console.log(`（快照写入失败：${e.message}；下次仍会以旧基线比对）`);
    }
  }

  process.exit(strict && blocking ? 4 : 0);
}

if (invokedDirectly) main();
