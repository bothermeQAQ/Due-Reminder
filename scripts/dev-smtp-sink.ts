/**
 * Local SMTP sink for development: accepts mail on 127.0.0.1:2525 and writes each message to
 * .data/mail/*.eml (also prints the subject). Point the app at it with
 * (SINK_PORT and E2E_MAIL_DIR choose another port and folder.)
 *   SMTP_HOST=127.0.0.1 SMTP_PORT=2525 SMTP_IGNORE_TLS=true SMTP_FROM="Due Reminder <noreply@localhost>"
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { SMTPServer } from "smtp-server";

const port = Number(process.env.SINK_PORT ?? 2525);
const dir = process.env.E2E_MAIL_DIR || ".data/mail";
mkdirSync(dir, { recursive: true, mode: 0o700 });
const server = new SMTPServer({
  authOptional: true,
  disabledCommands: ["STARTTLS"],
  onData(stream, session, cb) {
    let data = "";
    stream.on("data", (c) => (data += c));
    stream.on("end", () => {
      const file = `${dir}/${Date.now()}-${randomUUID()}.eml`;
      writeFileSync(file, data, { mode: 0o600 });
      const subject = /^Subject: (.*)$/m.exec(data)?.[1] ?? "(no subject)";
      console.log(`[mail-sink] to=${session.envelope.rcptTo.map((r) => r.address).join(",")} subject="${subject}" saved=${file}`);
      cb();
    });
  },
});
server.listen(port, "127.0.0.1", () => console.log(`[mail-sink] listening on 127.0.0.1:${port}`));
