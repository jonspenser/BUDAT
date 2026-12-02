// Features switched off for the App Store launch. Turning `logbook` back on
// also needs UIBackgroundModes ["fetch"] restored in ios/BUDAT/Info.plist and
// app.json, or swell alerts will never run in the background.
export const FEATURES = {
  logbook: false,
} as const;
