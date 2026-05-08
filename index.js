const express = require("express");
const { Telegraf } = require("telegraf");

// =========================
// ENV
// =========================
const BOT_TOKEN = process.env.BOT_TOKEN;
const WEBHOOK_URL = process.env.WEBHOOK_URL; // e.g. https://xxxx.up.railway.app
const WEBHOOK_PATH = process.env.WEBHOOK_PATH || "/telegram";

const PORT = process.env.PORT || 3000;

if (!BOT_TOKEN) throw new Error("BOT_TOKEN မရှိပါ (Railway Variables ထဲထည့်ပါ)");
if (!WEBHOOK_URL) throw new Error("WEBHOOK_URL မရှိပါ (Railway Variables ထဲထည့်ပါ)");

// =========================
// Helpers (normalize / keyword)
// =========================
function normalizeText(s = "") {
  return String(s)
    .toLowerCase()
    .replace(/[’'"]/g, "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "") // zero-width
    .replace(/[\.\,\(\)\[\]\{\}_/\\\*\|]/g, " ")
    .replace(/[-=]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Provider detection (Du/Me/Maxi/Lao/London/MM/Glo)
function detectProviders(textRaw = "") {
  const t = normalizeText(textRaw);
  const hasDigits = /\d/.test(t);

  const providers = new Set();

  // MM => digits ပါမှ accept
  if ((/\bmm\b/.test(t) || t.includes("mm")) && hasDigits) providers.add("mm");

  if (/\bglo\b/.test(t) || /\bglobal\b/.test(t) || t.includes("ဂလို")) providers.add("glo");

  if (/\bdu\b/.test(t) || /\bdubai\b/.test(t) || t.includes("ဒူ") || t.includes("ဒူဘိုင်း")) providers.add("du");
  if (/\bme\b/.test(t) || /\bmega\b/.test(t) || t.includes("မီ") || t.includes("မီဂါ")) providers.add("me");
  if (/\bmaxi\b/.test(t) || /\bmax\b/.test(t) || t.includes("မက်ဆီ") || t.includes("မက်စီ") || t.includes("စီစီ")) providers.add("maxi");
  if (
    /\blao\b/.test(t) ||
    /\bloa\b/.test(t) ||
    /\bloadon\b/.test(t) ||
    /\blaodon\b/.test(t) ||
    t.includes("လာအို") ||
    t.includes("လာလာ") ||
    t.includes("laos")
  )
    providers.add("lao");
  if (
    /\blondon\b/.test(t) ||
    /\blandon\b/.test(t) ||
    /\bld\b/.test(t) ||
    t.includes("လန်ဒန်") ||
    t.includes("လန်လန်")
  )
    providers.add("london");

  return [...providers];
}

function providerPercent(provider) {
  if (provider === "mm") return 10;
  if (provider === "glo") return 3;
  // du/me/maxi/lao/london => 7%
  return 7;
}

// Providers စကားလုံးတွေကို calculation text ထဲကနေ ဖယ် (noise မဖြစ်အောင်)
function stripProvidersFromLine(line = "") {
  const t = line;
  return t
    .replace(/\bdu\b/gi, " ")
    .replace(/\bdubai\b/gi, " ")
    .replace(/ဒူဘိုင်း|ဒူ/gi, " ")
    .replace(/\bme\b/gi, " ")
    .replace(/\bmega\b/gi, " ")
    .replace(/မီဂါ|မီ/gi, " ")
    .replace(/\bmaxi\b/gi, " ")
    .replace(/\bmax\b/gi, " ")
    .replace(/မက်ဆီ|မက်စီ|စီစီ/gi, " ")
    .replace(/\blao\b/gi, " ")
    .replace(/\bloa\b/gi, " ")
    .replace(/\bloadon\b/gi, " ")
    .replace(/\blaodon\b/gi, " ")
    .replace(/\blaos\b/gi, " ")
    .replace(/လာအို|လာလာ/gi, " ")
    .replace(/\blondon\b/gi, " ")
    .replace(/\blandon\b/gi, " ")
    .replace(/\bld\b/gi, " ")
    .replace(/လန်ဒန်|လန်လန်/gi, " ");
}

// =========================
// Total calculation (မင်းပေးတဲ့ sample ကိုအခြေခံတဲ့ core)
// =========================

function parseTrailingAmounts(line) {
  // return: { baseAmount, rAmount, rOnly, lineWithoutTrailingAmount, lastNumberReverse? }
  const s0 = String(line).replace(/,/g, "").trim();

  // R-only at end: "... r300"
  let m = s0.match(/[rR]\s*(\d+)\s*$/);
  if (m) {
    const rOnly = Number(m[1]);
    const cut = s0.slice(0, m.index).trim();
    return { baseAmount: null, rAmount: null, rOnly, lineWithoutTrailingAmount: cut, lastNumberReverse: false };
  }

  // Something like "... 64r50" (နောက်ဆုံးနံပါတ်မှာ r ကပ်ပြီး amount ရေး)
  m = s0.match(/(\d{1,2})\s*[rR]\s*(\d+)\s*$/);
  if (m) {
    const lastNum = Number(m[1]);
    const amt = Number(m[2]);
    const cut = s0.slice(0, m.index).trim();
    return { baseAmount: amt, rAmount: null, rOnly: null, lineWithoutTrailingAmount: cut, lastNumberReverse: true, lastNum };
  }

  // Dual amount at end: "... 600R400" / "... 700r300" / "... 150r100"
  m = s0.match(/(\d+)\s*[rR]\s*(\d+)\s*$/);
  if (m) {
    const left = Number(m[1]);
    const right = Number(m[2]);

    // left >= 100 ဖြစ်ရင် amountDual လို့ယူမယ်
    if (left >= 100) {
      const cut = s0.slice(0, m.index).trim();
      return { baseAmount: left, rAmount: right, rOnly: null, lineWithoutTrailingAmount: cut, lastNumberReverse: false };
    }
  }

  // Single amount at end: "... 400" / "...=50"
  m = s0.match(/(\d+)\s*$/);
  if (m) {
    const amt = Number(m[1]);
    const cut = s0.slice(0, m.index).trim();
    return { baseAmount: amt, rAmount: null, rOnly: null, lineWithoutTrailingAmount: cut, lastNumberReverse: false };
  }

  return { baseAmount: null, rAmount: null, rOnly: null, lineWithoutTrailingAmount: s0, lastNumberReverse: false };
}

function countForWheel(nDigits, withPuu) {
  if (!nDigits || nDigits < 2) return 0;
  return withPuu ? nDigits * nDigits : nDigits * (nDigits - 1);
}

function reverseNumberStr(numStr) {
  return String(numStr).split("").reverse().join("");
}

function calculateTotal(inputText) {
  const text = String(inputText || "");
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => l.replace(/^\s*[^:]{1,30}:\s*/, "")); // "Hazel:" လို prefix ဖယ်

  let total = 0;

  for (const rawLine0 of lines) {
    // provider words ဖယ်
    const rawLine = stripProvidersFromLine(rawLine0).trim();
    if (!rawLine) continue;

    // line က "Du" လိုမျိုးပဲဆို skip
    if (!/\d/.test(rawLine)) continue;

    // 1) ကပ်: 6059/274813ကပ်100r50
    // front/back digits length => count = a*b
    const capMatch = rawLine.match(/(\d+)\s*[\/]\s*(\d+).*?(ကပ်|ကပ္|အကပ်|ကို)\b/i);
    if (capMatch) {
      const a = capMatch[1];
      const b = capMatch[2];
      const count = a.length * b.length;
      const { baseAmount, rAmount, rOnly } = parseTrailingAmounts(rawLine);
      let cost = 0;
      if (baseAmount) cost += count * baseAmount;
      if (rAmount) cost += count * rAmount;
      if (rOnly) cost += count * rOnly;
      total += cost;
      continue;
    }

    // 2) ထိပ်: 7ထိပ်50 => 10 ကွက်
    const topMatch = rawLine.match(/(\d)\s*(ထိပ်စီး|ထိပ်|ထ|top|t)\b/i);
    if (topMatch) {
      const count = 10;
      const { baseAmount, rAmount, rOnly } = parseTrailingAmounts(rawLine);
      let cost = 0;
      if (baseAmount) cost += count * baseAmount;
      if (rAmount) cost += count * rAmount;
      if (rOnly) cost += count * rOnly;
      total += cost;
      continue;
    }

    // 3) ခွေ / ခွေပူး: 345789ခွေပူး 400
    const wheelMatch = rawLine.match(/(\d+)\s*(ခွေပူး|အခွေပူး|ခွေ|အခွေ|ခ)\b/i);
    if (wheelMatch) {
      const digits = wheelMatch[1];
      const kw = wheelMatch[2] || "";
      const withPuu = /ပူး/.test(kw);
      const n = digits.length;
      const count = countForWheel(n, withPuu);
      const { baseAmount, rAmount, rOnly } = parseTrailingAmounts(rawLine);
      let cost = 0;
      if (baseAmount) cost += count * baseAmount;
      if (rAmount) cost += count * rAmount;
      if (rOnly) cost += count * rOnly;
      total += cost;
      continue;
    }

    // 4) Single number reverse bet: "96r250" / "42R2000"
    const simpleReverse = rawLine.replace(/\s+/g, "").match(/^(\d{2,})[rR](\d+)$/);
    if (simpleReverse) {
      const numStr = simpleReverse[1];
      const amount = Number(simpleReverse[2]);
      const count = 2; // reverse တူရင်လည်း ၂ဆယူ
      total += count * amount;
      continue;
    }

    // 5) Direct numbers list: "95 97 85 ... r300" / "73=50" / "23/11/..-300R200"
    const parsed = parseTrailingAmounts(rawLine);
    let baseAmount = parsed.baseAmount;
    let rAmount = parsed.rAmount;
    let rOnly = parsed.rOnly;
    let lineWithoutAmt = parsed.lineWithoutTrailingAmount;

    const normalizedNumbersPart = lineWithoutAmt
      .replace(/[*\.\-\/=]/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    const tokens = normalizedNumbersPart.split(" ").filter(Boolean);

    let count = 0;
    for (const tok of tokens) {
      const m = tok.match(/^(\d{1,2})([rR])?$/);
      if (!m) continue;
      const num = m[1];
      const hasR = Boolean(m[2]);
      count += hasR ? 2 : 1;
      if (num.length === 1) {
        // 1-digit (ရှား) — 1 ကွက်ယူ (R ပါရင် 2)
      }
    }

    // lastNumReverse case: "... 64r50"
    if (parsed.lastNumberReverse && parsed.lastNum != null) {
      count += 2;
    }

    if (count <= 0) continue;

    let cost = 0;
    if (baseAmount) cost += count * baseAmount;
    if (rAmount) cost += count * rAmount;
    if (rOnly) cost += count * rOnly;

    total += cost;
  }

  return { total };
}

function calcCashback(total, percent) {
  const cashback = Math.round((total * percent) / 100);
  const net = total - cashback;
  return { cashback, net };
}

async function mentionOwnerAndAdmins(ctx) {
  const chatId = ctx.chat?.id;
  if (!chatId) return "";

  let admins;
  try {
    admins = await ctx.getChatAdministrators();
  } catch {
    admins = await ctx.telegram.getChatAdministrators(chatId);
  }

  const targets = (admins || []).filter((a) => a.status === "creator" || a.status === "administrator");
  const parts = targets.slice(0, 10).map((a) => {
    const u = a.user;
    if (u.username) return "@" + u.username;
    const name = [u.first_name, u.last_name].filter(Boolean).join(" ");
    return `<a href="tg://user?id=${u.id}">${name}</a>`;
  });
  return parts.join(" ");
}

// =========================
// Bot
// =========================
const bot = new Telegraf(BOT_TOKEN);

bot.on("text", async (ctx) => {
  const text = ctx.message?.text || "";

  const providers = detectProviders(text);
  if (providers.length === 0) return; // keyword မပါတာဆို မပြန်

  // Provider ၂မျိုး以上 ပါရင် admin/owner ကို mention ပြီး စစ်ခိုင်း
  if (providers.length >= 2) {
    const mention = await mentionOwnerAndAdmins(ctx);
    const reply = `${mention}\nဒါလေးလာစစ်ပေးပါရှင့်`;
    return ctx.reply(reply, { parse_mode: "HTML", disable_web_page_preview: true });
  }

  const provider = providers[0];
  const percent = providerPercent(provider);

  const { total } = calculateTotal(text);
  if (!total || total <= 0) return;

  const { cashback, net } = calcCashback(total, percent);

  const name = ctx.from?.first_name || "User";
  const reply =
    `👤 ${name}\n` +
    `--------------------\n` +
    `စုစုပေါင်း = ${total.toLocaleString()} ကျပ်\n` +
    `${percent}% Cashback = ${cashback.toLocaleString()} ကျပ်\n` +
    `--------------------\n` +
    `လက်ခံရမည့်ငွေ = ${net.toLocaleString()} ကျပ်\n` +
    `--------------------\n` +
    `ကံကောင်းပါစေ`;

  return ctx.reply(reply);
});

// =========================
// Webhook server (Railway)
// =========================
const app = express();
app.use(express.json());
app.get("/", (_req, res) => res.status(200).send("OK"));
app.use(bot.webhookCallback(WEBHOOK_PATH));

app.listen(PORT, async () => {
  const url = `${WEBHOOK_URL}${WEBHOOK_PATH}`;
  await bot.telegram.setWebhook(url);
  console.log("Webhook set:", url);
  console.log("Listening on port:", PORT);
});
    
