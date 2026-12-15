// Real Nginx; synthetic upstreams/certificates only. Requires Docker, never mounts real data.
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";

const platform = dirname(fileURLToPath(import.meta.url));
const fixture = mkdtempSync(join(tmpdir(), "finesa-proxy-security-"));
const name = "finesa-security-proxy-" + Date.now();
const tools = process.env.PROXY_TEST_TOOLS_IMAGE || "finesa-tools:fc79fc6-docker";
const image = process.env.PROXY_TEST_IMAGE || "finesa-proxy:security-hardening";
const docker = (args) =>
  execFileSync("docker", args, { encoding: "utf8", maxBuffer: 2 * 1024 * 1024 });
let createdNetwork = false;
let createdContainer = false;
mkdirSync(join(fixture, "tls"));
try {
  docker(["network", "create", "--subnet", "172.29.245.0/28", name]);
  createdNetwork = true;
  docker([
    "run",
    "--rm",
    "--network",
    "none",
    "--entrypoint",
    "openssl",
    "-v",
    fixture + ":/config",
    tools,
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    "/config/tls/privkey.pem",
    "-out",
    "/config/tls/fullchain.pem",
    "-days",
    "1",
    "-subj",
    "/CN=inventario.test",
    "-addext",
    "subjectAltName=DNS:inventario.test",
  ]);
  const template = readFileSync(join(platform, "nginx.template.conf"), "utf8")
    .replaceAll("__HOST__", "inventario.test")
    .replaceAll("__ORIGIN__", "https://inventario.test")
    .trim();
  const upstream = `
    server { listen 8080;
      add_header Content-Security-Policy "default-src 'self'; script-src 'self' 'nonce-fixture'; frame-ancestors 'none'" always;
      add_header Access-Control-Allow-Origin '*' always;
      add_header Set-Cookie "finesa_test=fixture; Path=/" always;
      location /api/backend/rest/ { return 401; }
      location /api/backend/storage/ { return 200 'safe synthetic attachment'; }
      location / { return 200 'synthetic app'; }
    }
  `;
  writeFileSync(join(fixture, "nginx.conf"), template.slice(0, -1) + upstream + "}\n");
  const networks = JSON.parse(readFileSync(join(platform, "corporate-networks.json")));
  writeFileSync(join(fixture, "allowed.geo"), networks.map((c) => c + " 1;").join("\n") + "\n");
  docker([
    "run",
    "-d",
    "--name",
    name,
    "--network",
    name,
    "--ip",
    "172.29.245.2",
    "--add-host",
    "app:127.0.0.1",
    "-v",
    join(fixture, "nginx.conf") + ":/etc/nginx/nginx.conf:ro",
    "-v",
    join(fixture, "allowed.geo") + ":/etc/nginx/allowed.geo:ro",
    "-v",
    join(fixture, "tls") + ":/run/tls:ro",
    image,
  ]);
  createdContainer = true;
  docker(["exec", name, "nginx", "-t"]);
  const tests = String.raw`
    const https=require('node:https'),fs=require('node:fs'),assert=require('node:assert/strict');
    async function request(path='/',headers={},extra={}) { return new Promise((resolve,reject)=>{
      const req=https.request({hostname:process.env.DEST||'172.29.245.2',servername:'inventario.test',port:443,path,
        ca:fs.readFileSync('/config/tls/fullchain.pem'),headers:{host:'inventario.test',...headers},...extra},r=>{
        r.resume();r.on('end',()=>resolve({status:r.statusCode,headers:r.headers,protocol:r.socket?.getProtocol()}));
      });req.setTimeout(8000,()=>req.destroy(new Error('timeout')));req.on('error',reject);req.end();
    });}
    (async()=>{
      const blocked=['/','/firmar/fixture','/usuarios','/api/session','/api/backend/rest/v1/actas','/api/backend/storage/v1/object/facturas/fixture','/api/events','/rest/v1/'];
      if(process.env.DENIED==='true') {
        for(const path of blocked) assert.equal((await request(path,{'x-forwarded-for':'172.18.150.25','x-real-ip':'10.10.70.25','cf-connecting-ip':'172.18.126.25'})).status,403,path);
        console.log('PASS: network deny across app/BFF/signatures despite forged IP headers'); return;
      }
      for(const version of ['TLSv1.2','TLSv1.3']) assert.equal((await request('/',{}, {minVersion:version,maxVersion:version})).status,200);
      await assert.rejects(request('/',{}, {minVersion:'TLSv1',maxVersion:'TLSv1.1'}));
      const app=await request('/',{origin:'https://inventario.test'});
      assert.equal(app.status,200);
      assert.match(app.headers['strict-transport-security'],/max-age=31536000/);
      assert.equal(app.headers['x-content-type-options'],'nosniff');
      assert.equal(app.headers['referrer-policy'],'no-referrer');
      assert.equal(app.headers['x-frame-options'],'DENY');
      assert.match(app.headers['content-security-policy'],/nonce-fixture/);
      assert.match(app.headers['content-security-policy'],/frame-ancestors 'none'/);
      assert.equal(app.headers['access-control-allow-origin'],'https://inventario.test');
      assert.equal(app.headers['access-control-allow-credentials'],'true');
      assert.match(app.headers['set-cookie'][0],/Secure/i);
      assert.match(app.headers['set-cookie'][0],/HttpOnly/i);
      assert.match(app.headers['set-cookie'][0],/SameSite=Strict/i);
      assert.equal((await request('/',{origin:'https://other.invalid'})).status,403);
      assert.equal((await request('/',{origin:'null'})).status,403);
      assert.equal((await request('/',{origin:'https://inventario.test.evil.invalid'})).status,403);
      assert.equal((await request('/')).headers['access-control-allow-origin'],undefined);
      assert.equal((await request('/',{origin:'https://inventario.test','access-control-request-method':'POST'},{method:'OPTIONS'})).status,204);
      for(const path of ['/auth/v1/health','/auth/v1/%61dmin/users','/storage/v1/object/sign/fixture','/rest/v1/actas','/realtime/v1/websocket','/pg/','/api/mcp']) assert.equal((await request(path)).status,404,path);
      const attachment=await request('/api/backend/storage/v1/object/sign/facturas/fixture');
      assert.equal(attachment.headers['content-disposition'],'attachment');
      assert.match(attachment.headers['content-security-policy'],/^sandbox;/);
      assert.equal(attachment.headers['x-frame-options'],'DENY');
      assert.equal((await request('/api/backend/rest/v1/actas')).status,401);
      assert.equal((await request('/api/backend/rest/v1/actas',{'content-length':String(1024*1024+1)},{method:'POST'})).status,413);
      assert.equal((await request('/api/backend/storage/v1/object/facturas/fixture',{'content-length':String(11*1024*1024+1)},{method:'POST'})).status,413);
      console.log('PASS: TLS1.2/1.3, legacy TLS denied, nonce CSP, headers, cookie flags, CORS, attachment sandbox, private APIs and body limits');
    })().catch(e=>{console.error(e.message);process.exit(1)});
  `;
  const run = (denied, network = name, destination = "172.29.245.2", ip = "172.29.245.10") =>
    docker([
      "run",
      "--rm",
      "--network",
      network,
      ...(ip ? ["--ip", ip] : []),
      "-e",
      "DENIED=" + denied,
      "-e",
      "DEST=" + destination,
      "--entrypoint",
      "node",
      "-v",
      fixture + ":/config:ro",
      tools,
      "-e",
      tests,
    ]);
  console.log(run(true).trim());
  console.log(run(true, "container:" + name, "127.0.0.1", "").trim());
  assert.equal(docker(["exec", name, "wget", "-qO-", "http://127.0.0.1:8081/live"]).trim(), "ok");
  writeFileSync(join(fixture, "allowed.geo"), "172.29.245.10/32 1;\n");
  docker(["exec", name, "nginx", "-s", "reload"]);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  console.log(run(false).trim());
  console.log(run(true, name, "172.29.245.2", "172.29.245.11").trim());
  console.log("PASS: isolated proxy security suite; synthetic fixtures only.");
} finally {
  if (createdContainer) docker(["rm", "-f", name]);
  if (createdNetwork) docker(["network", "rm", name]);
}
