#!/bin/zsh
# Builds Mana.app from Mana.swift with the Command Line Tools (no Xcode) and
# installs it to ~/Applications. Rerun only when the shell changes: the page
# itself updates on every ship.
#   MANA_HOME_URL=https://app.example.com/ ./build.sh            build and install
#   MANA_HOME_URL=https://app.example.com/ ./build.sh --no-install   build into mac/build only
# MANA_HOME_URL is the cockpit's address; the app opens it and keeps its host
# (and its parent domain's cookies) inside the window.
set -euo pipefail
: ${MANA_HOME_URL:?set MANA_HOME_URL to the cockpit address, e.g. https://app.example.com/}
here=${0:A:h}
out=$here/build
app=$out/Mana.app
icon_src=$here/../dashboard/public/icons/icon-macos.png

rm -rf $out && mkdir -p $app/Contents/MacOS $app/Contents/Resources
swiftc -O -target arm64-apple-macos13.0 -o $app/Contents/MacOS/Mana $here/Mana.swift
cp $here/Info.plist $app/Contents/Info.plist
/usr/libexec/PlistBuddy -c "Add :ManaHomeURL string $MANA_HOME_URL" $app/Contents/Info.plist

iconset=$out/Mana.iconset && mkdir -p $iconset
for s in 16 32 128 256 512; do
  sips -z $s $s $icon_src --out $iconset/icon_${s}x${s}.png >/dev/null
  sips -z $((s*2)) $((s*2)) $icon_src --out $iconset/icon_${s}x${s}@2x.png >/dev/null
done
iconutil -c icns $iconset -o $app/Contents/Resources/Mana.icns
rm -rf $iconset

codesign --force --sign - $app
echo "built $app"

[[ ${1:-} == --no-install ]] && exit 0
dest=$HOME/Applications/Mana.app
osascript -e 'if application id "ai.mana.mac" is running then tell application id "ai.mana.mac" to quit' >/dev/null 2>&1 || true; sleep 1
rm -rf $dest && cp -R $app $dest
echo "installed $dest"
