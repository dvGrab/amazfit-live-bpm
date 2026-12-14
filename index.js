"use strict";

/**
 * Amazfit GTR 3 Pro – Live Heart Rate Monitor (Node.js)
 * Connects directly via Bluetooth Low Energy (@stoprocent/noble),
 * authenticates using Huami 2021 ECDH-B163 + AES-128-ECB,
 * forces the live optical heart rate sensor, and serves a real-time
 * Web Dashboard & Setup UI (/), OBS Overlay (/obs), SSE (/events), and JSON (/bpm).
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
const ADDR_FILE = path.join(BASE_DIR, "watch_address.txt");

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

async function runCliSetupWizard() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log("\n=== Amazfit GTR 3 Pro – First-Time Setup ===");
    console.log("1) Fetch Auth Key automatically from Zepp account (email & password)");
    console.log("2) Enter 32-character hex Auth Key manually");
    const choice = (await ask(rl, "\nSelect [1/2]: ")).trim();

    if (choice === "1") {
      const email = (await ask(rl, "Zepp Email: ")).trim();
      const password = (await ask(rl, "Zepp Password: ")).trim();
      console.log("\nFetching linked devices from Zepp...");
      const devices = await fetchZeppDevices(email, password);
      if (devices.length === 0) {
        throw new Error("No linked watches found in your Zepp account.");
      }
      let picked = devices.find((d) => d.active && d.authKey) || devices[0];
      if (devices.length > 1) {
        console.log("\nFound devices:");
        devices.forEach((d, idx) => {
          console.log(`  [${idx}] MAC=${d.mac}  Active=${d.active ? "Yes" : "No"}  Key=${d.authKey || "-"}`);
        });
        const sel = (await ask(rl, "Which device do you want to use? [0]: ")).trim();
        const idx = sel === "" ? 0 : Number(sel);
        if (devices[idx]) picked = devices[idx];
      }
      if (!picked.authKey || picked.authKey.length !== 32) {
        throw new Error("No valid 32-character Auth Key found for this device.");
      }
      fs.writeFileSync(AUTH_FILE, picked.authKey + "\n", "utf8");
      if (picked.mac) fs.writeFileSync(ADDR_FILE, picked.mac + "\n", "utf8");
      console.log(`\nAuth Key saved to: ${AUTH_FILE}`);
      return Buffer.from(picked.authKey, "hex");
    }

    const manual = (await ask(rl, "32-character hex Auth Key: ")).trim().replace(/^0x/i, "");
    if (!/^[0-9a-fA-F]{32}$/.test(manual)) {
      throw new Error("Invalid Auth Key (must be exactly 32 hex characters).");
    }
    fs.writeFileSync(AUTH_FILE, manual.toUpperCase() + "\n", "utf8");
    console.log(`\nAuth Key saved to: ${AUTH_FILE}`);
    return Buffer.from(manual, "hex");
  } finally {
    rl.close();
  }
}

function tryLoadAuthKey(cliKey) {
  let raw = cliKey || process.env.AMAZFIT_AUTH_KEY;
  if (!raw && fs.existsSync(AUTH_FILE)) {
    raw = fs.readFileSync(AUTH_FILE, "utf8").trim();
  }
  if (!raw) return null;
  raw = raw.trim().replace(/^0x/i, "");
  if (!/^[0-9a-fA-F]{32}$/.test(raw)) {
    return null;
  }
  return Buffer.from(raw, "hex");
}

function loadSavedAddress(cliAddress) {
  if (cliAddress) return cliAddress.trim();
  if (fs.existsSync(ADDR_FILE)) {
    const saved = fs.readFileSync(ADDR_FILE, "utf8").trim();
    if (saved) return saved;
  }
  return null;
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
    const timer = setTimeout(() => reject(new Error("Bluetooth adapter not ready (timeout).")), 10000);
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
      "Usage: node index.js [options]\n" +
        "  --setup            Run interactive terminal setup wizard\n" +
        "  --key <hex>        Pass 32-character hex Auth Key directly\n" +
        "  --address <mac>    Optional watch MAC address\n" +
        "  --port <port>      Web server port (default: 8765)\n" +
        "  --log <file.csv>   Append BPM readings to a CSV file\n" +
        "  --alert-high <bpm> Alert when BPM >= value\n" +
        "  --alert-low <bpm>  Alert when BPM <= value\n" +
        "  --duration <sec>   Optional: exit after N seconds\n"
    );
    return;
  }

  let secretKey = args.setup ? await runCliSetupWizard() : tryLoadAuthKey(args.key);
  let watchAddress = loadSavedAddress(args.address);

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
    needs_setup: !secretKey,
    watch_address: watchAddress,
    status: secretKey ? "Initializing..." : "Setup required – open Web UI",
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
    console.log(`CSV logging enabled: ${logPath}`);
  }

  let wakeResolver = null;
  let forceReconnect = false;
  let activeCleanup = null;

  const triggerWake = (reconnect = false) => {
    if (reconnect) forceReconnect = true;
    if (wakeResolver) {
      const r = wakeResolver;
      wakeResolver = null;
      r();
    }
  };

  const waitForWake = (ms) =>
    new Promise((resolve) => {
      const timer = setTimeout(() => {
        wakeResolver = null;
        resolve();
      }, ms);
      wakeResolver = () => {
        clearTimeout(timer);
        resolve();
      };
    });

  const applyCredentials = async (hexKey, macAddress) => {
    const cleanKey = hexKey.trim().replace(/^0x/i, "").toUpperCase();
    if (!/^[0-9A-F]{32}$/.test(cleanKey)) {
      throw new Error("Auth Key must be exactly 32 hexadecimal characters.");
    }
    fs.writeFileSync(AUTH_FILE, cleanKey + "\n", "utf8");
    secretKey = Buffer.from(cleanKey, "hex");

    if (macAddress && macAddress.trim()) {
      watchAddress = macAddress.trim().toUpperCase();
      fs.writeFileSync(ADDR_FILE, watchAddress + "\n", "utf8");
    } else if (!macAddress && fs.existsSync(ADDR_FILE)) {
      watchAddress = null;
      fs.unlinkSync(ADDR_FILE);
    }

    liveState.needs_setup = false;
    liveState.watch_address = watchAddress;
    liveState.status = "Credentials saved – connecting...";
    broadcast("state", { ...liveState });
    console.log("Auth Key updated via Web UI. Connecting to watch...");
    triggerWake(true);
  };

  const { server, broadcast } = createBpmServer({
    webDir: WEB_DIR,
    port: args.port,
    getState: () => ({ ...liveState }),
    getHistory: () => history.slice(),
    onZeppSetup: async ({ email, password, mac }) => {
      if (!email || !password) {
        throw new Error("Please enter both your Zepp email and password.");
      }
      const devices = await fetchZeppDevices(email.trim(), password);
      if (!devices || devices.length === 0) {
        throw new Error("No linked watches found in your Zepp account.");
      }
      const validDevices = devices.filter((d) => d.authKey && d.authKey.length === 32);
      if (validDevices.length === 0) {
        throw new Error("No valid Auth Key was returned for your account.");
      }
      if (validDevices.length > 1 && !mac) {
        return {
          ok: true,
          selectDevice: true,
          devices: validDevices.map((d) => ({
            mac: d.mac,
            active: d.active,
            authKey: d.authKey,
          })),
        };
      }
      const picked = mac
        ? validDevices.find((d) => d.mac.toUpperCase() === mac.toUpperCase()) || validDevices[0]
        : validDevices.find((d) => d.active) || validDevices[0];
      await applyCredentials(picked.authKey, picked.mac);
      return { ok: true, mac: picked.mac };
    },
    onManualSetup: async ({ authKey, address }) => {
      if (!authKey) throw new Error("Please enter a 32-character hex Auth Key.");
      await applyCredentials(authKey, address || null);
      return { ok: true };
    },
    onUpdateSettings: async ({ alertHigh, alertLow }) => {
      liveState.alert_high = alertHigh !== null && alertHigh !== "" && !Number.isNaN(Number(alertHigh)) ? Number(alertHigh) : null;
      liveState.alert_low = alertLow !== null && alertLow !== "" && !Number.isNaN(Number(alertLow)) ? Number(alertLow) : null;
      broadcast("state", { ...liveState });
      return { ok: true, alert_high: liveState.alert_high, alert_low: liveState.alert_low };
    },
  });

  console.log(`Live Dashboard: http://localhost:${args.port}`);
  console.log(`OBS Overlay:    http://localhost:${args.port}/obs`);
  console.log(`JSON Endpoint:  http://localhost:${args.port}/bpm\n`);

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
      liveState.alert = `High heart rate (${bpm} >= ${liveState.alert_high} BPM)`;
    } else if (liveState.alert_low !== null && bpm <= liveState.alert_low) {
      liveState.alert = `Low heart rate (${bpm} <= ${liveState.alert_low} BPM)`;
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
    const ts = new Date(nowMs).toLocaleTimeString();
    const suffix = liveState.alert ? `  [!] ${liveState.alert}` : "";
    console.log(`[${ts}] LIVE BPM: ${String(bpm).padStart(3, " ")} BPM${suffix}`);
  };

  let stopRequested = false;
  const shutdown = async () => {
    if (stopRequested) return;
    stopRequested = true;
    triggerWake(false);
    console.log("\nStopping live stream...");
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

    if (!secretKey) {
      setStatus("Setup required – configure in Web UI", false);
      console.log(`Waiting for Auth Key setup at http://localhost:${args.port} ...`);
      await waitForWake(60000);
      continue;
    }

    forceReconnect = false;
    let peripheral = null;
    try {
      setStatus("Scanning for Amazfit watch...", false);
      console.log("Scanning for Amazfit watch...");
      peripheral = await findWatch(watchAddress, 8000);
      if (!peripheral) {
        console.log("Watch not found (is phone Bluetooth turned off?). Retrying in 3s...");
        setStatus("Watch not found – retrying...", false);
        await waitForWake(3000);
        continue;
      }

      const devName = peripheral.advertisement?.localName || "Amazfit";
      console.log(`Found: ${devName} (${peripheral.address}) – connecting...`);
      setStatus("Connecting...", false);

      let disconnected = false;
      const onDisc = () => {
        disconnected = true;
      };
      peripheral.once("disconnect", onDisc);

      await peripheral.connectAsync();
      const mtu = peripheral.mtu || 23;
      console.log(`Connected! (MTU=${mtu})`);
      setStatus("Authenticating...", true);

      const { characteristics } = await peripheral.discoverAllServicesAndCharacteristicsAsync();
      const findChar = (u) => characteristics.find((c) => normUuid(c.uuid) === u);

      const chHrMeas = findChar(UUID_HR_MEAS);
      const chBatt = findChar(UUID_BATTERY);
      const chChunkWrite = findChar(UUID_CHUNK_WRITE);
      const chChunkRead = findChar(UUID_CHUNK_READ);

      if (!chHrMeas || !chChunkWrite || !chChunkRead) {
        throw new Error("Required BLE characteristics not found.");
      }

      if (chBatt) {
        try {
          const bData = await chBatt.readAsync();
          if (bData && bData.length > 0) {
            setBattery(bData[0]);
            console.log(`Battery: ${bData[0]}%`);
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
            console.log("Authentication SUCCESSFUL!");
            resolveAuth();
          } else if (payload.length >= 3 && payload[0] === RESPONSE && payload[1] === 0x05 && payload[2] === 0x25) {
            clearTimeout(authTimeout);
            rejectAuth(new Error("Auth key rejected (status 0x25) – please update your Auth Key in Setup!"));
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
            console.error("Payload error:", err.message);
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

      console.log("Starting Huami2021 ECDH authentication...");
      const sendPubkey = Buffer.concat([Buffer.from([0x04, 0x02, 0x00, 0x02]), pubEc]);
      await sendChunks(ENDPOINT_AUTH, sendPubkey, false);
      await authPromise;

      setStatus("Live streaming active", true);
      console.log("Enabling live heart rate sensor (0x001D START)... (Ctrl+C to stop)\n");
      await sendChunks(ENDPOINT_HEARTRATE, Buffer.from([HR_CMD_REALTIME_SET, HR_MODE_START]), false);

      let lastBattPoll = Date.now();
      while (!stopRequested && !disconnected && !forceReconnect) {
        if (deadline && Date.now() >= deadline) break;
        await sleep(1000);
        if (disconnected || stopRequested || forceReconnect) break;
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
      if (!stopRequested && !forceReconnect) {
        console.log("Connection lost – reconnecting in 3 seconds...");
        setStatus("Connection lost – reconnecting in 3s...", false);
      }
    } catch (err) {
      console.error(`Connection error: ${err.message} – retrying in 3 seconds...`);
      setStatus(`Waiting for watch (${err.message})...`, false);
      try {
        if (peripheral) await peripheral.disconnectAsync();
      } catch (_) {}
    }

    if (!stopRequested && !forceReconnect) await waitForWake(3000);
  }

  await shutdown();
}

main().catch((err) => {
  console.error("ERROR:", err.message);
  process.exit(1);
});
