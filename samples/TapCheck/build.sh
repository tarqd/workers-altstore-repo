#!/bin/bash
# Run on macOS with a full Xcode installation.
set -euo pipefail
cd "$(dirname "$0")"
build="$PWD/build"
mkdir -p "$build"

compile() {
  local sdk="$1" target="$2" platform="$3" app="$4"
  mkdir -p "$app"
  cp Info.plist Icon60@*.png "$app/"
  plutil -replace CFBundleSupportedPlatforms.0 -string "$platform" "$app/Info.plist"
  plutil -lint "$app/Info.plist"
  xcrun --sdk "$sdk" clang -isysroot "$(xcrun --sdk "$sdk" --show-sdk-path)" \
    -target "$target" -Os -fobjc-arc -framework UIKit -framework Foundation \
    -framework QuartzCore -framework CoreGraphics main.m -o "$app/TapCheck"
  codesign -fs - --timestamp=none "$app"
  codesign --verify --strict "$app"
}

xcodebuild -version
xcrun simctl list devices available | grep -i Duo || true
(xcrun simctl help 2>&1; xcrun simctl help io 2>&1; xcrun simctl help ui 2>&1) | grep -iE "fold|posture|hinge" || true
compile iphoneos arm64-apple-ios14.0 iPhoneOS "$build/Payload/TapCheck.app"
(cd "$build" && ditto -c -k --keepParent Payload TapCheck.ipa)
if [[ "${1:-}" != "--test" ]]; then exit 0; fi

compile iphonesimulator "$(uname -m)-apple-ios14.0-simulator" iPhoneSimulator "$build/TapCheck.app"
device=$(xcrun simctl list devices available -j | python3 -c '
import json,sys
devices=json.load(sys.stdin)["devices"]
for key in sorted(devices,reverse=True):
    for d in sorted(devices[key],key=lambda d: "Duo" not in d["name"]):
        if "iOS-" in key and d["name"].startswith("iPhone"):
            print(key, d["name"], file=sys.stderr)
            print(d["udid"])
            sys.exit(0)
sys.exit("No iPhone simulator installed")')
xcrun simctl bootstatus "$device" -b
xcrun simctl install "$device" "$build/TapCheck.app"
bundle=io.tarq.feather.tapcheck
data=$(xcrun simctl get_app_container "$device" "$bundle" data)
marker="$data/Documents/launch-ok"
if [[ -f "$marker" ]]; then mv "$marker" "$build/previous-marker"; fi
xcrun simctl launch --terminate-running-process "$device" "$bundle" --smoke-test
for i in {1..45}; do
  if [[ -s "$marker" ]]; then
    cat "$marker"
    cp "$data"/Documents/{inner,outer,landscape,compact}.png "$build/"
    sleep 2
    xcrun simctl io "$device" screenshot "$build/launch.png"
    exit 0
  fi
  sleep 1
done
xcrun simctl io "$device" screenshot "$build/launch.png" || true
xcrun simctl spawn "$device" log show --last 2m --predicate 'process == "TapCheck"' | tail -80
exit 1
