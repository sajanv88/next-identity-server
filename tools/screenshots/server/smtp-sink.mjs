// An SMTP server over implicit TLS (port 465) that accepts any login and keeps every message as
// a .eml file in /work/mail. Runs in a container from the auth server's image (its Node), so
// the server's SMTP client, which checks certificates, sends to it as it would to a real one.
import { readFileSync, writeFileSync } from "node:fs";
import tls from "node:tls";

const server = tls.createServer(
  { key: readFileSync("/work/server.key"), cert: readFileSync("/work/server.pem") },
  (socket) => {
    socket.setEncoding("utf8");
    let buffer = "";
    let inData = false;
    let message = "";
    const say = (line) => socket.write(`${line}\r\n`);
    say("220 smtp-sink ESMTP");
    socket.on("data", (chunk) => {
      buffer += chunk;
      for (let end = buffer.indexOf("\r\n"); end >= 0; end = buffer.indexOf("\r\n")) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            writeFileSync(`/work/mail/${Date.now()}.eml`, message);
            message = "";
            say("250 OK: kept");
          } else {
            message += `${line.startsWith("..") ? line.slice(1) : line}\r\n`;
          }
          continue;
        }
        const verb = line.split(" ")[0].toUpperCase();
        if (verb === "EHLO") socket.write("250-smtp-sink\r\n250-AUTH PLAIN\r\n250 8BITMIME\r\n");
        else if (verb === "HELO") say("250 smtp-sink");
        else if (verb === "AUTH") say("235 OK");
        else if (verb === "DATA") {
          inData = true;
          say("354 End with .");
        } else if (verb === "QUIT") {
          say("221 Bye");
          socket.end();
        } else say("250 OK");
      }
    });
    socket.on("error", () => {});
  },
);
server.listen(465, () => process.stdout.write("smtp-sink on 465\n"));
