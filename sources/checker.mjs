#!/usr/bin/env node
/**
 * 苹果CMS采集接口每日检测器
 *
 * 功能：
 *   1. 从上游开源项目（GitHub 仓库）拉取社区维护的采集接口列表
 *   2. 对每个接口实测：连通性 → 关键词搜索 → 详情/播放地址 → （--full 模式）播放流抽查
 *   3. 生成：
 *      - output/tvbox.json                TVBox / FongMi 影视可直接导入的配置
 *      - output/libretv_apis.json         LibreTV「自定义API」清单（name + api）
 *      - output/libretv_customer_site.js  LibreTV 部署可直接替换的 js/customer_site.js
 *      - output/report.md                 人类可读的检测报告
 *      - output/checked_sources.json      机器可读的全量检测结果
 *      - output/history/<日期>.json       每日快照，便于追溯源失效时间
 *
 * 用法：
 *   node sources/checker.mjs            # 标准模式：连通+搜索+详情
 *   node sources/checker.mjs --full     # 增加播放流（m3u8）抽查
 *   node sources/checker.mjs --timeout 8000   # 自定义单请求超时（毫秒）
 *
 * 仅依赖 Node.js 内置模块（>=18，需支持全局 fetch）。
 * 本工具仅用于学习与个人技术研究，采集接口均来自公开社区分享。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUTPUT_DIR = path.join(ROOT, 'output');
const HISTORY_DIR = path.join(OUTPUT_DIR, 'history');
const UPSTREAMS_FILE = path.join(__dirname, 'upstreams.json');

// ---------- 参数 ----------
const argv = process.argv.slice(2);
const FULL_MODE = argv.includes('--full');
const timeoutIdx = argv.indexOf('--timeout');
const REQ_TIMEOUT = timeoutIdx > -1 ? Number(argv[timeoutIdx + 1]) || 10000 : 10000;
const CONCURRENCY = 8;
const SEARCH_WORDS = ['三体', '西游记', '爱情', '风云']; // 依次尝试，命中即通过
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || '';

// 直播源检测参数
const ACCEL_PREFIX = 'https://ghfast.top/'; // 国内加速前缀（GitHub 托管地址专用）
const LIVE_PROBE_TIMEOUT = 5000;  // 频道探测超时
const LIVE_PROBE_SAMPLE = 8;      // 每个直播源抽样探测的频道数（按分组取首频道）
const LIVE_MIN_HTTP_CHANNELS = 10; // 低于此数的 http 频道视为组播为主、不可公网播放

// ---------- 工具 ----------
function log(msg) {
  console.log(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);
}

async function fetchWithTimeout(url, { timeout = REQ_TIMEOUT, headers = {}, method = 'GET' } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, {
      method,
      signal: ctrl.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        Accept: 'application/json,text/plain,*/*',
        ...headers,
      },
      redirect: 'follow',
    });
    const text = await res.text();
    return { ok: res.ok, status: res.status, text, url: res.url || url };
  } finally {
    clearTimeout(timer);
  }
}

async function tryJson(url, opts) {
  try {
    const { ok, status, text } = await fetchWithTimeout(url, opts);
    if (!ok) return { fail: `HTTP ${status}` };
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object') return { fail: '非JSON对象' };
    return { data };
  } catch (e) {
    const reason = e.name === 'AbortError' ? '超时' : (e.cause && e.cause.code) || e.message;
    return { fail: String(reason).slice(0, 60) };
  }
}

// 规范化接口地址（不改真实路径，只去掉等价变形）：去 /from/<线路> 段、去 /at/json|m3u8 尾巴、折叠重复斜杠、去尾斜杠
// 注意：/api.php/provide/vod 与 /provide/vod 的等价只在 canonicalKey（去重/key）里做，不能改 API 本身的地址
function normalizeApi(url) {
  let u = String(url).trim();
  u = u.replace(/\/from\/[^/?#]+\/?/g, '/');
  u = u.replace(/\/at\/(?:json|m3u8)(?=[?#]|$)/i, '');
  u = u.replace(/([^:])\/{2,}/g, '$1/'); // 折叠路径中的重复斜杠（保留 scheme 的 ://）
  u = u.replace(/\/+$/, '');
  return u;
}

// 用于去重/key 的规范标识：小写 host(去 www) + 规范化 path（忽略协议差异）
function canonicalKey(url) {
  try {
    const p = new URL(url);
    const host = p.hostname.toLowerCase().replace(/^www\./, '');
    let pathname = p.pathname.replace(/\/{2,}/g, '/').replace(/\/+$/, '').toLowerCase();
    pathname = pathname.replace(/\/api\.php\/provide\/vod$/, '/provide/vod');
    return host + pathname;
  } catch {
    return String(url).toLowerCase();
  }
}

function dedupeKey(url) {
  return canonicalKey(url);
}

// 稳定 key：<域名slug>_<sha256(canonicalKey) 前 6 位>
// 顺序无关、跨天恒定；且是合法 JS 标识符（customer_site.js 直接用于对象字面量）
function stableKey(url) {
  const hash = crypto.createHash('sha256').update(canonicalKey(url)).digest('hex').slice(0, 6);
  let slug = 'src';
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^(www|api|cj|caiji)\./, '');
    slug = host.split('.')[0].replace(/[^a-z0-9]/g, '').slice(0, 10) || 'src';
  } catch { /* keep src */ }
  if (/^[0-9]/.test(slug)) slug = 's' + slug;
  return `${slug}_${hash}`;
}

// 站名清洗：去掉前缀 emoji/符号（🥬、🍀┃ 等），提升遥控器选源观感
function cleanName(name) {
  const s = String(name || '').trim();
  const cleaned = s.replace(/^[^\p{L}\p{N}]+/u, '').trim();
  return cleaned || s || '未命名源';
}

// ---------- 上游拉取 ----------
async function fetchUpstreamRaw(up) {
    // 直接 URL 上游：任意 HTTP(S) 配置地址（如 TVBox 接口），中文域名自动转 punycode
    if (up.url) {
        const url = new URL(up.url).href; // WHATWG URL 自动处理 IDN→punycode
        // 部分接口站按 UA 鉴别客户端：仅对 TVBox(okhttp) UA 返回 JSON，浏览器 UA 得到 HTML 入口页
        const headers = up.ua ? { 'User-Agent': up.ua } : {};
        const { ok, status, text } = await fetchWithTimeout(url, { timeout: 20000, headers });
        if (ok && text) return text;
        throw new Error(`URL 获取失败 HTTP ${status}: ${up.url}`);
    }

    const { repo, branch, file } = up;
    const url = `https://raw.githubusercontent.com/${repo}/${branch}/${file}`;
    try {
        const { ok, status, text } = await fetchWithTimeout(url, { timeout: 20000 });
        if (ok && text) return text;
        log(`  raw 获取失败(${status})，改用 GitHub API: ${repo}/${file}`);
    } catch (e) {
        log(`  raw 请求异常，改用 GitHub API: ${e.message}`);
    }
    const apiUrl = `https://api.github.com/repos/${repo}/contents/${file}?ref=${branch}`;
    const headers = {};
    if (GITHUB_TOKEN) headers.Authorization = `Bearer ${GITHUB_TOKEN}`;
    const { ok, status, text } = await fetchWithTimeout(apiUrl, { timeout: 20000, headers });
    if (!ok) throw new Error(`GitHub API 获取失败 HTTP ${status}: ${repo}/${file}`);
    const data = JSON.parse(text);
    if (data.encoding === 'base64') {
        return Buffer.from(data.content, 'base64').toString('utf-8');
    }
    throw new Error(`GitHub API 返回格式异常: ${repo}/${file}`);
}

function parseUpstream(name, format, rawText) {
  let data;
  try {
    data = JSON.parse(rawText.replace(/^\uFEFF/, ''));
  } catch (e) {
    log(`  [${name}] 解析失败：${e.message}`);
    return [];
  }
  const out = [];
  if (format === 'maccms_list' && Array.isArray(data.sources)) {
    for (const s of data.sources) {
      if (s && s.url && /provide\/vod/i.test(s.url)) {
        out.push({ name: s.name || '未命名源', api: s.url, from: s.from || null, upstream: name });
      }
    }
  } else if (format === 'tvbox_sites' && Array.isArray(data.sites)) {
    for (const s of data.sites) {
      if (s && typeof s.api === 'string' && /^https?:\/\//.test(s.api)) {
        if (/xml/i.test(s.api)) continue; // 跳过XML接口，LibreTV仅支持JSON
        // 标准苹果CMS JSON 接口：type=1；部分仓库（如 tvbox-sub）误标为 type=3 但 api 实为 provide/vod，一并兼容
        const isMaccms = Number(s.type) === 1 || /provide\/vod|inc\/apijson/i.test(s.api);
        if (!isMaccms) continue;
        out.push({ name: s.name || s.key || '未命名源', api: s.api, from: null, upstream: name });
      }
    }
  }
  return out;
}

// ---------- 接口验证 ----------
async function validateSource(src) {
  const api = normalizeApi(src.api);
  const result = {
    name: src.name,
    api,
    upstream: src.upstream,
    status: 'unknown',
    reason: '',
    total: null,
    sampleName: '',
    searchMs: null,
    playCheck: 'skipped',
    insecure: api.startsWith('http://'),
    checkedAt: new Date().toISOString(),
  };

  // 1) 连通 + 列表
  const list1 = await tryJson(`${api}?ac=list`);
  // fork 修复: list1 失败重试 list2 后, 必须用实际成功的那个结果做校验
  // (上游 bug: 重试成功仍读 list1.data → undefined.list 抛 TypeError)
  let listData = list1.data;
  if (list1.fail) {
    // 部分源路径大小写/写法差异，再原样试一次
    const list2 = await tryJson(`${src.api}?ac=list`);
    if (list2.fail) {
      result.status = 'unreachable';
      result.reason = `列表接口失败(${list1.fail})`;
      return result;
    }
    listData = list2.data;
  }
  if (!Array.isArray(listData.list)) {
    result.status = 'invalid';
    result.reason = '返回缺少 list 字段';
    return result;
  }

  // 2) 关键词搜索
  let searchData = null;
  for (const word of SEARCH_WORDS.slice(0, 2)) {
    const t0 = Date.now();
    const res = await tryJson(`${api}?ac=videolist&wd=${encodeURIComponent(word)}`);
    if (res.fail) {
      result.reason = `搜索失败(${res.fail})`;
      continue;
    }
    if (Array.isArray(res.data.list) && res.data.list.length > 0) {
      searchData = res.data;
      result.searchMs = Date.now() - t0;
      result.total = res.data.total ?? res.data.list.length;
      result.sampleName = res.data.list[0].vod_name || '';
      result.reason = '';
      break;
    } else {
      result.reason = `搜索"${word}"无结果`;
    }
  }
  if (!searchData) {
    result.status = 'search_empty';
    if (!result.reason) result.reason = '所有测试词均无结果';
    return result;
  }

  // 3) 详情 + 播放地址格式
  const first = searchData.list[0];
  const detail = await tryJson(`${api}?ac=videolist&ids=${first.vod_id}`);
  let playUrl = '';
  if (!detail.fail && Array.isArray(detail.data.list) && detail.data.list.length > 0) {
    playUrl = String(detail.data.list[0].vod_play_url || '');
  }
  if (!playUrl) {
    // 有些源 videolist 即含播放地址
    playUrl = String(first.vod_play_url || '');
  }
  if (/m3u8|mp4/i.test(playUrl)) {
    result.status = 'ok';
    result.reason = '搜索/详情/播放地址均正常';
  } else {
    result.status = 'no_play_url';
    result.reason = '详情未返回可播放地址';
    return result;
  }

  // 4)（--full）播放流抽查：合并 greatyingzi/cms-source-health 的两级判定
  //    L1 播放列表可读（#EXTM3U，master 跳 1 层变体）
  //    L2 首分片可取（GET Range，>1KB 且非 HTML —— 排除软404/质询页）
  //    注意：本检查跑在 GitHub 海外出口，部分国内 CDN 只拦机房 IP：
  //      L1 失败 → 'fail'（源大概率真死）
  //      L1 过 L2 败 → 'stream_blocked'（弱信号，只降权不判死，写入 streams-blocked.txt）
  if (FULL_MODE) {
    const m3u8Match = playUrl.match(/https?:\/\/[^\s#$]+\.m3u8/i);
    if (m3u8Match) {
      const probe = await probeM3u8(m3u8Match[0]);
      result.playCheck = probe;
      // 跨域名镜像指纹：只取 m3u8 的目录路径（不含域名/文件名），用于探测后镜像去重
      result.sampleFp = m3u8Fp(m3u8Match[0]);
    } else {
      result.playCheck = 'no-m3u8(mp4)';
    }
  }
  return result;
}

// m3u8 路径指纹（与 worker 的 fingerprint() 同逻辑）：去文件名段、小写、长度 ≥8 才有效
function m3u8Fp(url) {
  try {
    const u = new URL(url);
    let segs = u.pathname.split('/').filter(Boolean);
    if (segs.length && /\.[a-z0-9]{2,5}$/i.test(segs[segs.length - 1])) segs = segs.slice(0, -1);
    const fp = segs.join('/').toLowerCase();
    return fp.length >= 8 ? fp : '';
  } catch {
    return '';
  }
}

// 抽查一条 m3u8 可播性，返回 'ok' / 'stream_blocked' / 'fail(<原因>)'
async function probeM3u8(url) {
  // L1: 播放列表（master playlist 再跟 1 层 variant）
  let list;
  try {
    list = await fetchWithTimeout(url, { timeout: REQ_TIMEOUT });
  } catch (e) {
    return `fail(${e.name === 'AbortError' ? '超时' : e.cause?.code || e.message})`;
  }
  if (!list.ok || !list.text.includes('#EXTM3U')) return `fail(HTTP ${list.status})`;

  // 相对路径基准用「跟随重定向后的最终 URL」
  let playlistUrl = list.url || url;
  let playlistText = list.text;
  if (playlistText.includes('#EXT-X-STREAM-INF')) {
    const variant = playlistText.split(/\r?\n/).map(l => l.trim())
      .find(l => l && !l.startsWith('#'));
    if (!variant) return 'fail(master无变体)';
    playlistUrl = new URL(variant, playlistUrl).href;
    try {
      list = await fetchWithTimeout(playlistUrl, { timeout: REQ_TIMEOUT });
    } catch (e) {
      return `fail(variant ${e.name === 'AbortError' ? '超时' : '异常'})`;
    }
    if (!list.ok || !list.text.includes('#EXTM3U')) return `fail(variant HTTP ${list.status})`;
    playlistUrl = list.url || playlistUrl;
    playlistText = list.text;
  }

  // L2: 首个分片（相对路径基准是 variant/最终 playlist URL）
  const seg = playlistText.split(/\r?\n/).map(l => l.trim())
    .find(l => l && !l.startsWith('#'));
  if (!seg) return 'ok'; // 无分片行的极短列表，不因此判死
  const segUrl = new URL(seg, playlistUrl).href;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REQ_TIMEOUT);
    const res = await fetch(segUrl, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'okhttp/4.9.3', Range: 'bytes=0-16383' },
      redirect: 'follow',
    });
    // 流式读首块（≤16KB）即 cancel，防 CDN 忽略 Range 时白下 10MB .ts
    let buf = Buffer.alloc(0);
    try {
      const reader = res.body && res.body.getReader ? res.body.getReader() : null;
      if (reader) {
        while (buf.length < 16384) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) buf = Buffer.concat([buf, Buffer.from(value)]);
        }
        try { await reader.cancel(); } catch {}
      } else {
        buf = Buffer.from(await res.arrayBuffer());
      }
    } catch { /* 读流中断按已有字节判定 */ }
    clearTimeout(timer);
    const looksHtml = buf.slice(0, 512).toString('utf8').trimStart().startsWith('<');
    if (res.status >= 400 || looksHtml || buf.length < 1024) return 'stream_blocked';
    return 'ok';
  } catch (e) {
    return 'stream_blocked';
  }
}

async function runPool(tasks, limit) {
  const ret = new Array(tasks.length);
  let idx = 0;
  async function worker() {
    while (idx < tasks.length) {
      const my = idx++;
      ret[my] = await tasks[my]();
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  return ret;
}

// ---------- 直播（TV）源检测 ----------
// GitHub 托管的地址加上国内加速前缀（应用端实际使用加速地址，检测也针对加速地址）
function isGithubHosted(url) {
  return /^https?:\/\/(raw\.githubusercontent\.com|gist\.githubusercontent\.com)\//i.test(url)
    || /^https?:\/\/github\.com\/[^/]+\/[^/]+\/(raw|releases\/download)\//i.test(url);
}

function accelerate(url) {
  return isGithubHosted(url) ? ACCEL_PREFIX + url : url;
}

function guessLiveKind(url) {
  return /\.m3u8?($|\?)/i.test(url) ? 'm3u' : 'txt';
}

// 解析直播列表（m3u / tvbox txt 两种格式），返回 http(s) 可公网播放的频道
function parseLiveList(text, kind) {
  const channels = [];
  const groups = new Set();
  if (kind === 'txt') {
    let group = '其他';
    for (const raw of String(text).split(/\r?\n/)) {
      const t = raw.trim();
      if (!t) continue;
      if (t.endsWith('#genre#')) { group = t.split(',')[0].trim() || group; groups.add(group); continue; }
      const cIdx = t.indexOf(',');
      if (cIdx > 0) {
        const name = t.slice(0, cIdx).trim();
        const url = t.slice(cIdx + 1).trim();
        if (name && /^https?:\/\//i.test(url)) channels.push({ name, url, group });
      }
    }
  } else {
    const lines = String(text).split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].trim();
      if (!t.startsWith('#EXTINF')) continue;
      const gm = t.match(/group-title="([^"]*)"/);
      const group = gm ? gm[1].trim() : '其他';
      const name = t.slice(t.lastIndexOf(',') + 1).trim();
      let url = '';
      for (let j = i + 1; j < lines.length; j++) {
        const n = lines[j].trim();
        if (!n) continue;
        if (n.startsWith('#')) continue; // 跳过 EXTVLCOPT 等附加指令
        url = n;
        i = j;
        break;
      }
      if (name && /^https?:\/\//i.test(url)) { groups.add(group); channels.push({ name, url, group }); }
    }
  }
  return { channels, groups: Array.from(groups) };
}

// 频道可达性探测：拿到 2xx/3xx 响应即视为可达（不下载完整流）
async function probeChannel(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), LIVE_PROBE_TIMEOUT);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'okhttp/4.9.3' },
      redirect: 'follow',
    });
    if (res.status < 400) {
      try { await res.body?.cancel(); } catch {}
      return true;
    }
    try { await res.body?.cancel(); } catch {}
    return false;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function verifyLive(up) {
  const target = accelerate(up.url);
  const started = Date.now();
  try {
    let res = null;
    try {
      res = await fetchWithTimeout(target, { timeout: 30000 });
    } catch (e) {
      if (target === up.url) throw e;
    }
    // GitHub Actions 等海外出口访问国内加速前缀(ghfast.top)常 fetch failed
    // → 回退直连原地址再试一次；输出里仍写加速地址（国内电视端用）
    if ((!res || !res.ok) && target !== up.url) {
      try {
        const direct = await fetchWithTimeout(up.url, { timeout: 30000 });
        if (direct.ok) res = direct;
      } catch {}
    }
    if (!res || !res.ok) return { name: up.name, rawUrl: up.url, status: 'unreachable', fail: res ? `HTTP ${res.status}` : 'fetch failed' };
    const kind = up.kind || guessLiveKind(up.url);
    const list = parseLiveList(res.text, kind);
    if (list.channels.length < LIVE_MIN_HTTP_CHANNELS) {
      return { name: up.name, rawUrl: up.url, status: 'no_http_channels', fail: `仅 ${list.channels.length} 个 http 频道（多为组播/特殊协议，公网不可播）` };
    }
    // 抽样探测：每个分组取首个频道，最多 LIVE_PROBE_SAMPLE 个
    const picked = [];
    const seenGroups = new Set();
    for (const ch of list.channels) {
      if (!seenGroups.has(ch.group)) { seenGroups.add(ch.group); picked.push(ch); if (picked.length >= LIVE_PROBE_SAMPLE) break; }
    }
    for (const ch of list.channels) {
      if (picked.length >= LIVE_PROBE_SAMPLE) break;
      if (!picked.includes(ch)) picked.push(ch);
    }
    const probe = await runPool(picked.map(ch => () => probeChannel(ch.url)), 6);
    const probeOk = probe.filter(Boolean).length;
    return {
      name: up.name,
      url: target,
      rawUrl: up.url,
      kind,
      epg: up.epg || '',
      channels: list.channels.length,
      groups: list.groups.length,
      probeOk,
      probeTotal: picked.length,
      probeRatio: picked.length ? Math.round((probeOk / picked.length) * 100) : 0,
      status: 'ok',
      ms: Date.now() - started,
      comment: up.comment || '',
      channelList: list.channels,   // 供「精选直播」合成用（不写入 tvbox.json）
      prio: Number(up.prio) || 99,  // 精选时的源优先级（小=优先）
      curateOnly: !!up.curateOnly,  // 仅作精选原料，不直接进 tvbox.json 的 lives
    };
  } catch (e) {
    return { name: up.name, rawUrl: up.url, status: 'unreachable', fail: String(e.message || e).slice(0, 60) };
  }
}

// ---------- 点播源排序 / 镜像去重 ----------
// 播放抽查分层：0 可播 → 1 stream_blocked / mp4 → 2 其他 fail（403/超时/网络） → 3 404/410 死
function playTier(r) {
  const pc = String(r.playCheck || '');
  if (pc === 'ok') return 0;
  if (pc === 'stream_blocked' || pc === 'no-m3u8(mp4)') return 1;
  if (/404|410/.test(pc)) return 3;
  return 2;
}

function rankCompare(a, b) {
  const ta = playTier(a), tb = playTier(b);
  if (ta !== tb) return ta - tb;
  const sa = (Number.isFinite(a.searchMs) ? a.searchMs : 99999) + (a.insecure ? 250 : 0);
  const sb = (Number.isFinite(b.searchMs) ? b.searchMs : 99999) + (b.insecure ? 250 : 0);
  return sa - sb;
}

// 跨域名同后端镜像：sampleFp 相同的 ok 站只保留排序最靠前的一个（sampleFp 为空不参与）
function dedupeByFingerprint(list) {
  const sorted = [...list].sort(rankCompare);
  const seen = new Set();
  const out = [];
  for (const r of sorted) {
    const fp = r.sampleFp || '';
    if (fp) {
      if (seen.has(fp)) continue;
      seen.add(fp);
    }
    out.push(r);
  }
  return out;
}

// 最终站点列表：镜像去重 → 排序 → 截断（≤30，tier3 且排 15 之后裁掉）→ 写 key/quickSearch
function finalizeSites(results) {
  const ok = results.filter(r => r.status === 'ok');
  const ranked = dedupeByFingerprint(ok).sort(rankCompare);
  const kept = [];
  for (let i = 0; i < ranked.length && kept.length < 30; i++) {
    const r = ranked[i];
    if (playTier(r) === 3 && i >= 15) continue;
    kept.push(r);
  }
  kept.forEach((r, i) => {
    r.key = stableKey(r.api);
    r.quickSearch = i < 8 ? 1 : 0; // 只有 Top 8 参与电视全局快搜
  });
  return kept;
}

// ---------- 精选直播（curated m3u） ----------
const CURATED_MIN_CHANNELS = 30;
const CURATED_GROUPS = ['央视', '卫视', '影视频道', '少儿新闻纪实'];
const CURATED_EXTRA_WHITELIST = /(卡酷少儿|金鹰卡通|炫动卡通|优漫卡通|嘉佳卡通|哈哈炫动|深圳少儿|北京纪实|金鹰纪实|上海纪实|纪实人文|科教|探索|发现)/;
const CURATED_EXTRA_MAX = 20; // 少儿新闻纪实组上限
const SATELLITE_PROVINCES = ['北京', '天津', '河北', '山西', '内蒙古', '辽宁', '吉林', '黑龙江', '上海', '东方', '江苏', '浙江', '安徽', '福建', '东南', '江西', '山东', '河南', '湖北', '湖南', '广东', '深圳', '广西', '海南', '重庆', '四川', '贵州', '云南', '西藏', '陕西', '甘肃', '青海', '宁夏', '新疆', '延边', '厦门', '兵团', '农林', '三沙', '海峡'];
const CURATED_LIVE_URL = `https://raw.githubusercontent.com/${process.env.GITHUB_REPOSITORY || 'wredns/maccms-source-checker'}/main/output/live_curated.m3u`;

// 频道名归一：返回 { key, name, group } 或 null（不属目标分组 → 丢弃）
function canonChannel(rawName) {
  let n = String(rawName || '').replace(/[\s\u3000]+/g, '').replace(/[|｜]/g, '').trim();
  if (!n) return null;
  n = n.replace(/(超高清|高清|超清|蓝光|标清|流畅|测试|备用|H\.?265|HEVC|HD|FHD|UHD|4K|SD|\d{3,4}[pP])$/i, '');
  const cctv = n.match(/^(?:CCTV|中央(?:电视台)?|中央电视台)[-－—_]?(\d{1,2})(\+|PLUS)?/i);
  if (cctv) {
    const num = Number(cctv[1]);
    if (num >= 1 && num <= 17) {
      const plus = cctv[2] ? '+' : '';
      return { key: `CCTV-${num}${plus}`, name: `CCTV-${num}${plus}`, group: '央视' };
    }
  }
  if (/^CGTN/i.test(n)) return { key: 'CGTN', name: 'CGTN', group: '央视' };
  if (/卫视/.test(n)) {
    for (const p of SATELLITE_PROVINCES) {
      if (n.includes(p)) return { key: `${p}卫视`, name: `${p}卫视`, group: '卫视' };
    }
    return null;
  }
  if (/^CHC/i.test(n)) return { key: n.toUpperCase().slice(0, 20), name: n, group: '影视频道' };
  if (/(少儿|卡通|动画|新闻|纪实|纪录|探索)/.test(n)) {
    // 只保留知名频道（避免上百个地方「新闻综合」台塞爆列表）
    if (!CURATED_EXTRA_WHITELIST.test(n)) return null;
    const name = n.replace(/频道$/, '').slice(0, 20);
    return { key: name, name, group: '少儿新闻纪实' };
  }
  return null;
}

function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

// 单条候选流探测：2xx 且 content-type 非 HTML 视为可播；404/410/ENOTFOUND/ECONNREFUSED 视为强死
async function probeCuratedChannel(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4000);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'okhttp/4.9.3' },
      redirect: 'follow',
    });
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    try { await res.body?.cancel(); } catch {}
    if (res.status >= 400) return { ok: false, dead: res.status === 404 || res.status === 410 };
    if (ct.includes('text/html')) return { ok: false, dead: false };
    return { ok: true };
  } catch (e) {
    const code = (e.cause && e.cause.code) || '';
    return { ok: false, dead: /ENOTFOUND|ECONNREFUSED/.test(code) };
  } finally {
    clearTimeout(timer);
  }
}

// 由 liveResults 的 channelList 合成精选 m3u（返回 { count, text } 或 null）
async function buildCuratedLive(liveResults) {
  const byKey = new Map(); // key -> { key, name, group, cands: [{url, prio}] }
  for (const r of liveResults) {
    if (!r || r.status !== 'ok' || !Array.isArray(r.channelList)) continue;
    for (const ch of r.channelList) {
      const url = String(ch.url || '');
      if (!/^https?:\/\//i.test(url)) continue;
      if (/^https?:\/\/\[/i.test(url)) continue; // IPv6 字面量
      if (/^https?:\/\/(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/i.test(url)) continue; // 私网
      const c = canonChannel(ch.name);
      if (!c) continue;
      let e = byKey.get(c.key);
      if (!e) { e = { ...c, cands: [] }; byKey.set(c.key, e); }
      e.cands.push({ url, prio: r.prio || 99 });
    }
  }
  if (!byKey.size) { log('精选直播：无候选频道'); return null; }

  // 探测前裁剪：每频道按源优先级去重 host、最多 6 条候选（控制探测规模）
  const flat = [];
  for (const e of byKey.values()) {
    const seenHost = new Set();
    e.cands = [...e.cands].sort((a, b) => a.prio - b.prio).filter(c => {
      const h = hostOf(c.url);
      if (!h || seenHost.has(h)) return false;
      seenHost.add(h);
      return true;
    }).slice(0, 6);
    for (const c of e.cands) flat.push({ key: e.key, c });
  }
  log(`精选直播：${byKey.size} 个频道 / ${flat.length} 条候选流，开始探测`);
  // 探测（并发 12，单条 4s 超时）
  const probed = await runPool(flat.map(x => async () => ({ ...x, p: await probeCuratedChannel(x.c.url) })), 12);
  const byKeyProbed = new Map();
  for (const x of probed) {
    if (!byKeyProbed.has(x.key)) byKeyProbed.set(x.key, []);
    byKeyProbed.get(x.key).push(x);
  }

  const chosen = [];
  for (const [key, e] of byKey) {
    const list = byKeyProbed.get(key) || [];
    const okSorted = list.filter(x => x.p.ok).sort((a, b) => (a.c.prio - b.c.prio));
    const hostSeen = new Set();
    const streams = [];
    for (const x of okSorted) {
      const h = hostOf(x.c.url);
      if (!h || hostSeen.has(h)) continue;
      hostSeen.add(h);
      streams.push(x.c.url);
      if (streams.length >= 4) break;
    }
    // 防海外误杀保底：央视/卫视 2xx 不足 2 条 → 按源优先级用非 dead 候选补
    if (streams.length < 2 && (e.group === '央视' || e.group === '卫视')) {
      for (const x of list) {
        if (x.p.dead) continue;
        const h = hostOf(x.c.url);
        if (!h || hostSeen.has(h)) continue;
        hostSeen.add(h);
        streams.push(x.c.url);
        if (streams.length >= 2) break;
      }
    }
    if (streams.length) chosen.push({ ...e, streams });
  }

  // 分组排序：央视(CCTV 数字序) → 卫视(省份表序) → 影视 → 少儿新闻纪实
  const order = (c) => {
    const gi = CURATED_GROUPS.indexOf(c.group);
    if (c.group === '央视') {
      const m = c.key.match(/CCTV-(\d+)/);
      return [gi, m ? Number(m[1]) : 99, c.key];
    }
    if (c.group === '卫视') {
      const i = SATELLITE_PROVINCES.indexOf(c.key.replace('卫视', ''));
      return [gi, i < 0 ? 99 : i, c.key];
    }
    return [gi, 0, c.key];
  };
  chosen.sort((a, b) => {
    const oa = order(a), ob = order(b);
    return oa[0] - ob[0] || oa[1] - ob[1] || String(oa[2]).localeCompare(String(ob[2]));
  });

  // 少儿新闻纪实组封顶（≤20）
  const groupCount = {};
  const capped = chosen.filter(c => {
    groupCount[c.group] = (groupCount[c.group] || 0) + 1;
    return !(c.group === '少儿新闻纪实' && groupCount[c.group] > CURATED_EXTRA_MAX);
  });

  const lines = ['#EXTM3U'];
  for (const c of capped) {
    for (const u of c.streams) {
      lines.push(`#EXTINF:-1 tvg-name="${c.name}" group-title="${c.group}",${c.name}`);
      lines.push(u);
    }
  }
  const text = lines.join('\n') + '\n';
  log(`精选直播：${capped.length} 个频道 / ${lines.length > 1 ? (lines.length - 1) / 2 : 0} 条流 / ${Math.round(text.length / 1024)}KB`);
  if (capped.length < CURATED_MIN_CHANNELS) {
    log(`精选直播：频道数 ${capped.length} < ${CURATED_MIN_CHANNELS}，跳过覆盖（保留旧文件）`);
    return { count: capped.length, text: null };
  }
  return { count: capped.length, text };
}

// ---------- 输出 ----------
function buildOutputs(results, liveResults = [], curated = null) {
  const now = new Date().toISOString();
  const okAll = results.filter(r => r.status === 'ok').length;
  const okList = finalizeSites(results); // 镜像去重 + 排序 + 截断(≤30) + key/quickSearch
  const liveOk = liveResults
    .filter(r => r.status === 'ok')
    .sort((a, b) => (b.probeRatio - a.probeRatio) || (b.channels - a.channels));

  // 直播 lives：精选（curated）置顶，其余非 curateOnly 的可用源随后
  const lives = [];
  const curatedOk = curated && curated.text && curated.count >= CURATED_MIN_CHANNELS;
  // 当天频道不足（curated.text null）但仓库里还有旧 live_curated.m3u → 继续保留该条目，不断链
  // curated 可能为 null（所有直播上游同挂）→ 不能依赖 curated 对象判是否有旧文件
  const curatedPrev = !curatedOk && fs.existsSync(path.join(OUTPUT_DIR, 'live_curated.m3u'));
  if (curatedOk || curatedPrev) {
    lives.push({ name: curatedOk ? `精选直播（${curated.count}台）` : '精选直播', type: 0, url: CURATED_LIVE_URL });
  }
  for (const r of liveOk) {
    if (r.curateOnly) continue;
    const item = { name: `${r.name}（${r.channels}台）`, type: 0, url: r.url };
    if (r.epg) item.epg = r.epg;
    lives.push(item);
  }

  // TVBox / FongMi 影视TV 配置（点播 sites + 直播 lives）
  const tvbox = {
    name: '星辰TVBox 每日实测源（点播+直播）',
    notes: `检测时间 ${now}；点播 ${okList.length} 个实测可用接口（检测通过 ${okAll} 个），直播 ${liveOk.length} 个可用源。仅供学习研究，请勿商用。`,
    updated: now,
    sites: okList.map(r => ({
      key: r.key,
      name: cleanName(r.name),
      type: 1,
      api: r.api,
      searchable: 1,
      quickSearch: r.quickSearch,
      filterable: 1,
    })),
    lives,
    notice: `配置每日 08:30 自动更新；如当前地址失效，可依次尝试：${ACCEL_PREFIX.slice(0, -1)} / gh-proxy.com / cdn.jsdelivr.net 加速的同一仓库路径`,
  };

  // LibreTV 自定义API清单（页面设置 → 自定义API 中逐个添加时的 name + api）
  const libretvApis = {
    updated: now,
    count: okList.length,
    apis: okList.map(r => ({ name: cleanName(r.name), api: r.api })),
  };

  // LibreTV customer_site.js（可直接替换部署目录中的 js/customer_site.js）
  const jsEntries = okList
    .map(r => `    ${r.key}: {\n        api: '${r.api}',\n        name: '${cleanName(r.name).replace(/'/g, "\\'")}',\n    }`)
    .join(',\n');
  const customerSiteJs =
    `// 由 maccms-source-checker 自动生成于 ${now}\n` +
    `// 检测通过 ${okList.length}/${results.length} 个接口。仅用于个人学习研究。\n` +
    `const CUSTOMER_SITES = {\n${jsEntries}\n};\n\n` +
    `// 调用全局方法合并\n` +
    `if (window.extendAPISites) {\n    window.extendAPISites(CUSTOMER_SITES);\n} else {\n    console.error("错误：请先加载 config.js！");\n}\n`;

  // 检测报告
  const rows = results
    .map(r => {
      const badge =
        r.status === 'ok' ? '✅' :
        r.status === 'search_empty' ? '⚠️ 搜索空' :
        r.status === 'no_play_url' ? '⚠️ 无播放地址' :
        r.status === 'invalid' ? '❌ 格式异常' : '❌ 不可达';
      const play = r.playCheck === 'ok' ? '✅' : r.playCheck === 'skipped' ? '—' : `❌ ${r.playCheck}`;
      // 转义名称/字段中的 | 与换行，避免破坏 Markdown 表格
      const esc = s => String(s ?? '').replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');
      return `| ${badge} | ${esc(r.name)} | \`${esc(r.api)}\` | ${r.total ?? '-'} | ${r.searchMs ?? '-'}ms | ${play} | ${esc(r.upstream)} |`;
    })
    .join('\n');

  // 直播源报告
  const liveRows = liveResults
    .map(r => {
      const badge = r.status === 'ok' ? '✅' : r.status === 'no_http_channels' ? '⚠️ 组播为主' : '❌ 不可达';
      const esc = s => String(s ?? '').replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');
      const info = r.status === 'ok' ? `${r.channels} 台 / ${r.groups} 组 / 抽样 ${r.probeOk}/${r.probeTotal}` : esc(r.fail || r.status);
      return `| ${badge} | ${esc(r.name)} | ${info} | ${r.status === 'ok' ? `${r.probeRatio}%` : '—'} | ${esc(r.rawUrl || r.url || '')} |`;
    })
    .join('\n');
  const liveSection = liveResults.length
    ? `\n## 直播（TV）源检测\n\n| 状态 | 名称 | 频道/分组/抽样 | 频道可达率 | 原始地址 |\n|---|---|---|---|---|\n${liveRows}\n\n> 抽样探测仅验证频道 HTTP 可达性，不等于实际可播放（部分源有地区/网络限制）。GitHub 托管的直播列表在配置中已替换为国内加速地址。\n`
    : '';

  const report =
    `# 采集接口与直播源检测报告\n\n` +
    `- **检测时间**：${now}\n` +
    `- **模式**：${FULL_MODE ? 'full（含播放流抽查）' : 'standard（连通+搜索+详情）'}\n` +
    `- **点播结果**：${okAll} 个可用（精选保留 ${okList.length} 个）/ 共检测 ${results.length} 个接口\n` +
    (liveResults.length ? `- **直播结果**：${liveOk.length} 个可用 / 共检测 ${liveResults.length} 个源\n` : '') +
    `\n| 状态 | 名称 | 接口地址 | 片库总数 | 搜索耗时 | 播放抽查 | 来源 |\n|---|---|---|---|---|---|---|\n${rows}\n${liveSection}\n` +
    `> 采集接口与直播列表均来自公开社区分享，本工具仅做可用性检测，仅供学习研究，请勿用于商业用途。\n`;

  const machine = {
    updated: now,
    mode: FULL_MODE ? 'full' : 'standard',
    summary: {
      total: results.length,
      ok: okAll,
      kept: okList.length,
      curatedChannels: curated && curated.text ? curated.count : 0,
      searchEmpty: results.filter(r => r.status === 'search_empty').length,
      noPlayUrl: results.filter(r => r.status === 'no_play_url').length,
      invalid: results.filter(r => r.status === 'invalid').length,
      unreachable: results.filter(r => r.status === 'unreachable').length,
      streamBlocked: results.filter(r => r.playCheck === 'stream_blocked').length,
      liveTotal: liveResults.length,
      liveOk: liveOk.length,
    },
    results,
    // channelList（上千条频道）只用于当天合成精选 m3u，不写进 checked_sources.json / history（否则每天 +1.5MB）
    liveResults: liveResults.map(({ channelList, ...rest }) => rest),
  };

  // 两级信号（合并 cms-source-health）：接口死 ≠ 流被海外CDN拦
  //   dead            = 接口不可用 → 强信号，可剔除
  //   streams-blocked = 接口通但首分片在海外出口失败 → 弱信号，国内可能正常，只降权
  machine.streamsBlocked = results
    .filter(r => r.status === 'ok' && r.playCheck === 'stream_blocked')
    .map(r => r.api);

  return { tvbox, libretvApis, customerSiteJs, report, machine, curatedText: curated && curated.text ? curated.text : null };
}

function writeOutputs(out) {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  fs.mkdirSync(HISTORY_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUTPUT_DIR, 'tvbox.json'), JSON.stringify(out.tvbox, null, 2));
  fs.writeFileSync(path.join(OUTPUT_DIR, 'libretv_apis.json'), JSON.stringify(out.libretvApis, null, 2));
  fs.writeFileSync(path.join(OUTPUT_DIR, 'libretv_customer_site.js'), out.customerSiteJs);
  fs.writeFileSync(path.join(OUTPUT_DIR, 'report.md'), out.report);
  fs.writeFileSync(path.join(OUTPUT_DIR, 'checked_sources.json'), JSON.stringify(out.machine, null, 2));
  if (Array.isArray(out.machine.streamsBlocked)) {
    fs.writeFileSync(path.join(OUTPUT_DIR, 'streams-blocked.txt'),
      out.machine.streamsBlocked.join('\n') + (out.machine.streamsBlocked.length ? '\n' : ''));
  }
  const dateStamp = new Date().toISOString().slice(0, 10);
  fs.writeFileSync(path.join(HISTORY_DIR, `${dateStamp}.json`), JSON.stringify(out.machine, null, 2));
  // 精选直播 m3u：当天频道数不足（<30）时 curatedText 为 null → 不覆盖旧文件
  if (out.curatedText) fs.writeFileSync(path.join(OUTPUT_DIR, 'live_curated.m3u'), out.curatedText);
}

// ---------- 主流程 ----------
async function main() {
  log(`开始检测（模式：${FULL_MODE ? 'full' : 'standard'}，单请求超时 ${REQ_TIMEOUT}ms）`);

  // 1. 拉取上游
  const cfg = JSON.parse(fs.readFileSync(UPSTREAMS_FILE, 'utf-8'));
  // 上游并发拉取（池 4），跳过 disabled
  const ups = (cfg.upstreams || []).filter(up => !up.disabled);
  const perUp = await runPool(ups.map(up => async () => {
    log(`拉取上游 ${up.name} (${up.url || `${up.repo}/${up.file}`}) ...`);
    try {
      const raw = await fetchUpstreamRaw(up);
      const parsed = parseUpstream(up.name, up.format, raw);
      log(`  解析到 ${parsed.length} 个接口`);
      return parsed;
    } catch (e) {
      log(`  ⚠️ 上游获取失败：${e.message}`);
      return [];
    }
  }), 4);
  const collected = perUp.flat();

  // 2. 去重（先 normalizeApi 再 dedupeKey；冲突优先 https）
  const seen = new Map(); // key -> index in sources
  const sources = [];
  for (const s of collected) {
    const api = normalizeApi(s.api);
    const k = dedupeKey(api);
    if (seen.has(k)) {
      const prev = sources[seen.get(k)];
      if (prev && prev.api.startsWith('http://') && api.startsWith('https://')) prev.api = api;
      continue;
    }
    seen.set(k, sources.length);
    sources.push({ ...s, api });
  }
  log(`合并去重后共 ${sources.length} 个待检测接口`);

  // 3. 并发验证
  const results = await runPool(sources.map(s => () => validateSource(s)), CONCURRENCY);

  // 3.5 直播（TV）源检测
  let liveResults = [];
  const liveUps = (cfg.liveUpstreams || []).filter(up => !up.disabled);
  if (liveUps.length) {
    log(`开始直播（TV）源检测：${liveUps.length} 个上游（GitHub 地址经 ${ACCEL_PREFIX} 加速后实测）`);
    liveResults = await runPool(liveUps.map(up => () => verifyLive(up)), 4);
    const liveOk = liveResults.filter(r => r.status === 'ok');
    for (const r of liveResults) {
      log(r.status === 'ok'
        ? `  ✅ ${r.name}：${r.channels} 台 / ${r.groups} 组 / 抽样可达 ${r.probeOk}/${r.probeTotal}`
        : `  ❌ ${r.name}：${r.fail || r.status}`);
    }
    log(`直播源检测完成：${liveOk.length}/${liveResults.length} 个可用`);
  }

  // 3.6 精选直播（curated m3u）
  const curated = await buildCuratedLive(liveResults);

  // 4. 生成并写盘
  const out = buildOutputs(results, liveResults, curated);
  writeOutputs(out);

  const okCount = results.filter(r => r.status === 'ok').length;
  log(`检测完成：${okCount}/${results.length} 个接口可用`);
  log(`输出文件：output/tvbox.json | output/libretv_apis.json | output/libretv_customer_site.js | output/report.md | output/checked_sources.json | output/live_curated.m3u | output/history/`);
  if (results.filter(r => r.status === 'ok').length === 0) {
    process.exitCode = 1; // 全部失效时让 CI 报警
  }
}

// 仅作为脚本直接运行时才执行主流程（被 import 时不执行，便于单测内部函数）
const isMain = (() => {
  try { return path.resolve(process.argv[1] || '') === fileURLToPath(import.meta.url); }
  catch { return false; }
})();
if (isMain) {
  main().catch(e => {
    console.error('检测流程异常：', e);
    process.exit(1);
  });
}

export {
  normalizeApi, canonicalKey, dedupeKey, stableKey, cleanName,
  playTier, rankCompare, dedupeByFingerprint, finalizeSites,
  canonChannel, parseLiveList, buildCuratedLive, m3u8Fp,
};
