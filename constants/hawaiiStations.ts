export interface HawaiiStation {
  id: string;
  name: string;
  island: string;
  windStationId: string;  // NDBC CMAN/buoy station
  tideStationId: string;  // NOAA CO-OPS tide prediction station
  lat: number;            // NOAA's published station position
  lon: number;
  predicted?: boolean;    // NOAA prediction only, no gauge measuring here
}

// NOAA's real tide gauges first (they measure the water), then about one
// predicted spot per side of each island. Predicted spots are NOAA subordinate
// stations: NOAA's own predictions, made from a nearby gauge plus time and
// height corrections. Positions are NOAA's published ones.
export const HAWAII_STATIONS: HawaiiStation[] = [
  { id: 'kahului',    name: 'KAHULUI',     island: 'MAUI',   windStationId: 'KLIH1', tideStationId: '1615680', lat: 20.8949, lon: -156.469 },
  { id: 'honolulu',   name: 'HONOLULU',    island: 'OAHU',   windStationId: 'MOKH1', tideStationId: '1612340', lat: 21.3033, lon: -157.8645 },
  { id: 'kaneohe',    name: 'KANEOHE BAY', island: 'OAHU',   windStationId: 'MOKH1', tideStationId: '1612480', lat: 21.4331, lon: -157.79 },
  { id: 'nawiliwili', name: 'NAWILIWILI',  island: 'KAUAI',  windStationId: 'NWWH1', tideStationId: '1611400', lat: 21.9544, lon: -159.3561 },
  { id: 'hilo',       name: 'HILO',        island: 'HAWAII', windStationId: 'OOUH1', tideStationId: '1617760', lat: 19.7303, lon: -155.0556 },
  { id: 'kawaihae',   name: 'KAWAIHAE',    island: 'HAWAII', windStationId: 'KWHH1', tideStationId: '1617433', lat: 20.0366, lon: -155.8294 },

  { id: 'lahaina',    name: 'LAHAINA',     island: 'MAUI',   windStationId: 'KLIH1', tideStationId: 'TPT2799', lat: 20.8833, lon: -156.6833, predicted: true },
  { id: 'kihei',      name: 'KIHEI',       island: 'MAUI',   windStationId: 'KLIH1', tideStationId: 'TPT2797', lat: 20.7833, lon: -156.4667, predicted: true },
  { id: 'hana',       name: 'HANA',        island: 'MAUI',   windStationId: 'KLIH1', tideStationId: '1615395', lat: 20.7617, lon: -155.987,  predicted: true },
  { id: 'lanai',      name: 'KAUMALAPAU',  island: 'LANAI',  windStationId: 'KLIH1', tideStationId: '1614465', lat: 20.79,   lon: -156.995,  predicted: true },
  { id: 'haleiwa',    name: 'HALEIWA',     island: 'OAHU',   windStationId: 'MOKH1', tideStationId: '1612668', lat: 21.5983, lon: -158.108,  predicted: true },
  { id: 'waianae',    name: 'WAIANAE',     island: 'OAHU',   windStationId: 'MOKH1', tideStationId: '1612482', lat: 21.445,  lon: -158.192,  predicted: true },
  { id: 'hanalei',    name: 'HANALEI BAY', island: 'KAUAI',  windStationId: 'NWWH1', tideStationId: '1611683', lat: 22.215,  lon: -159.502,  predicted: true },
  { id: 'waimeak',    name: 'WAIMEA',      island: 'KAUAI',  windStationId: 'NWWH1', tideStationId: '1611401', lat: 21.9567, lon: -159.673,  predicted: true },
  { id: 'kona',       name: 'KAILUA-KONA', island: 'HAWAII', windStationId: 'KWHH1', tideStationId: '1617846', lat: 19.6433, lon: -156.0,    predicted: true },
  { id: 'honuapo',    name: 'HONUAPO',     island: 'HAWAII', windStationId: 'OOUH1', tideStationId: '1618578', lat: 19.0883, lon: -155.553,  predicted: true },
];

/** Real gauges only. */
export const TIDE_GAUGES = HAWAII_STATIONS.filter(s => !s.predicted);

export const DEFAULT_STATION = HAWAII_STATIONS[0];
