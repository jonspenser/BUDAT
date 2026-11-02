export interface HawaiiStation {
  id: string;
  name: string;
  island: string;
  windStationId: string;  // NDBC CMAN/buoy station
  tideStationId: string;  // NOAA CO-OPS gauge
  lat: number;
  lon: number;
}

export const HAWAII_STATIONS: HawaiiStation[] = [
  { id: 'kahului',    name: 'KAHULUI',    island: 'MAUI',    windStationId: 'KLIH1',  tideStationId: '1615680', lat: 20.895, lon: -156.47 },
  { id: 'hana',       name: 'HANA',        island: 'MAUI',    windStationId: 'KLIH1',  tideStationId: '1615395', lat: 20.758, lon: -155.99 },
  { id: 'lahaina',    name: 'LAHAINA',    island: 'MAUI',    windStationId: 'KLIH1',  tideStationId: 'TPT2799', lat: 20.872, lon: -156.68 },
  { id: 'kihei',      name: 'KIHEI',      island: 'MAUI',    windStationId: 'KLIH1',  tideStationId: 'TPT2797', lat: 20.785, lon: -156.465 },
  { id: 'honolulu',   name: 'HONOLULU',   island: 'OAHU',    windStationId: 'MOKH1',  tideStationId: '1612340', lat: 21.307, lon: -157.867 },
  { id: 'waianae',    name: 'WAIANAE',    island: 'OAHU',    windStationId: 'MOKH1',  tideStationId: '1612482', lat: 21.448, lon: -158.188 },
  { id: 'nawiliwili', name: 'NAWILIWILI', island: 'KAUAI',   windStationId: 'NWWH1',  tideStationId: '1611400', lat: 21.954, lon: -159.356 },
  { id: 'hilo',       name: 'HILO',       island: 'HAWAII',  windStationId: 'OOUH1',  tideStationId: '1617760', lat: 19.73, lon: -155.056 },
  { id: 'kawaihae',   name: 'KAWAIHAE',   island: 'HAWAII',  windStationId: 'KWHH1',  tideStationId: '1617433', lat: 20.037, lon: -155.83 },
  { id: 'kona',       name: 'KAILUA-KONA',island: 'HAWAII',  windStationId: 'KWHH1',  tideStationId: '1617846', lat: 19.64, lon: -155.996 },
  { id: 'lanai',      name: 'MANELE BAY', island: 'LANAI',   windStationId: 'KLIH1',  tideStationId: '1614465', lat: 20.741, lon: -156.883 },
];

export const DEFAULT_STATION = HAWAII_STATIONS[0];
