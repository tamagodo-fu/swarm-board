#!/usr/bin/env bash
# Apple Notes の直近更新ノートを読み取り専用で標準出力に出す(ノートは変更しない)。
# runner の Apple Notes の取り込みが呼ぶ(macOS の osascript を使う)。
# 使い方: read-apple-notes.sh [DAYS]   既定 3 日。
set -euo pipefail
DAYS="${1:-3}"
case "$DAYS" in ''|*[!0-9]*) echo "DAYS must be an integer" >&2; exit 2;; esac
run() {
  osascript -e "set cutoff to (current date) - $DAYS * days
set out to \"\"
tell application \"Notes\"
repeat with n in (notes whose modification date > cutoff)
set out to out & \"=== \" & (name of n) & \" | \" & (modification date of n as string) & \" ===\" & linefeed & (plaintext of n) & linefeed
end repeat
end tell
return out"
}
if ! run; then
  # -609(接続が無効)対策: Notes を起こして 1 回だけ再試行
  osascript -e 'tell application "Notes" to activate' >/dev/null 2>&1 || true
  sleep 3
  run
fi
