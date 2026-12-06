#!/bin/bash
set -euo pipefail
source_dir="$(cd "$(dirname "$0")" && pwd)"
app_path="${1:-$HOME/Applications/收工键.app}"
mkdir -p "$app_path/Contents/MacOS"
/usr/bin/clang -fobjc-arc -O2 -framework AppKit -framework Carbon "$source_dir/shougong.m" -o "$app_path/Contents/MacOS/Shougong"
cat > "$app_path/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "https://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleExecutable</key><string>Shougong</string>
    <key>CFBundleIdentifier</key><string>local.kamalifoss.shougong</string>
    <key>CFBundleName</key><string>收工键</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleShortVersionString</key><string>1.0.0</string>
    <key>CFBundleVersion</key><string>1</string>
    <key>LSUIElement</key><true/>
</dict>
</plist>
PLIST
/usr/bin/codesign --force --sign - "$app_path"
/usr/bin/plutil -lint "$app_path/Contents/Info.plist"
