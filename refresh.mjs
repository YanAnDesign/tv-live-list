#!/usr/bin/env node
/**
 * 央视直播源刷新器
 *
 * 原理：央视网直播流的路径是可推导的，形如
 *   https://<CDN域名>/<CDN路径>/cdrmld<频道号>_1/index.m3u8?BR=<清晰度>
 * 同一路流在多个 CDN 域名上互为备份，逐个探测取第一个可用的。
 *
 * 用法：
 *   node refresh.mjs              正常刷新
 *   CCTV_BR=ud node refresh.mjs   换清晰度（td=720p ud=576p hd=480p md=360p）
 *
 * 输出：live.txt / live.m3u / tvbox.json / status.json
 * 失败时自动沿用上一次可用的地址，不会把列表刷空。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const BR = process.env.CCTV_BR || 'td';
const CONCURRENCY = Number(process.env.CCTV_CONCURRENCY || 5);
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
const lastGood = fs.existsSync(lastGoodPath)
  ? JSON.parse(fs.readFileSync(lastGoodPath, 'utf8'))
  : {};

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

async function resolveChannel(ch, offset) {
  const total = CDN.length;
  for (let i = 0; i < total; i++) {
    const [host, prefix] = CDN[(i + offset) % total];
    const base = `https://${host}/${prefix}/cdrmld${ch.id}_1/index.m3u8`;
    if (!(await isPlaylist(`${base}?b=200-2100`))) continue;
    const stream = `${base}?BR=${BR}`;
    if (await isPlaylist(stream)) return { url: stream, host, cached: false };
  }
  if (lastGood[ch.id]) {
    return { url: lastGood[ch.id], host: new URL(lastGood[ch.id]).host, cached: true };
  }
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
const status = { updatedAt: new Date().toISOString(), br: BR, ok: 0, cached: 0, fail: 0, channels: [] };

channels.forEach((ch, i) => {
  const r = resolved[i];
  if (!r) {
    status.fail++;
    status.channels.push({ id: ch.id, name: ch.name, state: 'fail' });
    return;
  }
  if (r.cached) status.cached++;
  else {
    status.ok++;
    lastGood[ch.id] = r.url;
  }
  status.channels.push({ id: ch.id, name: ch.name, state: r.cached ? 'cached' : 'ok', url: r.url });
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
  `[${stamp}] 通道 ${live.length}/${channels.length} | 新取 ${status.ok} 沿用 ${status.cached} 失败 ${status.fail} | 清晰度 ${BR}`,
);
for (const c of status.channels) {
  if (c.state !== 'ok') console.log(`  ${c.state === 'fail' ? '✗' : '↺'} ${c.id} ${c.name}`);
}
