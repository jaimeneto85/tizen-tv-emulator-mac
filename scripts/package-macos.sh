#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
version=${1:?Expected a release version}
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && $(uname -m) == arm64 && $(uname -s) == Darwin ]]
test "$(node -p "require('./package.json').version")" = "$version"
root="$PWD"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
app="$tmp/tvemu.app"
contents="$app/Contents"
resources="$contents/Resources"
runtime="$resources/runtime"
mkdir -p "$contents/MacOS" "$resources/native/video-plane/build" "$resources/dotnet/artifacts/nui-host" "$runtime" release
cp LICENSE package.json pnpm-lock.yaml pnpm-workspace.yaml "$resources/"
for module in packages/*; do
    mkdir -p "$resources/$module"
    cp "$module/package.json" "$resources/$module/"
    cp -R "$module/dist" "$resources/$module/"
done
(
    cd "$resources"
    pnpm install --prod --ignore-scripts --frozen-lockfile --offline --config.package-import-method=copy
    rm -f node_modules/.modules.yaml node_modules/.pnpm-workspace-state-v1.json
    find packages -name '*.map' -type f -delete
)
cp native/video-plane/build/tvemu-video-plane "$resources/native/video-plane/build/"
cp dotnet/artifacts/nui-host/*.{dll,json} "$resources/dotnet/artifacts/nui-host/"
nodebin="$(node -p 'process.execPath')"
cp "$nodebin" "$runtime/node"
cp "$(dirname "$nodebin")/../LICENSE" "$runtime/Node-LICENSE.txt"
dotnet_info="$(dotnet --list-runtimes | awk '$1=="Microsoft.NETCore.App" && $2 ~ /^9\./ { print }' | tail -1)"
test -n "$dotnet_info"
version_net="$(echo "$dotnet_info" | cut -d' ' -f2)"
dotnet_dir="$(echo "$dotnet_info" | sed -E 's/^.*\[(.*)\/shared\/Microsoft.NETCore.App\]$/\1/')"
mkdir -p "$runtime/host/fxr" "$runtime/shared/Microsoft.NETCore.App"
cp "$dotnet_dir"/{dotnet,LICENSE.txt,ThirdPartyNotices.txt} "$runtime/"
cp -R "$dotnet_dir/host/fxr/$version_net" "$runtime/host/fxr/"
cp -R "$dotnet_dir/shared/Microsoft.NETCore.App/$version_net" "$runtime/shared/Microsoft.NETCore.App/"
(cd native/launcher/demo && /usr/bin/zip -q "$resources/demo.wgt" config.xml index.html)
mkdir "$tmp/tvemu.iconset"
swift native/launcher/icon.swift "$tmp/tvemu.iconset"
iconutil -c icns "$tmp/tvemu.iconset" -o "$resources/tvemu.icns"
swiftc -O -swift-version 5 -target arm64-apple-macos14.0 native/launcher/main.swift -o "$contents/MacOS/tvemu"
cat > "$contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>io.github.jaimeneto85.tvemu</string>
<key>CFBundleIconFile</key><string>tvemu.icns</string>
<key>CFBundleName</key><string>tvemu</string>
<key>CFBundleExecutable</key><string>tvemu</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>$version</string>
<key>CFBundleVersion</key><string>$version</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
plutil -lint "$contents/Info.plist"
codesign --force --sign - "$app"
codesign --verify --deep --strict "$app"
archive="$root/release/tvemu-$version-macos-arm64.zip"
ditto -c -k --norsrc --keepParent "$app" "$archive"
ditto -x -k "$archive" "$tmp/check"
codesign --verify --deep --strict "$tmp/check/tvemu.app"
cd "$tmp/check/tvemu.app/Contents/Resources"
export PATH="$PWD/runtime:/usr/bin:/bin:/usr/sbin:/sbin" DOTNET_ROOT="$PWD/runtime" TVEMU_HOME="$tmp/data"
mkdir "$TVEMU_HOME"
test "$(node packages/host/dist/cli.js --version)" = "$version"
node packages/host/dist/cli.js install "$PWD/demo.wgt"
dotnet --list-runtimes | grep 'Microsoft.NETCore.App 9'
test -f dotnet/artifacts/nui-host/Tvemu.NuiHost.dll
test -x native/video-plane/build/tvemu-video-plane
