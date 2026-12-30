# Taper for Android

An offline standalone Android app bundling the Taper web build inside a fullscreen system WebView for drawing on
tablets without the browser or an internet connection.

- The production `apps/studio/dist` bundle is packaged into APK assets and served locally at
  `https://appassets.androidplatform.net/index.html` via `WebViewAssetLoader` (HTTPS secure context, so WebGPU,
  Web Workers, WASM, IndexedDB and `ShellBridge` all run offline).
- The editor updates itself from https://paint-xi-gilt.vercel.app without a new APK: the app takes the files that
  changed when it starts, comes back to the screen and every hour, and changes to them once nothing would be lost, with
  the undo history. The later build wins, so an APK built after the site's shows its own editor until the site gets the
  next one. The shell itself (this folder) still needs a new APK. See `EditorVersions.kt`.
- System bars stay hidden (immersive sticky): an edge swipe first only shows them, so a stroke near the bottom edge
  does not go home.
- Android's back gesture is kept off a 200 dp band of each side edge that follows the hovering pen (Android's limit
  per edge). The page can name its own ranges with `setGestureExclusion`.
- Back goes to the page first, which closes an open popover, panel or sheet; when nothing was open the shell asks
  "Exit Taper?".
- Pen hover goes from Android to the page over the bridge as well, and Paint replays it whenever Chromium has
  stopped reporting it (crbug 573236768), so palm rejection keeps working without a fresh tab.
- Files the page saves (Export PNG and every other download, which a WebView cannot do) are streamed to the shell in
  chunks and land in Downloads/Paint.

```sh
pnpm build:android   # runs the unit tests too
adb install -r apps/android/build/outputs/apk/debug/paint-android-debug.apk
adb shell am start -n dev.appgame.paint/.MainActivity
adb logcat -s PaintShell
```

`build:android` includes the debugging tools, such as the recorder that `pull-tablet-flight.mjs` reads. The site's build
has none, so they are gone after the first update; install the APK again to get them back. To try an update, build with
`apps/android/gradlew -p apps/android -PeditorSite=http://localhost:PORT assembleDebug`, serve a later
`apps/studio/dist` of another commit there and run `adb reverse tcp:PORT tcp:PORT`.

By default the app opens the editor on the device (`https://appassets.androidplatform.net/index.html`). Pass
`--es url URL` to override for one launch — for a local dev server, `adb reverse tcp:PORT tcp:PORT` and pass
`--es url http://localhost:PORT/`; the bridge allows `localhost` and `127.0.0.1` on the port of each URL loaded this
way. Pages can be inspected from `chrome://inspect` (or
`adb forward tcp:9333 localabstract:webview_devtools_remote_$(adb shell pidof dev.appgame.paint)`).

The bridge contract is documented in `ShellBridge.kt` and, for the page, in Paint's
`src/features/native-shell/shellClient.ts`. Adding a native function means one `bridge.command` in `MainActivity.kt`
and its entry in `ShellMethods`.

Needs JDK 17 and the Android SDK (`local.properties` with `sdk.dir`, or `ANDROID_HOME`).
