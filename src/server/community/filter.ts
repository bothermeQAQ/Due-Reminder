/**
 * Deterministic checks on chat text. No model and no outside service reads a message.
 *
 * Three outcomes: allow; block (the sender is told why and nothing is stored); hold (stored, seen by
 * its author and moderators only, until a moderator releases or removes it). Holding is for the
 * borderline cases, so ordinary study talk ("Can someone explain Question 3?") is never blocked by a
 * keyword: a block needs an unambiguous pattern (selling answers, a private calendar link, a slur).
 */
import { LIMITS } from "./constants";

export type FilterResult =
  | { action: "allow" }
  | { action: "block"; code: string; message: string }
  | { action: "hold"; code: string };

const ZERO_WIDTH = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u00AD]/g;
// Control characters except tab and newline.
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;

/** What is stored: trimmed, no invisible or control characters, at most one blank line in a row. */
export function cleanBody(raw: string): string {
  return raw
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(ZERO_WIDTH, "")
    .replace(CONTROL, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** For matching only: compatibility forms folded, lower case, single spaces. */
export function foldForMatch(text: string): string {
  return text.normalize("NFKC").replace(ZERO_WIDTH, "").toLowerCase().replace(/\s+/g, " ").trim();
}

const LEET: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", $: "s", "!": "i", "|": "i" };
const deLeet = (s: string) => s.replace(/[013457@$!|]/g, (c) => LEET[c] ?? c);

// Severe slurs, base64-encoded to keep them out of code search. Matched as whole words after
// undoing common character swaps; the first four are also matched with separators removed.
const SLURS = ["bmlnZ2Vy", "bmlnZ2E=", "ZmFnZ290", "d2V0YmFjaw==", "ZmFn", "a2lrZQ==", "Y2hpbms=", "c3BpYw==", "dHJhbm55", "cmV0YXJk", "cmV0YXJkZWQ=", "Z29vaw=="]
  .map((b) => Buffer.from(b, "base64").toString("utf8"));
const SQUASHED_SLURS = SLURS.slice(0, 4);

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"'`]+/gi;
// Shorteners are matched with or without a scheme ("bit.ly/abc").
const SHORTENERS = ["bit.ly", "tinyurl.com", "t.co", "goo.gl", "ow.ly", "is.gd", "buff.ly", "cutt.ly", "rebrand.ly", "shorturl.at", "rb.gy", "tiny.cc", "s.id", "t.ly", "v.gd", "lnkd.in", "shorte.st", "adf.ly", "bl.ink", "short.io"];
const SHORTENER_RE = new RegExp(`(?:^|[^\\w.-])(?:https?://)?(?:www\\.)?(${SHORTENERS.map((d) => d.replace(/\./g, "\\.")).join("|")})/\\S+`, "i");
const PAYMENT_HOSTS = ["paypal.me", "venmo.com", "cash.app", "buymeacoffee.com", "ko-fi.com", "patreon.com", "gofundme.com"];
const INVITE_HOSTS = ["t.me", "telegram.me", "wa.me", "chat.whatsapp.com", "discord.gg", "discord.com/invite", "discordapp.com/invite", "weixin.qq.com", "u.wechat.com", "kik.me", "groupme.com/join_group", "snapchat.com/add", "line.me"];
const RISKY_FILES = /\.(exe|msi|apk|dmg|pkg|scr|bat|cmd|vbs|jar|ipa)(?:$|[?#])/i;

interface LinkInfo {
  host: string;
  path: string;
  raw: string;
}

function links(text: string): LinkInfo[] {
  const out: LinkInfo[] = [];
  for (const m of text.matchAll(URL_RE)) {
    const raw = m[0].replace(/[),.;:!?\]]+$/, "");
    const url = URL.parse(raw.startsWith("www.") ? `https://${raw}` : raw);
    if (url) out.push({ host: url.hostname.toLowerCase(), path: url.pathname + url.search, raw });
    else out.push({ host: "", path: "", raw });
  }
  return out;
}

const hostIs = (host: string, list: string[], path = "") =>
  list.some((entry) => {
    const [h, ...rest] = entry.split("/");
    const p = rest.length ? `/${rest.join("/")}` : "";
    return (host === h || host.endsWith(`.${h}`)) && (!p || path.toLowerCase().startsWith(p));
  });

const block = (code: string, message: string): FilterResult => ({ action: "block", code, message });
const hold = (code: string): FilterResult => ({ action: "hold", code });

// Coursework, and selling or paying for it.
const WORK = String.raw`(?:homeworks?|hw|assignments?|essays?|papers?|projects?|labs?|quiz(?:zes)?|exams?|tests?|midterms?|finals?|problem sets?|psets?|class(?:es)?|course(?:s|work)?|answers?|solutions?)`;
const STRONG_CHEATING = [
  new RegExp(String.raw`\b(?:i|we)(?:\s*(?:will|can|could|'ll|’ll))?\s+(?:do|write|finish|complete|take)\s+(?:your|ur|the|any)\s+(?:online\s+)?${WORK}\b.{0,40}(?:\bfor (?:you|u|money|cash|a fee|cheap)\b|\bcheap\b|\bfor a price\b|\$\s?\d|\b\d+\s?(?:usd|dollars|bucks)\b)`, "i"),
  new RegExp(String.raw`\b(?:pay|paying|paid|hire|hiring)\s+(?:someone|somebody|anyone|a person|me|you|u)\s+(?:to\s+)?(?:do|write|take|finish|complete)\s+(?:my|your|ur|the|this|an?)\b`, "i"),
  new RegExp(String.raw`\b(?:sell|selling|sold|buy|buying)\s+(?:the\s+|my\s+|your\s+)?(?:exam\s+|quiz\s+|test\s+|midterm\s+|final\s+)?(?:answers?|solutions?|answer keys?|test banks?|leaked\s+\w+)\b`, "i"),
  new RegExp(String.raw`\b(?:take|taking)\s+(?:your|ur|my)\s+(?:online\s+)?(?:exam|test|quiz|midterm|final|class)\s+for\s+(?:you|u|me|money|cash)\b`, "i"),
  /\btest\s?banks?\b.{0,40}\b(?:sale|sell|selling|available|dm|message|price|\$)/i,
  new RegExp(String.raw`\b(?:${WORK})\s+(?:help|writing|solving)\s+services?\b`, "i"),
  /\b(?:dm|pm|message|text|inbox)\s+me\s+(?:for|to get)\s+(?:the\s+)?(?:exam|quiz|test|midterm|final)?\s*(?:answers?|solutions?|questions)\b/i,
  /(?:代写|代考|代做|代修|代上课|代刷|枪手|包过|保过|出售答案|卖答案|买答案|有偿代|答案出售)/,
];
const TRANSACTION = /\b(?:pay|paying|paid|charge|charging|offer|offering|i'?ll give|i’ll give|will give|sell|selling|buy|buying|venmo|paypal|zelle|cash ?app)\b|有偿|收费|报酬|付费|微信支付|支付宝/i;
const AMOUNT = /\$\s?\d+|\b\d+\s?(?:usd|dollars|bucks)\b|\d+\s?(?:元|块|rmb)/i;
const CONTACT_OUT = /\b(?:dm|pm|message|text|inbox|email|contact)\s+me\b|\b(?:whatsapp|telegram|wechat|discord|snap(?:chat)?|kik|signal)\b|微信|vx|v信/i;
const WORK_ANYWHERE = new RegExp(String.raw`\b${WORK}\b|作业|考试|答案|论文|小测|期中|期末`, "i");

const PHISHING = /\b(?:verify|confirm|unlock|reset|update|validate|re-?activate)\s+(?:your\s+)?(?:account|password|login|canvas|sso|duo|email|student\s+(?:account|portal))\b|\b(?:log|sign)\s?in\s+(?:here|now|below)\b|\b(?:your\s+)?(?:account|canvas|email)\s+(?:will be|has been)\s+(?:suspended|locked|deactivated|closed)\b/i;
const PASSWORD_SHARE = /\b(?:password|passcode|passwd|pwd)\s*(?:is|was|:|=)\s*\S{4,}/i;
const FEED_LINK = /\/feeds\/calendars\/user_[A-Za-z0-9]{8,}|\.ics\?[^\s]*(?:token|key|access)=/i;
const PHONE = /(?:^|[^\d])(?:\+?\d{1,2}[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/;
const SELF_HARM_ABUSE = /\b(?:kys|kill\s+(?:yo)?urself|kill\s+urself|go\s+die|unalive\s+yourself)\b/i;
const THREAT = /\b(?:i(?:'ll|’ll| will| am going to|'m going to|’m going to| gonna)\s+(?:kill|hurt|shoot|stab|beat up|find)\s+(?:you|u|him|her|them)|(?:shoot|bomb)\s+(?:up\s+)?(?:the|this)\s+(?:class|school|campus|lecture|exam))\b/i;

/** Every rule that applies, the most severe first. */
export function checkMessage(text: string): FilterResult {
  const folded = foldForMatch(text);
  if (!folded) return block("empty", "Write a message first.");
  if (text.length > LIMITS.messageMax) return block("too_long", `Messages can be up to ${LIMITS.messageMax} characters.`);
  if (/(.)\1{29,}/su.test(folded)) return block("repeated", "Too many repeated characters.");

  // Private data and credentials.
  if (FEED_LINK.test(text)) return block("private_link", "Private calendar links can’t be shared. Anyone with the link can read the calendar.");
  if (PASSWORD_SHARE.test(folded)) return block("password", "Don’t share passwords in class chat.");

  // Abuse.
  const words = deLeet(folded).replace(/[^\p{L}\p{N}\s]+/gu, " ");
  const tokens = new Set(words.split(/\s+/));
  const squashed = deLeet(folded).replace(/[^a-z]/g, "");
  if (SLURS.some((w) => tokens.has(w)) || SQUASHED_SLURS.some((w) => squashed.includes(w))) return block("abuse", "This message can’t be sent. It breaks the class chat rules.");
  if (SELF_HARM_ABUSE.test(deLeet(folded))) return block("abuse", "This message can’t be sent. It breaks the class chat rules.");

  // Cheating markets.
  if (STRONG_CHEATING.some((re) => re.test(folded))) return block("cheating", "Paid help, answer selling and exam content aren’t allowed.");
  const transaction = TRANSACTION.test(folded);
  const work = WORK_ANYWHERE.test(folded);
  if (transaction && work && AMOUNT.test(folded) && CONTACT_OUT.test(folded)) return block("cheating", "Paid help, answer selling and exam content aren’t allowed.");

  // Links.
  const found = links(text);
  if (found.length > 5) return block("links", "Too many links in one message.");
  if (SHORTENER_RE.test(text)) return block("link_shortener", "Shortened links aren’t allowed. Share the full address.");
  for (const l of found) {
    if (!l.host) return block("link", "This link can’t be shared.");
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(l.host) || l.host.startsWith("[")) return block("link", "Links to IP addresses aren’t allowed.");
    if (l.host.split(".").some((p) => p.startsWith("xn--"))) return block("link", "This link can’t be shared.");
    if (/^[^/]*\/\/[^/]*@/.test(l.raw)) return block("link", "This link can’t be shared.");
    if (RISKY_FILES.test(l.path)) return block("link", "Links to app installers aren’t allowed.");
  }
  if (found.length && PHISHING.test(folded)) return block("phishing", "This looks like a phishing message.");

  // Held for a moderator.
  if (THREAT.test(deLeet(folded))) return hold("threat");
  if (transaction && work && (AMOUNT.test(folded) || CONTACT_OUT.test(folded))) return hold("possible_cheating");
  if (found.some((l) => hostIs(l.host, PAYMENT_HOSTS, l.path))) return hold("payment_link");
  if (found.some((l) => hostIs(l.host, INVITE_HOSTS, l.path))) return hold("group_invite");
  if (PHONE.test(text)) return hold("contact_details");
  return { action: "allow" };
}

/** A display name is shown to the whole room: no contact details, links, staff titles or abuse. */
export function checkDisplayName(raw: string): { ok: true; value: string } | { ok: false; message: string } {
  const value = raw.normalize("NFKC").replace(ZERO_WIDTH, "").replace(CONTROL, "").replace(/\s+/g, " ").trim();
  if (value.length < LIMITS.displayNameMin || value.length > LIMITS.displayNameMax) {
    return { ok: false, message: `Use ${LIMITS.displayNameMin}–${LIMITS.displayNameMax} characters.` };
  }
  if (!/^[\p{L}\p{M}\p{N} .'’_-]+$/u.test(value) || !/\p{L}/u.test(value)) return { ok: false, message: "Use letters, numbers, spaces and . ' - _ only." };
  if (/\d{5,}/.test(value.replace(/\D+/g, (s) => (s === " " ? "" : s)))) return { ok: false, message: "Leave ID and phone numbers out of your name." };
  const lower = value.toLowerCase();
  if (/\b(admin|administrator|moderator|staff|official|instructor|professor|teacher|teaching assistant|support|system|due reminder)\b/.test(lower) || /(^|\s)(TA|IA|Prof\.?|Dr\.?)(\s|$)/.test(value)) {
    return { ok: false, message: "Names can’t include staff titles." };
  }
  const check = checkMessage(value);
  if (check.action === "block" && check.code === "abuse") return { ok: false, message: "Choose a different name." };
  return { ok: true, value };
}

/** For the reviewer's eyes only: what a hold or a block was about. */
export function describeFilter(code: string): string {
  return code.replace(/_/g, " ");
}
