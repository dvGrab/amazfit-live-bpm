"use strict";

/**
 * Amazfit GTR 3 Pro – Live Heart Rate Monitor (Node.js)
 * Connects directly via Bluetooth Low Energy (@stoprocent/noble),
 * authenticates using Huami 2021 ECDH-B163 + AES-128-ECB,
 * forces the live optical heart rate sensor, and serves a real-time
 * Web Dashboard (/), OBS Overlay (/obs), SSE (/events), and JSON (/bpm).
 */

const fs = require("fs");
const path = require("path");
const readline = require("readline");
const noble = require("@stoprocent/noble");

const { generateKeypair, ecdhGenerateShared } = require("./src/ecdh_b163");
const { aesEcbEncrypt, Huami2021ChunkedEncoder, Huami2021ChunkedDecoder } = require("./src/huami_protocol");
const { createBpmServer } = require("./src/server");
const { fetchZeppDevices } = require("./src/zepp_auth");

const HUAMI_COMPANY_ID = 0x0157;
const UUID_HR_MEAS = "2a37";
const UUID_BATTERY = "2a19";
const UUID_CHUNK_WRITE = "000000160000351221180009af100700";
const UUID_CHUNK_READ = "000000170000351221180009af100700";

const ENDPOINT_HEARTRATE = 0x001d;
const ENDPOINT_AUTH = 0x0082;

const HR_CMD_REALTIME_SET = 0x04;
const HR_CMD_REALTIME_ACK = 0x05;
const HR_MODE_STOP = 0x00;
const HR_MODE_START = 0x01;
const HR_MODE_CONTINUE = 0x02;

const RESPONSE = 0x10;
const SUCCESS = 0x01;

const BASE_DIR = process.pkg ? path.dirname(process.execPath) : __dirname;
const WEB_DIR = path.join(__dirname, "web");
const AUTH_FILE = path.join(BASE_DIR, "auth_key.txt");

function parseArgs(argv) {
  const args = {
    key: null,
    address: null,
    port: 8765,
    duration: 0,
    log: null,
    alertHigh: null,
    alertLow: null,
    setup: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--key" && argv[i + 1]) args.key = argv[++i];
    else if (a === "--address" && argv[i + 1]) args.address = argv[++i];
    else if (a === "--port" && argv[i + 1]) args.port = Number(argv[++i]);
    else if (a === "--duration" && argv[i + 1]) args.duration = Number(argv[++i]);
    else if (a === "--log" && argv[i + 1]) args.log = argv[++i];
    else if (a === "--alert-high" && argv[i + 1]) args.alertHigh = Number(argv[++i]);
    else if (a === "--alert-low" && argv[i + 1]) args.alertLow = Number(argv[++i]);
    else if (a === "--setup") args.setup = true;
    else if (a === "-h" || a === "--help") args.help = true;
  }
  return args;
}

function ask(rl, question) {
  return new Promise((resolve) => rl.question(question, resolve));
}

async function runSetupWizard() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log("\n=== Amazfit GTR 3 Pro – Ersteinrichtung ===");
    console.log("1) Auth-Key automatisch ueber Zepp-Konto abrufen (E-Mail & Passwort)");
    console.log("2) 32-stelligen Hex Auth-Key manuell eingeben");
    const choice = (await ask(rl, "\nAuswahl [1/2]: ")).trim();

    if (choice === "1") {
      const email = (await ask(rl, "Zepp E-Mail: ")).trim();
      const password = (await ask(rl, "Zepp Passwort: ")).trim();
      console.log("\nRufe Geraete von Zepp ab...");
      const devices = await fetchZeppDevices(email, password);
      if (devices.length === 0) {
        throw new Error("Keine verknuepften Uhren im Zepp-Konto gefunden.");
      }
      let picked = devices.find((d) => d.active && d.authKey) || devices[0];
      if (devices.length > 1) {
        console.log("\nGefundene Geraete:");
        devices.forEach((d, idx) => {
          console.log(`  [${idx}] MAC=${d.mac}  Aktiv=${d.active ? "Ja" : "Nein"}  Key=${d.authKey || "-"}`);
        });
        const sel = (await ask(rl, "Welches Geraet verwenden? [0]: ")).trim();
        const idx = sel === "" ? 0 : Number(sel);
        if (devices[idx]) picked = devices[idx];
      }
      if (!picked.authKey || picked.authKey.length !== 32) {
        throw new Error("Kein gueltiger 32-stelliger Auth-Key fuer dieses Geraet erhalten.");
      }
      fs.writeFileSync(AUTH_FILE, picked.authKey + "\n", "utf8");
      console.log(`\nAuth-Key gespeichert in: ${AUTH_FILE}`);
      return Buffer.from(picked.authKey, "hex");
    }

    const manual = (await ask(rl, "32-stelliger Hex Auth-Key: ")).trim().replace(/^0x/i, "");
    if (!/^[0-9a-fA-F]{32}$/.test(manual)) {
      throw new Error("Ungueltiger Auth-Key (es werden genau 32 Hex-Zeichen benoetigt).");
    }
    fs.writeFileSync(AUTH_FILE, manual.toUpperCase() + "\n", "utf8");
    console.log(`\nAuth-Key gespeichert in: ${AUTH_FILE}`);
    return Buffer.from(manual, "hex");
  } finally {
    rl.close();
  }
}

async function loadAuthKey(cliKey, forceSetup) {
  if (forceSetup) {
    return runSetupWizard();
  }
  let raw = cliKey || process.env.AMAZFIT_AUTH_KEY;
  if (!raw && fs.existsSync(AUTH_FILE)) {
    raw = fs.readFileSync(AUTH_FILE, "utf8").trim();
  }
  if (!raw) {
    console.log("Kein 'auth_key.txt' gefunden – starte Einrichtungsassistent...");
    return runSetupWizard();
  }
  raw = raw.trim().replace(/^0x/i, "");
  if (!/^[0-9a-fA-F]{32}$/.test(raw)) {
    throw new Error(`Auth-Key in auth_key.txt muss 32 Hex-Zeichen lang sein (gefunden: ${raw.length}).`);
  }
  return Buffer.from(raw, "hex");
}

function normUuid(u) {
  return (u || "").toLowerCase().replace(/-/g, "");
}

function isAmazfitPeripheral(peripheral, preferredAddress) {
  const addr = (peripheral.address || "").toLowerCase();
  if (preferredAddress && addr === preferredAddress.toLowerCase()) return true;
  const adv = peripheral.advertisement || {};
  const name = (adv.localName || "").toLowerCase();
  if (name.includes("amazfit") || name.includes("gtr") || name.includes("gts") || name.includes("zepp") || name.includes("balance")) {
    return true;
  }
  const mfg = adv.manufacturerData;
  if (mfg && mfg.length >= 2 && mfg.readUInt16LE(0) === HUAMI_COMPANY_ID) {
    return true;
  }
  return false;
}

async function waitForPoweredOn() {
  if (noble.state === "poweredOn") return;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Bluetooth-Adapter nicht bereit (Timeout).")), 10000);
    const onState = (state) => {
      if (state === "poweredOn") {
        clearTimeout(timer);
        noble.off("stateChange", onState);
        resolve();
      }
    };
    noble.on("stateChange", onState);
  });
}

async function findWatch(preferredAddress, timeoutMs = 8000) {
  await waitForPoweredOn();
  return new Promise((resolve) => {
    let settled = false;
    const done = async (peripheral) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      noble.off("discover", onDiscover);
      try {
        await noble.stopScanningAsync();
      } catch (_) {}
      resolve(peripheral);
    };

    const onDiscover = (peripheral) => {
      if (isAmazfitPeripheral(peripheral, preferredAddress)) {
        done(peripheral);
      }
    };

    const timer = setTimeout(() => done(null), timeoutMs);
    noble.on("discover", onDiscover);
    noble.startScanningAsync([], true).catch(() => done(null));
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      "Verwendung: node index.js [Optionen]\n" +
        "  --setup            Auth-Key ueber Zepp-Konto oder manuell einrichten\n" +
        "  --key <hex>        32-stelligen Auth-Key direkt uebergeben\n" +
        "  --address <mac>    Optionale MAC-Adresse der Uhr\n" +
        "  --port <port>      Webserver-Port (Standard: 8765)\n" +
        "  --log <datei.csv>  BPM-Werte in CSV-Datei mitschreiben\n" +
        "  --alert-high <bpm> Warnung ab BPM >= Wert\n" +
        "  --alert-low <bpm>  Warnung ab BPM <= Wert\n" +
        "  --duration <sek>   Optional nach N Sekunden beenden\n"
    );
    return;
  }

  const secretKey = await loadAuthKey(args.key, args.setup);

  const history = [];
  let bpmSum = 0;
  const liveState = {
    bpm: null,
    min_bpm: null,
    max_bpm: null,
    avg_bpm: null,
    samples: 0,
    battery: null,
    connected: false,
    status: "Initialisiere...",
    alert: null,
    alert_high: args.alertHigh,
    alert_low: args.alertLow,
    started_at: Date.now() / 1000,
    updated_at: null,
  };

  let csvStream = null;
  if (args.log) {
    const logPath = path.resolve(args.log);
    const exists = fs.existsSync(logPath) && fs.statSync(logPath).size > 0;
    csvStream = fs.createWriteStream(logPath, { flags: "a", encoding: "utf8" });
    if (!exists) csvStream.write("timestamp,bpm,battery_percent\n");
    console.log(`CSV-Logging aktiv: ${logPath}`);
  }

  const { server, broadcast } = createBpmServer({
    webDir: WEB_DIR,
    port: args.port,
    getState: () => ({ ...liveState }),
    getHistory: () => history.slice(),
  });

  console.log(`Live-Dashboard: http://localhost:${args.port}`);
  console.log(`OBS-Overlay:    http://localhost:${args.port}/obs`);
  console.log(`JSON-Endpunkt:  http://localhost:${args.port}/bpm\n`);

  const setStatus = (status, connected = null) => {
    liveState.status = status;
    if (connected !== null) liveState.connected = connected;
    broadcast("state", { ...liveState });
  };

  const setBattery = (level) => {
    liveState.battery = level;
    broadcast("state", { ...liveState });
  };

  const recordBpm = (bpm) => {
    const nowMs = Date.now();
    const point = { t: nowMs, bpm };
    liveState.bpm = bpm;
    liveState.updated_at = nowMs / 1000;
    liveState.samples += 1;
    bpmSum += bpm;
    liveState.avg_bpm = Math.round((bpmSum / liveState.samples) * 10) / 10;
    if (liveState.min_bpm === null || bpm < liveState.min_bpm) liveState.min_bpm = bpm;
    if (liveState.max_bpm === null || bpm > liveState.max_bpm) liveState.max_bpm = bpm;

    if (liveState.alert_high !== null && bpm >= liveState.alert_high) {
      liveState.alert = `Puls hoch (${bpm} >= ${liveState.alert_high} BPM)`;
    } else if (liveState.alert_low !== null && bpm <= liveState.alert_low) {
      liveState.alert = `Puls niedrig (${bpm} <= ${liveState.alert_low} BPM)`;
    } else {
      liveState.alert = null;
    }

    history.push(point);
    if (history.length > 1800) history.shift();

    if (csvStream) {
      const iso = new Date(nowMs).toISOString();
      csvStream.write(`${iso},${bpm},${liveState.battery ?? ""}\n`);
    }

    broadcast("bpm", { point, state: { ...liveState } });
    const ts = new Date(nowMs).toLocaleTimeString("de-DE");
    const suffix = liveState.alert ? `  [!] ${liveState.alert}` : "";
    console.log(`[${ts}] LIVE PULS: ${String(bpm).padStart(3, " ")} BPM${suffix}`);
  };

  let stopRequested = false;
  let activeCleanup = null;
  const shutdown = async () => {
    if (stopRequested) return;
    stopRequested = true;
    console.log("\nBeende Live-Messung...");
    if (activeCleanup) {
      try {
        await activeCleanup();
      } catch (_) {}
    }
    if (csvStream) csvStream.end();
    server.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  const deadline = args.duration > 0 ? Date.now() + args.duration * 1000 : null;

  while (!stopRequested) {
    if (deadline && Date.now() >= deadline) break;

    let peripheral = null;
    try {
      setStatus("Suche Amazfit GTR 3 Pro...", false);
      console.log("Suche Amazfit GTR 3 Pro...");
      peripheral = await findWatch(args.address, 8000);
      if (!peripheral) {
        console.log("Uhr nicht gefunden (Bluetooth am iPhone aus?). Neuer Versuch in 3s...");
        setStatus("Uhr nicht gefunden – warte...", false);
        await sleep(3000);
        continue;
      }

      const devName = peripheral.advertisement?.localName || "Amazfit";
      console.log(`Gefunden: ${devName} (${peripheral.address}) – verbinde...`);
      setStatus("Verbinde...", false);

      let disconnected = false;
      const onDisc = () => {
        disconnected = true;
      };
      peripheral.once("disconnect", onDisc);

      await peripheral.connectAsync();
      const mtu = peripheral.mtu || 23;
      console.log(`Verbunden! (MTU=${mtu})`);
      setStatus("Authentifiziere...", true);

      const { characteristics } = await peripheral.discoverAllServicesAndCharacteristicsAsync();
      const findChar = (u) => characteristics.find((c) => normUuid(c.uuid) === u);

      const chHrMeas = findChar(UUID_HR_MEAS);
      const chBatt = findChar(UUID_BATTERY);
      const chChunkWrite = findChar(UUID_CHUNK_WRITE);
      const chChunkRead = findChar(UUID_CHUNK_READ);

      if (!chHrMeas || !chChunkWrite || !chChunkRead) {
        throw new Error("Erforderliche BLE-Charakteristiken nicht gefunden.");
      }

      if (chBatt) {
        try {
          const bData = await chBatt.readAsync();
          if (bData && bData.length > 0) {
            setBattery(bData[0]);
            console.log(`Akku: ${bData[0]}%`);
          }
          chBatt.on("data", (d) => {
            if (d && d.length > 0) setBattery(d[0]);
          });
          await chBatt.subscribeAsync();
        } catch (_) {}
      }

      const encoder = new Huami2021ChunkedEncoder(mtu);
      const decoder = new Huami2021ChunkedDecoder(true);
      const { privateKey: privEc, publicKey: pubEc } = generateKeypair();

      const sendChunks = async (endpoint, payload, encrypt = false) => {
        const chunks = encoder.encode(endpoint, payload, true, encrypt);
        for (const chunk of chunks) {
          await chChunkWrite.writeAsync(chunk, true);
        }
      };

      const sendAck = async (handle, count) => {
        const ack = Buffer.from([0x04, 0x00, handle, 0x01, count]);
        await chChunkRead.writeAsync(ack, true);
      };

      let resolveAuth;
      let rejectAuth;
      const authPromise = new Promise((res, rej) => {
        resolveAuth = res;
        rejectAuth = rej;
      });
      const authTimeout = setTimeout(() => rejectAuth(new Error("Auth-Timeout")), 15000);

      const handlePayload = async (endpoint, payload) => {
        if (endpoint === ENDPOINT_AUTH) {
          if (payload.length >= 67 && payload[0] === RESPONSE && payload[1] === 0x04 && payload[2] === SUCCESS) {
            const remoteRandom = payload.subarray(3, 19);
            const remotePubEc = payload.subarray(19, 67);
            const sharedEc = ecdhGenerateShared(privEc, remotePubEc);
            const seqNr = sharedEc.readUInt32LE(0);
            const sessionKey = Buffer.alloc(16);
            for (let i = 0; i < 16; i++) {
              sessionKey[i] = sharedEc[8 + i] ^ secretKey[i];
            }

            encoder.setEncryption(seqNr, sessionKey);
            decoder.setEncryption(sessionKey);

            const enc1 = aesEcbEncrypt(remoteRandom, secretKey);
            const enc2 = aesEcbEncrypt(remoteRandom, sessionKey);
            const cmd = Buffer.concat([Buffer.from([0x05]), enc1, enc2]);
            await sendChunks(ENDPOINT_AUTH, cmd, false);
          } else if (payload.length >= 3 && payload[0] === RESPONSE && payload[1] === 0x05 && payload[2] === SUCCESS) {
            clearTimeout(authTimeout);
            console.log("Authentifizierung ERFOLGREICH!");
            resolveAuth();
          } else if (payload.length >= 3 && payload[0] === RESPONSE && payload[1] === 0x05 && payload[2] === 0x25) {
            clearTimeout(authTimeout);
            rejectAuth(new Error("Auth-Key abgelehnt (Status 0x25) – bitte Auth-Key pruefen!"));
          }
        } else if (endpoint === ENDPOINT_HEARTRATE) {
          if (payload.length >= 2 && payload[0] === HR_CMD_REALTIME_ACK && payload[1] !== 0) {
            console.log(`[HR 0x001D] ACK Status=${payload[1]}`);
          }
        }
      };

      chChunkRead.on("data", (data) => {
        const { needsAck, result } = decoder.decode(data);
        if (needsAck) {
          sendAck(decoder.lastHandle, decoder.lastCount).catch(() => {});
        }
        if (result) {
          handlePayload(result.endpoint, result.payload).catch((err) => {
            console.error("Payload-Fehler:", err.message);
          });
        }
      });

      chHrMeas.on("data", (data) => {
        if (!data || data.length < 2) return;
        const flags = data[0];
        const bpm = (flags & 0x01) !== 0 && data.length >= 3 ? data.readUInt16LE(1) : data[1];
        recordBpm(bpm);
      });

      await chChunkRead.subscribeAsync();
      await chHrMeas.subscribeAsync();

      activeCleanup = async () => {
        try {
          if (!disconnected) {
            await sendChunks(ENDPOINT_HEARTRATE, Buffer.from([HR_CMD_REALTIME_SET, HR_MODE_STOP]), false);
            await peripheral.disconnectAsync();
          }
        } catch (_) {}
      };

      console.log("Starte Huami2021 ECDH-Authentifizierung...");
      const sendPubkey = Buffer.concat([Buffer.from([0x04, 0x02, 0x00, 0x02]), pubEc]);
      await sendChunks(ENDPOINT_AUTH, sendPubkey, false);
      await authPromise;

      setStatus("Live-Messung aktiv", true);
      console.log("Aktiviere Live-Herzfrequenzsensor (0x001D START)... (Strg+C zum Beenden)\n");
      await sendChunks(ENDPOINT_HEARTRATE, Buffer.from([HR_CMD_REALTIME_SET, HR_MODE_START]), false);

      let lastBattPoll = Date.now();
      while (!stopRequested && !disconnected) {
        if (deadline && Date.now() >= deadline) break;
        await sleep(1000);
        if (disconnected || stopRequested) break;
        await sendChunks(ENDPOINT_HEARTRATE, Buffer.from([HR_CMD_REALTIME_SET, HR_MODE_CONTINUE]), false);
        if (chBatt && Date.now() - lastBattPoll >= 120000) {
          lastBattPoll = Date.now();
          try {
            const bData = await chBatt.readAsync();
            if (bData && bData.length > 0) setBattery(bData[0]);
          } catch (_) {}
        }
      }

      await activeCleanup();
      activeCleanup = null;
      peripheral.off("disconnect", onDisc);

      if (deadline && Date.now() >= deadline) break;
      if (!stopRequested) {
        console.log("Verbindung verloren – erneuter Versuch in 3 Sekunden...");
        setStatus("Verbindung verloren – Reconnect in 3s...", false);
      }
    } catch (err) {
      console.error(`Verbindungsfehler: ${err.message} – neuer Versuch in 3 Sekunden...`);
      setStatus(`Warte auf Uhr (${err.message})...`, false);
      try {
        if (peripheral) await peripheral.disconnectAsync();
      } catch (_) {}
    }

    if (!stopRequested) await sleep(3000);
  }

  await shutdown();
}

main().catch((err) => {
  console.error("FEHLER:", err.message);
  process.exit(1);
});
