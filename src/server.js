"use strict";

const fs = require("fs");
const http = require("http");
const path = require("path");

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 64 * 1024) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function createBpmServer({
  webDir,
  port,
  getState,
  getHistory,
  onZeppSetup,
  onManualSetup,
  onUpdateSettings,
}) {
  const sseClients = new Set();

  function broadcast(eventName, payload) {
    const chunk = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(chunk);
      } catch (_) {
        sseClients.delete(res);
      }
    }
  }

  function sendJson(res, statusCode, obj) {
    const body = Buffer.from(JSON.stringify(obj), "utf8");
    res.writeHead(statusCode, {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
      "Content-Length": body.length,
    });
    res.end(body);
  }

  function serveHtml(res, filename) {
    const filePath = path.join(webDir, filename);
    if (!fs.existsSync(filePath)) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("File not found");
      return;
    }
    const body = fs.readFileSync(filePath);
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Length": body.length,
    });
    res.end(body);
  }

  const server = http.createServer(async (req, res) => {
    const route = (req.url || "/").split("?")[0];

    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      });
      res.end();
      return;
    }

    if (req.method === "POST" && route === "/api/setup/zepp") {
      try {
        const body = await readJsonBody(req);
        const result = await onZeppSetup(body);
        sendJson(res, 200, result);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
      }
      return;
    }

    if (req.method === "POST" && route === "/api/setup/manual") {
      try {
        const body = await readJsonBody(req);
        const result = await onManualSetup(body);
        sendJson(res, 200, result);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
      }
      return;
    }

    if (req.method === "POST" && route === "/api/settings") {
      try {
        const body = await readJsonBody(req);
        const result = await onUpdateSettings(body);
        sendJson(res, 200, result);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
      }
      return;
    }

    if (route === "/bpm") {
      sendJson(res, 200, getState());
      return;
    }

    if (route === "/history") {
      sendJson(res, 200, { ...getState(), history: getHistory() });
      return;
    }

    if (route === "/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        "Access-Control-Allow-Origin": "*",
      });
      res.write(`event: init\ndata: ${JSON.stringify({ ...getState(), history: getHistory() })}\n\n`);
      sseClients.add(res);

      const keepAlive = setInterval(() => {
        try {
          res.write(": keepalive\n\n");
        } catch (_) {
          clearInterval(keepAlive);
          sseClients.delete(res);
        }
      }, 15000);

      req.on("close", () => {
        clearInterval(keepAlive);
        sseClients.delete(res);
      });
      return;
    }

    if (route === "/obs") {
      serveHtml(res, "obs.html");
      return;
    }

    serveHtml(res, "index.html");
  });

  server.listen(port, "127.0.0.1");
  return { server, broadcast };
}

module.exports = { createBpmServer };
