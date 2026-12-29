// Serves .deploy/local/<site>/ on each site's own *.localhost origin, applying its
// _headers file the way Cloudflare Pages does (exact paths and "/*"), so CORS and CSP
// behave locally as they will in production.
//
//   node scripts/assemble.ts local && node scripts/serve-local.ts
//
// Listens on loopback only (127.0.0.1 and ::1). Chrome resolves *.localhost there.

import { createServer, type Server } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sites } from "./assemble.ts";
import { handle as replay } from "../packages/demo-router/src/replay.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".hocon": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
};

interface HeaderRule {
  route: string;
  headers: [string, string][];
  /** Headers removed with a "! Name" line, as Cloudflare Pages does. */
  detach: string[];
}

export function parseHeadersFile(text: string): HeaderRule[] {
  const rules: HeaderRule[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (/^\s/.test(line)) {
      const entry = line.trim();
      if (entry.startsWith("!")) {
        rules.at(-1)?.detach.push(entry.slice(1).trim());
        continue;
      }
      const at = entry.indexOf(":");
      if (at > 0) rules.at(-1)?.headers.push([entry.slice(0, at).trim(), entry.slice(at + 1).trim()]);
    } else {
      rules.push({ route: line.trim(), headers: [], detach: [] });
    }
  }
  return rules;
}

function matches(route: string, pathname: string): boolean {
  if (route === "/*") return true;
  if (route.endsWith("/*")) return pathname.startsWith(route.slice(0, -1));
  return route === pathname;
}

type Api = (request: Request) => Promise<Response>;

/** Answer /api/v1/* from a fetch-style handler, as Navalu's Pages Function does. */
async function serveApi(api: Api, req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, url: URL) {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const body = ["GET", "HEAD"].includes(req.method ?? "GET") ? undefined : Buffer.concat(chunks);
  const response = await api(new Request(url, { method: req.method, headers: req.headers as Record<string, string>, body }));
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}

export function serveSite(dir: string, port: number, host: string, api?: Api): Server[] {
  const headersFile = path.join(dir, "_headers");
  const rules = existsSync(headersFile) ? parseHeadersFile(readFileSync(headersFile, "utf8")) : [];
  const handler = (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => {
    const url = new URL(req.url ?? "/", `http://${host}`);
    // Only answer for this site's own host name, as a separate origin would.
    if ((req.headers.host ?? "").toLowerCase() !== host) {
      res.writeHead(421).end("Misdirected request");
      return;
    }
    // Like Cloudflare Pages: every response starts with ACAO *, which "! Name" removes;
    // headers that a matching rule sets explicitly are applied after the removals.
    res.setHeader("Access-Control-Allow-Origin", "*");
    const matching = rules.filter((rule) => matches(rule.route, url.pathname));
    for (const rule of matching) for (const name of rule.detach) res.removeHeader(name);
    for (const rule of matching) for (const [name, value] of rule.headers) res.setHeader(name, value);
    // Pages Functions answer before static files, and _headers does not apply to them.
    if (api && url.pathname.startsWith("/api/v1/")) {
      for (const rule of matching) for (const [name] of rule.headers) res.removeHeader(name);
      res.removeHeader("Access-Control-Allow-Origin");
      void serveApi(api, req, res, url);
      return;
    }
    if (req.method === "OPTIONS") {
      res.writeHead(204).end();
      return;
    }
    let file = path.normalize(path.join(dir, decodeURIComponent(url.pathname)));
    if (!file.startsWith(dir)) {
      res.writeHead(403).end();
      return;
    }
    if (existsSync(file) && statSync(file).isDirectory()) file = path.join(file, "index.html");
    if (!existsSync(file) || path.basename(file) === "_headers") {
      res.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
      return;
    }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream", "Cache-Control": "no-store" });
    res.end(req.method === "HEAD" ? undefined : readFileSync(file));
  };
  return ["127.0.0.1", "::1"].map((address) => createServer(handler).listen(port, address));
}

export function serveAll(root = path.join(ROOT, ".deploy/local")): Server[] {
  return sites("local").flatMap((site) => {
    const origin = new URL(site.origin);
    return serveSite(path.join(root, site.id), Number(origin.port), origin.host, site.id === "navalu-neo" ? (request) => replay(request) : undefined);
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  serveAll();
  for (const site of sites("local")) console.log(`${site.id.padEnd(12)} ${site.origin}/`);
  console.log("Serving. Ctrl+C to stop.");
}
