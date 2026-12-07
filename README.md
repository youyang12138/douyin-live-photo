# douyin-live-photo

把抖音图文里的**实况照片**扒出来，做成手机相册能直接播放的**动态照片**（Motion Photo）。

复制链接 → 双击程序 → 拿到 `MVIMG_xx.jpg` 单文件，拖进手机相册就是实况。
不需要「两个文件一起选中」配对，也不需要装任何 App。

已在安卓（小米 / OPPO / vivo / 三星 / Google 相册）真机验证。

---

## 快速开始

### Windows（双击即用）

1. 抖音里点「分享 → 复制链接」
2. 双击 `douyin_live.exe`
3. 完事 —— 剪贴板里已经有链接的话，程序会自己读出来直接开跑

成品在 `out/<作品ID>/final/MVIMG_01.jpg`，跑完会自动打开文件夹。

> **exe 要和 `node_modules/` 留在同一棵目录树里**，不能单独拷到桌面。
> 详见 [为什么 exe 不是完全独立的](#为什么-exe-不是完全独立的)。

### 命令行（Windows / macOS / Linux）

```bash
npm i playwright && npx playwright install chromium

node douyin_live.js "https://v.douyin.com/xxxxx/"
node douyin_live.js "https://v.douyin.com/xxxxx/" ~/Desktop/实况   # 指定输出目录
node douyin_live.js                                              # 交互式 / 读剪贴板
```

**链接不用清理**：整段分享文案（「7.43 复制打开抖音… https://v.douyin.com/xxx/ 03/12」）
直接粘进去，程序会自己找出短链。

---

## 它做了什么

```
短链 → 浏览器加载 PC 站 note 页 → 从 SSR 提取图片项
     → 会话内下载无水印原图 + 实况视频 → ffmpeg 重封装
     → 合成 Motion Photo（MVIMG_xx.jpg）
```

输出是**单个 JPEG 文件**：图片本体 + 尾部追加的 MP4 + XMP 元数据（`GCamera:MicroVideo`）。
安卓相册识别到这段元数据就把视频当实况播。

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

---

## 依赖

| 组件 | 必需 | 说明 |
|---|---|---|
| Node.js 18+ | 是 | 跑主程序 |
| Playwright + Chromium | 是 | `npm i playwright && npx playwright install chromium` |
| ffmpeg | 是 | 放进 `PATH`、放到程序同目录，或设环境变量 `FFMPEG` |

只下载**静图**不需要 ffmpeg；合成实况才需要。

---

## 为什么 exe 不是完全独立的

`douyin_live.exe` 用 Node 官方的 [SEA（Single Executable Application）](https://nodejs.org/api/single-executable-applications.html)
打包：把 JS 逻辑编译成 blob，用 `postject` 注入到 `node.exe` 的副本里。

它只包含**你的代码 + Node 运行时**，不包含 Playwright 库和 Chromium 浏览器
（那两样加起来 400MB+，而且 Chromium 无法塞进单个 exe）。
所以 exe 仍然从同目录或上级目录的 `node_modules/` 加载 Playwright。

换电脑时：

```bash
npm i playwright
npx playwright install chromium
```

自己重新打包：

```bash
./build_exe.sh
```

---

## 导入手机

**安卓**（小米 / OPPO / vivo / 三星 / Google 相册）：把 `MVIMG_xx.jpg` 传到手机，
用相册打开，长按图片或点左上角图标即可播放。
⚠️ 别用微信/QQ 传——聊天软件会重新压缩图片并丢掉尾部视频。

**iPhone**：单文件 Motion Photo 导入「照片」App 会被拆成「图片 + 视频」两项，
这是 iOS 的限制，不是文件问题。想要真正的 Live Photo 需要 `.MOV + .JPG` 配对导入
（同目录同名，两端带相同 ContentIdentifier），本项目暂未实现这条路径。

---

## 常见问题

**提示「没有提取到图片项」**
那是普通视频作品，不是图文。或者页面被风控拦了——打开 `out/<作品ID>/shot.png` 看截图，重跑一次通常就好。

**提示「找不到 playwright」**
在程序所在目录或它的上级目录执行 `npm i playwright && npx playwright install chromium`，
或设环境变量 `PLAYWRIGHT_DIR` 指向含 `node_modules` 的目录。

**提示「找不到 ffmpeg」**
把 `ffmpeg.exe` 放到程序同目录，或设环境变量 `FFMPEG` 指向完整路径。

**下载失败 / 签名失效**
签名绑定浏览器会话，重跑即可。程序每个地址都有 3 次重试。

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
