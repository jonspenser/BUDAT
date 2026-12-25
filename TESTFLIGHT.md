# BUDAT public beta on TestFlight

Everything for the public beta link, including putting it on an NFC keychain. The build and upload are handled by EAS (`npx eas-cli build --platform ios --profile production --auto-submit`). The steps below are the parts that only happen in App Store Connect, in a browser, signed in as you.

## 1. Test your own build first (internal testing, no Apple review)

1. App Store Connect → **My Apps → BUDAT → TestFlight**.
2. Wait until the build shows up and says **Ready to Submit** (it first sits at "Processing", usually 10–30 minutes).
3. **Internal Testing → + → create a group**, add yourself, and add the build.
4. Install it on your phone from the TestFlight app and check that it **opens and runs**, widgets included. This build is the first one made since an iOS 26 startup crash was chased in the old history, so it is worth ten minutes before anyone else gets it.

## 2. Fill in Test Information

TestFlight → left sidebar → **Test Information**. Paste:

**Beta App Description**

> BUDAT shows live NOAA wave buoy readings around Hawaii on one map: height, interval, and exact swell direction at the offshore and nearshore buoys. It also has a tide chart, historical playback of past swells, buoy alerts, and lock screen and home screen widgets.

**What to Test** (shown on the build)

> Open the app and check that the map loads with buoy readings. Try tapping and holding a buoy, swiping up for historical playback, and changing the tide station. Add the BUDAT Buoys and BUDAT Tide widgets to your home screen. Turn on a buoy alert in Settings and use "Send test alert." Tell me anything that crashes, looks wrong, or is confusing.

**Feedback Email:** use your own address. Don't commit it to this public repo.

**Privacy Policy URL:** `https://github.com/jonspenser/BUDAT/blob/main/PRIVACY.md` once this branch is merged into `main`. Until then, `https://github.com/jonspenser/BUDAT/blob/claude/work-on-budat-c5gAV/PRIVACY.md` works.

Contact information (name, phone, email) is private to App Store Connect and Apple's reviewers.

## 3. Make the public link

1. TestFlight → **External Testing → +** (next to the heading) → name the group `Public Beta`.
2. Open the group → **Builds → +** → pick the build → paste the "What to Test" text → **Submit for Review**.
   The first external build needs Apple's **Beta App Review**, usually about a day. Later builds of the same version often skip it.
3. In the group, turn on **Enable Public Link**, set a tester limit (up to 10,000), and copy the link. It looks like `https://testflight.apple.com/join/XXXXXXXX`.

The link can be created straight away, but it won't let anyone install until Beta App Review approves a build.

## 4. Put the link on the NFC keychain

You need an NFC tag that can be written (NTAG213, NTAG215, or NTAG216 are all fine; a TestFlight link is about 45 characters).

1. Install **NFC Tools** (free) on an iPhone.
2. **Write → Add a record → URL / URI**, paste the TestFlight link, then **Write**.
3. Hold the top edge of the iPhone against the keychain until it confirms.
4. Test it: lock the phone, wake the screen, and tap the keychain. iPhone XS and newer read tags without opening an app; tapping should offer to open the link in TestFlight.

Notes:
- Don't use "lock tag" until you're sure about the link. A locked tag can never be changed.
- If you ever turn off or recreate the public link, the old link stops working and the keychain has to be rewritten.
- Testers need the free **TestFlight** app. The link takes them to it if they don't have it.
- Each build expires **90 days** after upload. Upload a fresh build before then, or the link will stop installing.
