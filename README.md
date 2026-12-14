# Amazfit GTR 3 Pro – Live BPM Monitor (Node.js)

Stream **live heart rate (BPM)** from your **Amazfit GTR 3 Pro** (and compatible Zepp OS watches) directly to your Windows PC over Bluetooth Low Energy — built in pure **Node.js**, with no smartphone bridge required.

Because the Amazfit GTR 3 Pro (Zepp OS 1.0) does not natively support standard BLE "Heart Rate Push", this tool authenticates directly with the watch using **Huami 2021 ECDH-B163 + AES-128-ECB**, activates the optical heart rate sensor (`0x001D`), and streams real-time BPM values.

---

## Features

- **Direct BLE Connection** on Windows PC (no Android phone or third-party bridge app needed)
- **Modern Live Web Dashboard (`http://localhost:8765`)** featuring:
  - Real-time BPM readout & beat-synced animated heart
  - **Live Area/Line Chart** (`1m` / `5m` / `All`) with interactive hover tooltips
  - Heart Rate Zones (*Rest*, *Normal / Light*, *Fat Burn*, *Cardio*, *Peak*)
  - Min / Avg / Max stats, sample counter, uptime & live battery indicator
  - Instant updates via **Server-Sent Events (SSE)**
- **Transparent OBS Studio Overlay (`http://localhost:8765/obs`)** for streams & recordings
- **JSON API (`http://localhost:8765/bpm` & `/history`)** for custom scripts or integrations
- **Auto-Reconnect** on connection drops
- **CSV Logging (`--log`)** & **Threshold Alerts (`--alert-high` / `--alert-low`)**
- **Built-in Auth Key Setup Wizard** on first launch

---

## Prerequisites

1. **Windows 10 / 11** with a Bluetooth Low Energy (BLE) adapter (built-in or USB dongle)
2. **Node.js** (v20 or newer): [https://nodejs.org](https://nodejs.org)
3. A **Zepp account with email & password** (if you normally sign in via Apple/Google in the Zepp app, set a password under *Profile → Settings → Account & Security* in the Zepp app)

---

## Installation & Quick Start

### Option A: Download Pre-Packaged Release (Recommended)

1. Download **`amazfit-live-bpm-v1.0.1-win-x64.zip`** from the [Releases page](../../releases) and extract it to any folder.
2. **Turn off Bluetooth on your smartphone** (so the watch becomes discoverable to your PC).
3. **Double-click `start_bpm.bat`** (or run `node index.js` in a terminal).
4. On **first launch**, the setup wizard starts automatically:
   - Choose **`1`** and enter your Zepp email & password — your 32-character Bluetooth Auth Key is fetched automatically and saved locally to `auth_key.txt`.
   - *(Or choose **`2`** if you already have your 32-character hex key.)*
5. Your browser opens **`http://localhost:8765`** showing your live heart rate and chart!

### Option B: Run from Source

```bash
git clone https://github.com/dvGrab/amazfit-live-bpm.git
cd amazfit-live-bpm
npm install
npm start
```

---

## OBS Studio Overlay

1. Start the monitor (`start_bpm.bat` or `node index.js`).
2. In **OBS Studio**, add a new **Browser** source.
3. Set URL to **`http://localhost:8765/obs`**.
4. Recommended size: `260 × 90` — the background is transparent by default.

---

## CLI Options

```text
node index.js [options]
  --setup            Configure Auth Key via Zepp account or manual input
  --key <hex>        Pass 32-character hex Auth Key directly
  --address <mac>    Optional watch MAC address (e.g. D6:DE:BF:AA:AB:DC)
  --port <port>      Web server port (default: 8765)
  --log <file.csv>   Append BPM readings to a CSV file
  --alert-high <bpm> Trigger alert when BPM >= value
  --alert-low <bpm>  Trigger alert when BPM <= value
  --duration <sec>   Optional: exit cleanly after N seconds
```

Example with CSV logging and high-BPM alert:

```bash
node index.js --log heart_rate.csv --alert-high 160
```

---

## Troubleshooting

- **"Watch not found":** Make sure Bluetooth on your phone (e.g., iPhone *Settings → Bluetooth*) is **completely turned off**. While connected to your phone, the watch does not advertise over BLE to your PC.
- **No BPM readings after connecting:** Wear the watch snugly on your wrist; the optical sensor takes ~5–10 seconds to lock onto your pulse.
- **"Auth key rejected (0x25)":** Run `node index.js --setup` to fetch the latest key from your Zepp account (keys change after a factory reset or re-pairing).
