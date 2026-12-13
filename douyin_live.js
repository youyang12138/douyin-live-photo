#!/usr/bin/env node
/* ============================================================================
 *  抖音图文实况 → Motion Photo 一键提取（单文件版）
 *
 *  用法:
 *    node douyin_live.js                       # 交互式，粘贴链接回车
 *    node douyin_live.js "<抖音链接>"          # 直接跑
 *    node douyin_live.js "<抖音链接>" <输出目录>
 *
 *  流程: 解析短链 → 浏览器加载 PC 站 note 页 → 从 SSR 提取图片项
 *        → 会话内下载无水印静图 + 实况视频 → WebP 转 JPG
 *        → ffmpeg 重封装 faststart → 合成 Motion Photo (MVIMG_xx.jpg)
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

/* 丢掉被污染出来的垃圾 query 参数（参数名必须只含合法字符）。
 * 早期版本没有这一步，抽出来的地址尾巴上常带着 &quot;); 之类的垃圾，
 * 签名因此失效，所有图片请求 403 —— 曾被误判成「CDN 风控」。 */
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
    });
    return keep.length ? base + '?' + keep.join('&') : base;
  } catch (e) {
    return null;
  }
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
function buildFileName(author, base, prefix = 'MVIMG') {
  const parts = [];
  if (author) {
    const nick = safeName(author.nickname);
    if (nick) parts.push(nick);
    if (author.uid) parts.push(author.uid);
  }
  parts.push(base);
  return `${prefix}_${parts.join('_')}.jpg`;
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

/* ------------------- 6. 合成 Motion Photo（纯 JS） ---------------------- */
const XMP_NS = Buffer.from('http://ns.adobe.com/xap/1.0/\x00', 'latin1');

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

function buildXmp(videoOffset, videoLength, imageLength, presentation = 0) {
  const xmp = `<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="MotionPhotoBuilder">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:GCamera="http://ns.google.com/photos/1.0/camera/"
    xmlns:Container="http://ns.google.com/photos/1.0/container/"
    xmlns:Item="http://ns.google.com/photos/1.0/container/item/"
   GCamera:MicroVideo="1"
   GCamera:MicroVideoVersion="1"
   GCamera:MicroVideoOffset="${videoOffset}"
   GCamera:MicroVideoPresentationTimestampUs="${presentation}">
   <Container:Directory>
    <rdf:Seq>
     <rdf:li rdf:parseType="Resource">
      <Container:Item
       Item:Mime="image/jpeg"
       Item:Semantic="Primary"
       Item:Length="${imageLength}"
       Item:Padding="0"/>
     </rdf:li>
     <rdf:li rdf:parseType="Resource">
      <Container:Item
       Item:Mime="video/mp4"
       Item:Semantic="MotionPhoto"
       Item:Length="${videoLength}"
       Item:Padding="0"/>
     </rdf:li>
    </rdf:Seq>
   </Container:Directory>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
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

function injectXmp(jpg, xmpSeg) {
  const parts = [Buffer.from([0xff, 0xd8]), xmpSeg];
  for (const [m, s, e] of jpegSegments(jpg)) {
    if (m === 0xe1) {
      const L = (jpg[s + 2] << 8) | jpg[s + 3];
      if (jpg.slice(s + 4, s + 4 + XMP_NS.length).equals(XMP_NS)) continue; // 丢旧 XMP
    }
    parts.push(jpg.slice(s, e));
  }
  return Buffer.concat(parts);
}

function isFaststart(mp4) {
  const moov = mp4.indexOf('moov');
  const mdat = mp4.indexOf('mdat');
  return moov === -1 || mdat === -1 || moov < mdat;
}

function buildMotionPhoto(coverPath, videoPath, outPath) {
  const jpg = fs.readFileSync(coverPath);
  if (jpg[0] !== 0xff || jpg[1] !== 0xd8) throw new Error('封面不是 JPEG');
  const mp4 = fs.readFileSync(videoPath);
  const vlen = mp4.length;

  let body = injectXmp(jpg, app1Xmp(buildXmp(vlen, vlen, 0)));
  const imgLen = body.length;
  body = injectXmp(jpg, app1Xmp(buildXmp(vlen, vlen, imgLen)));
  if (body.length !== imgLen) {
    body = injectXmp(jpg, app1Xmp(buildXmp(vlen, vlen, body.length)));
  }
  const blob = Buffer.concat([body, mp4]);
  fs.writeFileSync(outPath, blob);
  return { imagePart: body.length, videoLen: vlen, total: blob.length, faststart: isFaststart(mp4) };
}

/* ------------------------------ 主流程 ---------------------------------- */
async function main() {
  const args = process.argv.slice(2);
  let link = args[0];
  let outArg = args[1];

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

  const browser = await chromium.launch({ headless: true, channel: 'chromium' }).catch(() =>
    chromium.launch({ headless: true }),
  );
  const ctx = await browser.newContext({
    userAgent: UA,
    viewport: { width: 1440, height: 900 },
    locale: 'zh-CN',
  });
  const page = await ctx.newPage();

  step(2, '加载抖音 PC 站 note 页');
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
    if (!/clipType/.test(html) && round < ROUNDS) {
      warn(`第 ${round} 轮未取到实况数据，重试…`);
      continue;
    }
    const roundItems = extractItems(html).filter((r) => r.image_urls && r.image_urls.length);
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

  step(3, '从页面提取图片项');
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

  step(4, '在浏览器会话内下载静图 + 实况视频');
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

  step(5, 'WebP 转 JPG');
  try { await webpToJpg(page, rawDir); } catch (e) { warn('转换出错：' + e.message); }
  await browser.close();

  step(6, '合成 Motion Photo');
  const ff = findFfmpeg();
  if (!ff) {
    bad('找不到 ffmpeg：请把 ffmpeg.exe 放到本目录或 ffmpeg/ 子目录，或设置环境变量 FFMPEG');
    process.exit(1);
  }
  ok(`ffmpeg: ${ff}`);

  let fail = 0;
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
      const fname = buildFileName(author, m.base);
      const out = path.join(finalDir, fname);
      const info = buildMotionPhoto(img, fsmp4, out);
      ok(`${fname}  ${kb(info.total)}  (图 ${kb(info.imagePart)} + 视频 ${kb(info.videoLen)})`);
    } catch (e) {
      bad(`${m.base} 合成失败: ${e.message}`);
      fail++;
    }
  }

  log(`\n${C.green}${C.bold}== 完成${C.reset}`);
  const outs = fs.readdirSync(finalDir).filter((f) => f.endsWith('.jpg'));
  outs.forEach((f) => log('  ' + path.join(finalDir, f)));
  log(`\n输出目录: ${finalDir}`);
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
