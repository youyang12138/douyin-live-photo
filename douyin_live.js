#!/usr/bin/env node
/* ============================================================================
 *  抖音图文实况 → Motion Photo 一键提取（单文件版）
 *
 *  用法:
 *    node douyin_live.js                       # 交互式，粘贴链接回车
 *    node douyin_live.js "<抖音链接>"          # 直接跑
 *    node douyin_live.js "<抖音链接>" <输出目录>
 *    node douyin_live.js --samsung "<抖音链接>"   # 三星 SEFT 布局
 *    node douyin_live.js --no-video "<抖音链接>"  # 不另存独立 mp4
 *
 *  流程: 解析短链 → 浏览器加载 PC 站 note 页 → 从 SSR 提取图片项
 *        → 会话内下载无水印静图 + 实况视频 → WebP 转 JPG
 *        → ffmpeg 重封装 faststart → 合成 Motion Photo (MVIMG_xx.jpg)
 *        → 另存一份可直接播放的 mp4 (VID_xx.mp4，默认开)
 * ==========================================================================*/
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const readline = require('readline');
const { spawnSync } = require('child_process');

/* 程序自身所在目录。打包成 SEA 单文件 exe 后 __dirname 可能不可用，
 * 所以依次尝试 __dirname → exe 所在目录 → cwd。 */
function selfDir() {
  const cands = [];
  try { if (typeof __dirname === 'string') cands.push(__dirname); } catch (e) {}
  try { cands.push(path.dirname(process.execPath)); } catch (e) {}
  cands.push(process.cwd());
  for (const d of cands) {
    try { if (d && fs.existsSync(d) && fs.statSync(d).isDirectory()) return d; } catch (e) {}
  }
  return process.cwd();
}
const SELF = selfDir();

/* 「绿色版」支持：如果程序旁边自带 ms-playwright/（Chromium）和 ffmpeg/，
 * 自动指过去，这样解压即用，不需要 npm i / npx playwright install。
 * 用户已显式设置的环境变量优先，不覆盖。 */
function setupBundledRuntime() {
  if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
    for (const d of [SELF, path.dirname(SELF)]) {
      const p = path.join(d, 'ms-playwright');
      try {
        if (fs.existsSync(p) && fs.statSync(p).isDirectory()) {
          process.env.PLAYWRIGHT_BROWSERS_PATH = p;
          break;
        }
      } catch (e) {}
    }
  }
  if (!process.env.PLAYWRIGHT_DIR) {
    try {
      if (fs.existsSync(path.join(SELF, 'node_modules', 'playwright'))) {
        process.env.PLAYWRIGHT_DIR = SELF;
      }
    } catch (e) {}
  }
}
setupBundledRuntime();

/* Playwright 可能装在上级目录的 node_modules（工作区根），
 * 逐级向上找，找不到再报错，避免必须固定目录结构。
 * 用 createRequire 而不是裸 require：打包成单文件 .exe（Node SEA）后
 * 裸 require 只能加载内置模块，必须靠真实路径解析 node_modules。 */
function loadPlaywright() {
  const { createRequire } = require('module');
  const roots = [];
  if (process.env.PLAYWRIGHT_DIR) roots.push(process.env.PLAYWRIGHT_DIR);
  try { roots.push(__dirname); } catch (e) {}
  roots.push(path.dirname(process.execPath));
  roots.push(process.cwd());

  const tries = [];
  for (const r of roots) {
    let dir = r;
    for (let i = 0; i < 6; i++) {
      const cand = path.join(dir, 'node_modules', 'playwright');
      tries.push(cand);
      try { return createRequire(path.join(dir, 'noop.js'))(cand); } catch (e) {}
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  console.error(
    '\x1b[31m找不到 playwright。\x1b[0m\n' +
      '请在程序所在目录（或其上级）执行:  npm i playwright && npx playwright install chromium\n' +
      '或设置环境变量 PLAYWRIGHT_DIR 指向含 node_modules 的目录。',
  );
  process.exit(1);
}
const { chromium } = loadPlaywright();

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/* ------------------------------ 小工具 ---------------------------------- */
const C = {
  reset: '\x1b[0m', dim: '\x1b[2m', bold: '\x1b[1m',
  red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', cyan: '\x1b[36m',
};
const log = (...a) => console.log(...a);
const step = (n, t) => log(`\n${C.cyan}==[${n}]${C.reset} ${C.bold}${t}${C.reset}`);
const ok = (m) => log(`  ${C.green}✔${C.reset} ${m}`);
const warn = (m) => log(`  ${C.yellow}!${C.reset} ${m}`);
const bad = (m) => log(`  ${C.red}✘${C.reset} ${m}`);
const kb = (n) => Math.round(n / 1024) + 'KB';

function findFfmpeg() {
  const cands = [];
  if (process.env.FFMPEG) cands.push(process.env.FFMPEG);
  cands.push(
    // 绿色版自带位置优先
    path.join(SELF, 'ffmpeg', 'ffmpeg.exe'),
    path.join(SELF, 'ffmpeg.exe'),
    path.join(SELF, 'bin', 'ffmpeg.exe'),
    path.join(SELF, 'tools', 'ffmpeg.exe'),
    // 非 Windows
    path.join(SELF, 'ffmpeg', 'ffmpeg'),
    path.join(SELF, 'ffmpeg'),
    // 常见安装位置兜底
    'C:/ffmpeg/bin/ffmpeg.exe',
    '/usr/bin/ffmpeg',
    '/usr/local/bin/ffmpeg',
    '/opt/homebrew/bin/ffmpeg',
  );
  for (const p of cands) {
    try { if (fs.existsSync(p)) return p; } catch (e) {}
  }
  // 退而求其次：PATH 里找
  const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['ffmpeg'], { encoding: 'utf8' });
  if (r.status === 0 && r.stdout) {
    const first = r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
    if (first && fs.existsSync(first)) return first;
  }
  return null;
}

/* --------------------------- 1. 解析短链 -------------------------------- */
function headLocation(url, depth = 0) {
  return new Promise((resolve) => {
    if (depth > 6) return resolve(null);
    const req = https.request(
      url,
      { method: 'GET', headers: { 'User-Agent': UA, Accept: '*/*' }, timeout: 25000 },
      (res) => {
        const loc = res.headers.location;
        res.resume();
        if (loc) return resolve(new URL(loc, url).href);
        resolve(url);
      },
    );
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.end();
  });
}

async function resolveAwemeId(input) {
  // 支持直接粘贴整段分享文案："7.43 复制打开抖音... https://v.douyin.com/xxxx/ 03/12"
  const urlM = input.match(/https?:\/\/[^\s"'<>，。、]+/i);
  if (urlM) input = urlM[0];

  // 已经带 ID 的情况
  let m = input.match(/(?:note|slides|video)\/(\d{10,})/);
  if (m) return m[1];
  m = input.match(/[?&]modal_id=(\d{10,})/);
  if (m) return m[1];

  let url = input.trim();
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  let cur = url;
  for (let i = 0; i < 6; i++) {
    const next = await headLocation(cur);
    if (!next) break;
    cur = next;
    const mm = cur.match(/(?:note|slides|video)\/(\d{10,})/);
    if (mm) return mm[1];
    const mm2 = cur.match(/modal_id=(\d{10,})/);
    if (mm2) return mm2[1];
  }
  // 最后从整串里兜底抓一个长数字
  const any = cur.match(/(\d{18,20})/);
  return any ? any[1] : null;
}

/* ------------------- 作品类型判定 + 普通视频直链 ------------------------- *
 * 一个短链进来，可能是「图文实况」也可能是「普通视频」，两者做法完全不同：
 *   - 图文：从页面里抠 clipType 块，把每张图的实况视频合进 JPEG
 *   - 视频：拿到 play_addr 最高码率，直接存一个 mp4
 * 判定依据必须在**真浏览器页面上下文**里 fetch detail 接口：
 * 裸 HTTP 打这个接口会被 ArgusSecurityPlugin 403（Uifid Not Found）。
 * 实测（2026-12-15）：视频 bit_rate 非空且 duration>0；图文两者皆空/0。
 */
const DETAIL_API = (id) =>
  'https://www.douyin.com/aweme/v1/web/aweme/detail/?device_platform=webapp&aid=6383' +
  '&channel=channel_pc_web&aweme_id=' + id +
  '&version_code=190500&version_name=19.5.0&cookie_enabled=true&platform=PC' +
  '&browser_name=Edge&browser_version=126.0.0.0&browser_language=zh-CN' +
  '&browser_platform=Win32&os=Windows&os_version=10&screen_width=2560&screen_height=1440';

async function fetchDetail(page, id) {
  try {
    const txt = await page.evaluate(async (u) => {
      const r = await fetch(u, { credentials: 'include' });
      return await r.text();
    }, DETAIL_API(id));
    if (!txt || !txt.includes('aweme_detail')) return null;
    const j = JSON.parse(txt);
    return j.aweme_detail || (Array.isArray(j.aweme_details) && j.aweme_details[0]) || null;
  } catch (e) {
    return null;
  }
}

/* 从 aweme_detail 里挑最高码率的播放地址。
 * 优先 1080 档（gear_name 含 1080），其余按 bit_rate 数值降序。 */
function pickBestVideo(ad) {
  const v = ad.video || {};
  const urlsOf = (o) => (o && Array.isArray(o.url_list) ? o.url_list : []);
  const brs = Array.isArray(v.bit_rate) ? v.bit_rate : [];
  let best = null;
  for (const b of brs) {
    const u = urlsOf(b.play_addr)[0];
    if (!u) continue;
    const gear = String(b.gear_name || '');
    const score = (b.bit_rate || 0) + (/1080/.test(gear) ? 1e9 : 0);
    if (!best || score > best.score) {
      best = { url: u, score, gear, w: b.width || v.width || 0, h: b.height || v.height || 0 };
    }
  }
  const fallback = urlsOf(v.play_addr)[0] || '';
  return {
    playUrl: best ? best.url : fallback,
    gear: best ? best.gear : '',
    width: (best && best.w) || v.width || 0,
    height: (best && best.h) || v.height || 0,
    duration: v.duration || 0,
    bitRateCount: brs.length,
  };
}

/* 判断是不是普通视频（而非图文实况）：
 * 视频有码率档位且时长 > 1 秒；图文 duration=0、bit_rate 为空、有 images[]。 */
function isPlainVideo(ad, vi) {
  if (!ad || !vi) return false;
  if (vi.duration > 1000 && vi.bitRateCount > 0 && vi.playUrl) return true;
  return vi.duration > 1000 && (ad.images || []).length === 0 && vi.playUrl && !/douyinstatic\.com\/obj\//.test(vi.playUrl);
}

/* 从剪贴板读取（Windows: PowerShell Get-Clipboard） */
function readClipboard() {
  if (process.platform !== 'win32') return '';
  const r = spawnSync(
    'powershell',
    ['-NoProfile', '-Command', 'Get-Clipboard -Raw'],
    { encoding: 'utf8', maxBuffer: 1 << 24 },
  );
  return r.status === 0 && r.stdout ? r.stdout.trim() : '';
}

/* 解析 tplv 规格里的宽高，用于挑最大分辨率。
 * 注意：地址里没有 :宽:高 时（tplv-dy-aweme-images:q75.webp / ~noop.jpeg）
 * 代表「原图」，优先级最高，不能当成 0 处理。 */
function specSize(u) {
  const m = u.match(/tplv-[^:?&]*:(\d+):(\d+)/);
  return m ? { w: +m[1], h: +m[2], orig: false } : { w: 0, h: 0, orig: true };
}
/* 排序权重：原图 > 分辨率大者 > jpeg 优先（免二次转码）；带水印的排最后。
 * 注意原图权重必须远大于「任何规格图的 w*10000」，否则 1440px 这种
 * 规格图（1.44e7）会压过原图（原权重 1e7）—— 早期版本就栽在这，
 * 导致一直拿到 1440px 而不是原图。 */
function specRank(u) {
  const s = specSize(u);
  let r = s.orig ? 1e12 : s.w * 10000;
  if (u.includes('.jpeg')) r += 1;
  if (/dy-water-v10/.test(u)) r -= 5e8;
  return r;
}

/* 带重试的会话内 GET */
async function fetchBuf(ctx, url, minLen, tries = 3) {
  for (let t = 0; t < tries; t++) {
    try {
      const resp = await ctx.request.get(url, {
        headers: { Referer: 'https://www.douyin.com/', 'User-Agent': UA },
        timeout: 60000,
      });
      if (resp.status() !== 200) continue;
      const buf = await resp.body();
      if (buf.length >= minLen) return buf;
    } catch (e) {}
    await new Promise((r) => setTimeout(r, 600 * (t + 1)));
  }
  return null;
}
/* 还原 flight 片段里的转义，并把 HTML 实体还原。
 * 顺序很重要：先还原 \u0026 → 解码 %XX → 最后把 &quot; 变成引号。
 * 变成引号后 URL 正则会在那里截断，正好切掉被污染的尾巴。 */
function normalize(html) {
  // 注意：整串 decodeURIComponent 会在遇到非法 % 序列时抛 URIError，
  // 所以只对「连续的 %XX 片段」逐段解码，出错就保留原样（等同 Python 的 unquote）。
  const unescaped = html.replace(/\\u0026/g, '&').replace(/\\"/g, '"').replace(/\\\//g, '/');
  const decoded = unescaped.replace(/(?:%[0-9A-Fa-f]{2})+/g, (m) => {
    try { return decodeURIComponent(m); } catch (e) { return m; }
  });
  return decoded
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x26;/g, '&')
    .replace(/&#38;/g, '&');
}

/* 丢掉被污染出来的垃圾 query 参数（参数名必须只含合法字符），
 * 并把 query 的「值」重新编码 —— 见下面 encodeQueryValue 的注释。 */
function cleanUrl(u) {
  try {
    const q = u.indexOf('?');
    if (q < 0) return u;
    const base = u.slice(0, q);
    const keep = u.slice(q + 1).split('&').filter((kv) => {
      if (!kv) return false;
      const eq = kv.indexOf('=');
      const key = eq >= 0 ? kv.slice(0, eq) : kv;
      return /^[A-Za-z0-9_.-]+$/.test(key);
    }).map((kv) => {
      const eq = kv.indexOf('=');
      return eq >= 0 ? kv.slice(0, eq) + '=' + encodeQueryValue(kv.slice(eq + 1)) : kv;
    });
    return keep.length ? base + '?' + keep.join('&') : base;
  } catch (e) {
    return null;
  }
}
/* query 值里必须重新编码的字符。
 * 起因（2026-12-14 实测）：normalize() 会把整页的 %XX 都解码掉，而抖音图片 CDN 的
 * x-signature 是 base64、常带 '=' 填充 —— 解码成裸 '=' 后 CDN 校验不过，直接 403。
 * 同一个地址：x-signature=...M%3D → 200/914KB，x-signature=...M= → 403/238B。
 * 浏览器实际发的就是编码版，所以这里把值里必须编码的字符编码回去。
 * 注意：输入必须是 normalize() 之后的地址 —— 那时 %XX 已解码过一次，这里再编码
 * 回去才是无损往返；直接喂未解码的地址会把 %3D 变成 %253D。 */
const MUST_ESCAPE = new Set(['%', '+', '=', '#', ' ', '"', '<', '>', '{', '}', '|', '\\', '^', '`']);
function encodeQueryValue(v) {
  let out = '';
  for (const ch of v) {
    if (MUST_ESCAPE.has(ch)) {
      out += Array.from(Buffer.from(ch, 'utf8'))
        .map((b) => '%' + b.toString(16).toUpperCase().padStart(2, '0')).join('');
    } else {
      out += ch;
    }
  }
  return out;
}
const cleanAll = (arr) => [...new Set(arr.map(cleanUrl).filter(Boolean))];

const IMG_URI_RE = /(tos-cn-i-[a-z0-9-]+\/[A-Za-z0-9]+)~(tplv-dy-aweme-images[^?&"\s]*)/g;
const URL_RE = /https:\/\/[^"\\\s]+/g;

/* 提取作者信息。
 * nickname 会重名（抖音允许），uid 才是账号唯一标识（11~16 位，适合放进文件名）。
 * secUid 同样唯一但 55~76 字符太长，只用来跳转 —— 而且**必须用它跳转**：
 * 实测 H5 分享页只认 secUid，用 uid 打开是空白页 +「网络出错了」。 */
function extractAuthor(html) {
  const i = html.indexOf('"authorInfo"');
  if (i < 0) return null;
  const blk = html.slice(i, i + 900);
  const nickname = (blk.match(/"nickname"\s*:\s*"([^"]*)"/) || [])[1] || '';
  const uid = (blk.match(/"uid"\s*:\s*"?(\d+)"?/) || [])[1] || '';
  const secUid = (blk.match(/"secUid"\s*:\s*"([^"]*)"/) || [])[1] || '';
  if (!nickname && !uid) return null;
  return {
    nickname,
    uid,
    secUid,
    // 优先给手机浏览器也能直接打开的 H5 分享页（未登录可看，带「打开抖音」按钮）
    url: secUid
      ? `https://www.iesdouyin.com/share/user/${secUid}`
      : (uid ? `https://www.douyin.com/user/${uid}` : ''),
  };
}

/* 把昵称变成安全的文件名片段：去掉 Windows 非法字符，限制长度。 */
function safeName(s, maxLen = 20) {
  const out = String(s || '')
    .replace(/[\/\\:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '');
  return out.length > maxLen ? out.slice(0, maxLen) : out;
}

/* 成品文件名：作者名_uid_序号.jpg —— 认得出是谁，也不会重名覆盖 */
function buildFileName(author, base, prefix = 'MVIMG', ext = '.jpg') {
  const parts = [];
  if (author) {
    const nick = safeName(author.nickname);
    if (nick) parts.push(nick);
    if (author.uid) parts.push(author.uid);
  }
  parts.push(base);
  return `${prefix}_${parts.join('_')}${ext}`;
}

function extractItems(html) {
  html = normalize(html);

  // 全页按图片 uri 收集所有图片地址（不含视频）。
  // 关键：原图地址 ~noop.jpeg 往往出现在块外的封面字段里，
  // 只在 clipType 块内找会漏掉它，导致只能拿到 1440p 规格图。
  const globalByUri = new Map();
  for (const u of html.match(URL_RE) || []) {
    const m = u.match(/(tos-cn-i-[a-z0-9-]+\/[A-Za-z0-9]+)~/);
    if (!m) continue;
    if (!/dy-aweme-images|~noop\.|dy-water-v10/.test(u)) continue;
    const k = m[1];
    if (!globalByUri.has(k)) globalByUri.set(k, []);
    const arr = globalByUri.get(k);
    if (!arr.includes(u)) arr.push(u);
  }

  const anchors = [...html.matchAll(/"clipType"\s*:\s*\d+/g)].map((m) => m.index);
  const results = [];

  for (let idx = 0; idx < anchors.length; idx++) {
    const endPos = anchors[idx];
    const start = idx > 0 ? anchors[idx - 1] : Math.max(0, endPos - 12000);
    const blk = html.slice(start, endPos + 200);

    const grab = (key, src) => {
      const m = src.match(new RegExp('"' + key + '"\\s*:\\s*(\\d+)'));
      return m ? parseInt(m[1], 10) : null;
    };
    const vm = blk.match(/"video"\s*:\s*\{/);
    const vblk = vm ? blk.slice(vm.index) : blk;

    const uriM = blk.match(/"uri"\s*:\s*"(tos-cn-i-[^"]+)"/);
    const uri = uriM ? uriM[1] : null;

    // 候选来源（都按本块 uri 过滤，避免串到相邻图片）：
    //   ~tplv-dy-aweme-images*      规格图，无水印
    //   ~noop.jpeg                  原图（biz_tag=pcweb_cover），无水印 —— 画质最好
    //   ~tplv-dy-water-v10:...      带水印，仅作兜底
    const allUrls = cleanAll((blk.match(URL_RE) || []).filter((u) => uri === null || u.includes(uri)));
    const pick = (re) => [...new Set(allUrls.filter((u) => re.test(u)))];
    const blockUrls = [...pick(/dy-aweme-images/), ...pick(/~noop\./), ...pick(/dy-water-v10/)];
    const globalUrls = uri ? cleanAll(globalByUri.get(uri) || []) : [];
    const image_urls = [...new Set([...blockUrls, ...globalUrls])];
    const video_urls = cleanAll((blk.match(URL_RE) || []).filter((u) => u.includes('douyinvod')));
    const play_api = cleanAll((blk.match(URL_RE) || []).filter((u) => u.includes('/aweme/v1/play/')));

    results.push({
      uri,
      image_urls,
      video_urls,
      play_api,
      width: grab('width', vblk) || grab('width', blk),
      height: grab('height', vblk) || grab('height', blk),
      duration: grab('duration', vblk) || grab('duration', blk),
      clip_type: grab('clipType', blk),
      live_photo_type: grab('livePhotoType', blk),
    });
  }

  // 纯静态图文兜底：这种作品没有 clipType（只有实况图才有），上面的锚点循环
  // 会得到 0 项，被误判成「普通视频」而抓不到。但图片地址仍带 dy-aweme-images
  // 等标记，globalByUri 已按 key 分好组 —— 每个 key 就是一张图，逐张存静图即可。
  // 视频页只有 pcweb_cover 封面，不含这些标记，globalByUri 为空，不会误判。
  if (!results.length) {
    for (const [uri, urls] of globalByUri) {
      const image_urls = cleanAll(urls);
      if (!image_urls.length) continue;
      results.push({
        uri,
        image_urls,
        video_urls: [],
        play_api: [],
        width: null,
        height: null,
        duration: null,
        clip_type: null,
        live_photo_type: null,
      });
    }
  }
  return results;
}

/* ------------------- 5. WebP → JPG（浏览器 canvas） --------------------- */
async function webpToJpg(page, dir) {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.webp'));
  for (const f of files) {
    const src = path.join(dir, f);
    const b64 = fs.readFileSync(src).toString('base64');
    const out = await page.evaluate(async (d) => {
      const im = new Image();
      im.src = 'data:image/webp;base64,' + d;
      await new Promise((res, rej) => {
        im.onload = res;
        im.onerror = () => rej(new Error('decode'));
        setTimeout(() => rej(new Error('timeout')), 20000);
      });
      const c = document.createElement('canvas');
      c.width = im.naturalWidth;
      c.height = im.naturalHeight;
      c.getContext('2d').drawImage(im, 0, 0);
      return {
        w: im.naturalWidth,
        h: im.naturalHeight,
        jpg: c.toDataURL('image/jpeg', 0.95).split(',')[1],
      };
    }, b64);
    const dst = src.replace(/\.webp$/, '.jpg');
    fs.writeFileSync(dst, Buffer.from(out.jpg, 'base64'));
    fs.unlinkSync(src);
    ok(`${path.basename(dst)} ${out.w}x${out.h} ${kb(fs.statSync(dst).size)}`);
  }
}

/* ------------------- 6. 合成 Motion Photo（纯 JS） ---------------------- *
 * 与安卓版 MotionPhoto.java 逐项对齐，两种布局：
 *
 * 1) 通用布局（Google / 小米 / OPPO / vivo 等）：视频结束于文件末尾。
 *    硬门槛都是实测 + 反编译相册得到的：
 *    - 小米 MIUI 相册的 ExifUtil.isMotionPhoto() 只看 EXIF 子 IFD 的厂商标签
 *      0x8897（BYTE，值必须为 1）。没有它，相册根本不去读 XMP，文件永远只是静态图。
 *    - HyperOS / Google 相册看 XMP 的 V2 字段（GCamera:MotionPhoto + Container:Directory）。
 *    - 旧版小米 / 第三方相册看 V1 字段（GCamera:MicroVideoOffset，从文件末尾回退）。
 *    所以 EXIF、V1、V2 三样一起写。
 *
 * 2) 三星布局（Galaxy S / Note / Z / A 系列）：三星相册不认「视频结束于文件末尾」，
 *    靠文件尾部的 SEFT 索引定位视频。三星自己拍的原片同时写 Google V2 XMP 和 SEFT 尾部，
 *    这里照抄。结构来自对 Galaxy Tab S9（mpv3）与 Galaxy S20FE（mpv2）两张原片的逐字节逆向。
 *
 *    [JPEG 图像 … EOI]
 *    [SEF 块 Image_UTC_Data]           拍摄时间戳（毫秒）
 *    [SEF 块 Camera_Capture_Mode_Info]
 *    [SEF 块 MotionPhoto_Data]         头 8+16 字节，后面直接跟 MP4
 *    [SEF 块 MotionPhoto_Version]      数据就是 "mpv3"
 *    [SEFH 索引][4 字节长度]["SEFT"]
 *
 *    SEF 块头（8 字节）：00 00 | type(u16 LE) | nameLen(u32 LE)，随后 name，再随后数据。
 *    SEFH："SEFH" | version(u32 LE)=107 | count(u32 LE)，然后 count 条 12 字节记录
 *    type(4) | offset(u32 LE) | length(u32 LE)，offset = SEFH 位置 − 块起始位置（往回数的距离），
 *    length = 整块长度（含块头和 name）。最后是 u32 LE = 12 + count×12 和结束标记 "SEFT"。
 * ------------------------------------------------------------------------ */
const XMP_NS = Buffer.from('http://ns.adobe.com/xap/1.0/\x00', 'latin1');

/** 小米相册识别动态照片的 EXIF 厂商标签。 */
const TAG_XIAOMI_MOTION_PHOTO = 0x8897;

const SEF_IMAGE_UTC_DATA = 0x0a01;
const SEF_CAMERA_CAPTURE_MODE = 0x0c61;
const SEF_MOTION_PHOTO_DATA = 0x0a30;
const SEF_MOTION_PHOTO_VERSION = 0x0a31;
const SEFH_VERSION = 107;

function jpegSegments(buf) {
  const segs = [];
  let i = 2;
  const n = buf.length;
  while (i < n - 1) {
    if (buf[i] !== 0xff) break;
    const m = buf[i + 1];
    if (m === 0xda) { segs.push([m, i, n]); break; }
    if (m === 0xd8 || m === 0xd9 || (m >= 0xd0 && m <= 0xd7)) {
      segs.push([m, i, i + 2]);
      i += 2;
      continue;
    }
    const L = (buf[i + 2] << 8) | buf[i + 3];
    segs.push([m, i, i + 2 + L]);
    i += 2 + L;
  }
  return segs;
}

function isXmpApp1(jpg, s) {
  if (s[0] !== 0xe1) return false;
  if (s[2] - s[1] < 4 + XMP_NS.length) return false;
  return jpg.slice(s[1] + 4, s[1] + 4 + XMP_NS.length).equals(XMP_NS);
}

function isExifApp1(jpg, s) {
  if (s[0] !== 0xe1) return false;
  if (s[2] - s[1] < 10) return false;
  return jpg[s[1] + 4] === 0x45 && jpg[s[1] + 5] === 0x78 && jpg[s[1] + 6] === 0x69
    && jpg[s[1] + 7] === 0x66 && jpg[s[1] + 8] === 0 && jpg[s[1] + 9] === 0;
}

/** 从 SOF0/SOF1/SOF2 读出宽高，失败返回 {w:0,h:0}。 */
function jpegSize(buf) {
  for (const [m, s] of jpegSegments(buf)) {
    if (m === 0xc0 || m === 0xc1 || m === 0xc2) {
      const p = s + 5;
      if (p + 3 >= buf.length) break;
      return { w: (buf[p + 2] << 8) | buf[p + 3], h: (buf[p] << 8) | buf[p + 1] };
    }
  }
  return { w: 0, h: 0 };
}

/** 读原图的 EXIF Orientation（1~8），读不到返回 1。
 *  我们会丢掉原 EXIF 段重写一个最小 EXIF，方向必须带过去，否则图片会歪。 */
function readExifOrientation(jpg) {
  try {
    for (const [m, s] of jpegSegments(jpg)) {
      if (!isExifApp1(jpg, [m, s, 0])) continue;
      const t = s + 10; // TIFF 头
      const le = jpg[t] === 0x49 && jpg[t + 1] === 0x49;
      const be = jpg[t] === 0x4d && jpg[t + 1] === 0x4d;
      if (!le && !be) return 1;
      const r16 = (o) => (le ? jpg.readUInt16LE(o) : jpg.readUInt16BE(o));
      const r32 = (o) => (le ? jpg.readUInt32LE(o) : jpg.readUInt32BE(o));
      if (r16(t + 2) !== 0x002a) return 1;
      const ifd = t + r32(t + 4);
      if (ifd + 2 > jpg.length) return 1;
      const n = r16(ifd);
      for (let i = 0; i < n; i++) {
        const o = ifd + 2 + i * 12;
        if (o + 12 > jpg.length) break;
        if (r16(o) === 0x0112) {
          const v = r16(o + 8);
          return v >= 1 && v <= 8 ? v : 1;
        }
      }
      return 1;
    }
  } catch (e) {}
  return 1;
}

/* 构造一个最小 EXIF APP1 段（小端 TIFF）。
 * IFD0: Orientation + ExifIFD 指针；ExifIFD: 0x8897=1 + ColorSpace + 宽高。 */
function buildExifApp1(width, height, orientation = 1) {
  const ifd0Off = 8;
  const ifd0Count = 2;
  const ifd0Size = 2 + ifd0Count * 12 + 4;
  const exifOff = ifd0Off + ifd0Size;
  const exifCount = 4;
  const exifSize = 2 + exifCount * 12 + 4;
  const tiffLen = exifOff + exifSize;

  const t = Buffer.alloc(tiffLen);
  let p = 2;
  t[0] = 0x49; t[1] = 0x49; // "II" 小端
  const u16 = (v) => { t.writeUInt16LE(v & 0xffff, p); p += 2; };
  const u32 = (v) => { t.writeUInt32LE(v >>> 0, p); p += 4; };
  const entry = (tag, type, count, value) => { u16(tag); u16(type); u32(count); u32(value); };

  u16(0x002a);
  u32(ifd0Off);

  // IFD0
  u16(ifd0Count);
  entry(0x0112, 3, 1, orientation);        // Orientation
  entry(0x8769, 4, 1, exifOff);            // ExifIFD 指针
  u32(0);                                  // 无 IFD1

  // ExifIFD（标签必须按升序）
  u16(exifCount);
  entry(TAG_XIAOMI_MOTION_PHOTO, 1, 1, 1); // 小米动态照片标记
  entry(0xa001, 3, 1, 1);                  // ColorSpace = sRGB
  entry(0xa002, 4, 1, Math.max(width, 0));  // PixelXDimension
  entry(0xa003, 4, 1, Math.max(height, 0)); // PixelYDimension
  u32(0);

  const exifId = Buffer.from([0x45, 0x78, 0x69, 0x66, 0x00, 0x00]); // "Exif\0\0"
  const payloadLen = exifId.length + t.length;
  const seg = Buffer.alloc(payloadLen + 4);
  seg[0] = 0xff; seg[1] = 0xe1;
  seg.writeUInt16BE(payloadLen + 2, 2);
  exifId.copy(seg, 4);
  t.copy(seg, 4 + exifId.length);
  return seg;
}

/**
 * @param {number} videoLengthFromEof 视频条目长度：从文件末尾往回数的距离（= 文件总长 − 视频起始位置）
 * @param {number} primaryLength      主图 Item:Length，三星写 0
 * @param {number} primaryPadding     主图 Item:Padding，图像结束到视频起始之间的字节数
 */
function buildXmp(videoLengthFromEof, primaryLength, primaryPadding) {
  // 注意：首字节必须是 <x:xmpmeta。vivo 的 SpecialFormatDetector 取 parser.next() 的
  // 第一个 token 判断是否为 x:xmpmeta 起始标签，若前面有 <?xpacket ...?> 之类的
  // 处理指令会直接判定「不是动态照片」，XMP 再规范也不读。真机原片同样不带 xpacket。
  const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="MotionPhotoBuilder">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:GCamera="http://ns.google.com/photos/1.0/camera/"
    xmlns:Container="http://ns.google.com/photos/1.0/container/"
    xmlns:Item="http://ns.google.com/photos/1.0/container/item/"
   GCamera:MicroVideo="1"
   GCamera:MicroVideoVersion="1"
   GCamera:MicroVideoOffset="${videoLengthFromEof}"
   GCamera:MicroVideoPresentationTimestampUs="0"
   GCamera:MotionPhoto="1"
   GCamera:MotionPhotoVersion="1"
   GCamera:MotionPhotoPresentationTimestampUs="0">
   <Container:Directory>
    <rdf:Seq>
     <rdf:li rdf:parseType="Resource">
      <Container:Item
       Item:Mime="image/jpeg"
       Item:Semantic="Primary"
       Item:Length="${primaryLength}"
       Item:Padding="${primaryPadding}"/>
     </rdf:li>
     <rdf:li rdf:parseType="Resource">
      <Container:Item
       Item:Mime="video/mp4"
       Item:Semantic="MotionPhoto"
       Item:Length="${videoLengthFromEof}"
       Item:Padding="0"/>
     </rdf:li>
    </rdf:Seq>
   </Container:Directory>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>`;
  return Buffer.from(xmp, 'utf8');
}

function app1Xmp(xmp) {
  const payload = Buffer.concat([XMP_NS, xmp]);
  if (payload.length + 2 > 0xffff) throw new Error('XMP 过大，超出 APP1 长度上限');
  const head = Buffer.alloc(4);
  head[0] = 0xff; head[1] = 0xe1;
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
}

/** SOI + 我们的 EXIF + 我们的 XMP + 原图其余段（丢掉原有 EXIF/XMP）。 */
function inject(jpg, exifSeg, xmpSeg) {
  const parts = [Buffer.from([0xff, 0xd8]), exifSeg, xmpSeg];
  for (const s of jpegSegments(jpg)) {
    if (isXmpApp1(jpg, s) || isExifApp1(jpg, s)) continue;
    parts.push(jpg.slice(s[1], s[2]));
  }
  return Buffer.concat(parts);
}

/* ------------------------------ 三星 SEF -------------------------------- */

/** SEF 块头：00 00 | type(u16 LE) | nameLen(u32 LE) | name。 */
function sefHeader(type, name) {
  const nb = Buffer.from(name, 'latin1');
  const o = Buffer.alloc(8 + nb.length);
  o[0] = 0x00; o[1] = 0x00;
  o.writeUInt16LE(type & 0xffff, 2);
  o.writeUInt32LE(nb.length, 4);
  nb.copy(o, 8);
  return o;
}

/** 完整的 SEF 块 = 块头 + 数据。 */
function sefBlock(type, name, data) {
  return Buffer.concat([sefHeader(type, name), data]);
}

function sefRecord(type, offset, length) {
  const o = Buffer.alloc(12);
  o[0] = 0x00; o[1] = 0x00;
  o.writeUInt16LE(type & 0xffff, 2);
  o.writeUInt32LE(offset >>> 0, 4);
  o.writeUInt32LE(length >>> 0, 8);
  return o;
}

function buildSamsung(jpg, mp4) {
  const { w, h } = jpegSize(jpg);
  const exifSeg = buildExifApp1(w, h, readExifOrientation(jpg));

  const utcBlock = sefBlock(SEF_IMAGE_UTC_DATA, 'Image_UTC_Data', Buffer.from(String(Date.now()), 'latin1'));
  const modeBlock = sefBlock(SEF_CAMERA_CAPTURE_MODE, 'Camera_Capture_Mode_Info', Buffer.from('1', 'latin1'));
  const videoHdr = sefHeader(SEF_MOTION_PHOTO_DATA, 'MotionPhoto_Data');
  const verBlock = sefBlock(SEF_MOTION_PHOTO_VERSION, 'MotionPhoto_Version', Buffer.from('mpv3', 'latin1'));

  const count = 4;
  const sefhLen = 12 + count * 12;                    // "SEFH" + version + count + 记录
  const trailerLen = verBlock.length + sefhLen + 4 + 4; // + 长度字段 + "SEFT"

  // XMP 里的数字只取决于下面的常量，和 XMP 自身长度无关，所以一遍就够
  const padding = utcBlock.length + modeBlock.length + videoHdr.length;
  const itemLength = mp4.length + trailerLen;

  const body = inject(jpg, exifSeg, app1Xmp(buildXmp(itemLength, 0, padding)));

  let pos = body.length;
  const utcStart = pos; pos += utcBlock.length;
  const modeStart = pos; pos += modeBlock.length;
  const videoBlockStart = pos;
  const videoStart = pos + videoHdr.length;
  pos = videoStart + mp4.length;
  const verStart = pos; pos += verBlock.length;
  const sefhPos = pos;

  const idx = Buffer.alloc(sefhLen);
  idx.write('SEFH', 0, 'latin1');
  idx.writeUInt32LE(SEFH_VERSION, 4);
  idx.writeUInt32LE(count, 8);
  sefRecord(SEF_IMAGE_UTC_DATA, sefhPos - utcStart, utcBlock.length).copy(idx, 12);
  sefRecord(SEF_CAMERA_CAPTURE_MODE, sefhPos - modeStart, modeBlock.length).copy(idx, 24);
  sefRecord(SEF_MOTION_PHOTO_DATA, sefhPos - videoBlockStart, videoHdr.length + mp4.length).copy(idx, 36);
  sefRecord(SEF_MOTION_PHOTO_VERSION, sefhPos - verStart, verBlock.length).copy(idx, 48);

  const tail = Buffer.alloc(8);
  tail.writeUInt32LE(sefhLen, 0);
  tail.write('SEFT', 4, 'latin1');

  return Buffer.concat([body, utcBlock, modeBlock, videoHdr, mp4, verBlock, idx, tail]);
}

function isFaststart(mp4) {
  const moov = mp4.indexOf('moov');
  const mdat = mp4.indexOf('mdat');
  return moov === -1 || mdat === -1 || moov < mdat;
}

/** 合成：返回成品字节。jpg 必须是 JPEG，mp4 为实况视频。
 *  @param {boolean} samsung true 用三星 SEFT 布局，false 用通用布局（视频结束于文件末尾） */
function buildMotionPhoto(jpg, mp4, samsung = false) {
  if (jpg.length < 2 || jpg[0] !== 0xff || jpg[1] !== 0xd8) throw new Error('封面不是 JPEG');

  if (samsung) {
    const buf = buildSamsung(jpg, mp4);
    return {
      buf,
      imagePart: buf.length - mp4.length,
      videoLen: mp4.length,
      total: buf.length,
      faststart: isFaststart(mp4),
      samsung: true,
    };
  }

  const vlen = mp4.length;
  const { w, h } = jpegSize(jpg);
  const exifSeg = buildExifApp1(w, h, readExifOrientation(jpg));

  // Item:Length 的位数会反过来影响总长，迭代到长度稳定为止
  let body = null;
  let imgLen = 0;
  for (let pass = 0; pass < 5; pass++) {
    const b = inject(jpg, exifSeg, app1Xmp(buildXmp(vlen, imgLen, 0)));
    if (body && b.length === body.length) { body = b; break; }
    body = b;
    imgLen = b.length;
  }

  const buf = Buffer.concat([body, mp4]);
  return {
    buf,
    imagePart: body.length,
    videoLen: vlen,
    total: buf.length,
    faststart: isFaststart(mp4),
    samsung: false,
  };
}

/* ------------------------------ 主流程 ---------------------------------- */

/* 解析命令行：位置参数仍是「链接 [输出目录]」，另外支持几个开关。
 *   --samsung / --format=samsung   强制三星 SEFT 布局（Galaxy S/Note/Z/A 系列）
 *   --google  / --format=google    强制通用布局（默认；小米 / OPPO / vivo / Google 相册）
 *   --video / --no-video           是否另存一份能直接播放的 mp4（默认开）
 * 环境变量 DY_FORMAT / DY_NO_VIDEO 作用相同，命令行优先。 */
function parseArgs(argv) {
  const opt = { samsung: false, video: true, help: false };
  const pos = [];
  for (const a of argv) {
    const s = String(a);
    // 分享文案里可能带 "--"，含链接的一律当位置参数，别误判成开关
    const looksLikeLink = /https?:\/\//i.test(s);
    if (s === '-h' || s === '--help') opt.help = true;
    else if (s === '--samsung') opt.samsung = true;
    else if (s === '--google') opt.samsung = false;
    else if (/^--format=/i.test(s)) {
      const v = s.split('=')[1].toLowerCase();
      if (v === 'samsung') opt.samsung = true;
      else if (v === 'google' || v === 'general' || v === 'common') opt.samsung = false;
      else { bad(`未知的格式：${v}（只支持 samsung / google）`); process.exit(2); }
    }
    else if (s === '--no-video') opt.video = false;
    else if (s === '--video') opt.video = true;
    else if (s.startsWith('--') && !looksLikeLink) { bad(`未知参数：${s}（用 --help 看用法）`); process.exit(2); }
    else pos.push(s);
  }
  if (process.env.DY_FORMAT && !argv.some((x) => /^--format=/i.test(String(x)))) {
    opt.samsung = /samsung/i.test(process.env.DY_FORMAT);
  }
  if (process.env.DY_NO_VIDEO === '1' && !argv.includes('--video')) opt.video = false;
  return { opt, link: pos[0], outArg: pos[1] };
}

function printHelp() {
  log(`${C.bold}抖音实况 / 视频 → Motion Photo 或 MP4${C.reset}

一个链接自动分流：
  图文实况 → 合成 Motion Photo（+ 独立 VID_*.mp4）
  普通视频 → 直接下载最高码率 mp4（VID_作者_描述.mp4）

用法:
  douyin_live [选项] ["<抖音链接>"] [输出目录]

选项:
  --samsung              三星 SEFT 布局（Galaxy S / Note / Z / A 系列）
  --google               通用布局（默认；小米 / OPPO / vivo / Google 相册）
  --format=samsung|google  同上，二选一
  --video                另存一份可直接播放的 mp4（默认开）
  --no-video             不另存 mp4
  -h, --help             显示本说明

不给链接时：剪贴板里有抖音链接就直接用，否则提示粘贴。`);
}

async function main() {
  const { opt, link: argLink, outArg } = parseArgs(process.argv.slice(2));
  if (opt.help) { printHelp(); process.exit(0); }
  let link = argLink;

  if (!link) {
    // 优先：剪贴板里已经有链接就直接用（最省事的一键体验）
    const clip = readClipboard();
    if (clip && /https?:\/\/[^\s]*douyin\.com/i.test(clip)) {
      log(`${C.dim}检测到剪贴板链接，直接使用${C.reset}`);
      link = clip;
    }
  }

  if (!link) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    link = await new Promise((r) =>
      rl.question(`${C.bold}粘贴抖音分享文案或链接后回车:${C.reset} `, (a) => { rl.close(); r(a.trim()); }),
    );
  }
  if (!link) { bad('没有输入链接'); process.exit(2); }

  const baseDir = outArg ? path.resolve(outArg) : path.join(SELF, 'out');
  const tmpRoot = path.join(os.tmpdir(), 'douyin-live');
  fs.mkdirSync(tmpRoot, { recursive: true });

  step(1, '解析短链');
  const ID = await resolveAwemeId(link);
  if (!ID) {
    bad('短链解析失败，请确认链接完整（含 v.douyin.com）');
    process.exit(1);
  }
  ok(`作品 ID: ${ID}`);

  const outDir = path.join(baseDir, ID);
  const rawDir = path.join(outDir, 'raw');
  const finalDir = path.join(outDir, 'final');
  fs.mkdirSync(rawDir, { recursive: true });
  fs.mkdirSync(finalDir, { recursive: true });

  // --mute-audio：页面为了渲染出视频源需要自动播放，但提取时不要让播放器出声。
  const browser = await chromium.launch({ headless: true, channel: 'chromium', args: ['--mute-audio'] }).catch(() =>
    chromium.launch({ headless: true, args: ['--mute-audio'] }),
  );
  const ctx = await browser.newContext({
    userAgent: UA,
    viewport: { width: 1440, height: 900 },
    locale: 'zh-CN',
  });
  const page = await ctx.newPage();

  /* ---- 分流：先判作品类型，普通视频直接下 mp4，图文才走实况合成 ---- *
   * detail 接口要在真浏览器页面里带 cookie 请求，所以先访问首页种下 Uifid。 */
  step(2, '判断作品类型（普通视频 / 图文实况）');
  await page.goto('https://www.douyin.com/', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(2500);
  const ad = await fetchDetail(page, ID);
  const vinfo = ad ? pickBestVideo(ad) : null;

  if (ad && isPlainVideo(ad, vinfo)) {
    ok(`普通视频作品：${vinfo.width}x${vinfo.height} ${Math.round(vinfo.duration / 1000)}s，${vinfo.bitRateCount} 档码率，选中 ${vinfo.gear || '默认'}`);
    const au = ad.author || {};
    const author = { nickname: au.nickname || '', uid: String(au.uid || ''), secUid: au.sec_uid || '' };
    if (author.nickname) ok(`作者: ${author.nickname}${author.uid ? '  (uid ' + author.uid + ')' : ''}`);

    step(3, '下载视频（play_addr 最高码率）');
    const vbuf = await fetchBuf(ctx, vinfo.playUrl, 20000, 4);
    if (!vbuf || !(vbuf[0] === 0x00 && vbuf[2] === 0x00)) {
      bad('视频下载失败或不是有效 mp4');
      await browser.close();
      process.exit(1);
    }
    const desc = safeName((ad.desc || '').split('\n')[0], 14);
    const parts = [author.nickname ? safeName(author.nickname) : '', author.uid, desc].filter(Boolean);
    const vname = 'VID_' + (parts.length ? parts.join('_') : ID) + '.mp4';
    fs.writeFileSync(path.join(finalDir, vname), vbuf);
    fs.writeFileSync(path.join(outDir, 'detail.json'), JSON.stringify({
      awemeId: ID, author, desc: ad.desc, duration: vinfo.duration,
      width: vinfo.width, height: vinfo.height, gear: vinfo.gear, playUrl: vinfo.playUrl,
    }, null, 1));

    log(`\n${C.green}${C.bold}== 完成（普通视频）${C.reset}`);
    log('  ' + path.join(finalDir, vname) + `  ${kb(vbuf.length)}`);
    log(`\n输出目录: ${finalDir}`);
    log(`\n${C.dim}内容版权归原作者所有，仅供个人欣赏，请勿商用或转发。${C.reset}`);
    log(`${C.dim}不建议在抖音原作者评论区回复或提及本工具。${C.reset}`);
    if (author.secUid) log(`${C.dim}原作者主页: https://www.iesdouyin.com/share/user/${author.secUid}${C.reset}`);
    await browser.close();
    if (process.platform === 'win32' && process.env.DY_NO_OPEN !== '1') {
      spawnSync('explorer', [finalDir], { detached: true, stdio: 'ignore' });
    }
    process.exit(0);
  }
  ok(ad ? '图文实况作品，走实况合成流程' : 'detail 判定不可用，退回页面解析');

  step(3, '加载抖音 PC 站 note 页（图文）');
  const url = `https://www.douyin.com/note/${ID}`;

  /* 兜底：把页面自己加载到的图片字节存下来。
   * 早期版本以为「图片 CDN 会拒绝非页面发起的请求」，其实那是 URL 被污染导致签名失效。
   * 修好 cleanUrl 后普通请求就能 200，这条监听器只是多一层保险：
   * 万一某个节点抽风，还能用页面已经拿到的字节。 */
  const captured = new Map(); // uri -> { buf, url }
  page.on('response', async (resp) => {
    try {
      const u = resp.url();
      if (resp.status() !== 200) return;
      if (!/douyinpic|tos-cn/.test(u)) return;
      const m = u.match(/(tos-cn-i-[a-z0-9-]+\/[A-Za-z0-9]+)~([^?&"\s]*)/);
      if (!m) return;
      const buf = await resp.body();
      if (buf.length < 2000) return;
      const uri = m[1];
      const prev = captured.get(uri);
      // 同一 uri 保留规格最好的（原图优先，其次字节数大）
      const rank = specRank(u);
      if (!prev || rank > prev.rank || (rank === prev.rank && buf.length > prev.buf.length)) {
        captured.set(uri, { buf, url: u, rank });
      }
    } catch (e) {}
  });

  // SSR 每次返回的图片规格不固定（有时只给 1440p，有时给 2K+），
  // 所以多加载几轮，把候选地址按 uri 合并，最后挑最大分辨率。
  const merged = new Map();
  let html = '';
  const ROUNDS = 3;
  for (let round = 1; round <= ROUNDS; round++) {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch((e) => warn('goto: ' + e.message));
    await page.waitForTimeout(round === 1 ? 9000 : 6000);
    html = await page.content();
    // 不能只看 clipType：纯静态图文没有这个字段（只有实况图才有），
    // 但 extractItems 已能按图片 key 兜底解析，所以以「拿到图片项」为准。
    const roundItems = extractItems(html).filter((r) => r.image_urls && r.image_urls.length);
    if (!roundItems.length && round < ROUNDS) {
      warn(`第 ${round} 轮未取到图片数据，重试…`);
      continue;
    }
    for (const it of roundItems) {
      const key = it.uri || it.image_urls[0].replace(/\?.*$/, '');
      const prev = merged.get(key);
      if (!prev) {
        merged.set(key, { ...it, image_urls: [...it.image_urls], video_urls: [...it.video_urls], play_api: [...it.play_api] });
      } else {
        prev.image_urls = [...new Set([...prev.image_urls, ...it.image_urls])];
        prev.video_urls = [...new Set([...prev.video_urls, ...it.video_urls])];
        prev.play_api = [...new Set([...prev.play_api, ...it.play_api])];
      }
    }
    // 已经拿到原图规格就可以提前收工
    const best = [...merged.values()].reduce((mx, r) => {
      const hasOrig = r.image_urls.some((u) => specSize(u).orig);
      const s = Math.max(...r.image_urls.map((u) => specSize(u).w), 0);
      return Math.max(mx, hasOrig ? 1e6 : s);
    }, 0);
    ok(`第 ${round} 轮：${roundItems.length} 项，${best >= 1e6 ? '已含原图地址' : '最大宽度 ' + best + 'px'}`);
    if (best >= 1e6) break;
  }

  // 可选的一层保险：主动让页面去加载目标图的候选地址，字节由 response 监听器收走。
  // 现在 cleanUrl 修好后直接请求就能成功，这一步只是兜底，
  // 所以只在「直接下载全失败」时才会被真正用上（captured 里有的会被优先采用）。
  const allCands = [...merged.values()]
    .flatMap((r) => r.image_urls)
    .sort((a, b) => specRank(b) - specRank(a));
  const wantUris = [...merged.values()].map((r) => r.uri).filter(Boolean);
  if (allCands.length) {
    // 页面发起的 <img> 请求能通过 CDN 风控，但有时一次触发不全，
    // 所以重试几轮直到目标图都进缓存（每轮重新 goto 让签名保持新鲜）。
    for (let attempt = 1; attempt <= 3; attempt++) {
      const missing = wantUris.filter((u) => !captured.has(u));
      if (!missing.length) break;
      if (attempt > 1) {
        warn(`还有 ${missing.length} 张图未加载到，重新加载页面再试（第 ${attempt} 轮）`);
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
        await page.waitForTimeout(5000);
      }
      try {
        await page.evaluate(async (urls) => {
          const load = (url) => new Promise((res) => {
            const img = new Image();
            img.referrerPolicy = 'no-referrer';
            img.onload = () => res(true);
            img.onerror = () => res(false);
            img.src = url;
          });
          // 分批并发，避免一次性打太多
          for (let i = 0; i < urls.length; i += 4) {
            await Promise.all(urls.slice(i, i + 4).map(load));
          }
        }, allCands);
        await page.waitForTimeout(2500);
      } catch (e) { warn('触发页面加载图片出错：' + e.message); }
    }
  }
  if (captured.size) ok(`页面已加载图片 ${captured.size} 张（可直接复用）`);

  fs.writeFileSync(path.join(outDir, 'page.html'), html);
  const items = [...merged.values()];

  step(4, '从页面提取图片项');
  const real = items;
  if (!real.length) {
    bad('没有提取到图片项 —— 可能是普通视频作品，或页面被风控拦截');
    await page.screenshot({ path: path.join(outDir, 'shot.png') }).catch(() => {});
    warn(`已保存页面与截图：${outDir}`);
    await browser.close();
    process.exit(1);
  }
  const liveCount = real.filter((r) => r.video_urls.length || r.play_api.length).length;
  ok(`共 ${real.length} 张图，其中 ${liveCount} 张带实况视频`);

  // 作者信息：nickname 会重名，uid 才是账号唯一标识
  const author = extractAuthor(normalize(html));
  if (author && author.nickname) {
    ok(`作者: ${author.nickname}${author.uid ? '  (uid ' + author.uid + ')' : ''}`);
    if (author.url) log(`  ${C.dim}主页: ${author.url}${C.reset}`);
  } else {
    warn('没取到作者信息，文件名退回默认格式');
  }
  fs.writeFileSync(path.join(outDir, 'items.json'), JSON.stringify({ author, items }, null, 1));

  step(5, '在浏览器会话内下载静图 + 实况视频');
  const manifest = [];
  let imgFail = 0;
  for (let i = 0; i < real.length; i++) {
    const r = real[i];
    const base = String(i + 1).padStart(2, '0');

    // 候选按「原图优先 → 分辨率降序 → jpeg 优先」排，逐个尝试直到成功
    const imgCands = [...r.image_urls].sort((a, b) => specRank(b) - specRank(a));
    const topRank = imgCands.length ? specRank(imgCands[0]) : 0;
    let best = null;

    // 优先用页面自己加载到的字节（万一直接请求被拒时的兜底）
    const cap = r.uri ? captured.get(r.uri) : null;
    if (cap) {
      best = { buf: cap.buf, url: cap.url, rank: cap.rank, s: specSize(cap.url) };
    }

    for (const u of imgCands) {
      // 已经有更好的（页面缓存的原图）就不用再试了
      if (best && best.rank >= topRank) break;
      const buf = await fetchBuf(ctx, u, 2000);
      if (!buf) continue;
      const rk = specRank(u);
      if (!best || rk > best.rank || (rk === best.rank && buf.length > best.buf.length)) {
        best = { buf, url: u, rank: rk, s: specSize(u) };
      }
      // 最优候选已经成功就停
      if (best.rank >= topRank) break;
    }
    if (best) {
      const ext = best.buf[0] === 0xff && best.buf[1] === 0xd8 ? 'jpg' : 'webp';
      fs.writeFileSync(path.join(rawDir, `${base}.${ext}`), best.buf);
      ok(`${base}.${ext} ${kb(best.buf.length)} (${best.s.orig ? '原图' : best.s.w + 'px'}${cap ? '，取自页面缓存' : ''})`);
    } else {
      bad(`${base} 静图下载失败（${imgCands.length} 个候选地址均被拒绝）`);
      imgFail++;
    }

    const vCands = [...r.video_urls, ...r.play_api];
    let vbuf = null;
    for (const u of vCands) {
      const buf = await fetchBuf(ctx, u, 5000);
      if (buf && (!vbuf || buf.length > vbuf.length)) vbuf = buf;
    }
    if (vbuf) {
      fs.writeFileSync(path.join(rawDir, `${base}.mp4`), vbuf);
      ok(`${base}.mp4 ${kb(vbuf.length)} ${r.width}x${r.height} ${r.duration}ms`);
      manifest.push({ index: i + 1, base, w: r.width, h: r.height, duration: r.duration });
    } else {
      warn(`${base} 没有实况视频（该图是普通静图）`);
    }
  }
  fs.writeFileSync(path.join(rawDir, 'manifest.json'), JSON.stringify(manifest, null, 1));

  // 静图一张都没下来：多半是抖音对本机 IP 的临时风控，
  // 这时继续走合成只会得到含糊的「素材缺失」，直接说清楚原因并退出。
  if (imgFail && imgFail === real.length) {
    bad('所有静图都被抖音拒绝（403），无法合成');
    log('');
    log(`  ${C.yellow}原因${C.reset}：图片地址带短时效签名，页面存太久或网络环境异常时会失效。`);
    log(`  ${C.yellow}处理${C.reset}：等几分钟重跑一次通常即可；仍不行就换网络（比如开手机热点）再试。`);
    log(`  ${C.dim}已保存页面与截图：${outDir}${C.reset}`);
    await browser.close();
    process.exit(1);
  }

  step(6, 'WebP 转 JPG');
  try { await webpToJpg(page, rawDir); } catch (e) { warn('转换出错：' + e.message); }
  await browser.close();

  step(7, '合成 Motion Photo');
  const ff = findFfmpeg();
  if (!ff) {
    bad('找不到 ffmpeg：请把 ffmpeg.exe 放到本目录或 ffmpeg/ 子目录，或设置环境变量 FFMPEG');
    process.exit(1);
  }
  ok(`ffmpeg: ${ff}`);
  ok(`实况格式：${opt.samsung ? '三星 SEFT' : '通用'}；另存独立视频：${opt.video ? '开' : '关'}`);

  let fail = 0;
  let vids = 0;
  for (const m of manifest) {
    const img = path.join(rawDir, `${m.base}.jpg`);
    const vid = path.join(rawDir, `${m.base}.mp4`);
    if (!fs.existsSync(img) || !fs.existsSync(vid)) { bad(`${m.base} 素材缺失`); fail++; continue; }

    const fsmp4 = path.join(rawDir, `${m.base}._fs.mp4`);
    const r = spawnSync(
      ff,
      ['-y', '-v', 'error', '-i', vid, '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy',
        '-movflags', '+faststart', fsmp4],
      { encoding: 'utf8' },
    );
    if (r.status !== 0 || !fs.existsSync(fsmp4)) {
      bad(`${m.base} ffmpeg 重封装失败: ${(r.stderr || '').split(/\r?\n/).slice(0, 2).join(' / ')}`);
      fail++;
      continue;
    }
    try {
      const jpgBuf = fs.readFileSync(img);
      const mp4Buf = fs.readFileSync(fsmp4);
      const fname = buildFileName(author, m.base);
      const info = buildMotionPhoto(jpgBuf, mp4Buf, opt.samsung);
      fs.writeFileSync(path.join(finalDir, fname), info.buf);
      ok(`${fname}  ${kb(info.total)}  (图 ${kb(info.imagePart)} + 视频 ${kb(info.videoLen)}，${info.samsung ? '三星格式' : '通用格式'})`);

      // 另存一份能直接播放的 mp4 —— 有些机型（如 vivo）相册不解析第三方动态照片，
      // 实况只显示成静态图，这份视频不依赖任何厂商解析，点开就能看。
      if (opt.video) {
        const vname = buildFileName(author, m.base, 'VID', '.mp4');
        fs.copyFileSync(fsmp4, path.join(finalDir, vname));
        vids++;
        ok(`${vname}  ${kb(mp4Buf.length)}  (独立视频，可直接播放)`);
      }
    } catch (e) {
      bad(`${m.base} 合成失败: ${e.message}`);
      fail++;
    }
  }

  log(`\n${C.green}${C.bold}== 完成${C.reset}`);
  const outs = fs.readdirSync(finalDir).filter((f) => f.endsWith('.jpg'));
  const outsMp4 = fs.readdirSync(finalDir).filter((f) => f.endsWith('.mp4'));
  [...outs, ...outsMp4].forEach((f) => log('  ' + path.join(finalDir, f)));
  log(`\n输出目录: ${finalDir}`);
  if (vids) log(`${C.dim}实况在部分机型（如 vivo）相册里只显示静态图，这时旁边的 VID_*.mp4 可以直接点开播放。${C.reset}`);
  if (fail) warn(`有 ${fail} 项失败，见上方日志`);
  log(`\n${C.dim}内容版权归原作者所有，仅供个人欣赏，请勿商用或转发。${C.reset}`);
  log(`${C.dim}不建议在抖音原作者评论区回复或提及本工具。${C.reset}`);
  if (author && author.url) {
    log(`${C.dim}原作者主页: ${author.url}${C.reset}`);
  }

  // Windows 下自动打开文件夹
  if (process.platform === 'win32' && outs.length && process.env.DY_NO_OPEN !== '1') {
    spawnSync('explorer', [finalDir], { detached: true, stdio: 'ignore' });
  }
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  bad('未捕获错误: ' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
