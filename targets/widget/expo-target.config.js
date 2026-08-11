/** @type {import('@bacons/apple-targets/app.plugin').ConfigFunction} */
module.exports = config => ({
  type: "widget",
  name: "BUDATWidget",
  displayName: "BUDAT Buoy",
  bundleIdentifier: ".widget",
  deploymentTarget: "17.0",
  colors: {
    $accent: "#D53932",
    $widgetBackground: "#0A1628",
  },
  entitlements: {
    "com.apple.security.application-groups":
      config.ios.entitlements["com.apple.security.application-groups"],
  },
});
