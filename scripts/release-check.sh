#!/bin/bash
# 发版前在 Mac 上用客户端自带的校验器检查样例输出：
#   1. 构建 dist/Aether.js，并由 tests/run.cjs 生成各客户端的样例输出；
#   2. 用系统的 JavaScriptCore（Surge 的脚本引擎）运行 tests/run.cjs 与 tests/runtime.cjs：npm test 只在 Node 下运行，
#      依赖运行环境的部分（如地区名称来自 Intl，Apple 与 Node 的 ICU 写法不同）只有在这里才能测出差异；
#   3. surge-cli --check 校验 Surge 托管配置。它离线读取配置，不下载远程规则集，样例中的规则集地址不影响结果；
#      它会检查节点、规则类型与规则策略，不检查策略组成员是否有定义（这一项由 Aether 的发布前检查负责）；
#   4. 设置了 MIHOMO（mihomo 可执行文件）与 MIHOMO_DIR（含 GeoIP、ASN 数据库的目录）时，用 mihomo -t 校验两份 Clash 样例，
#      数据目录先复制到临时目录再使用，mihomo 不会改动原目录。
# 任何一步失败都以非零状态退出。
# 用法：scripts/release-check.sh（在任意目录执行；SURGE_CLI 可指定 surge-cli 的路径）
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
surge_cli="${SURGE_CLI:-/Applications/Surge.app/Contents/Applications/surge-cli}"
jsc=/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc
tmp="$(mktemp -d "${TMPDIR:-/tmp}/aether-release-check.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT

echo "== 构建并生成样例"
node "$root/scripts/build.mjs"
node "$root/tests/run.cjs" "$tmp/out"

echo "== JavaScriptCore 运行测试"
(cd "$root" && "$jsc" tests/run.cjs && "$jsc" tests/runtime.cjs)

echo "== surge-cli 校验 Surge 托管配置"
"$surge_cli" --check "$tmp/out/sample.surge.conf"

if [[ -n "${MIHOMO:-}" && -n "${MIHOMO_DIR:-}" ]]; then
  echo "== mihomo 校验 Clash 样例"
  mkdir -p "$tmp/mihomo"
  cp -R "$MIHOMO_DIR"/. "$tmp/mihomo/"
  "$MIHOMO" -v
  "$MIHOMO" -d "$tmp/mihomo" -t -f "$tmp/out/sample.clash.yaml"
  "$MIHOMO" -d "$tmp/mihomo" -t -f "$tmp/out/sample.clash.strict.yaml"
else
  echo "== 跳过 mihomo 校验：未设置 MIHOMO 与 MIHOMO_DIR"
fi

echo "== 全部通过"
