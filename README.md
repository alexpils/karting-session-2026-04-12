# Karting Session — 2026-04-12

Files:
- `index.html` — page layout and styles (light and dark theme)
- `karting-dashboard.js` — reads the CSV files and draws the charts
- `chrono1.csv` (Training)
- `chrono2.csv` (Qualifying)
- `race.csv` (Race)

The page loads the CSV files at runtime, so serve the folder instead of opening the file directly:

```
python -m http.server
```

Then open http://localhost:8000. Driver names, the track length and the yellow-flag lap are set in `CONFIG` at the top of `karting-dashboard.js`.
