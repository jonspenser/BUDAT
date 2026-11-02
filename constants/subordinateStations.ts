// NOAA CO-OPS subordinate stations in Hawaii: tide offsets from a reference station.
// Used as extra anchor points when blending harmonic constants, so empirical
// local timing (e.g. Kihei runs ~1.5 h behind Kahului) is respected.
// dtMin: mean of high/low time offsets (minutes). hMul/hAdd and lMul/lAdd: the
// high-tide and low-tide height offsets as a ratio and an additive term (ft).
export interface SubordinateStation {
  id: string;
  name: string;
  lat: number;
  lon: number;
  ref: string;
  dtMin: number;
  hMul: number;
  hAdd: number;
  lMul: number;
  lAdd: number;
}

export const SUBORDINATE_STATIONS: SubordinateStation[] = [
  { id: '1610367', name: "NONOPAPA", lat: 21.87, lon: -160.235, ref: '1612340', dtMin: -13.5, hMul: 0.77, hAdd: 0, lMul: 0.77, lAdd: 0 },
  { id: '1611401', name: "WAIMEA BAY", lat: 21.9567, lon: -159.673, ref: '1611400', dtMin: 12.5, hMul: 0.86, hAdd: 0, lMul: 0.91, lAdd: 0 },
  { id: '1611443', name: "HANAMAULU BAY", lat: 21.995, lon: -159.335, ref: '1611400', dtMin: 7.0, hMul: 1.0, hAdd: 0, lMul: 0.91, lAdd: 0 },
  { id: '1611683', name: "HANALEI BAY", lat: 22.215, lon: -159.502, ref: '1611400', dtMin: -71.5, hMul: 1.07, hAdd: 0, lMul: 0.91, lAdd: 0 },
  { id: '1612301', name: "HANAUMA BAY", lat: 21.275, lon: -157.697, ref: '1612340', dtMin: -52.0, hMul: 1.0, hAdd: 0, lMul: 1.0, lAdd: 0 },
  { id: '1612376', name: "WAIMANALO", lat: 21.335, lon: -157.693, ref: '1612480', dtMin: 8.0, hMul: 0.88, hAdd: 0, lMul: 0.75, lAdd: 0 },
  { id: '1612482', name: "WAIANAE", lat: 21.445, lon: -158.192, ref: '1612340', dtMin: 19.0, hMul: 0.93, hAdd: 0, lMul: 1.0, lAdd: 0 },
  { id: '1612668', name: "HALEIWA", lat: 21.5983, lon: -158.108, ref: '1612340', dtMin: -93.5, hMul: 0.8, hAdd: 0, lMul: 0.8, lAdd: 0 },
  { id: '1613077', name: "KAMALO HARBOR", lat: 21.0483, lon: -156.877, ref: '1612340', dtMin: -26.5, hMul: 1, hAdd: 0.1, lMul: 1, lAdd: 0.0 },
  { id: '1613155', name: "PUKOO HARBOR", lat: 21.0717, lon: -156.8, ref: '1612340', dtMin: -55.5, hMul: 1, hAdd: 0.1, lMul: 1, lAdd: 0.0 },
  { id: '1613226', name: "KOLO", lat: 21.0933, lon: -157.197, ref: '1612340', dtMin: 3.0, hMul: 1, hAdd: 0.0, lMul: 1, lAdd: 0.0 },
  { id: '1614465', name: "KAUMALAPAU", lat: 20.79, lon: -156.995, ref: '1612340', dtMin: 2.5, hMul: 1, hAdd: 0.2, lMul: 1, lAdd: 0.0 },
  { id: '1615202', name: "MAKENA", lat: 20.6567, lon: -156.445, ref: '1615680', dtMin: 75.0, hMul: 0.73, hAdd: 0, lMul: 0.54, lAdd: 0 },
  { id: '1615395', name: "HANA", lat: 20.7617, lon: -155.987, ref: '1615680', dtMin: 29.0, hMul: 1.05, hAdd: 0, lMul: 0.54, lAdd: 0 },
  { id: '1616696', name: "KUHEIA BAY", lat: 20.595, lon: -156.607, ref: '1612340', dtMin: -9.0, hMul: 1, hAdd: 0.2, lMul: 1, lAdd: 0.0 },
  { id: '1617277', name: "MAHUKONA", lat: 20.1867, lon: -155.903, ref: '1617760', dtMin: 40.0, hMul: 0.8, hAdd: 0, lMul: 0.67, lAdd: 0 },
  { id: '1617846', name: "KAILUA KONA", lat: 19.6433, lon: -156, ref: '1617760', dtMin: 37.5, hMul: 0.8, hAdd: 0, lMul: 0.67, lAdd: 0 },
  { id: '1618021', name: "NAPOOPOO", lat: 19.4767, lon: -155.922, ref: '1617760', dtMin: 47.5, hMul: 0.8, hAdd: 0, lMul: 0.67, lAdd: 0 },
  { id: '1618578', name: "HONUAPO", lat: 19.0883, lon: -155.553, ref: '1617760', dtMin: 35.5, hMul: 1.01, hAdd: 0, lMul: 1.0, lAdd: 0 },
  { id: 'TPT2777', name: "WAIKANE", lat: 21.5, lon: -157.85, ref: '1612480', dtMin: -13.0, hMul: 1.13, hAdd: 0, lMul: 1.0, lAdd: 0 },
  { id: 'TPT2779', name: "LAIE BAY", lat: 21.65, lon: -157.9333, ref: '1612480', dtMin: -26.5, hMul: 1.0, hAdd: 0, lMul: 0.75, lAdd: 0 },
  { id: 'TPT2797', name: "KIHEI", lat: 20.7833, lon: -156.4667, ref: '1615680', dtMin: 95.5, hMul: 0.94, hAdd: 0, lMul: 0.54, lAdd: 0 },
  { id: 'TPT2799', name: "LAHAINA", lat: 20.8833, lon: -156.6833, ref: '1615680', dtMin: 69.5, hMul: 0.89, hAdd: 0, lMul: 0.81, lAdd: 0 },
  { id: 'TPT2803', name: "SMUGGLER COVE", lat: 20.5167, lon: -156.6833, ref: '1612340', dtMin: -6.0, hMul: 1, hAdd: 0.2, lMul: 1, lAdd: 0.0 },
];
