/**
 * Print fresh secrets for .env: ENCRYPTION_KEY (AES-256-GCM), SESSION_SECRET, CRON_SECRET and a
 * VAPID key pair for Web Push. Usage: npm run keys >> .env   (then edit duplicates)
 */
import { randomBytes } from "node:crypto";
import * as webpush from "web-push";

const vapid = webpush.generateVAPIDKeys();
console.log(`ENCRYPTION_KEY=${randomBytes(32).toString("base64")}`);
console.log(`SESSION_SECRET=${randomBytes(32).toString("base64url")}`);
console.log(`CRON_SECRET=${randomBytes(24).toString("base64url")}`);
console.log(`VAPID_PUBLIC_KEY=${vapid.publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${vapid.privateKey}`);
