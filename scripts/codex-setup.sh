#!/usr/bin/env bash
set -euo pipefail

# Codex 啟動容器預裝腳本（依鎖定檔安裝 npm 套件，確保斷網沙盒內可離線執行 typecheck / test / build）
npm ci
