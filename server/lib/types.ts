export interface BuoyAlertConfig {
  stationId: string;
  enabled: boolean;
  heightEnabled: boolean;
  heightFt: number;
  periodEnabled: boolean;
  periodSec: number;
  growthEnabled: boolean;
  growthReadings: number;
  soundEnabled: boolean;
  badgeEnabled: boolean;
  textEnabled: boolean;
}

export interface Reading {
  t: string; // ISO timestamp
  SwH: number | null; // m
  SwP: number | null; // s
  WVHT: number | null; // m
  DPD: number | null; // s
}

export interface DeviceRecord {
  token: string;
  alerts: BuoyAlertConfig[];
  // Edge-trigger state, owned by the server.
  triggered: Record<string, boolean>;
  // Config fingerprint per station; a change resets the trigger so a newly
  // satisfied alert fires right away, matching the in-app behaviour.
  fingerprints: Record<string, string>;
  // 'sandbox' | 'production' once learned from APNs responses.
  apnsEnv?: 'sandbox' | 'production';
  updatedAt: number;
}

export const STATION_NAMES: Record<string, string> = {
  '51001': 'NW BUOY',
  '51000': 'NE BUOY',
  '51208': 'HANALEI',
  '51201': 'WAIMEA BAY',
  '51205': 'PAUWELA',
  '51212': 'BARBERS PT',
  '51206': 'HILO',
  '51213': 'LANAI',
  '51002': 'SW BUOY',
  '51004': 'SE BUOY',
};
