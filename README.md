# Amazfit GTR 3 Pro – Live BPM Monitor (Node.js)

Lies die **Live-Herzfrequenz (BPM)** deiner **Amazfit GTR 3 Pro** (und kompatibler Zepp-OS-Uhren) direkt über einen Bluetooth-LE-Adapter am Windows-PC aus – komplett in **Node.js**, ohne Smartphone-Bridge.

Da die Amazfit GTR 3 Pro (Zepp OS 1.0) kein natives BLE „Heart Rate Push“ unterstützt, authentifiziert sich dieses Tool per **Huami 2021 ECDH-B163 + AES-128-ECB** direkt an der Uhr, aktiviert den optischen Sensor (`0x001D`) und streamt die Live-Werte in Echtzeit.

---

## Features

- **Direkte BLE-Verbindung** am PC (kein Android-Handy oder Drittanbieter-App nötig)
- **Live-Web-Dashboard (`http://localhost:8765`)** mit:
  - Echtzeit-Puls-Anzeige & synchron animiertem Herz
  - **Live-Kurvendiagramm** (1 Min / 5 Min / Alle) inkl. Hover-Tooltip
  - Puls-Zonen-Anzeige (*Ruhe*, *Normal*, *Fettverbrennung*, *Cardio*, *Peak*)
  - Min / Ø / Max, Messdauer, Akku-Stand & Server-Sent Events (SSE)
- **Transparentes OBS-Overlay (`http://localhost:8765/obs`)** für Streams & Recordings
- **JSON-API (`http://localhost:8765/bpm` & `/history`)** für eigene Skripte
- **Auto-Reconnect** bei Verbindungsabbruch
- **CSV-Logging (`--log`)** & **Puls-Schwellenwert-Alerts (`--alert-high` / `--alert-low`)**
- **Integrierter Auth-Key-Assistent** beim ersten Start (kein separates Tool nötig)

---

## Voraussetzungen

1. **Windows 10 / 11** mit Bluetooth-LE-Adapter (integriert oder USB-Dongle)
2. **Node.js** (Version 20 oder neuer): [https://nodejs.org](https://nodejs.org)
3. Ein **Zepp-Konto mit E-Mail & Passwort** (falls du dich in der Zepp-App bisher nur per Apple/Google angemeldet hast, kannst du in der Zepp-App unter *Profil → Einstellungen → Konto & Sicherheit* ein Passwort festlegen)

---

## Installation & Start

### Option A: Fertiges Release herunterladen (Empfohlen)

1. Lade die aktuelle **`amazfit-live-bpm-v1.0.0-win-x64.zip`** von der [Releases-Seite](../../releases) herunter und entpacke sie in einen beliebigen Ordner.
2. **Bluetooth am Smartphone ausschalten** (damit die Uhr für den PC sichtbar ist).
3. **Doppelklick auf `start_bpm.bat`** (oder `node index.js` im Terminal ausführen).
4. Beim **ersten Start** öffnet sich automatisch der **Einrichtungsassistent**:
   - Wähle **`1`**, gib deine Zepp-E-Mail und dein Zepp-Passwort ein – der 32-stellige Bluetooth Auth-Key wird automatisch abgerufen und lokal in `auth_key.txt` gespeichert.
   - *(Alternativ wähle `2`, falls du den 32-stelligen Key bereits hast.)*
5. Der Browser öffnet automatisch **`http://localhost:8765`** und zeigt deinen Puls live an!

### Option B: Aus dem Quellcode starten

```bash
git clone https://github.com/dvGrab/amazfit-live-bpm.git
cd amazfit-live-bpm
npm install
npm start
```

---

## OBS Studio Overlay einrichten

1. Starte die App (`start_bpm.bat` oder `node index.js`).
2. Füge in **OBS Studio** eine neue **Browser-Quelle** hinzu.
3. URL: **`http://localhost:8765/obs`**
4. Breite z. B. `260`, Höhe `90` – der Hintergrund ist automatisch transparent.

---

## CLI-Optionen

```text
node index.js [Optionen]
  --setup            Auth-Key neu über Zepp-Konto oder manuell einrichten
  --key <hex>        32-stelligen Auth-Key direkt übergeben
  --address <mac>    Optionale MAC-Adresse der Uhr (z. B. D6:DE:BF:AA:AB:DC)
  --port <port>      Webserver-Port (Standard: 8765)
  --log <datei.csv>  BPM-Werte in CSV-Datei mitschreiben
  --alert-high <bpm> Warnung ab BPM >= Wert
  --alert-low <bpm>  Warnung ab BPM <= Wert
  --duration <sek>   Optional nach N Sekunden sauber beenden
```

Beispiel mit CSV-Aufzeichnung und Puls-Warnung:

```bash
node index.js --log pulswerte.csv --alert-high 160
```

---

## Fehlerbehebung

- **„Uhr nicht gefunden“:** Stelle sicher, dass Bluetooth auf deinem Smartphone (z. B. iPhone unter *Einstellungen → Bluetooth*) **komplett ausgeschaltet** ist. Solange die Uhr mit dem Handy verbunden ist, sendet sie kein BLE-Advertising für den PC.
- **Keine BPM-Werte nach Verbindung:** Die Uhr muss fest am Handgelenk sitzen; der optische Sensor benötigt nach dem Start ca. 5–10 Sekunden für den ersten Messwert.
- **„Auth-Key abgelehnt (0x25)“:** Starte `node index.js --setup` neu, um den aktuellen Auth-Key aus deinem Zepp-Konto abzurufen (nach einem Werksreset oder Neukoppeln ändert sich der Key).
