# Tap Check

An iPhone counter for testing Feather Publisher. Tap the dial or Add tap to count. Undo restores a cleared count or subtracts one tap. The waveform toggles haptic feedback.

Tap Check uses the window’s safe area and current proportions. Compact layouts stack the dial and controls. Wider windows put them on opposite sides of the fold, preserving the same counter when the window changes size.

## Build and test

On macOS with Xcode and an iPhone simulator installed, run `./build.sh --test`. Use a fresh simulator because this test installs the sample. It prefers iPhone Duo, verifies launch and button actions, then checks four layouts for overlap and count continuity. The workflow saves a live simulator screenshot and additional snapshots of the view at representative sizes to the TapCheck artifact.

The ARM64 device build is saved to `build/TapCheck.ipa`. Sign it with your own certificate and provisioning profile in Feather. Increment the version and build number in Info.plist before publishing another release.
