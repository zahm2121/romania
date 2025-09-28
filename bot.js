require('dotenv').config();
const { Telegraf } = require('telegraf');
const puppeteer = require('puppeteer');
const fetch = require('node-fetch');

const BOT_TOKEN = process.env.BOT_TOKEN;
const TARGET_CHAT_ID = -1002776167410; // Public channel
const LOG_CHANNEL_ID = -1002941317670; // Private log channel

const KAKOBUY_AFFCODE = 'brmrb';
const CNFANS_REF = '2424763';
const SPREADSHEET_LINK = 'https://docs.google.com/spreadsheets/d/1SIKv-cqkdWCB8omvMRk9Xc8qwEwFNa7Z0ZLbv1YrIEc/edit?gid=0#gid=0';
const TIKTOK_LINK = 'https://www.tiktok.com/@oxy.man7';
const MORE_PRODUCTS_LINK = 'https://ownpanda.store/?code=oxybih';

if (!BOT_TOKEN) {
  console.error('❌ Missing BOT_TOKEN in .env');
  process.exit(1);
}

const bot = new Telegraf(BOT_TOKEN);
const userSession = {};
const PHOTO_WAIT = 3000;
let channelAdmins = [];

// ---------- Daily usage tracker ----------
const dailyUsage = {}; // { "YYYY-MM-DD": { userId: count } }

function getTrackingDate() {
  const now = new Date();
  const shifted = new Date(now.getTime() - 8 * 60 * 60 * 1000);
  return shifted.toISOString().split('T')[0];
}

function incrementUsage(userId, displayName) {
  const day = getTrackingDate();
  if (!dailyUsage[day]) dailyUsage[day] = {};
  dailyUsage[day][userId] = (dailyUsage[day][userId] || 0) + 1;

  const count = dailyUsage[day][userId];
  bot.telegram.sendMessage(LOG_CHANNEL_ID, `📝 ${displayName} used /msg (${count}/10 today)`)
    .catch(err => console.error('Log send failed:', err.message));

  if (count === 11) {
    bot.telegram.sendMessage(LOG_CHANNEL_ID, `⚠️ ${displayName} exceeded 10 daily uses!`)
      .catch(err => console.error('Alert send failed:', err.message));
  }
}

setInterval(() => {
  const today = getTrackingDate();
  for (const d in dailyUsage) {
    if (d !== today) delete dailyUsage[d];
  }
}, 6 * 3600 * 1000);

// ---------- Refresh channel admins ----------
async function refreshChannelAdmins() {
  try {
    const admins = await bot.telegram.getChatAdministrators(TARGET_CHAT_ID);
    channelAdmins = admins.map(a => a.user.id);
    console.log('✅ Channel admins refreshed:', channelAdmins);
  } catch (e) {
    console.error('Failed to fetch channel admins:', e.message);
  }
}
refreshChannelAdmins();
setInterval(refreshChannelAdmins, 3600 * 1000);

// ---------- Bot commands ----------
bot.start(async (ctx) => {
  await ctx.replyWithMarkdown(`
👋 **Welcome to OxyMan Bot!**

I help you get product info, links, prices and more for your favorite items!  
Just type /msg to start the process.

🛍️ *How to use:*
1️⃣ Type /msg  
2️⃣ Send the product link (Weidian only)  
3️⃣ Enter the product name (or type "no" to skip)  
4️⃣ Send up to 6 product images (optional)  

🔗 [Product Spreadsheet](${SPREADSHEET_LINK})  
✨ [More Products](${MORE_PRODUCTS_LINK})  
🎬 [TikTok](${TIKTOK_LINK})
`);
});

bot.command('faq', async (ctx) => {
  await ctx.replyWithMarkdown(`
❓ **FAQ**

• *How do I use the bot?*  
Type /msg → send product link → product name → photos.

• *Which links are supported?*  
Only Weidian links.

• *Can I get price conversions?*  
Yes — prices are displayed in ¥CNY and $USD.

• *Where can I find more deals?*  
See links in the welcome message.

Still stuck? Contact @oxy_man7.
`);
});

bot.command('msg', async (ctx) => {
  const userId = ctx.from.id;
  const displayName = ctx.from.username ? `@${ctx.from.username}` : (ctx.from.first_name || `User${userId}`);
  incrementUsage(userId, displayName);

  userSession[userId] = { step: 'awaiting_link', photos: [], link: '', timer: null, productName: null };
  await ctx.reply('🔗 Please send the product link (Weidian only).');
});

// ---------- Message Handlers ----------
bot.on('text', async (ctx) => {
  const userId = ctx.from.id;
  if (!userSession[userId]) return;

  const session = userSession[userId];

  if (session.step === 'awaiting_link') {
    const link = ctx.message.text.trim();
    if (!link.match(/https?:\/\/weidian\.com/)) {
      await ctx.reply('❌ Invalid link. Please send a link from weidian.com.');
      return;
    }

    session.link = link;
    session.step = 'awaiting_product_name';
    await ctx.reply('📝 Enter the product name (type "no" to skip):');
    return;
  }

  if (session.step === 'awaiting_product_name') {
    const productNameInput = ctx.message.text.trim();
    session.productName = (productNameInput.toLowerCase() === 'no') ? null : productNameInput;
    session.step = 'awaiting_photos';
    session.photos = [];
    await ctx.reply('🖼️ Now send up to 6 photos. I will wait a few seconds after your last photo before posting.');
    return;
  }
});

bot.on('photo', async (ctx) => {
  const userId = ctx.from.id;
  if (!userSession[userId] || userSession[userId].step !== 'awaiting_photos') return;

  const photos = ctx.message.photo;
  if (!photos || !photos.length) return;

  const fileId = photos[photos.length - 1].file_id;
  if (userSession[userId].photos.length < 6) {
    userSession[userId].photos.push(fileId);
  }

  if (userSession[userId].timer) clearTimeout(userSession[userId].timer);
  userSession[userId].timer = setTimeout(async () => {
    try {
      const session = userSession[userId];
      const outputMessage = await buildOutput(session.link, session.productName || "Product");
      const media = session.photos.map((file_id, idx) => ({
        type: 'photo',
        media: file_id,
        caption: idx === 0 ? outputMessage : undefined,
        parse_mode: idx === 0 ? 'Markdown' : undefined
      }));

      if (media.length) {
        await bot.telegram.sendMediaGroup(ctx.chat.id, media);
        if (channelAdmins.includes(ctx.from.id)) {
          await bot.telegram.sendMediaGroup(TARGET_CHAT_ID, media);
        }
      } else {
        await ctx.replyWithMarkdown(outputMessage);
      }
    } catch (err) {
      console.error('❌ Failed to send media group:', err.message);
    }

    delete userSession[userId];
  }, PHOTO_WAIT);
});

// ---------- Helpers ----------
function extractProductID(url) {
  const match = url.match(/itemID=(\d+)/);
  return match ? match[1] : null;
}

function generateLinks(productID) {
  return {
    cnfans: `https://cnfans.com/product?platform=WEIDIAN&id=${productID}&ref=${CNFANS_REF}`,
    kakobuy: `https://www.kakobuy.com/item/details?url=https%3A%2F%2Fweidian.com%2Fitem.html%3FitemID%3D${productID}&affcode=${KAKOBUY_AFFCODE}`,
  };
}

async function extractPrice(url) {
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
  const page = await browser.newPage();
  await page.goto(url, { waitUntil: 'domcontentloaded' });

  try {
    await page.waitForSelector('span.cur-price.wd-theme__price', { timeout: 5000 });
    const priceCNY = await page.$eval('span.cur-price.wd-theme__price', el =>
      parseFloat(el.textContent.replace(/[^\d.]/g, ''))
    );
    await browser.close();
    return priceCNY;
  } catch (err) {
    console.error('Price extraction failed:', err.message);
    await browser.close();
    return null;
  }
}

async function convertCNYtoUSD(cny) {
  const fallbackRate = 0.14;
  try {
    const res = await fetch('https://open.er-api.com/v6/latest/CNY');
    const data = await res.json();
    if (data && data.rates && typeof data.rates.USD === 'number') {
      return (cny * data.rates.USD).toFixed(2);
    }
    return (cny * fallbackRate).toFixed(2);
  } catch {
    return (cny * fallbackRate).toFixed(2);
  }
}

async function buildOutput(link, productName = null) {
  const productID = extractProductID(link);
  const links = generateLinks(productID);
  let priceCNY = 200, priceUSD = (200 * 0.14).toFixed(2);

  if (link.includes('weidian.com')) {
    const price = await extractPrice(link);
    if (price && !isNaN(price)) {
      priceCNY = price;
      priceUSD = await convertCNYtoUSD(priceCNY);
    }
  }

  // Build CNFans & Kakobuy lines based on productName presence
  let cnfansLine, kakobuyLine;

  if (productName) {
    cnfansLine = `🔗 CNFans Link: [${productName}](${links.cnfans})`;
    kakobuyLine = `🔗 Kakobuy Link: [${productName}](${links.kakobuy})`;
  } else {
    cnfansLine = `🔗 [CNFans Link](${links.cnfans})`;
    kakobuyLine = `🔗 [Kakobuy Link](${links.kakobuy})`;
  }

  return `
🏆 [Massive Spreadsheet](${SPREADSHEET_LINK}) 🏆
⭐️ [More products](${MORE_PRODUCTS_LINK}) ⭐️
${cnfansLine}
${kakobuyLine}
💶 Price: ¥${priceCNY} → $${priceUSD}
🎥 [TikTok](${TIKTOK_LINK})
📝 ‼️ 500$ Coupon Bundle & Free Shipping on First Order ‼️
👉 [Kakobuy Register](https://ikako.vip/r/${KAKOBUY_AFFCODE})
${links.cnfans ? `👉 [CNFans Register](https://cnfans.com/register?ref=${CNFANS_REF})` : ''}
`;
}


// ---------- Launch ----------
bot.launch()
  .then(() => console.log('✅ Bot is running...'))
  .catch(err => console.error('Bot launch failed:', err));
