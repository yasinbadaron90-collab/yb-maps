#!/bin/bash
# usage: repack.sh <built.apk> <out.apk>
set -e
B=/home/claude/om/sdk/build-tools/36.0.0
rm -rf /home/claude/om/rp /home/claude/om/v2-unaligned.zip /home/claude/om/v2-aligned.apk "$2"
mkdir /home/claude/om/rp && cd /home/claude/om/rp && unzip -q "$1" && rm -rf META-INF
/home/claude/om/sdk/ndk/29.0.14206865/toolchains/llvm/prebuilt/linux-x86_64/bin/llvm-strip --strip-unneeded lib/arm64-v8a/*.so
zip -q -r -9 ../v2-unaligned.zip . -x '.*'
cd .. && $B/zipalign -f -p 4 v2-unaligned.zip v2-aligned.apk
$B/apksigner sign --ks src/android/app/debug.keystore --ks-pass pass:12345678 --key-pass pass:12345678 --ks-key-alias debug --out "$2" v2-aligned.apk 2>&1 | grep -v "JAVA\|Picked" || true
