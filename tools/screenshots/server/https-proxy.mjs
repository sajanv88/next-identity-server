// TLS in front of the auth server, as an ingress would be: https on 8443 to http://auth:3000,
// with X-Forwarded-For (the browser's own, which the capture sets to a documentation address)
// and X-Forwarded-Proto. Runs in a container from the auth server's image.
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";

https
  .createServer(
    { key: readFileSync("/work/server.key"), cert: readFileSync("/work/server.pem") },
    (req, res) => {
      const forwarded = req.headers["x-forwarded-for"] ?? req.socket.remoteAddress ?? "";
      const upstream = http.request(
        {
          host: "auth",
          port: 3000,
          method: req.method,
          path: req.url,
          headers: { ...req.headers, "x-forwarded-for": forwarded, "x-forwarded-proto": "https" },
        },
        (answer) => {
          res.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(res);
        },
      );
      upstream.on("error", () => {
        res.writeHead(502);
        res.end("upstream error");
      });
      req.pipe(upstream);
    },
  )
  .listen(8443, () => process.stdout.write("https-proxy on 8443\n"));
