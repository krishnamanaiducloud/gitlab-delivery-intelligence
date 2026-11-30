import http from "node:http";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildDashboard, createSimulatedPipeline, demoPipelines } from "./src/domain.js";

const root = path.dirname(fileURLToPath(import.meta.url));
const publicRoot = path.join(root, "public");
const port = Number(process.env.PORT ?? 8080);
let pipelines = [...demoPipelines];
let sequence = 1900;

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml"
};

function writeJson(response, status, payload) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  response.end(JSON.stringify(payload));
}

async function serveStatic(response, pathname) {
  const requested = pathname === "/" ? "/index.html" : pathname;
  const filePath = path.resolve(publicRoot, `.${requested}`);
  if (!filePath.startsWith(publicRoot)) return writeJson(response, 403, { error: "Forbidden" });

  try {
    const content = await fs.readFile(filePath);
    const type = contentTypes[path.extname(filePath)] ?? "application/octet-stream";
    response.writeHead(200, {
      "content-type": type,
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff"
    });
    response.end(content);
  } catch {
    writeJson(response, 404, { error: "Not found" });
  }
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
  response.setHeader("x-frame-options", "DENY");
  response.setHeader("referrer-policy", "no-referrer");

  if (request.method === "GET" && url.pathname === "/api/health") {
    return writeJson(response, 200, { status: "ok", service: "delivery-observatory", version: "0.1.0" });
  }
  if (request.method === "GET" && url.pathname === "/api/dashboard") {
    return writeJson(response, 200, buildDashboard(pipelines));
  }
  if (request.method === "POST" && url.pathname === "/api/simulate") {
    const pipeline = createSimulatedPipeline(sequence++);
    pipelines = [pipeline, ...pipelines];
    return writeJson(response, 201, { pipeline, dashboard: buildDashboard(pipelines) });
  }
  if (request.method === "GET") return serveStatic(response, url.pathname);
  return writeJson(response, 405, { error: "Method not allowed" });
});

server.listen(port, "0.0.0.0", () => {
  console.log(`Delivery Observatory listening on http://0.0.0.0:${port}`);
});

process.on("SIGTERM", () => server.close(() => process.exit(0)));
