# BUDAT App Store launch

Everything to paste into App Store Connect, plus the steps that need your Apple and EAS accounts.

## Listing copy

**Name:** BUDAT

**Subtitle** (30 characters max): Hawaii buoys, swell & tides

**Category:** Weather (secondary: Sports)

**Promotional text:**
Every Hawaiian buoy on one map, with alerts the moment your swell shows up.

**Description:**
BUDAT puts Hawaii's NOAA ocean buoys on one map. Each buoy shows swell height, interval, and direction, with arrows sized by the swell, so you can read the whole ocean at a glance.

- Live map of offshore and nearshore buoys around the islands
- Exact swell direction in degrees, not just compass points
- Tap and hold any buoy for its swell graph and recent readings
- Tide chart for your nearest tide station, with a precise tide option
- Historical playback: scrub back through past swells on the map
- Buoy alerts: get notified when a buoy reaches your height or interval, or when a swell keeps building
- Tide alerts for high and low tide levels
- Lock screen and home screen widgets: a single buoy, four buoys at once, and the next high and low tide
- Day, night, and automatic appearance

Data comes from NOAA's National Data Buoy Center, NOAA Tides & Currents, and Open-Meteo. BUDAT is for information only and is not a substitute for official marine forecasts or warnings.

**Keywords** (100 characters max):
surf,buoy,swell,hawaii,waves,tide,noaa,ocean,maui,oahu,kauai,north shore,surf alert,swell alert

**Support URL:** https://github.com/jonspenser/BUDAT/issues
**Privacy Policy URL:** https://github.com/jonspenser/BUDAT/blob/main/PRIVACY.md
(This link works once PRIVACY.md is merged into `main`.)

## App Privacy (the "nutrition label")

BUDAT sends a device push token and alert settings to the alert server when buoy alerts are on. Answer:

- **Do you collect data?** Yes.
- **Identifiers → Device ID:** used for **App Functionality** only. **Not** linked to the user's identity. **Not** used for tracking.

Location does not need to be declared: it is used only on the phone and never sent anywhere.

## Age rating

Answer "None" to every content question. The result is 4+.

## Notes for the App Review team

> BUDAT shows public NOAA ocean buoy and tide data for Hawaii. No login is needed.
>
> Tap and hold a buoy on the map to see its recent readings. Swipe up on the map for historical playback. The gear icon opens Settings, which has a "How to use BUDAT" guide.
>
> Location: when allowed, it is used on the device only to pick the nearest tide station.
>
> Notifications: Settings → Buoy Alerts lets the user set alert levels per buoy. "Send test alert" sends a sample notification so you can see one without waiting for real swell.
>
> Widgets: long-press the home screen, tap +, and add a BUDAT widget (BUDAT Buoy, BUDAT Buoys, or BUDAT Tide). Touch and hold a buoy widget and tap Edit Widget to choose buoys.

## Screenshots

iPhone only for launch (iPad is turned off), so one size is required:
**6.9-inch display, 1320 × 2868 pixels**, at least 1 and up to 10.

Suggested set:
1. The map with a big swell showing
2. A buoy's recent readings panel
3. The tide chart
4. Historical playback on a famous swell day
5. Buoy alert settings
6. The home screen widgets (four buoys and tide)

## Release checklist

Done in the code:
- [x] Exact swell direction (no more 315 for every NW swell)
- [x] iPhone-only build (app and widget)
- [x] Fixed a broken entry in package-lock.json that made `npm ci` fail
- [x] Privacy policy written (`PRIVACY.md`)

Needs you:
- [ ] **Set the alert server address in EAS.** Your Mac's `.env` file is not uploaded to EAS, so without this, push alerts are off in App Store builds. From the BUDAT folder:
  `npx eas-cli env:create --environment production --name EXPO_PUBLIC_ALERT_SERVER_URL --value https://<your-project>.vercel.app --visibility plaintext`
  and the same for `EXPO_PUBLIC_ALERT_SERVER_KEY` if your server uses one.
- [ ] Merge this branch into `main` so the privacy policy link works
- [ ] Build: `npx eas-cli build --platform ios --profile production`
- [ ] Test the build through TestFlight, including a test buoy alert
- [ ] Take screenshots
- [ ] Fill in the listing in App Store Connect from this file
- [ ] Submit: `npx eas-cli submit --platform ios --profile production`, then press "Add for Review" in App Store Connect

## Open questions

- **Open-Meteo.** The swell tracker's incoming-swell forecast uses Open-Meteo, whose free API is for non-commercial use. That's fine while BUDAT is free with no ads. If you ever charge, either pay for Open-Meteo or switch the tracker to PacIOOS, like the old forecast page.
