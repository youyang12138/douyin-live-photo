#!/usr/bin/env bash
# 重新打包 douyin_live.exe（Node SEA 单文件可执行）
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

node --check douyin_live.js
node --experimental-sea-config sea-config.json
rm -f douyin_live.exe
cp "$(node -p 'process.execPath')" douyin_live.exe
npx postject douyin_live.exe NODE_SEA_BLOB sea-prep.blob \
  --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2
echo "[OK] douyin_live.exe 已生成"
