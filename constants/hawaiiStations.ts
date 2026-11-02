export interface HawaiiStation {
  id: string;
  name: string;
  island: string;
  windStationId: string;  // NDBC CMAN/buoy station
  tideStationId: string;  // NOAA CO-OPS gauge
}

export const HAWAII_STATIONS: HawaiiStation[] = [
  { id: 'kahului',    name: 'KAHULUI',    island: 'MAUI',    windStationId: 'KLIH1',  tideStationId: '1615395' },
  { id: 'hookipa',    name: "HO'OKIPA",   island: 'MAUI',    windStationId: 'KLIH1',  tideStationId: '1615395' },
  { id: 'hana',       name: 'HANA',        island: 'MAUI',    windStationId: 'KLIH1',  tideStationId: '1615395' },
  { id: 'lahaina',    name: 'LAHAINA',    island: 'MAUI',    windStationId: 'KLIH1',  tideStationId: 'TPT2799' },
  { id: 'kihei',      name: 'KIHEI',      island: 'MAUI',    windStationId: 'KLIH1',  tideStationId: 'TPT2797' },
  { id: 'honolulu',   name: 'HONOLULU',   island: 'OAHU',    windStationId: 'MOKH1',  tideStationId: '1612340' },
  { id: 'waianae',    name: 'WAIANAE',    island: 'OAHU',    windStationId: 'MOKH1',  tideStationId: '1612482' },
  { id: 'nawiliwili', name: 'NAWILIWILI', island: 'KAUAI',   windStationId: 'NWWH1',  tideStationId: '1619000' },
  { id: 'hilo',       name: 'HILO',       island: 'HAWAII',  windStationId: 'OOUH1',  tideStationId: '1617760' },
  { id: 'kawaihae',   name: 'KAWAIHAE',   island: 'HAWAII',  windStationId: 'KWHH1',  tideStationId: '1617433' },
  { id: 'kona',       name: 'KAILUA-KONA',island: 'HAWAII',  windStationId: 'KWHH1',  tideStationId: '1617846' },
  { id: 'lanai',      name: 'MANELE BAY', island: 'LANAI',   windStationId: 'KLIH1',  tideStationId: '1615680' },
];

export const DEFAULT_STATION = HAWAII_STATIONS[0];
