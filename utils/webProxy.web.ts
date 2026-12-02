// Web only: browsers block NOAA's CORS, so route NOAA requests through same-origin
// /proxy/* paths (Vercel rewrites on the website, a tiny local server in the Mac app).
const MAP: [string, string][] = [
  ['https://www.ndbc.noaa.gov/', '/proxy/ndbc/'],
  ['https://api.tidesandcurrents.noaa.gov/', '/proxy/coops/'],
];
const orig = window.fetch.bind(window);
window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  if (typeof input === 'string') {
    for (const [from, to] of MAP) if (input.startsWith(from)) { input = to + input.slice(from.length); break; }
  }
  return orig(input, init);
}) as typeof window.fetch;
