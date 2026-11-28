# Web performance — before / after

What changed in `web/` (branch `perf/web-page-weight`):

- Login background: 479 KB JPEG mis-named `.png` → WebP 30 KB (14 KB on phones), JPEG fallback; logo 30 KB → 7 KB.
- Each page's CSS/JS moved out of the HTML into `web/css/<page>.css` and `web/js/<page>.js` (cacheable, 219 KB → 30 KB for `geo.html`).
- Shared `web/css/theme.css` (design tokens + base rules) and `web/app.js` (HTML escaping, on-demand library loader).
- Leaflet, Chart.js and ECharts are no longer in `<head>`: they load when first needed (`loadLib()` in `app.js`).
  Chart.js on Geo loads when the *Taste* panel opens; ECharts on Admin and Chart.js on Campaigns load when the first chart is drawn.
- `command_center/main.py`: gzip for HTML/CSS/JS/JSON; images cached for a day.

## Lighthouse (cold cache, mobile profile with simulated throttling, median of 3)

Local server (`uvicorn`), repo sample dataset (`web/metrics.json`) for the metrics call, signed in as `admin1`. Not measured on Cloud Run.

| Page | Perf score | FCP | LCP | KB loaded | Requests |
|---|---|---|---|---|---|
| Geo | 67 → **78** | 3.7 s → 2.3 s | 6.4 s → 5.1 s | 758 → 538 | 34 → 36 |
| Campaigns | 72 → **78** | 2.6 s → 1.7 s | 2.6 s → 1.7 s | 589 → 428 | 23 → 26 |
| Admin | 74 → **94** | 4.3 s → 2.3 s | 4.3 s → 2.4 s | 700 → 365 | 14 → 17 |
| Ads Lab | 79 → **86** | 2.9 s → 2.3 s | 4.5 s → 3.8 s | 510 → 409 | 15 → 18 |

Accessibility and best-practices scores are unchanged. Login page (not scorable by Lighthouse — it paints through animations, so no First Contentful Paint is recorded): 645 KB → 113 KB transferred.

## Known remaining items
- Campaigns layout shift (CLS 0.49) and Geo's map LCP are unchanged by this work.
- Tailwind still loads from its CDN and compiles in the browser on five pages — the largest remaining cost.
- JS/CSS are served with `no-cache` (revalidate each load); content-hashed filenames + long cache would speed repeat visits.
- AURA's code is interleaved with the shell script (`web/js/index.js`) and was not split out.
