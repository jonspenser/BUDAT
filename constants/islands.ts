// Islands a BUDAT user can pick as "home" for the swell update.
// buoyId is the nearshore buoy that best represents that island's north-facing
// surf (null where there is none). lat/lon is the spot the peak timing is aimed at.

export type IslandId = 'kauai' | 'oahu' | 'molokai' | 'lanai' | 'maui' | 'bigisland';

export interface Island {
  id: IslandId;
  name: string;        // as spoken / shown
  spot: string;        // the place the peak time is for
  buoyId: string | null;
  buoyName: string | null;
  lat: number;
  lon: number;
}

export const ISLANDS: Island[] = [
  { id: 'kauai',     name: 'Kauai',      spot: 'Hanalei',          buoyId: '51208', buoyName: 'Hanalei', lat: 22.285, lon: -159.574 },
  { id: 'oahu',      name: 'Oahu',       spot: 'Waimea',           buoyId: '51201', buoyName: 'Waimea',  lat: 21.671, lon: -158.118 },
  { id: 'molokai',   name: 'Molokai',    spot: 'the north shore',  buoyId: null,    buoyName: null,      lat: 21.200, lon: -156.980 },
  { id: 'lanai',     name: 'Lanai',      spot: 'the north shore',  buoyId: null,    buoyName: null,      lat: 20.900, lon: -157.050 },
  { id: 'maui',      name: 'Maui',       spot: 'the north shore',  buoyId: '51205', buoyName: 'Pauwela', lat: 21.018, lon: -156.421 },
  { id: 'bigisland', name: 'Big Island', spot: 'Hilo',             buoyId: '51206', buoyName: 'Hilo',    lat: 19.779, lon: -154.970 },
];

export const HOME_ISLAND_KEY = '@budat/home_island/v1';
export const DEFAULT_ISLAND: IslandId = 'maui';

export function islandById(id: string | null | undefined): Island | undefined {
  return ISLANDS.find(i => i.id === id);
}

/** Like islandById, but falls back to the default island. */
export function getIsland(id: string | null | undefined): Island {
  return islandById(id) ?? islandById(DEFAULT_ISLAND)!;
}
