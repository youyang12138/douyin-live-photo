# douyin-live-photo

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A518-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)]()
[![Release](https://img.shields.io/github/v/release/youyang12138/douyin-live-photo?label=release)](https://github.com/youyang12138/douyin-live-photo/releases)

一个抖音链接丢进去，自动识别类型：

- **图文实况** → 扒出实况照片，做成手机相册能直接播放的**动态照片**（`MVIMG_xx.jpg`，Motion Photo）
- **普通视频** → 直接下载最高码率的 mp4（`VID_作者_描述.mp4`，实测优先 1080p）

复制链接 → 双击程序 → 成品在 `out/<作品ID>/final/`，跑完自动弹文件夹。
不需要「两个文件一起选中」配对，也不需要装任何 App。

已在安卓（小米 / OPPO / vivo / 三星 / Google 相册）真机验证。

---

## 快速开始

### 方式一：Windows 绿色版（解压即用，推荐）

不需要装 Node.js、不需要 `npm i`、不需要装 ffmpeg——全部打包好了。

1. 到 [Releases](https://github.com/youyang12138/douyin-live-photo/releases/latest) 下载
   `douyin-live-photo-green-win64.zip`（约 600MB，含 Chromium）
2. 解压到任意目录（路径别有中文以外的奇怪字符即可）
3. 抖音里点「分享 → 复制链接」，然后**双击 `一键提取.bat`**

程序会自动读剪贴板——里面已经有抖音链接就直接开跑，连粘贴都不用。
成品在 `out/<作品ID>/final/MVIMG_01.jpg`，跑完自动弹出文件夹。

> 绿色版目录结构是自洽的，**整个文件夹一起拷走**即可（Chromium 在 `ms-playwright/` 里）。
> 首次运行 Windows 防火墙可能弹窗询问联网权限，允许即可。

### 方式二：从源码运行（Windows / macOS / Linux）

```bash
git clone https://github.com/youyang12138/douyin-live-photo.git
cd douyin-live-photo
npm i
npx playwright install chromium

node douyin_live.js "https://v.douyin.com/xxxxx/"                 # 图文→实况图 / 视频→mp4，自动分流
node douyin_live.js "https://v.douyin.com/xxxxx/" ~/Desktop/实况   # 指定输出目录
node douyin_live.js --samsung "https://v.douyin.com/xxxxx/"       # 三星手机用 SEFT 布局（仅图文）
node douyin_live.js --no-video "https://v.douyin.com/xxxxx/"      # 图文不另存独立 mp4
node douyin_live.js                                              # 交互式 / 读剪贴板
node douyin_live.js --help                                       # 全部开关
```

需要 Node.js 18+ 和 ffmpeg（放进 `PATH`，或设环境变量 `FFMPEG`）。

**链接不用清理**：整段分享文案（「7.43 复制打开抖音… https://v.douyin.com/xxx/ 03/12」）
直接粘进去，程序会自己找出短链。

### 方式三：只要 exe（已装好环境的 Windows 用户）

Release 里另有单独的 `douyin_live.exe`（83MB），它只含**代码 + Node 运行时**，
不含 Playwright 和 Chromium。必须和 `node_modules/` 放在同一棵目录树里，
并自备 ffmpeg。**不确定怎么配就用绿色版或源码。**
详见 [为什么 exe 不是完全独立的](#为什么-exe-不是完全独立的)。

---

## 它做了什么

```
短链 → 浏览器加载 PC 站 note 页 → 从 SSR 提取图片项
     → 会话内下载无水印原图 + 实况视频 → ffmpeg 重封装
     → 合成 Motion Photo（MVIMG_xx.jpg）
     → 另存一份可直接播放的 mp4（VID_xx.mp4，--no-video 可关）
```

输出是**单个 JPEG 文件**：图片本体 + 尾部追加的 MP4 + EXIF（小米要求的 `0x8897`）
+ XMP 元数据（Google V1 `GCamera:MicroVideo` 与 V2 `GCamera:MotionPhoto` 两套都写）。
安卓相册识别到这段元数据就把视频当实况播。

`VID_xx.mp4` 是给「相册不解析第三方动态照片」的机型（比如 vivo）准备的：
实况在那种相册里只是一张静态图，旁边这份视频不依赖任何厂商解析，点开就能看。

---

## 几个值得知道的实现细节

抖音这块的坑比想象的多，这里列几个比较关键的（完整版见 [`docs/实况提取流程.md`](docs/实况提取流程.md)）。

**1. 必须走 PC 站，不能用分享页**
`iesdouyin.com` 分享页的 `slidesinfo` 接口会把实况字段裁掉——只给静图、`clip_type=2`，
据此判断「这张没有实况」是**错的**。要改用 `www.douyin.com/note/<id>`。

**2. 数据常常不在接口里，而在 SSR HTML 里**
PC 站的 `aweme/post` 接口有时返回的是作者其他作品，不含目标图文。
数据实际内嵌在页面的 React flight 片段里（`clipType:5` / `livePhotoType:1` / `video:{...}`）。
提取时有个坑：片段里 `&` 被写成 `\u0026`，**必须先整体还原再正则**，否则地址会在 `&` 处截断。

**3. 多图必须以 `clipType` 为锚点切分**
如果按 `video:{width` 定位图片项，会漏图并且把前一张的地址串给后一张。
早期 8 图批量时就踩过——产物大小完全一样才发现串了。

**4. 原图地址藏在数据块之外**
抖音 SSR 每次返回的图片规格不固定，有时只给 `1440:1920`，有时给原图。
而且**原图地址 `~noop.jpeg`（`biz_tag=pcweb_cover`）在 `clipType` 块之外的封面字段里**，
只在块内正则会漏掉 → 必须在全页按图片 uri 收集再合并进对应项。
候选排序：原图 > 高分辨率 > `.jpeg` > 带水印（`dy-water-v10` 排最后）。

**5. 图片签名绑定浏览器会话**
必须在 Playwright 的页面上下文里下载，裸 curl 拿到的地址全是 403。
而且签名基本一次性，所以要一次遍历所有 CDN 候选，不能失败后单独重试。

**6. Motion Photo 的元数据算术**
`MicroVideoOffset` 是**从文件尾倒数**的视频字节数；
`Container:Directory` 里两项 `Item:Length` 之和必须等于文件总长。
因为 `Item:Length` 的位数会变（填充时位数变化），合成要用两遍法。

**7. 视频必须 faststart**
`moov` 必须在 `mdat` 之前，否则部分相册播不了。用 `ffmpeg -c copy -movflags +faststart` 重封装。

**8. 光把 XMP 写对是不够的，各家相册还有自己的硬门槛**
- **小米（MIUI）**：相册的 `ExifUtil.isMotionPhoto()` 只看 EXIF 子 IFD 里的厂商标签
  `0x8897`（BYTE，值必须为 1）。没有这个标签，相册**根本不去读 XMP**，
  文件结构再标准也只是一张静态图。
- **三星**：不认「视频结束于文件末尾」，靠文件尾部的 `SEFT` 索引定位视频。
  所以有 `--samsung` 这套独立布局（Google V2 XMP + SEF 尾部一起写，
  结构逆向自 Galaxy Tab S9 / S20FE 真机原片）。
- **vivo / AOSP**：`SpecialFormatDetector` 取 XMP 解析器的**第一个 token** 判断是否为
  `x:xmpmeta`，前面有 `<?xpacket ...?>` 处理指令就直接判否 —— 所以 XMP 不带 xpacket 头。

**9. 有些机型干脆不解析第三方动态照片**
vivo 的相册在 `ro.vivo.camera.livephoto.version` 不存在时直接关闭第三方解析（`ro.` 属性只读）。
这不是文件格式问题，所以默认会另存一份 `VID_xx.mp4` 兜底。

---

## 依赖

| 组件 | 必需 | 说明 |
|---|---|---|
| Node.js 18+ | 是 | 跑主程序（绿色版已自带运行时，不需要另装） |
| Playwright + Chromium | 是 | `npm i playwright && npx playwright install chromium`（绿色版已自带） |
| ffmpeg | 是 | 放进 `PATH`、放到程序同目录，或设环境变量 `FFMPEG`（绿色版已自带） |

只下载**静图**不需要 ffmpeg；合成实况才需要。

### 运行时自动探测顺序

程序会按下面的顺序找依赖，绿色版和源码版走的是同一套逻辑：

- **Chromium**：`PLAYWRIGHT_BROWSERS_PATH` 环境变量 → 程序旁的 `ms-playwright/` → Playwright 默认位置
- **Playwright 库**：`PLAYWRIGHT_DIR` 环境变量 → 程序所在目录及其上级目录的 `node_modules/` → cwd
- **ffmpeg**：`FFMPEG` 环境变量 → `ffmpeg/ffmpeg.exe` → `./ffmpeg.exe` → `bin/`、`tools/` → 系统 `PATH`

---

## 绿色版里有什么

`douyin-live-photo-green-win64.zip` 解压后：

```
douyin-live-photo-green/
├── 一键提取.bat              # 双击入口（自动读剪贴板）
├── douyin_live.exe           # 主程序（Node SEA 打包，含 Node 运行时）
├── 使用说明.txt
├── node_modules/
│   ├── playwright/           # 5 MB
│   └── playwright-core/      # 14 MB
├── ms-playwright/
│   └── chromium-1255/        # 约 400 MB，Chromium 浏览器
└── ffmpeg/
    └── ffmpeg.exe            # 83 MB
```

程序启动时会自动把 `PLAYWRIGHT_BROWSERS_PATH` 指向旁边的 `ms-playwright/`，
所以**不需要设任何环境变量**。环境变量只在你已经装过一套、想强制指定时才用得上。

Chromium 的 `locales/` 裁剪到只留 `zh-CN` / `en-US` / `zh-TW`，省掉约 40MB。

---

## 为什么 exe 不是完全独立的

`douyin_live.exe` 用 Node 官方的 [SEA（Single Executable Application）](https://nodejs.org/api/single-executable-applications.html)
打包：把 JS 逻辑编译成 blob，用 `postject` 注入到 `node.exe` 的副本里。

它只包含**你的代码 + Node 运行时**，不包含 Playwright 库和 Chromium 浏览器
（Chromium 是操作系统级的浏览器，无法塞进单个 exe）。
所以裸 exe 仍然要从磁盘加载 Playwright 和 Chromium——这正是绿色版存在的原因：
把 exe + `node_modules/` + `ms-playwright/` + `ffmpeg/` 打成一个 zip，
解压就能跑，同时避开了「单个 exe 装不下浏览器」这个技术限制。

换电脑时（不用绿色版的话）：

```bash
npm i playwright
npx playwright install chromium
```

自己重新打包 exe：

```bash
./build_exe.sh
```

---

## 导入手机

**安卓通用**（小米 / OPPO / Google 相册等）：把 `MVIMG_xx.jpg` 传到手机，
用相册打开，长按图片或点左上角图标即可播放。
⚠️ 别用微信/QQ 传——聊天软件会重新压缩图片并丢掉尾部视频。

**三星**（Galaxy S / Note / Z / A 系列）：用 `--samsung` 重新生成，三星相册只认 SEFT 尾部索引。

**vivo**：相册不解析第三方动态照片，实况只显示静态图（系统限制）。
直接看同目录的 `VID_xx.mp4`。

**iPhone**：单文件 Motion Photo 导入「照片」App 会被拆成「图片 + 视频」两项，
这是 iOS 的限制，不是文件问题。想要真正的 Live Photo 需要 `.MOV + .JPG` 配对导入
（同目录同名，两端带相同 ContentIdentifier），本项目暂未实现这条路径。

---

## 常见问题

**提示「没有提取到图片项」**
那是普通视频作品，不是图文。或者页面被风控拦了——打开 `out/<作品ID>/shot.png` 看截图，重跑一次通常就好。

**提示「找不到 playwright」**
在程序所在目录或它的上级目录执行 `npm i playwright && npx playwright install chromium`，
或设环境变量 `PLAYWRIGHT_DIR` 指向含 `node_modules` 的目录。用绿色版则不会有这个提示。

**提示「找不到 ffmpeg」**
把 `ffmpeg.exe` 放到程序同目录或 `ffmpeg/` 子目录，或设环境变量 `FFMPEG` 指向完整路径。

**下载失败 / 签名失效（403）**
图片签名绑定浏览器会话，且抖音有临时风控。程序每个地址都会重试 3 次，
如果整批都 403，等几分钟重跑一次通常就好；打开 `out/<作品ID>/shot.png` 能看到当时的页面状态。

**分辨率不稳定**
见上文第 4 点——程序会多加载几轮页面合并候选，并优先挑原图地址。

---

## 项目结构

```
douyin-live-photo/
├── douyin_live.js          # 主程序（单文件，含全部 6 个步骤）
├── build_motionphoto.py    # Motion Photo 合成器（纯标准库，可独立使用）
├── build_exe.sh            # 重新打包 exe
├── sea-config.json         # Node SEA 配置
├── scripts/
│   ├── 一键提取.bat         # Windows 双击入口
│   └── 拖入链接提取.bat      # 拖链接进窗口
└── docs/
    ├── 一键工具说明.md       # 使用与排错
    └── 实况提取流程.md       # 完整技术原理与踩坑记录
```

`build_motionphoto.py` 可以脱离主程序单独用：

```bash
python build_motionphoto.py cover.jpg video.mp4 out_MVIMG.jpg
```

---

## 免责声明

本项目仅供**个人学习与技术研究**使用。

请在使用时遵守抖音的用户协议与相关法律法规，尊重原作者版权，
**不要**用于批量抓取、二次分发或任何商业用途。
下载内容的版权归原权利人所有，使用者需自行承担因使用本项目产生的一切责任。

本项目不包含任何 Cookie 或登录凭据，也不绕过任何访问控制——只读取无需登录即可查看的公开作品。

---

## License

[MIT](LICENSE)
