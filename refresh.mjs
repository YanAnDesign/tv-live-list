#!/usr/bin/env node
/**
 * 央视直播源刷新器
 *
 * 原理：央视网直播流的路径是可推导的，形如
 *   https://<CDN域名>/<CDN路径>/cdrmld<频道号>_1/index.m3u8?BR=<清晰度>
 * 同一路流在多个 CDN 域名上互为备份，逐个探测取第一个可用的。
 *
 * 稳定性设计（按优先级）：
 *   1. 粘性：上次可用的地址先验证，能用就不换 —— 避免地址天天变、盒子反复起播
 *   2. 轮询：粘性地址失效才去 6 个 CDN 出口里重新找一个
 *   3. 兜底：全挂时沿用上次地址（不验证），保证列表永远不会被刷空
 *
 * 用法：
 *   node refresh.mjs              正常刷新
 *   CCTV_BR=ud node refresh.mjs   换清晰度（td=720p ud=576p hd=480p md=360p）
 *
 * 输出：live.txt / live.m3u / tvbox.json / status.json
 * 退出码：0 = 全部到位；1 = 有频道彻底拿不到（交给 CI 告警）
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const BR = process.env.CCTV_BR || 'td';
const CONCURRENCY = Number(process.env.CCTV_CONCURRENCY || 6);
const TIMEOUT = Number(process.env.CCTV_TIMEOUT || 8000);
// 国内可用的 jsDelivr 镜像：cdn.jsdelivr.net 会被 RST，fastly 子域正常
const BASE_URL = (
  process.env.CCTV_BASE_URL || 'https://fastly.jsdelivr.net/gh/YanAnDesign/tv-live-list@main'
).replace(/\/$/, '');

// 同一路流的多个 CDN 出口，顺序即优先级
const CDN = [
  ['ldocctvwbcdbyte.volcfcdn.com', 'ldocctvwbcd'],
  ['ldocctvwbcdbd.a.bdydns.com', 'ldocctvwbcd'],
  ['ldncctvwbcdbyte.volcfcdn.com', 'ldncctvwbcd'],
  ['ldncctvwbcdbd.a.bdydns.com', 'ldncctvwbcd'],
  ['ldcctvwbcdbyte.volcfcdn.com', 'ldcctvwbcd'],
  ['ldocctvwbcdks.v.kcdnvip.com', 'ldocctvwbcd'],
];

const channels = JSON.parse(fs.readFileSync(path.join(HERE, 'channels.json'), 'utf8'));
const lastGoodPath = path.join(HERE, '.last-good.json');
let lastGood = {};
try {
  lastGood = JSON.parse(fs.readFileSync(lastGoodPath, 'utf8'));
} catch {}

async function isPlaylist(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: ctrl.signal });
    if (!res.ok) return false;
    const body = await res.text();
    return body.trimStart().startsWith('#EXTM3U');
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

const hostOf = (u) => {
  try {
    return new URL(u).host;
  } catch {
    return '';
  }
};

async function resolveChannel(ch, offset) {
  const prev = lastGood[ch.id];

  // 1. 粘性：上次地址能用就继续用
  if (prev && (await isPlaylist(prev))) {
    return { url: prev, host: hostOf(prev), state: 'kept' };
  }

  // 2. 轮询 CDN 出口
  const total = CDN.length;
  for (let i = 0; i < total; i++) {
    const [host, prefix] = CDN[(i + offset) % total];
    const base = `https://${host}/${prefix}/cdrmld${ch.id}_1/index.m3u8`;
    if (!(await isPlaylist(`${base}?b=200-2100`))) continue;
    const stream = `${base}?BR=${BR}`;
    if (await isPlaylist(stream)) return { url: stream, host, state: 'ok' };
  }

  // 3. 兜底：沿用上次地址，不验证
  if (prev) return { url: prev, host: hostOf(prev), state: 'cached' };

  return null;
}

async function pool(items, limit, fn) {
  const result = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      result[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return result;
}

const resolved = await pool(channels, CONCURRENCY, (ch, index) => resolveChannel(ch, index));

const live = [];
const status = {
  updatedAt: new Date().toISOString(),
  br: BR,
  total: channels.length,
  ok: 0,
  kept: 0,
  cached: 0,
  fail: 0,
  channels: [],
};

channels.forEach((ch, i) => {
  const r = resolved[i];
  if (!r) {
    status.fail++;
    status.channels.push({ id: ch.id, name: ch.name, state: 'fail' });
    return;
  }
  status[r.state]++;
  if (r.state === 'ok' || r.state === 'kept') lastGood[ch.id] = r.url;
  status.channels.push({ id: ch.id, name: ch.name, state: r.state, host: r.host, url: r.url });
  live.push({ ...ch, url: r.url });
});

// 按分组输出 TVBox 认识的 txt 格式
const groups = new Map();
for (const item of live) {
  if (!groups.has(item.group)) groups.set(item.group, []);
  groups.get(item.group).push(item);
}
let txt = '';
for (const [group, items] of groups) {
  txt += `${group},#genre#\n`;
  for (const item of items) txt += `${item.name},${item.url}\n`;
  txt += '\n';
}
txt = txt.trimEnd() + '\n';

let m3u = '#EXTM3U\n';
for (const item of live) {
  m3u += `#EXTINF:-1 tvg-name="${item.name}" group-title="${item.group}",${item.name}\n${item.url}\n`;
}

const tvbox = {
  lives: [
    {
      name: '央视自建源',
      type: 0,
      url: `${BASE_URL}/live.txt`,
      playerType: 1,
    },
  ],
};

fs.writeFileSync(path.join(HERE, 'live.txt'), txt);
fs.writeFileSync(path.join(HERE, 'live.m3u'), m3u);
fs.writeFileSync(path.join(HERE, 'tvbox.json'), JSON.stringify(tvbox, null, 2) + '\n');
fs.writeFileSync(path.join(HERE, 'status.json'), JSON.stringify(status, null, 2) + '\n');
fs.writeFileSync(lastGoodPath, JSON.stringify(lastGood, null, 2) + '\n');

const stamp = new Date().toLocaleString('zh-CN', { hour12: false });
console.log(
  `[${stamp}] 通道 ${live.length}/${channels.length} | 粘住 ${status.kept} 新取 ${status.ok} 兜底 ${status.cached} 失败 ${status.fail} | 清晰度 ${BR}`,
);
for (const c of status.channels) {
  if (c.state !== 'ok' && c.state !== 'kept') {
    console.log(`  ${c.state === 'fail' ? '✗' : '↺'} ${c.id} ${c.name}`);
  }
}

process.exit(status.fail > 0 ? 1 : 0);
