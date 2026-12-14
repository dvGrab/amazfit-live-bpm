"use strict";

const fs = require("fs");
const http = require("http");
const path = require("path");

function createBpmServer({ webDir, port, getState, getHistory }) {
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
      res.end("Datei nicht gefunden");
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

  const server = http.createServer((req, res) => {
    const route = (req.url || "/").split("?")[0];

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
