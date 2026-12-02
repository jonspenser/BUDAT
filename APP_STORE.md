# BUDAT App Store launch

Everything to paste into App Store Connect, plus the steps that need your Apple account.

## Listing copy

**Name:** BUDAT

**Subtitle** (30 characters max): Hawaii buoys, swell & wind

**Category:** Weather (secondary: Sports)

**Promotional text:**
Live NOAA buoy data for every Hawaiian swell window, in one glance.

**Description:**
BUDAT puts Hawaii's ocean buoys on one screen. See wave height, period, and direction at the offshore and nearshore buoys around the islands, with arrows that show where each swell is coming from.

- Live map of NOAA buoys around Hawaii, updated as new readings arrive
- Swell and wind-wave breakdown at each buoy
- Tides for the day, with sunrise and sunset
- Surf forecast charts
- Historical mode: scrub back through past years of buoy data
- Wind meter: hold your phone into the wind and measure wind speed and direction with the microphone and compass
- Day and night themes, including a red-on-black night mode

Data comes from NOAA's National Data Buoy Center, NOAA Tides & Currents, PacIOOS at the University of Hawaii, and Open-Meteo. BUDAT is for information only and is not a substitute for official marine forecasts or warnings.

**Keywords** (100 characters max):
surf,buoy,swell,hawaii,waves,tide,noaa,ocean,forecast,wind,north shore,oahu,maui,kauai

**Support URL:** https://github.com/jonspenser/BUDAT/issues
**Privacy Policy URL:** https://github.com/jonspenser/BUDAT/blob/main/PRIVACY.md
(This link works once PRIVACY.md is merged into `main`.)

## App Privacy (the "nutrition label")

Choose **Data Not Collected**. BUDAT has no accounts, analytics, or ads, and the wind meter's audio never leaves the phone.

## Age rating

Answer "None" to every content question. The result is 4+.

## Notes for the App Review team

> BUDAT shows public NOAA ocean buoy data for Hawaii. No login is needed.
>
> Swipe left and right to move between the map, the forecast, and the wind meter. Tap a buoy on the map for details. LIVE/HIST at the top switches the map between current readings and past years.
>
> The wind meter uses the microphone to measure wind noise. Allow microphone access, then hold the phone with its bottom edge facing the wind and slowly pan left and right. Indoors there is no wind, so it will show a low or no reading. That is expected. Audio is analyzed on the device and never recorded or uploaded.

## Screenshots

iPhone only for launch (iPad support is turned off), so only one size is required:
**6.9-inch display, 1320 × 2868 pixels**, at least 1 and up to 10.

Suggested set:
1. Map in live mode with a big swell showing
2. A buoy detail page
3. Forecast page
4. Historical mode on a famous swell day
5. Wind meter showing a reading
6. The red night theme

Easiest way: run the app in the iPhone 17 Pro Max simulator (Xcode) and press Cmd+S, or take them on a 6.9-inch iPhone.

## Release checklist

Done in the code:
- [x] App icon: a stand-in recreation of your red wavy-lines icon (`assets/source/app-icon.html`). Replace with your original file.
- [x] Permission messages for camera, photos, microphone, and motion
- [x] iPhone-only build
- [x] Logbook and swell alerts hidden (`constants/features.ts`)
- [x] Privacy policy written (`PRIVACY.md`)

Needs you:
- [ ] Merge this branch into `main` so the privacy policy link works
- [ ] Confirm the Release build no longer crashes on iOS 26 (see below)
- [ ] Build: `npx eas-cli build --platform ios --profile production`
- [ ] Test the build on your phone through TestFlight
- [ ] Take screenshots
- [ ] Fill in the listing in App Store Connect from this file
- [ ] Submit: `npx eas-cli submit --platform ios --profile production`, then press "Add for Review" in App Store Connect

## Open questions before submitting

- **iOS 26 crash.** `main`'s history has several commits about a crash on iOS 26 in Release builds (Hermes, TurboModules). The release branch builds in Release mode with the new architecture off. Make sure a TestFlight build of this branch opens and runs on an iOS 26 phone before submitting. Apple tests on current iOS.
- **Open-Meteo license.** Open-Meteo's free API is for non-commercial use. A free app with no ads should be fine. If BUDAT ever charges money or shows ads, it needs an Open-Meteo subscription. Their license also asks for credit, and the forecast page's "OPEN-METEO" label may be enough, but "Data: Open-Meteo.com" is safer.
