# Tap Check

A native iPhone sample for testing Feather Publisher. On macOS with Xcode and an iPhone simulator installed, run `./build.sh --test`. The script installs the simulator build, checks that its window is visible, exercises both buttons, and captures a screenshot. Use a fresh simulator because this test installs the sample there.

The separate ARM64 device build is saved to `build/TapCheck.ipa`. Sign it with your own certificate and provisioning profile in Feather. Increment the version and build number in Info.plist before publishing another release.
