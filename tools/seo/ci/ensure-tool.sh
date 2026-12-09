#!/usr/bin/env bash
# ツールが正しく動くかを自己テストで確かめる。だめなら、前回正常に動いた版（タグ seo-lkg）に切り替えて再テスト。
set -uo pipefail
retry() { for i in 1 2 3; do "$@" && return 0; echo "::warning::失敗したので再試行します（${i}回目）"; sleep $((i * 10)); done; return 1; }
retry npm ci --prefix tools/seo --no-audit --no-fund || { echo "code=E-106" >> "$GITHUB_ENV"; exit 1; }
if node tools/seo/selftest.mjs; then echo "lkg=0" >> "$GITHUB_ENV"; exit 0; fi
echo "::warning::ツールの自己テストに失敗しました。前回正常だった版で実行します"
if git fetch -q origin 'refs/tags/seo-lkg:refs/tags/seo-lkg' && git checkout seo-lkg -- tools/seo; then
  retry npm ci --prefix tools/seo --no-audit --no-fund || exit 1
  if node tools/seo/selftest.mjs; then echo "lkg=1" >> "$GITHUB_ENV"; exit 0; fi
fi
echo "::error::E-102 前回正常だった版でも自己テストに通りませんでした。サイトには何も変更しません"
echo "code=E-102" >> "$GITHUB_ENV"
exit 1
