# BUDAT Privacy Policy

_Last updated: December 7, 2026_

BUDAT shows ocean conditions around Hawaii. It has no accounts, no ads, and no analytics or tracking.

## Ocean data

BUDAT downloads public ocean data directly from:

- NOAA National Data Buoy Center (ndbc.noaa.gov)
- NOAA Tides & Currents (tidesandcurrents.noaa.gov)
- Open-Meteo marine forecasts (open-meteo.com)

These requests ask only for public buoy, tide, and forecast data. Like any website, these services can see your device's IP address when your phone contacts them. Their own privacy policies apply.

## Location

If you allow it, BUDAT uses your location to find the tide station nearest you. Your location is used only on your phone and is never sent to us or anyone else.

## Buoy alerts

If you turn on buoy alerts, BUDAT sends two things to the BUDAT alert server so it can notify you when a buoy reading matches your settings:

- your device's push notification token, a random code from Apple that lets the server send notifications to your phone
- your alert settings (which buoys, and the height, interval, and growing-swell levels you chose)

Nothing else is sent: no name, email, location, or contacts. The server is hosted on Vercel and stores this data with Upstash. When you turn off all your alerts, your token and settings are deleted from the server.

Tide alerts and lock screen widgets work entirely on your phone.

## Children

BUDAT does not knowingly collect personal information from anyone, including children under 13.

## Changes

If this policy changes, the updated version will be posted at this address with a new date.

## Contact

Questions: open an issue at https://github.com/jonspenser/BUDAT/issues
