#!/usr/bin/env bash
# Wyrm Remote（Android 原生轻客户端）构建脚本：仅使用 ANDROID_HOME 预装 SDK 工具（aapt2/javac/d8/zipalign/apksigner/keytool），无外部依赖、不联网。
# 用法：bash mobile/android/build.sh [--out <dir>]
# 约定源码（A 维护）：mobile/android/AndroidManifest.xml、mobile/android/src/**/*.java、mobile/android/res/**、可选 mobile/android/assets/**。
# 签名：默认在临时目录生成本次构建专用的一次性密钥（不落仓库/日志，不上传）；换签后旧安装需卸载重装。
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SRC="$ROOT/mobile/android"
OUT="${WYRM_ANDROID_OUT:-$ROOT/dist}"
while [ $# -gt 0 ]; do case "$1" in --out) OUT="$2"; shift 2;; *) echo "未知参数: $1" >&2; exit 2;; esac; done
VERSION="$(node -e "console.log(require('$ROOT/package.json').version)")"
IFS=. read -r V_MAJ V_MIN V_PAT <<<"$VERSION"
V_CODE=$(( ${V_MAJ:-1} * 10000 + ${V_MIN:-0} * 100 + ${V_PAT:-0} ))
MANIFEST="$SRC/AndroidManifest.xml"
[ -f "$MANIFEST" ] || { echo "缺少 $MANIFEST（Android 源码由 A 提供）" >&2; exit 1; }
if ! grep -Eq 'package="io\.wyrm\.remote"' "$MANIFEST"; then echo "AndroidManifest.xml 必须声明 package=\"io.wyrm.remote\"" >&2; exit 1; fi
if grep -Eq 'android:debuggable="true"' "$MANIFEST"; then echo "AndroidManifest.xml 不得声明 debuggable=true" >&2; exit 1; fi
if grep -Eq 'android:allowBackup="true"' "$MANIFEST"; then echo "AndroidManifest.xml 不得允许备份（allowBackup=true）" >&2; exit 1; fi
if grep -Eq 'android:usesCleartextTraffic="true"' "$MANIFEST"; then echo "AndroidManifest.xml 不得全局允许明文流量（usesCleartextTraffic=true）" >&2; exit 1; fi

SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
for cand in "$SDK" "$HOME/Android/Sdk" /usr/lib/android-sdk /opt/android-sdk /opt/android; do [ -n "$cand" ] && [ -d "$cand" ] && SDK="$cand" && break; done
[ -n "$SDK" ] && [ -d "$SDK" ] || { echo "未找到 Android SDK（ANDROID_HOME/ANDROID_SDK_ROOT）" >&2; exit 1; }
BT="$SDK/build-tools"; PLAT="$SDK/platforms"
[ -d "$BT" ] || { echo "缺少 $BT" >&2; exit 1; }
# 只选择稳定版 SDK（排除 rc/beta/preview），按版本号排序取最高且具备全部工具的 build-tools 与最高稳定 platform（compileSdk ≥ target 34）。
BUILD_TOOLS="$(ls -1 "$BT" | grep -E '^[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | while read -r v; do [ -x "$BT/$v/aapt2" ] && [ -x "$BT/$v/d8" ] && [ -x "$BT/$v/zipalign" ] && [ -x "$BT/$v/apksigner" ] && echo "$BT/$v"; done | tail -n 1)"
[ -n "$BUILD_TOOLS" ] || { echo "未找到稳定的 build-tools（含 aapt2/d8/zipalign/apksigner，排除 rc/preview）" >&2; exit 1; }
ANDROID_JAR="$(ls -1 "$PLAT" 2>/dev/null | grep -E '^android-[0-9]+(\.[0-9]+)?$' | sort -V | while read -r p; do [ -f "$PLAT/$p/android.jar" ] && echo "$PLAT/$p/android.jar"; done | tail -n 1)"
[ -n "$ANDROID_JAR" ] || { echo "未找到稳定的 android.jar（platforms/android-<N>，排除 preview）" >&2; exit 1; }
COMPILE_SDK="$(basename "$(dirname "$ANDROID_JAR")" | sed 's/^android-//' | cut -d. -f1)"
[ "${COMPILE_SDK:-0}" -ge 34 ] || { echo "compileSdk=${COMPILE_SDK} 过低（需要 ≥34 的稳定 platform）" >&2; exit 1; }
echo "SDK: build-tools=$(basename "$BUILD_TOOLS") compileSdk=${COMPILE_SDK} (android.jar=$ANDROID_JAR)"
JAVAC="${JAVA_HOME:+$JAVA_HOME/bin/}javac"; KEYTOOL="${JAVA_HOME:+$JAVA_HOME/bin/}keytool"
command -v "$JAVAC" >/dev/null || { echo "缺少 javac（JDK）" >&2; exit 1; }
command -v "$KEYTOOL" >/dev/null || { echo "缺少 keytool（JDK）" >&2; exit 1; }
command -v zip >/dev/null || { echo "缺少 zip" >&2; exit 1; }

WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
mkdir -p "$OUT" "$WORK/gen" "$WORK/classes" "$WORK/dex"
LINK_ARGS=( -o "$WORK/base.apk" -I "$ANDROID_JAR" --manifest "$MANIFEST" --java "$WORK/gen" --min-sdk-version "${WYRM_ANDROID_MIN_SDK:-24}" --target-sdk-version "${WYRM_ANDROID_TARGET_SDK:-34}" --version-code "$V_CODE" --version-name "$VERSION" --auto-add-overlay )
if [ -d "$SRC/res" ]; then "$BUILD_TOOLS/aapt2" compile --dir "$SRC/res" -o "$WORK/res.zip"; LINK_ARGS+=( "$WORK/res.zip" ); fi
if [ -d "$SRC/assets" ]; then LINK_ARGS+=( -A "$SRC/assets" ); fi
"$BUILD_TOOLS/aapt2" link "${LINK_ARGS[@]}"
mapfile -t SOURCES < <(find "$SRC/src" "$WORK/gen" -name '*.java' 2>/dev/null | sort)
[ "${#SOURCES[@]}" -gt 0 ] || { echo "未找到 Java 源码（mobile/android/src/**/*.java）" >&2; exit 1; }
JAVA_RELEASE="${WYRM_ANDROID_JAVA_RELEASE:-11}"
"$JAVAC" --release "$JAVA_RELEASE" -encoding UTF-8 -classpath "$ANDROID_JAR" -d "$WORK/classes" "${SOURCES[@]}"
mapfile -t CLASSES < <(find "$WORK/classes" -name '*.class' | sort)
[ "${#CLASSES[@]}" -gt 0 ] || { echo "javac 未产出 .class" >&2; exit 1; }
"$BUILD_TOOLS/d8" --release --lib "$ANDROID_JAR" --min-api "${WYRM_ANDROID_MIN_SDK:-24}" --output "$WORK/dex" "${CLASSES[@]}"
[ -f "$WORK/dex/classes.dex" ] || { echo "d8 未产出 classes.dex" >&2; exit 1; }
cp "$WORK/base.apk" "$WORK/unsigned.apk"
( cd "$WORK/dex" && zip -q -X "$WORK/unsigned.apk" classes.dex )
"$BUILD_TOOLS/zipalign" -f -p 4 "$WORK/unsigned.apk" "$WORK/aligned.apk"

# 当次临时签名（每次构建新密钥；不写入仓库、不打印口令/私钥）
KS="$WORK/ephemeral.p12"; PASS="$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 24)"
"$KEYTOOL" -genkeypair -keystore "$KS" -storetype PKCS12 -alias wyrm-remote -storepass "$PASS" -keypass "$PASS" -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Wyrm Remote (ephemeral build key), O=Wyrm" >/dev/null 2>&1
APK="$OUT/Wyrm-Remote-${VERSION}-android.apk"
"$BUILD_TOOLS/apksigner" sign --ks "$KS" --ks-key-alias wyrm-remote --ks-pass "pass:$PASS" --key-pass "pass:$PASS" --out "$APK" "$WORK/aligned.apk"
"$BUILD_TOOLS/apksigner" verify --verbose --print-certs "$APK" >/dev/null
unset PASS
# 产物核对：包名/非 debug/无 debuggable 标记；SHA256 写入文件并输出。
BADGING="$("$BUILD_TOOLS/aapt2" dump badging "$APK")"
echo "$BADGING" | grep -Eq "^package: name='io\.wyrm\.remote'" || { echo "APK 包名不是 io.wyrm.remote" >&2; exit 1; }
if echo "$BADGING" | grep -q 'application-debuggable'; then echo "APK 为 debuggable，拒绝" >&2; exit 1; fi
echo "$BADGING" | grep -q "versionName='${VERSION}'" || { echo "APK versionName 与 package.json 不一致" >&2; exit 1; }
echo "$BADGING" | grep -q "versionCode='${V_CODE}'" || { echo "APK versionCode 与 package.json 派生值 ${V_CODE} 不一致" >&2; exit 1; }
( cd "$OUT" && sha256sum "$(basename "$APK")" | tee "$(basename "$APK").sha256" )
( cd "$OUT" && sha256sum -c "$(basename "$APK").sha256" >/dev/null )
echo "Android APK 构建完成：$APK（version $VERSION / code $V_CODE，临时签名；换签需卸载重装）"
