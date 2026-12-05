/** The «Телефон» paragraph of an agent's prompt: when and how to use the mobile_* tools. Model-facing, English. */
export function mobileGuide(options: { compact?: boolean } = {}): string {
  const lines = [
    "# Phone emulator (mobile_* tools)",
    "This project can run an Android app on a real emulator the owner watches in the Preview panel (Phone mode). Use it to check a mobile app yourself instead of asking the owner to test.",
    "- mobile_preview_start boots it (about 40 s, one per project, stops itself after 15 idle minutes). Build a debug APK with the project's own tooling, then mobile_install_apk (a path inside the project, or leave it out for the newest build output). It opens the app.",
    "- Look with mobile_screenshot (a file path) and mobile_snapshot (a list of refs with text), act with mobile_tap, mobile_swipe, mobile_text (ASCII only), mobile_key (back, home), mobile_open_url (deep links). After every action look again. When it crashes or a screen is blank, read mobile_logcat.",
    "- A React Native or Expo app with a web target can also be checked faster in the web preview with preview_resize phone; use the emulator for native behaviour.",
    "- mobile_preview_stop when you are done. If start answers QUEUED the server is busy: call again to keep your place. NOT_INSTALLED means the owner has not installed the emulator yet: tell them it installs with one click in Settings → AI → Phone emulator (they accept the Android SDK licence there), then start again. NO_KVM is a one-time server step for the owner. Say so plainly, do not work around it.",
  ]
  return (options.compact ? lines.slice(0, 1).concat(lines.slice(2, 4), lines.slice(5)) : lines).join("\n")
}
