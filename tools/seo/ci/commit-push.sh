#!/usr/bin/env bash
# 変更を保存して送る。ほかの更新とぶつかったら、取り込み直して最大3回までやり直す。
set -uo pipefail
MSG="${1:-SEO・MEO 自動点検}"
git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
git add -A
if git diff --cached --quiet; then echo "保存する変更はありません"; echo "changed=0" >> "$GITHUB_ENV"; exit 0; fi
git commit -q -m "$MSG"
for i in 1 2 3; do
  if git push -q origin HEAD:main; then
    echo "changed=1" >> "$GITHUB_ENV"; echo "bot_sha=$(git rev-parse HEAD)" >> "$GITHUB_ENV"; exit 0
  fi
  echo "::warning::送信がぶつかりました。取り込み直して再試行します（${i}回目）"
  git fetch -q origin main
  git rebase -q -X theirs origin/main || { git rebase --abort; git reset -q --soft origin/main; git commit -q -m "$MSG"; }
  sleep $((i * 5))
done
echo "::error::E-103 3回試しても保存できませんでした"
echo "code=E-103" >> "$GITHUB_ENV"
exit 1
