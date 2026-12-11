#!/bin/bash
# usage: repack.sh <built.apk> <out.apk>   (keeps every entry's original stored/deflated type, strips only the native lib)
set -e
B=/home/claude/om/sdk/build-tools/36.0.0
S=/home/claude/om/sdk/ndk/29.0.14206865/toolchains/llvm/prebuilt/linux-x86_64/bin/llvm-strip
rm -rf /home/claude/om/rp /home/claude/om/v2-unaligned.zip /home/claude/om/v2-aligned.apk "$2"
python3 - "$1" "$S" <<'PY'
import sys,zipfile,subprocess,os,tempfile
src,strip=sys.argv[1],sys.argv[2]
zi=zipfile.ZipFile(src); zo=zipfile.ZipFile('/home/claude/om/v2-unaligned.zip','w')
for i in zi.infolist():
    n=i.filename
    if n.startswith('META-INF/') and (n.endswith(('.SF','.RSA','.DSA','.EC','MANIFEST.MF'))): continue
    data=zi.read(n)
    if n.startswith('lib/') and n.endswith('.so'):
        t=tempfile.mktemp(suffix='.so'); open(t,'wb').write(data)
        subprocess.check_call([strip,'--strip-unneeded',t]); data=open(t,'rb').read(); os.remove(t)
    zi2=zipfile.ZipInfo(n,date_time=i.date_time); zi2.compress_type=i.compress_type; zi2.external_attr=i.external_attr
    zo.writestr(zi2,data)
zo.close()
PY
cd /home/claude/om && $B/zipalign -f -p 4 v2-unaligned.zip v2-aligned.apk
$B/apksigner sign --ks src/android/app/debug.keystore --ks-pass pass:12345678 --key-pass pass:12345678 --ks-key-alias debug --out "$2" v2-aligned.apk 2>&1 | grep -v "JAVA\|Picked" || true
