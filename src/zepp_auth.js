"use strict";

/**
 * Pure Node.js Zepp Account Client to retrieve the BLE Auth Key
 * directly from Zepp servers (no Python required).
 */

const crypto = require("crypto");

const ZEPP_KEY = Buffer.from("xeNtBVqzDc6tuNTh", "utf8");
const ZEPP_IV = Buffer.from("MAAAYAAAAAAAAABg", "utf8");
const ZEPP_CHANNEL = "a100900101016";

function zeppEncryptPayload(data) {
  const cipher = crypto.createCipheriv("aes-128-cbc", ZEPP_KEY, ZEPP_IV);
  return Buffer.concat([cipher.update(data), cipher.final()]);
}

function formatMac(mac) {
  const clean = mac.replace(/[^a-fA-F0-9]/g, "").toUpperCase();
  if (clean.length !== 12) return mac;
  return clean.match(/.{2}/g).join(":");
}

async function fetchZeppDevices(email, password) {
  // Step 1: Exchange credentials for access & refresh tokens
  const tokenParams = new URLSearchParams();
  tokenParams.append("emailOrPhone", email);
  tokenParams.append("state", "REDIRECTION");
  tokenParams.append("client_id", "HuaMi");
  tokenParams.append("password", password);
  tokenParams.append("redirect_uri", "https://s3-us-west-2.amazonaws.com/hm-registration/successsignin.html");
  tokenParams.append("region", "us-west-2");
  tokenParams.append("token", "access");
  tokenParams.append("token", "refresh");
  tokenParams.append("country_code", "US");

  const encryptedBody = zeppEncryptPayload(Buffer.from(tokenParams.toString(), "utf8"));
  const tokenRes = await fetch("https://api-user-us2.zepp.com/v2/registrations/tokens", {
    method: "POST",
    redirect: "manual",
    headers: {
      app_name: "com.huami.midong",
      appname: "com.huami.midong",
      cv: "151689_9.12.5",
      v: "2.0",
      appplatform: "android_phone",
      vb: "202509151347",
      vn: "9.12.5",
      "user-agent": "Zepp/9.12.5 (Pixel 4; Android 12; Density/2.75)",
      "x-hm-ekv": "1",
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
    },
    body: encryptedBody,
  });

  if (tokenRes.status !== 303) {
    throw new Error(`Zepp-Login fehlgeschlagen (Status ${tokenRes.status}). E-Mail/Passwort pruefen.`);
  }

  const loc = tokenRes.headers.get("location");
  if (!loc) throw new Error("Keine Redirect-URL von Zepp erhalten.");
  const locUrl = new URL(loc);
  const accessToken = locUrl.searchParams.get("access");
  if (!accessToken) throw new Error("Kein Access-Token in Zepp-Antwort gefunden.");

  // Step 2: Login to obtain app_token & user_id
  const loginBody = new URLSearchParams({
    code: accessToken,
    device_id: crypto.randomUUID(),
    device_model: "android_phone",
    app_version: "9.12.5",
    dn: "api-mifit.zepp.com,api-user.zepp.com,api-mifit.zepp.com,api-watch.zepp.com,app-analytics.zepp.com,auth.zepp.com,api-analytics.zepp.com",
    third_name: "huami",
    source: "com.huami.watch.hmwatchmanager:9.12.5:151689",
    app_name: "com.huami.midong",
    country_code: "US",
    grant_type: "access_token",
    allow_registration: "false",
    lang: "en",
    countryState: "US-NY",
  });

  const loginRes = await fetch("https://api-mifit-us2.zepp.com/v2/client/login", {
    method: "POST",
    headers: {
      app_name: "com.huami.webapp",
      appname: "com.huami.webapp",
      origin: "https://user.zepp.com",
      referer: "https://user.zepp.com/",
      "user-agent": "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      accept: "application/json, text/plain, */*",
    },
    body: loginBody.toString(),
  });

  if (!loginRes.ok) {
    throw new Error(`Zepp Client-Login fehlgeschlagen (Status ${loginRes.status}).`);
  }
  const loginData = await loginRes.json();
  const tokenInfo = loginData.token_info || {};
  const appToken = tokenInfo.app_token;
  const loginToken = tokenInfo.login_token;
  const userId = tokenInfo.user_id;
  if (!appToken || !userId) {
    throw new Error("Kein app_token/user_id von Zepp erhalten.");
  }

  // Step 3: Fetch linked devices & auth keys
  const devParams = new URLSearchParams();
  const reqUuid = crypto.randomUUID();
  devParams.append("r", reqUuid);
  devParams.append("r", reqUuid);
  devParams.append("enableMultiDeviceOnMultiType", "true");
  devParams.append("enableMultiDeviceOnMultiType", "true");
  devParams.append("userid", String(userId));
  devParams.append("appid", String(crypto.randomBytes(8).readBigUInt64BE(0)));
  devParams.append("channel", ZEPP_CHANNEL);
  devParams.append("country", "US");
  devParams.append("cv", "151689_9.12.5");
  devParams.append("device", "android_32");
  devParams.append("device_type", "android_phone");
  devParams.append("enableMultiDevice", "true");
  devParams.append("lang", "en_US");
  devParams.append("timezone", "Europe/London");
  devParams.append("v", "2.0");

  const devRes = await fetch(`https://api-mifit.zepp.com/users/${userId}/devices?${devParams.toString()}`, {
    headers: {
      "hm-privacy-diagnostics": "false",
      country: "US",
      appplatform: "android_phone",
      "hm-privacy-ceip": "true",
      "x-request-id": crypto.randomUUID(),
      timezone: "Europe/London",
      channel: ZEPP_CHANNEL,
      vb: "202509151347",
      cv: "151689_9.12.5",
      appname: "com.huami.midong",
      v: "2.0",
      vn: "9.12.5",
      apptoken: appToken,
      lang: "en_US",
      "user-agent": "Zepp/9.12.5 (Pixel 4; Android 12; Density/2.75)",
    },
  });

  if (!devRes.ok) {
    throw new Error(`Geraeteabruf fehlgeschlagen (Status ${devRes.status}).`);
  }
  const devData = await devRes.json();
  const items = devData.items || [];

  // Logout cleanly
  try {
    await fetch("https://api-mifit-us2.zepp.com/v1/client/logout", {
      method: "POST",
      headers: {
        app_name: "com.huami.midong",
        appname: "com.huami.midong",
        cv: "151689_9.12.5",
        v: "2.0",
        appplatform: "android_phone",
        vb: "202509151347",
        vn: "9.12.5",
        "user-agent": "Zepp/9.12.5 (Pixel 4; Android 12; Density/2.75)",
        "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      },
      body: new URLSearchParams({ login_token: loginToken, os_verison: "vnull" }).toString(),
    });
  } catch (_) {}

  return items.map((item) => {
    let additional = {};
    try {
      additional = typeof item.additionalInfo === "string"
        ? JSON.parse(item.additionalInfo)
        : (item.additionalInfo || {});
    } catch (_) {}
    return {
      mac: formatMac(item.macAddress || ""),
      active: Number(item.activeStatus) === 1,
      authKey: (additional.auth_key || "").replace(/^0x/i, "").toUpperCase(),
      deviceSource: item.deviceSource,
    };
  });
}

module.exports = { fetchZeppDevices };
