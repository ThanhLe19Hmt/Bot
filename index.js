require('dotenv').config();
const fs = require('fs');
const path = require('path');
const http = require('node:http');
const { timingSafeEqual } = require('crypto');
const {
  Client, GatewayIntentBits, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ComponentType, SlashCommandBuilder, ChannelType, REST, Routes, PermissionFlagsBits,
  ModalBuilder, TextInputBuilder, TextInputStyle, Partials, StringSelectMenuBuilder,
} = require('discord.js');
const { GoogleGenerativeAI } = require('@google/generative-ai');

// ============================================================
// HEALTH CHECK
// ============================================================
const PORT = Number(process.env.PORT) || 3000;
http.createServer((_, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('Discord bot is running.');
}).listen(PORT, '0.0.0.0', () => console.log(`Health check server listening on port ${PORT}`));

// ============================================================
// CẤU HÌNH
// ============================================================
const BOT_NAME = 'MarvenRiz Hub (BOT)';
const GEMINI_MODEL = 'gemini-3.1-flash-lite';
const TIMEOUT_MINUTES = 5;
const MAX_TIMEOUT_MS = 28 * 864e5;
const TARGET_CHANNEL_NAME = '📢┃𝐍𝐨𝐭𝐢𝐟𝐢𝐜𝐚𝐭𝐢𝐨𝐧';
const WELCOME_CHANNEL_NAME = '👋┃𝐖𝐞𝐥𝐜𝐨𝐦𝐞-𝐆𝐨𝐨𝐝𝐛𝐲𝐞';
const BOOST_CHANNEL_NAME = 'boost';
const BOOST_PING_ROLE_ID = '1575159743838822561'; // role được tag ngay khi có người tăng cường máy chủ
const DEFAULT_POLL_CHANNEL_ID = '1577205068157943958';
const MENTION_EVERYONE = true;
const WORD_CHAIN_TIMEOUT = 30000;
const WORD_CHAIN_POINTS = 10;
const MENTION_WINDOW_MS = 60e3;
const MENTION_TIMEOUT_MS = 30 * 60e3;
const ROLE_AUTH_TTL_MS = 15 * 60e3;
const ROLE_MODAL_TTL_MS = 5 * 60e3;
const ADMIN_ROLE_NAMES = ['👑', 'Dev', '[NeoOwner] Use NeoHub'];
const SCRIPT_STYLE = 'text'; // 'text' = chữ thường dễ đọc | 'code' = khối code chữ xanh
const SCRIPT_CHANNEL_ID = '1523237511575375963'; // kênh lấy script (hiện trong thông báo SCRIPT)
const SELF_ROLE_ID = '1577232073796878406';   // role mọi thành viên được tự nhận: "@Bot add role <@&ID> me"
const SELF_ROLE_STRIKE_LIMIT = 3;             // số lần xin role không hợp lệ trong cửa sổ bên dưới → bị tắt tiếng
const SELF_ROLE_STRIKE_WINDOW_MS = 60e3;
const SELF_ROLE_PUNISH_MS = 30 * 60e3;
const TEXT_TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const DEFAULT_EMOJIS = ['✅', '❌', '3️⃣', '4️⃣', '5️⃣'];
const MEDALS = ['🥇', '🥈', '🥉', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];
const EPH = 64;
const eph = content => ({ content, flags: EPH });

// Render: gắn Persistent Disk (vd. /data) rồi đặt biến môi trường DATA_DIR=/data để không mất dữ liệu khi restart/deploy
const DATA_DIR = process.env.DATA_DIR || __dirname;
try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (e) { console.error('Không tạo được DATA_DIR:', e.message); }
const FILES = ['setup', 'polls', 'role-panels', 'icon-panels', 'pending_messages']
  .reduce((o, n) => ({ ...o, [n]: path.join(DATA_DIR, `${n}.json`) }), {});

const TEMPLATES = [
  { id: 'baotri', name: '🔧 Bảo trì server', content: 'Server sẽ bảo trì từ 22:00 đến 00:00 hôm nay để nâng cấp hệ thống. Mọi người chú ý không nhắn tin trong thời gian này nhé!' },
  { id: 'sukien', name: '🎉 Sự kiện mới', content: 'Chúng mình vừa mở sự kiện mới! Tham gia ngay để nhận quà hấp dẫn. Chi tiết xem tại kênh #sự-kiện.' },
  { id: 'chaomung', name: '👋 Chào mừng thành viên mới', content: 'Chào mừng các bạn mới gia nhập server! Hãy đọc kỹ nội quy ở kênh #nội-quy và giới thiệu bản thân ở #giới-thiệu nhé.' },
  { id: 'canhbao', name: '⚠️ Cảnh báo quy định', content: 'Nhắc nhở mọi người tuân thủ nội quy server. Các hành vi spam, toxic, quảng cáo sẽ bị xử lý nghiêm.' },
  { id: 'giveaway', name: '🎁 Giveaway', content: 'Đang diễn ra giveaway cực hot! Tham gia ngay bằng cách react emoji 🎉 tại kênh #giveaway. Kết quả sẽ công bố sau 24h.' },
  { id: 'capnhat', name: '🔄 Cập nhật mới', content: 'Server vừa được cập nhật tính năng mới. Mọi người khám phá và trải nghiệm nhé!' },
];

// ============================================================
// TIỆN ÍCH CHUNG
// ============================================================
const sleep = ms => new Promise(r => setTimeout(r, ms));
const digits = s => (s ? String(s).replace(/\D/g, '') : '');
const unique = arr => [...new Set(arr)];
const ts = (ms, style = 'F') => `<t:${Math.floor(ms / 1000)}:${style}>`;
const stripFence = t => String(t || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
const emojiText = e => (typeof e === 'string' ? e : e ? `<${e.animated ? 'a' : ''}:${e.name}:${e.id}>` : '🔹');
const leaderboard = (scores, n) => [...scores.entries()].sort((a, b) => b[1] - a[1]).slice(0, n)
  .map(([u, p], k) => `${MEDALS[k]} <@${u}> — **${p} điểm**`).join('\n') || 'Chưa có dữ liệu.';

function readJSON(file, fallback) {
  try { return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf-8')) : fallback; }
  catch (e) { console.error(`Lỗi đọc ${path.basename(file)}:`, e.message); return fallback; }
}
function writeJSON(file, data) {
  try { fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf-8'); }
  catch (e) { console.error(`Lỗi ghi ${path.basename(file)}:`, e.message); }
}

function parseJSON(raw) {
  const text = stripFence(raw);
  try { return JSON.parse(text); } catch {}
  const m = text.match(/\{[\s\S]*\}/);
  try { return m ? JSON.parse(m[0]) : null; } catch { return null; }
}

// Đọc thời lượng: "3 day", "1H", "30m", "2 giờ", "1d 12h"...
const DURATION_RE = /(\d+(?:[.,]\d+)?)\s*(tuần|ngày|giờ|phút|weeks?|days?|hours?|hrs?|minutes?|mins?|w|d|h|m)(?![a-zà-ỹ])/gi;
const unitMs = u => (/^(tuần|w)/i.test(u) ? 6048e5 : /^(ngày|d)/i.test(u) ? 864e5 : /^(giờ|h)/i.test(u) ? 36e5 : 6e4);
function parseDuration(text) {
  let total = 0;
  for (const [, n, u] of String(text).matchAll(DURATION_RE)) total += parseFloat(n.replace(',', '.')) * unitMs(u);
  return Math.round(total);
}

function formatDuration(ms) {
  const d = Math.floor(ms / 864e5), h = Math.floor(ms % 864e5 / 36e5), m = Math.round(ms % 36e5 / 6e4);
  return [d && `${d} ngày`, h && `${h} giờ`, (m || (!d && !h)) && `${m} phút`].filter(Boolean).join(' ');
}

// ============================================================
// TRẠNG THÁI & LƯU TRỮ
// ============================================================
let polls = {};
let rolePanels = {};
let iconPanels = {};
let pendingMessages = [];
let setup = { wordChainChannelId: null, wordChainChannelName: null, chatChannelId: null, roleMentionRules: [], blockedGuilds: [] };

const savePolls = () => writeJSON(FILES.polls, polls);
const saveRolePanels = () => writeJSON(FILES['role-panels'], rolePanels);
const saveIconPanels = () => writeJSON(FILES['icon-panels'], iconPanels);
const savePending = () => writeJSON(FILES.pending_messages, pendingMessages);
const saveSetup = () => writeJSON(FILES.setup, setup);

function loadSetup() {
  const d = readJSON(FILES.setup, {});
  if (d.sakuraChatChannelId && !d.chatChannelId) d.chatChannelId = d.sakuraChatChannelId; // tương thích dữ liệu cũ
  delete d.sakuraChatChannelId;
  setup = { ...setup, ...d };
  setup.blockedGuilds = (Array.isArray(setup.blockedGuilds) ? setup.blockedGuilds : [])
    .map(e => (typeof e === 'string' ? { id: e, name: e } : e && { id: String(e.id || ''), name: String(e.name || e.id || '') }))
    .filter(e => e && /^\d{15,25}$/.test(e.id));
  if (!Array.isArray(setup.roleMentionRules)) setup.roleMentionRules = [];
  saveSetup();
  console.log(`📁 Setup: nối từ=${setup.wordChainChannelId || '(chưa)'}, chat bot=${setup.chatChannelId || '(chưa)'}, server tự rời=${setup.blockedGuilds.length}`);
}

// ============================================================
// KHỞI TẠO CLIENT & AI
// ============================================================
const client = new Client({
  partials: [Partials.Message, Partials.Channel, Partials.Reaction],
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildModeration ?? GatewayIntentBits.GuildBans,
    GatewayIntentBits.GuildMessageReactions,
  ],
});
process.on('unhandledRejection', r => console.error('⚠️ [UnhandledRejection]', r));
process.on('uncaughtException', e => console.error('⚠️ [UncaughtException]', e.message));
client.on('error', e => console.error('⚠️ [ClientError]', e.message));

const botMention = () => new RegExp(`<@!?${client.user.id}>`, 'g');

// ============================================================
// KÊNH & QUYỀN
// ============================================================
function findChannelByName(guild, name) {
  const target = String(name || '').toLowerCase().trim();
  if (!target) return null;
  const noSpace = target.replace(/\s+/g, '');
  const channels = guild.channels.cache.filter(c => TEXT_TYPES.includes(c.type));
  return channels.find(c => c.name.toLowerCase() === target)
    || channels.find(c => c.name.replace(/\s+/g, '').toLowerCase() === noSpace)
    || channels.find(c => c.name.toLowerCase().includes(target))
    || null;
}
const findNotificationChannel = guild => findChannelByName(guild, TARGET_CHANNEL_NAME);

// Nhận <#id>, ID, hoặc tên kênh (có thể kèm :emoji_shortcode:)
async function resolveChannel(guild, input) {
  const t = String(input || '').trim();
  if (!t) return null;
  const id = t.match(/^<#(\d+)>$/)?.[1] || (/^\d{15,25}$/.test(t) ? t : null);
  let ch = id ? (guild.channels.cache.get(id) || await guild.channels.fetch(id).catch(() => null)) : null;
  if (!ch) ch = findChannelByName(guild, t.replace(/^#\s*/, '').replace(/:[a-z0-9_]+:/gi, '').trim());
  return ch && TEXT_TYPES.includes(ch.type) ? ch : null;
}

const isServerOwner = (m, g) => !!(m && g && m.id === g.ownerId);
const canUseAdmin = (m, g) => !!(m && g) && (isServerOwner(m, g) || m.roles.cache.some(r => ADMIN_ROLE_NAMES.includes(r.name)));
const canChat = m => !!m && (m.id === m.guild.ownerId || m.roles.highest.position >= m.guild.members.me.roles.highest.position);
const isWordChainChannel = id => setup.wordChainChannelId === id;

function passwordsMatch(input, expected) {
  if (!input || !expected) return false;
  const a = Buffer.from(input), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

// ============================================================
// HÀNG ĐỢI GỬI TIN (retry khi mạng lỗi)
// ============================================================
async function safeSend(channel, payload, label = 'message') {
  const delays = [2000, 3000, 5000, 8000, 10000];
  for (let attempt = 1; attempt <= delays.length; attempt++) {
    try {
      return await channel.send(payload);
    } catch (e) {
      console.error(`⚠️ [${label}] Lần ${attempt} thất bại: ${e.message}`);
      if (attempt === delays.length) {
        pendingMessages.push({ channelId: channel.id, guildId: channel.guild.id, payload, label, addedAt: Date.now() });
        savePending();
        return null;
      }
      await sleep(delays[attempt - 1]);
    }
  }
  return null;
}

async function flushPending() {
  if (!pendingMessages.length) return;
  console.log(`🚀 Gửi lại ${pendingMessages.length} tin tồn đọng...`);
  const remaining = [];
  for (const item of pendingMessages) {
    try {
      const channel = client.guilds.cache.get(item.guildId)?.channels.cache.get(item.channelId);
      if (!channel) continue;
      await channel.send(item.payload);
    } catch (e) {
      console.error(`❌ Vẫn lỗi tin ${item.label}: ${e.message}`);
      remaining.push(item);
    }
    await sleep(1000);
  }
  pendingMessages = remaining;
  savePending();
}

// ============================================================
// BẦU CHỌN (POLL)
// ============================================================
function tally(poll) {
  const counts = poll.options.map(() => 0);
  for (const v of Object.values(poll.votes || {})) if (Number.isInteger(v) && counts[v] !== undefined) counts[v]++;
  return counts;
}
const pollEnded = poll => !!(poll.closed || (poll.endsAt && Date.now() >= poll.endsAt));

function buildPollEmbed(poll) {
  const counts = tally(poll);
  const total = counts.reduce((a, b) => a + b, 0);
  const emojis = poll.emojis || DEFAULT_EMOJIS;
  const ended = pollEnded(poll);
  const lines = poll.options.map((opt, i) => {
    const pct = total ? Math.round((counts[i] / total) * 100) : 0;
    return `${emojiText(emojis[i])} **${opt}**\n${'█'.repeat(Math.round(pct / 10)).padEnd(10, '░')} **${counts[i]}** Votes · **${pct}%**`;
  }).join('\n\n');
  const timeLine = poll.endsAt
    ? `\n\n⏰ ${ended ? 'Ended' : 'Ends'}: ${ts(poll.endsAt)}${ended ? '' : ` (${ts(poll.endsAt, 'R')})`}`
    : '';
  const embed = new EmbedBuilder()
    .setTitle(ended ? '📊 POLL — ENDED' : '📊 POLL')
    .setDescription(`## Poll organized by <@${poll.authorId}>\n\n### ${poll.question}\n\n${lines}${timeLine}`)
    .setColor(ended ? '#808080' : '#FF0000')
    .setFooter({ text: `Total: ${total} Votes · ${ended ? 'Voting is closed' : 'Click a button below to vote'}` })
    .setTimestamp();
  if (poll.authorAvatar) embed.setThumbnail(poll.authorAvatar);
  if (poll.imageUrl) embed.setImage(poll.imageUrl);
  return embed;
}

const buildPollRows = (pollId, poll, disabled = false) => [buildPollRow(pollId, poll, disabled)];
function buildPollRow(pollId, poll, disabled = false) {
  const counts = tally(poll);
  const emojis = poll.emojis || DEFAULT_EMOJIS;
  return new ActionRowBuilder().addComponents(poll.options.map((opt, i) =>
    new ButtonBuilder()
      .setCustomId(`poll:${pollId}:${i}`)
      .setEmoji(emojis[i] || DEFAULT_EMOJIS[i])
      .setLabel(`${opt} (${counts[i]})`.slice(0, 80))
      .setStyle(counts[i] > 0 ? ButtonStyle.Primary : ButtonStyle.Secondary)
      .setDisabled(disabled)));
}

function parsePollOption(input, index) {
  const text = input.trim();
  const custom = text.match(/^(<a?:([A-Za-z0-9_]+):(\d{15,25})>)(.*)$/);
  if (custom) return { emoji: { id: custom[3], name: custom[2], animated: custom[1].startsWith('<a:') }, label: custom[4].trim() };
  const first = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)][0]?.segment;
  if (first && /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(first)) {
    return { emoji: first, label: text.slice(first.length).trim() };
  }
  return { emoji: DEFAULT_EMOJIS[index] || '🔹', label: text };
}

async function closePoll(pollId) {
  const poll = polls[pollId];
  if (!poll || poll.closed) return;
  poll.closed = true;
  savePolls();
  try {
    const channel = await client.channels.fetch(poll.channelId);
    const msg = await channel.messages.fetch(poll.messageId);
    await msg.edit({ embeds: [buildPollEmbed(poll)], components: buildPollRows(pollId, poll, true) });
  } catch (e) { console.error('Lỗi đóng poll:', e.message); }
}

const sweepPolls = () => {
  for (const [id, p] of Object.entries(polls)) if (p.endsAt && !p.closed && Date.now() >= p.endsAt) closePoll(id);
};

// Cú pháp: @Bot bau <câu hỏi> | <opt1> | <opt2> ... | <GIF URL> | #kênh | Time 3 day
async function createPoll(message, body, tag = false) {
  const parts = body.split('|').map(s => s.trim()).filter(Boolean);
  const question = parts.shift() || '';
  let channelText = '', timeText = '', imageUrl = '';
  const optionTexts = [];
  for (const p of parts) {
    if (/^time\s*:?\s*\d/i.test(p)) timeText = p.replace(/^time\s*:?\s*/i, '');
    else if (/^#|^<#\d+>$/.test(p)) channelText = p;
    else if (/^https:\/\/\S+$/i.test(p)) imageUrl = p;
    else optionTexts.push(p);
  }

  const parsed = optionTexts.slice(0, 5).map(parsePollOption);
  if (!question || parsed.length < 2 || parsed.some(o => !o.label)) {
    return message.reply('❌ Syntax: `@Bot bau <question> | ✅Option 1 | ❌Option 2 | <GIF URL> | #channel | Time 3 day`').catch(() => {});
  }

  let endsAt = null;
  if (timeText) {
    const ms = parseDuration(timeText);
    if (!ms) return message.reply('❌ Invalid time. Examples: `Time 3 day`, `Time 1H`, `Time 30m`, `Time 1d 12h`.').catch(() => {});
    endsAt = Date.now() + ms;
  }

  const target = channelText
    ? await resolveChannel(message.guild, channelText)
    : (await resolveChannel(message.guild, DEFAULT_POLL_CHANNEL_ID)) || findNotificationChannel(message.guild);
  if (!target) return message.reply(`❌ Channel **${channelText || DEFAULT_POLL_CHANNEL_ID}** not found!`).catch(() => {});

  const pollId = message.id;
  const poll = {
    guildId: message.guild.id, channelId: target.id, authorId: message.author.id,
    authorAvatar: message.author.displayAvatarURL({ size: 256, extension: 'png' }),
    question, options: parsed.map(o => o.label), emojis: parsed.map(o => o.emoji),
    imageUrl, votes: {}, endsAt, closed: false,
  };
  polls[pollId] = poll;
  savePolls();

  const sent = await safeSend(target, { ...(tag && { content: '@everyone' }), embeds: [buildPollEmbed(poll)], components: buildPollRows(pollId, poll), allowedMentions: { parse: tag ? ['everyone'] : [] } }, 'POLL');
  if (!sent) {
    delete polls[pollId];
    savePolls();
    return message.reply('❌ Failed to send poll!').catch(() => {});
  }
  poll.messageId = sent.id;
  savePolls();
  return message.reply(`✅ Posted to ${target}!${endsAt ? ` Voting ends ${ts(endsAt)} (${ts(endsAt, 'R')}).` : ''}`).catch(() => {});
}

// ============================================================
// PROMPT AI
// ============================================================
const CHAT_PROMPT = `Bạn là ${BOT_NAME}, trợ lý của một server Discord.
Phong cách: lịch sự, rõ ràng, ngắn gọn, chuyên nghiệp và thân thiện ở mức vừa phải.
Nguyên tắc:
- Trả lời bằng ngôn ngữ người dùng đang sử dụng (mặc định là tiếng Việt).
- Đi thẳng vào nội dung, không lặp lại cách mở đầu, hạn chế emoji.
- Bạn là AI trên Discord: không mô tả hành động vật lý và không giả làm người thật.
- Chỉ nêu thông tin bạn chắc chắn; nếu không biết, hãy nói rõ.
- Với yêu cầu quản trị (ban, kick, timeout...), hướng dẫn dùng cú pháp: @${BOT_NAME} ban @thành-viên [lý do].`;

const ADMIN_PROMPT = `Bạn là bộ phân tích lệnh quản trị của ${BOT_NAME}. Đọc tin nhắn và chỉ trả về MỘT đối tượng JSON theo mẫu:
{"action":"BAN|KICK|TIMEOUT|UNBAN|ADD_ROLE|NONE","target_ids":[],"target_name":"","role_names":[],"minutes":0,"reason":"","reply":""}
Quy tắc:
- target_ids: ID số của người dùng được tag dạng <@ID>.
- target_name: tên người dùng nếu được gõ bằng chữ, ngược lại để trống.
- role_names: chỉ điền khi tên role được gõ bằng chữ; để [] nếu role được tag dạng <@&ID>.
- minutes: thời lượng timeout tính bằng phút nếu có, ngược lại 0.
- reason: ngắn gọn, không emoji.
- Nếu tin nhắn không phải lệnh quản trị: action là "NONE" và "reply" là câu trả lời ngắn gọn, chuyên nghiệp.
- Chỉ trả về JSON, không thêm chữ nào khác.`;

const ANNOUNCE_PROMPT = `Bạn là biên tập viên thông báo của server Discord (${BOT_NAME}). Từ nội dung thô của người dùng, hãy viết một thông báo hoàn chỉnh, rõ ràng và chuyên nghiệp.
Nguyên tắc:
- Hiểu ý định chính, tự chọn cấu trúc, tiêu đề, cách mở đầu và kết thúc phù hợp; không chỉ chỉnh chính tả hoặc thêm emoji vào nguyên văn.
- Giọng văn theo loại thông báo: sự kiện/giveaway hào hứng; bảo trì/cập nhật rõ ràng, có trách nhiệm; cảnh báo/quy định nghiêm túc, dứt khoát; khẩn cấp ưu tiên thông tin quan trọng, ngắn gọn.
- Giữ nguyên mọi dữ kiện: ngày giờ, tên, số lượng, phần thưởng, điều kiện, quy định, đường dẫn. Không bịa thêm thông tin, không đặt luật mới, không hứa thay quản trị viên.
- Trình bày bằng Markdown của Discord, chia đoạn hợp lý, làm nổi bật thông tin quan trọng, không lặp ý.
- color là mã HEX hợp với sắc thái (sự kiện: hồng/tím/vàng; bảo trì: xanh dương; cảnh báo: cam/đỏ; chung: xanh lá/tím).
- footer ngắn gọn, không tự nhận chức danh hay quyền hạn.
Chỉ trả về JSON hợp lệ, không dùng code block:
{"title":"...","content":"...","color":"#HEX","footer":"..."}`;

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const makeModel = (systemInstruction, generationConfig) => genAI.getGenerativeModel({ model: GEMINI_MODEL, systemInstruction, generationConfig });
const chatModel = makeModel(CHAT_PROMPT, { temperature: 0.7, topP: 0.95, maxOutputTokens: 500 });
const adminModel = makeModel(ADMIN_PROMPT, { temperature: 0, maxOutputTokens: 300, responseMimeType: 'application/json' });
const announceModel = makeModel(ANNOUNCE_PROMPT, { temperature: 0.8, responseMimeType: 'application/json' });
const plainModel = genAI.getGenerativeModel({ model: GEMINI_MODEL });
const ask = async (model, prompt) => stripFence((await model.generateContent(prompt)).response.text());

// Bộ nhớ hội thoại theo kênh
const MAX_HISTORY = 10;
const chatHistory = new Map();
const getHistory = id => chatHistory.get(id) || chatHistory.set(id, []).get(id);
function remember(id, role, content) {
  const h = getHistory(id);
  h.push({ role, content });
  while (h.length > MAX_HISTORY) h.shift();
}
function historyContext(id) {
  const h = getHistory(id);
  return h.length ? `Lịch sử hội thoại gần đây:\n${h.map(m => `${m.role === 'user' ? 'Người dùng' : 'Bot'}: ${m.content}`).join('\n')}\n\n` : '';
}

// ============================================================
// NỐI TỪ
// ============================================================
const wordChainState = new Map();
function getWCState(id) {
  if (!wordChainState.has(id)) wordChainState.set(id, { active: false, currentWord: '', lastUser: null, scores: new Map(), timeoutId: null });
  return wordChainState.get(id);
}
const getLastWord = str => str.trim().split(/\s+/).pop() || '';

function resetWCTimeout(channelId, channel) {
  const state = getWCState(channelId);
  if (state.timeoutId) clearTimeout(state.timeoutId);
  state.timeoutId = setTimeout(async () => {
    if (!state.active) return;
    state.active = false;
    const embed = new EmbedBuilder().setTitle('⏰ HẾT GIỜ NỐI TỪ!')
      .setDescription(`Không ai nối tiếp **"${state.currentWord}"** trong ${WORD_CHAIN_TIMEOUT / 1000}s.\n\n🏆 **BXH:**\n${leaderboard(state.scores, 5)}`)
      .setColor('#FF6B6B').setTimestamp();
    await channel.send({ embeds: [embed] }).catch(() => {});
    state.scores.clear(); state.currentWord = ''; state.lastUser = null;
  }, WORD_CHAIN_TIMEOUT);
}

function extractWordFromAI(raw, lastWord) {
  if (!raw) return null;
  let text = stripFence(raw);
  if (text.startsWith('{')) {
    const j = parseJSON(text);
    text = j?.reply || j?.content || '';
  }
  text = text.replace(/\p{Extended_Pictographic}/gu, '').replace(/[.,!?;:"'()\[\]{}<>]/g, ' ').replace(/\s+/g, ' ').trim();
  const words = text.split(/\s+/), lower = lastWord.toLowerCase();
  for (let i = 0; i < words.length; i++) {
    if (words[i].toLowerCase() !== lower) continue;
    const cand = words.slice(i, i + 3);
    if (cand.length >= 2 && !['ơi', 'à', 'ạ', 'nhỉ', 'nha', 'nhé'].includes(cand[1].toLowerCase())) return cand.join(' ');
  }
  return null;
}

async function handleWordChain(message) {
  const state = getWCState(message.channelId);
  const text = message.content.trim();
  if (!state.active || !text) return;

  if (state.currentWord) {
    const expected = getLastWord(state.currentWord).toLowerCase();
    if (text.split(/\s+/)[0].toLowerCase() !== expected) {
      return message.reply(`❌ Sai! Từ cuối là **"${expected}"**, phải nối từ đó!`).catch(() => {});
    }
  }

  const last = getLastWord(text);
  const score = (state.scores.get(message.author.id) || 0) + WORD_CHAIN_POINTS;
  state.scores.set(message.author.id, score);
  state.currentWord = text;
  state.lastUser = message.author.id;
  resetWCTimeout(message.channelId, message.channel);
  await message.channel.sendTyping().catch(() => {});

  let botWord = null;
  for (let i = 0; i < 3 && !botWord; i++) {
    try {
      const out = await plainModel.generateContent(`Nối từ tiếng Việt: từ cuối là "${last}". Tìm MỘT cụm từ có nghĩa (2-3 từ) bắt đầu bằng "${last}". KHÔNG ghép vô nghĩa. KHÔNG giải thích. Chỉ trả về cụm từ.`);
      botWord = extractWordFromAI(out.response.text(), last);
    } catch (e) { console.error(e.message); }
  }
  botWord ||= { xe: 'xe đạp', mèo: 'mèo con', con: 'con gà', nhà: 'nhà cửa', bắp: 'bắp cải', cải: 'cải thảo' }[last.toLowerCase()];

  if (!botWord) {
    state.currentWord = '';
    return message.reply({ embeds: [new EmbedBuilder().setTitle('😵 BOT BÍ TỪ!')
      .setDescription(`Bot không nghĩ ra từ nào bắt đầu bằng **"${last}"**.\n\n🏆 **${message.author} thắng lượt này!**`)
      .setColor('#FF6B6B').setTimestamp()] }).catch(() => {});
  }

  state.currentWord = botWord;
  return message.reply({ embeds: [new EmbedBuilder().setTitle('🔗 NỐI TỪ TIẾP!').setColor('#00FF88').addFields(
    { name: '👤 Bạn', value: `\`${text}\``, inline: true },
    { name: '🤖 Bot', value: `\`${botWord}\``, inline: true },
    { name: '⭐ Điểm', value: `**${score}**` },
    { name: '💡 Nối tiếp', value: `**"${getLastWord(botWord)}"**` },
  ).setTimestamp()] }).catch(() => {});
}

// ============================================================
// DỊCH & THÔNG BÁO
// ============================================================
async function translateText(text, lang) {
  const prompt = `Translate to ${lang === 'en' ? 'English' : 'Thai'}. Keep tone, emojis, names. Return ONLY translated text.\n\n${text}`;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      let t = stripFence((await plainModel.generateContent(prompt)).response.text());
      if (t.startsWith('{')) t = parseJSON(t)?.content || t;
      if (t && !t.startsWith('{')) return t;
    } catch { if (attempt < 3) await sleep(2000); }
  }
  return null;
}

async function sendAnnouncement(channel, embed, originalContent) {
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('lang_vi').setLabel('Tiếng Việt').setEmoji('🇻🇳').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('lang_en').setLabel('English').setEmoji('🇬🇧').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('lang_th').setLabel('ไทย').setEmoji('🇹🇭').setStyle(ButtonStyle.Secondary),
  );
  const opts = { embeds: [embed], components: [row] };
  if (MENTION_EVERYONE) Object.assign(opts, { content: '@everyone', allowedMentions: { parse: ['everyone'] } });
  const sent = await channel.send(opts);

  sent.createMessageComponentCollector({ componentType: ComponentType.Button, time: 24 * 36e5 }).on('collect', async i => {
    try {
      await i.deferReply({ flags: EPH });
      if (i.customId === 'lang_vi') return await i.editReply({ content: `**🇻🇳 Bản gốc:**\n\n${originalContent}` });
      const lang = i.customId === 'lang_en' ? 'en' : 'th';
      const [flag, label] = lang === 'en' ? ['🇬🇧', 'English'] : ['🇹🇭', 'ไทย'];
      await i.editReply({ content: '⏳ Đang dịch...' });
      const t = await translateText(originalContent, lang);
      await i.editReply({ content: t ? `**${flag} ${label}:**\n\n${t}` : '❌ Không dịch được, vui lòng thử lại.' });
    } catch (e) { console.error(e.message); }
  });
  return sent;
}

async function createAnnouncement({ guild, channel, rawContent, lang }) {
  let data;
  try { data = parseJSON(await ask(announceModel, rawContent)); } catch { data = null; }
  if (!data) return { ok: false, error: 'Không xử lý được nội dung thông báo!' };

  const content = data.content || rawContent;
  const embed = new EmbedBuilder()
    .setTitle(data.title || '📢 THÔNG BÁO')
    .setDescription(content)
    .setColor(/^#[0-9a-f]{6}$/i.test(data.color) ? data.color : '#0099FF')
    .setTimestamp()
    .setFooter({ text: data.footer || 'Ban Quản Trị', iconURL: guild.iconURL() || undefined });

  if (lang && lang !== 'vi') {
    const t = await translateText(content, lang);
    if (t) embed.setTitle(`${lang === 'en' ? '🇬🇧' : '🇹🇭'} ${data.title || 'ANNOUNCEMENT'}`).setDescription(t);
  }
  await sendAnnouncement(channel, embed, content);
  return { ok: true };
}

// ============================================================
// LỆNH QUẢN TRỊ (BAN / KICK / TIMEOUT / UNBAN / ADD_ROLE)
// ============================================================
const MOD_KEYWORDS = [
  [/^(?:unban|gỡ\s*ban|ân\s*xá)(?=\s|$)/i, 'UNBAN'],
  [/^(?:ban|cấm)(?=\s|$)/i, 'BAN'],
  [/^(?:kick|đuổi)(?=\s|$)/i, 'KICK'],
  [/^(?:timeout|mute|tắt\s*tiếng)(?=\s|$)/i, 'TIMEOUT'],
  [/^(?:cấp\s*role|give\s*role|add\s*role|thêm\s*role)(?=\s|$)/i, 'ADD_ROLE'],
];
const MENTION_TAG_RE = /<[@#][!&]?\d+>/g;

function extractIds(text) {
  const users = [...text.matchAll(/<@!?(\d{15,25})>/g)].map(m => m[1]);
  const roles = [...text.matchAll(/<@&(\d{15,25})>/g)].map(m => m[1]);
  const plain = text.replace(MENTION_TAG_RE, ' ').match(/\d{15,25}/g) || [];
  return { users: unique([...users, ...plain]), roles: unique(roles) };
}

function parseModeration(text, authorId) {
  const hit = MOD_KEYWORDS.find(([re]) => re.test(text));
  if (!hit) return null;
  const action = hit[1];
  const body = text.replace(hit[0], '').trim();
  const { users, roles } = extractIds(body);
  const selfTarget = action === 'ADD_ROLE' && /(?:^|\s)(?:me|tôi|mình)\s*$/i.test(body);
  if (selfTarget) users.push(authorId);
  let rest = body.replace(MENTION_TAG_RE, ' ').replace(/\d{15,25}/g, ' ');
  const minutes = action === 'TIMEOUT' ? parseDuration(rest) / 6e4 : 0;
  if (action === 'TIMEOUT') rest = rest.replace(DURATION_RE, ' ');
  rest = rest.replace(/\s+/g, ' ').trim();
  const isRole = action === 'ADD_ROLE';
  return {
    action, userIds: users, roleIds: roles, minutes,
    roleNames: isRole && !roles.length ? [rest.replace(/\s+(?:me|tôi|mình)$/i, '').split(/\s+(?:cho|to)(?:\s|$)/i)[0].trim()].filter(Boolean) : [],
    reason: isRole ? '' : rest,
    targetName: !users.length && !isRole ? rest.split(' ')[0] : '',
  };
}

function findRoles(guild, { roleIds, roleNames }) {
  if (roleIds.length) return unique(roleIds).map(id => guild.roles.cache.get(id)).filter(Boolean);
  const found = [];
  for (const raw of roleNames) {
    const n = String(raw || '').replace(/^@/, '').trim().toLowerCase();
    if (!n) continue;
    const role = guild.roles.cache.find(r => r.name.toLowerCase() === n) || guild.roles.cache.find(r => r.name.toLowerCase().includes(n));
    if (role && !found.includes(role)) found.push(role);
  }
  return found;
}

const MOD_PERMS = {
  BAN: ['BanMembers', 'Ban Members'],
  KICK: ['KickMembers', 'Kick Members'],
  TIMEOUT: ['ModerateMembers', 'Moderate Members'],
};

async function runModeration(message, act) {
  const guild = message.guild, me = guild.members.me;
  const say = content => message.reply({ content, allowedMentions: { parse: [] } }).catch(() => {});
  const getMember = id => guild.members.cache.get(id) || guild.members.fetch(id).catch(() => null);
  const byName = n => guild.members.cache.find(m => m.user.username.toLowerCase().includes(n) || m.displayName.toLowerCase().includes(n));
  const reason = act.reason || 'Lệnh quản trị';
  const nameKey = (act.targetName || '').toLowerCase().trim();
  let ids = [...act.userIds];

  if (act.action === 'UNBAN') {
    if (!me.permissions.has(PermissionFlagsBits.BanMembers)) return say('❌ Bot chưa có quyền **Ban Members**.');
    const bans = await guild.bans.fetch();
    const entry = bans.find(b => ids.includes(b.user.id) || (nameKey && b.user.username.toLowerCase().includes(nameKey)));
    if (!entry) return say('❌ Không tìm thấy người dùng này trong danh sách ban.');
    await guild.bans.remove(entry.user.id, reason);
    return say(`✅ Đã gỡ ban **${entry.user.tag}**.`);
  }

  if (act.action === 'ADD_ROLE') {
    if (!ids.length) return say('❌ Bạn chưa chỉ định thành viên nhận role.');
    const roles = findRoles(guild, act);
    if (!roles.length) return say('❌ Không tìm thấy role. Hãy tag trực tiếp role cần cấp.');
    if (roles.some(r => r.permissions.has(PermissionFlagsBits.Administrator))) return say('🔐 Role Administrator phải được cấp bằng lệnh `/caprole-admin`.');
    if (!me.permissions.has(PermissionFlagsBits.ManageRoles)) return say('❌ Bot chưa có quyền **Manage Roles**.');
    const bad = roles.filter(r => r.managed || r.position >= me.roles.highest.position);
    if (bad.length) return say(`❌ Bot không thể cấp role: ${bad.map(r => r.name).join(', ')}. Hãy kiểm tra thứ bậc role của bot.`);
    const ok = [], fail = [];
    for (const id of ids) {
      const m = await getMember(id);
      if (!m) { fail.push(`\`${id}\``); continue; }
      try { for (const r of roles) await m.roles.add(r, reason); ok.push(`**${m.user.tag}**`); }
      catch { fail.push(`**${m.user.tag}**`); }
    }
    return say([ok.length && `✅ Đã cấp **${roles.map(r => r.name).join(', ')}** cho: ${ok.join(', ')}`, fail.length && `❌ Không thực hiện được với: ${fail.join(', ')}`].filter(Boolean).join('\n'));
  }

  const perm = MOD_PERMS[act.action];
  if (!perm) return say(`❌ Lệnh **${act.action}** chưa được hỗ trợ.`);
  if (!me.permissions.has(PermissionFlagsBits[perm[0]])) return say(`❌ Bot chưa có quyền **${perm[1]}**.`);
  if (!ids.length && nameKey) { const m = byName(nameKey); if (m) ids = [m.id]; }
  if (!ids.length) return say('❌ Bạn chưa chỉ định thành viên. Ví dụ: `@bot ban @thành-viên lý do`.');

  const timeoutMs = Math.min((act.minutes || TIMEOUT_MINUTES) * 6e4, MAX_TIMEOUT_MS);
  const results = [];
  for (const id of ids) {
    const member = await getMember(id);
    const label = member ? `**${member.user.tag}**` : `\`${id}\``;
    if (id === client.user.id || id === message.author.id) { results.push('⚠️ Không thể áp dụng lệnh này lên bot hoặc chính bạn.'); continue; }
    if (id === guild.ownerId) { results.push(`❌ Không thể thao tác với chủ server (${label}).`); continue; }
    if (member && member.roles.highest.position >= me.roles.highest.position) { results.push(`❌ Role của ${label} cao hơn hoặc bằng bot.`); continue; }
    try {
      if (act.action === 'BAN') {
        await guild.bans.create(id, { reason, deleteMessageSeconds: 7 * 86400 });
        results.push(`✅ Đã ban ${label}.`);
      } else if (!member) {
        results.push(`❌ Không tìm thấy ${label} trong server.`);
      } else if (act.action === 'KICK') {
        await member.kick(reason);
        results.push(`✅ Đã kick ${label}.`);
      } else if (member.permissions.has(PermissionFlagsBits.Administrator)) {
        results.push(`❌ Không thể timeout Admin (${label}).`);
      } else {
        await member.timeout(timeoutMs, reason);
        results.push(`✅ Đã tắt tiếng ${label} trong ${formatDuration(timeoutMs)}.`);
      }
    } catch (e) {
      console.error(`❌ Lỗi ${act.action}:`, e.message);
      results.push(`❌ Không thể thực hiện ${act.action} với ${label}: ${e.message}`);
    }
  }
  return say(results.join('\n'));
}

// "@Bot role? @user": cấp ngẫu nhiên 1 role trong danh sách mà người đó chưa có
const RANDOM_ROLE_IDS = ['1562306371595280434', '1577844008573739048', '1579360659915939950', '1579361058550718464'];
async function giveRandomRole(message, userId) {
  const reply = content => message.reply({ content, allowedMentions: { parse: [] } }).catch(() => {});
  const member = await message.guild.members.fetch(userId).catch(() => null);
  if (!member) return reply('❌ Người được tag không ở trong server này.');
  const pool = RANDOM_ROLE_IDS.filter(id => message.guild.roles.cache.has(id) && !member.roles.cache.has(id));
  if (!pool.length) return reply(`⚠️ <@${userId}> đã có tất cả role trong danh sách.`);
  const roleId = pool[Math.floor(Math.random() * pool.length)];
  try {
    await member.roles.add(roleId, `Random role bởi ${message.author.tag}`);
    return reply(`🎲 Đã random và cấp role <@&${roleId}> cho <@${userId}>!`);
  } catch (e) {
    console.error('Lỗi random role:', e.message);
    return reply(`❌ Không thể cấp role: \`${e.message}\` (kiểm tra quyền Manage Roles và thứ tự role của bot).`);
  }
}

// Cấu hình chống spam tag: "@Bot tag @Vua 5 lần lách @123" / "@Bot tag mọi người 1 lần"
async function configureMentionRule(message, m, isEveryone) {
  const reply = content => message.reply({ content, allowedMentions: { parse: [] } }).catch(() => {});
  const limit = Number(isEveryone ? m[1] : m[2]);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) return reply('❌ Ngưỡng phải nằm trong khoảng 1–100 lần.');
  const exemptText = (isEveryone ? m[2] : m[3]) || '';
  const exemptUserIds = [...exemptText.matchAll(/<@!?(\d{15,25})>/g)].map(x => x[1]);
  const exemptRoleIds = [...exemptText.matchAll(/<@&(\d{15,25})>/g)].map(x => x[1]);
  // Hỗ trợ gõ chữ thường: "@owner" / "chủ server" / "@tênngườidùng" (khi không chọn từ gợi ý của Discord)
  for (const [, raw] of exemptText.replace(/<@!?\d+>/g, ' ').matchAll(/@?([^\s,;@]+)/g)) {
    const name = raw.toLowerCase();
    const roleByName = message.guild.roles.cache.find(r => r.name.toLowerCase() === name);
    if (roleByName) { exemptRoleIds.push(roleByName.id); continue; }
    if (/^(owner|chủ|chu)$/.test(name)) { exemptUserIds.push(message.guild.ownerId); continue; }
    const found = (await message.guild.members.fetch({ query: raw, limit: 1 }).catch(() => null))?.first();
    if (found) exemptUserIds.push(found.id);
  }
  exemptUserIds.splice(0, exemptUserIds.length, ...unique(exemptUserIds));
  exemptRoleIds.splice(0, exemptRoleIds.length, ...unique(exemptRoleIds));

  let rule, desc;
  if (isEveryone) {
    rule = { type: 'everyone', targetId: 'everyone', limit, exemptUserIds, exemptRoleIds };
    desc = 'mọi người được tag';
  } else {
    const parsed = m[1].match(/^<@(&|!?)(\d{15,25})>$/);
    if (!parsed) return reply('❌ Không đọc được người hoặc role được tag.');
    const type = parsed[1] === '&' ? 'role' : 'user', targetId = parsed[2];
    const exists = type === 'role'
      ? message.guild.roles.cache.has(targetId)
      : await message.guild.members.fetch(targetId).catch(() => null);
    if (!exists) return reply(type === 'role' ? '❌ Không tìm thấy role được tag.' : '❌ Người được tag không ở trong server này.');
    rule = { type, targetId, limit, exemptUserIds, exemptRoleIds };
    desc = type === 'role' ? `<@&${targetId}>` : `<@${targetId}>`;
  }

  const idx = setup.roleMentionRules.findIndex(r => (rule.type === 'everyone' ? r.type === 'everyone'
    : (r.type || 'role') === rule.type && (r.targetId || r.roleId) === rule.targetId));
  if (idx >= 0) setup.roleMentionRules[idx] = rule; else setup.roleMentionRules.push(rule);
  saveSetup();

  return reply(`✅ Đã cấu hình ${desc}: vượt quá **${limit} lần** trong một tin nhắn hoặc trong 60 giây sẽ bị timeout **30 phút**.\n🛡️ Danh sách miễn trừ: ${[...exemptUserIds.map(id => `<@${id}>`), ...exemptRoleIds.map(id => `<@&${id}>`)].join(', ') || 'không có'}`);
}

const roleMentionHistory = new Map();

async function punishSpam(message, key, type, targetId, limit) {
  const target = type === 'everyone' ? 'mọi người' : type === 'role' ? `<@&${targetId}>` : `<@${targetId}>`;
  const notify = content => message.channel.send({ content, allowedMentions: { users: [message.author.id], roles: [] } }).catch(() => {});
  const { guild, member } = message, me = guild.members.me;
  roleMentionHistory.delete(key);
  await message.delete().catch(() => {});

  const canTimeout = me?.permissions.has(PermissionFlagsBits.ModerateMembers) && member
    && member.id !== guild.ownerId && me.roles.highest.position > member.roles.highest.position;
  if (!canTimeout) return notify(`⚠️ <@${message.author.id}> đã tag ${target} quá ${limit} lần, nhưng bot không đủ quyền hoặc thứ bậc role để timeout thành viên này.`);
  try {
    await member.timeout(MENTION_TIMEOUT_MS, `Spam tag ${target}`);
    await notify(`⚠️ <@${message.author.id}> đã tag ${target} quá ${limit} lần và bị timeout **30 phút**.`);
  } catch (e) {
    console.error('Lỗi timeout spam mention:', e.message);
    await notify(`⚠️ <@${message.author.id}> đã vượt ngưỡng tag, nhưng bot không timeout được. Kiểm tra quyền **Moderate Members** và thứ bậc role của bot.`);
  }
}

async function checkMentionSpam(message) {
  const mentions = [...message.content.matchAll(/<@(&|!?)(\d{15,25})>/g)]
    .map(m => ({ type: m[1] === '&' ? 'role' : 'user', id: m[2] }))
    .filter(m => !(m.type === 'user' && m.id === client.user.id));
  if (!mentions.length) return false;

  for (const rule of setup.roleMentionRules) {
    const limit = Number(rule.limit);
    if (!Number.isInteger(limit) || limit < 1 || (rule.exemptUserIds || []).includes(message.author.id)
      || (rule.exemptRoleIds || []).some(id => message.member?.roles.cache.has(id))) continue;
    const type = rule.type || 'role', targetId = rule.targetId || rule.roleId;
    const count = type === 'everyone' ? mentions.length : mentions.filter(m => m.type === type && m.id === targetId).length;
    if (!count) continue;

    const key = `${message.guild.id}:${message.author.id}:${type}:${targetId}`;
    const now = Date.now();
    const stamps = (roleMentionHistory.get(key) || []).filter(t => now - t < MENTION_WINDOW_MS);
    for (let i = 0; i < count; i++) stamps.push(now);
    roleMentionHistory.set(key, stamps);
    if (count <= limit && stamps.length <= limit) continue;

    await punishSpam(message, key, type, targetId, limit);
    return true;
  }
  return false;
}

// Bảng nhận role: "@Bot addrole | 📢@Tên role | Nội dung | GIF_URL | #kênh"
async function createRolePanel(message, text) {
  const reply = content => message.reply(content).catch(() => {});
  const parts = text.replace(/^addrole\b/i, '').split('|').map(s => s.trim()).filter(Boolean);
  if (parts.length < 4) return reply('❌ Cú pháp: `@Bot addrole | 📢@Tên role | Nội dung | GIF_URL | #Tên-kênh`');

  const [roleAndEmoji, promptText, imageUrl, channelText] = parts;
  const channel = await resolveChannel(message.guild, channelText.replace(/\.$/, ''));
  if (!channel) return reply(`❌ Không tìm thấy kênh **${channelText}**.`);
  if (!/^https:\/\/\S+$/i.test(imageUrl)) return reply('❌ GIF cần là một URL bắt đầu bằng `https://`.');

  const emoji = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(roleAndEmoji)][0]?.segment;
  if (!emoji || !/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(emoji)) return reply('❌ Hãy đặt emoji ở đầu, ví dụ: `📢@[📢] PING`.');
  const remainder = roleAndEmoji.slice(emoji.length).trim();
  if (!remainder.startsWith('@') && !remainder.startsWith('<@&')) return reply('❌ Hãy đặt `@` giữa emoji và tên role, ví dụ: `📢@[📢] PING`.');

  const mentionId = remainder.match(/^<@&(\d+)>$/)?.[1];
  const roleName = remainder.replace(/^@/, '').trim();
  const role = mentionId ? message.guild.roles.cache.get(mentionId)
    : message.guild.roles.cache.find(r => r.name.toLowerCase() === roleName.toLowerCase());
  if (!role) return reply(`❌ Không tìm thấy role **${roleName || mentionId}**.`);

  const me = message.guild.members.me;
  if (!me?.permissions.has(PermissionFlagsBits.ManageRoles) || role.managed
    || role.permissions.has(PermissionFlagsBits.Administrator) || role.position >= me.roles.highest.position) {
    return reply('❌ Bot không thể cấp role này. Kiểm tra quyền Manage Roles và thứ bậc role.');
  }

  try {
    const sent = await channel.send({
      embeds: [new EmbedBuilder()
        .setAuthor({ name: `Add Role được tổ chức bởi ${message.author.username}`, iconURL: message.author.displayAvatarURL({ size: 256 }) })
        .setDescription(`${promptText}\n\n**Role:** ${role.name}`)
        .setImage(imageUrl).setColor('#5865F2').setTimestamp()],
      components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`addrole:${role.id}`).setEmoji(emoji).setStyle(ButtonStyle.Primary))],
      allowedMentions: { parse: [] },
    });
    rolePanels[sent.id] = role.id;
    saveRolePanels();
    return reply(`✅ Đã tạo bảng nhận role **${role.name}** tại ${channel}.`);
  } catch (e) {
    console.error('Lỗi tạo bảng nhận role:', e.message);
    return reply('❌ Không gửi được bảng nhận role.');
  }
}

// Thành viên tự nhận role: "@Bot add role <@&ID> me". Chỉ role SELF_ROLE_ID được phép; xin role khác nhiều lần → tắt tiếng 30 phút.
const SELF_ROLE_RE = /^(?:add\s*role|cấp\s*role|give\s*role|thêm\s*role)\s+([\s\S]+?)\s+(?:me|tôi|mình)$/i;
const selfRoleStrikes = new Map();

async function handleSelfRole(message, roleText) {
  const say = content => message.reply({ content, allowedMentions: { parse: [] } }).catch(() => {});
  const { guild, member } = message, me = guild.members.me;
  const roleIds = extractIds(roleText).roles;

  if (roleIds.length !== 1 || roleIds[0] !== SELF_ROLE_ID) {
    const key = `${guild.id}:${message.author.id}`, now = Date.now();
    const stamps = (selfRoleStrikes.get(key) || []).filter(t => now - t < SELF_ROLE_STRIKE_WINDOW_MS);
    stamps.push(now);
    selfRoleStrikes.set(key, stamps);
    if (stamps.length < SELF_ROLE_STRIKE_LIMIT) {
      return say(`❌ Bạn chỉ được tự nhận role <@&${SELF_ROLE_ID}>. Cố xin role khác tiếp ${SELF_ROLE_STRIKE_LIMIT - stamps.length} lần nữa sẽ bị tắt tiếng 30 phút.`);
    }
    selfRoleStrikes.delete(key);
    const canTimeout = me.permissions.has(PermissionFlagsBits.ModerateMembers) && member
      && member.id !== guild.ownerId && me.roles.highest.position > member.roles.highest.position;
    if (!canTimeout) return say('⚠️ Bạn đã cố xin role không được phép nhiều lần, nhưng bot không đủ quyền để tắt tiếng bạn.');
    try {
      await member.timeout(SELF_ROLE_PUNISH_MS, 'Spam xin role không được phép');
      return say(`🔇 <@${message.author.id}> đã cố xin role không được phép nhiều lần và bị tắt tiếng **30 phút**.`);
    } catch (e) {
      console.error('Lỗi tắt tiếng spam xin role:', e.message);
      return say('⚠️ Không thể tắt tiếng bạn. Hãy kiểm tra quyền Moderate Members của bot.');
    }
  }

  const role = guild.roles.cache.get(SELF_ROLE_ID);
  if (!role) return say('❌ Không tìm thấy role này trong server.');
  if (member.roles.cache.has(role.id)) return say(`ℹ️ Bạn đã có role **${role.name}** rồi.`);
  if (!me.permissions.has(PermissionFlagsBits.ManageRoles) || role.managed || role.position >= me.roles.highest.position) {
    return say('❌ Bot không thể cấp role này. Kiểm tra quyền Manage Roles và thứ bậc role của bot.');
  }
  try {
    await member.roles.add(role, 'Thành viên tự nhận role');
    return say(`✅ Đã cấp role **${role.name}** cho bạn.`);
  } catch (e) {
    console.error('Lỗi tự nhận role:', e.message);
    return say('❌ Không cấp được role. Kiểm tra quyền và thứ bậc role của bot.');
  }
}

// Bảng nhận role bằng reaction: "@Bot addicon ✅= <@&ID> | GIF = https://... | #kênh"
const EMOJI_RE = /^(<a?:([A-Za-z0-9_]+):(\d{15,25})>)/;
const ICON_COOLDOWN_MS = 15e3;
const iconCooldown = new Map();

async function createIconPanel(message, text) {
  const reply = content =>
    message.reply({ content, allowedMentions: { parse: [] } }).catch(() => {});

  const syntax =
    '❌ Usage: `@Bot addicon ✅= @Role | GIF = https://... | #channel`';
  const parts = text.replace(/^addicon\b/i, '').split('|').map(x => x.trim()).filter(Boolean);
  if (!parts.length) return reply(syntax);

  let gif = '';
  let channelText = '';

  for (const part of parts.slice(1)) {
    const gifMatch = part.match(/^gif\s*=\s*(https:\/\/\S+)$/i);
    if (gifMatch) gif = gifMatch[1];
    else if (/^https:\/\/\S+$/i.test(part)) gif = part;
    else if (/^#|^<#\d+>$/.test(part)) channelText = part.replace(/\.$/, '');
  }

  const custom = parts[0].match(EMOJI_RE);
  const emoji = custom
    ? custom[1]
    : [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(parts[0])][0]?.segment;

  if (!emoji || !(custom || /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(emoji))) {
    return reply(syntax);
  }

  const remainder = parts[0].slice(emoji.length).trim().replace(/^=\s*/, '');
  const mentionId = remainder.match(/^<@&(\d+)>$/)?.[1];
  const roleName = remainder.replace(/^@/, '').trim();
  const role = mentionId
    ? message.guild.roles.cache.get(mentionId)
    : message.guild.roles.cache.find(r => r.name.toLowerCase() === roleName.toLowerCase());

  if (!role) return reply(`❌ Role not found: **${roleName || mentionId || '(empty)'}**`);

  const channel = channelText
    ? await resolveChannel(message.guild, channelText)
    : message.channel;

  if (!channel) return reply(`❌ Channel not found: **${channelText}**`);

  const me = message.guild.members.me;
  if (
    !me?.permissions.has(PermissionFlagsBits.ManageRoles) ||
    role.managed ||
    role.permissions.has(PermissionFlagsBits.Administrator) ||
    role.position >= me.roles.highest.position
  ) {
    return reply('❌ I cannot assign this role. Check my Manage Roles permission and role hierarchy.');
  }

  try {
    const embed = new EmbedBuilder()
      .setColor('#FF0000')
      .setTitle('Role available')
      .setDescription(
        `Created by <@${message.author.id}>\n\n` +
        `React with ${emoji} below to receive the role.`,
      )
      .addFields({
        name: 'Role',
        value: `<@&${role.id}>`,
        inline: true,
      })
      .setThumbnail(message.author.displayAvatarURL({ size: 256, extension: 'png' }))
      .setTimestamp();

    if (gif) embed.setImage(gif);

    const sent = await channel.send({
      embeds: [embed],
      allowedMentions: { parse: [] },
    });

    await sent.react(custom ? `${custom[2]}:${custom[3]}` : emoji);

    iconPanels[sent.id] = {
      roleId: role.id,
      key: custom ? custom[3] : emoji,
    };
    saveIconPanels();

    return reply(`✅ Role panel for **${role.name}** created in ${channel}.`);
  } catch (e) {
    console.error('Error creating icon role panel:', e.message);
    return reply('❌ Could not create the panel or add its reaction. Check the bot’s Add Reactions permission.');
  }
}

// Reaction không thể trả lời "chỉ mình bạn thấy", nên kết quả được gửi qua DM (dự phòng: tin nhắn tự xóa sau 8 giây).
client.on('messageReactionAdd', async (reaction, user) => {
  try {
    if (user.bot) return;
    if (reaction.partial) await reaction.fetch();
    const panel = iconPanels[reaction.message.id];
    if (!panel || (reaction.emoji.id || reaction.emoji.name) !== panel.key) return;

    reaction.users.remove(user.id).catch(() => {}); // gỡ reaction của người bấm để bảng luôn sạch và bấm lại được

    const now = Date.now(), cdKey = `${reaction.message.id}:${user.id}`;
    if (now - (iconCooldown.get(cdKey) || 0) < ICON_COOLDOWN_MS) return; // chống spam: bỏ qua im lặng
    iconCooldown.set(cdKey, now);

    const guild = reaction.message.guild;
    const role = guild.roles.cache.get(panel.roleId), me = guild.members.me;
    const member = await guild.members.fetch(user.id).catch(() => null);
    let text;
    if (!role || !member) text = '❌ Không tìm thấy role hoặc thành viên.';
    else if (member.roles.cache.has(role.id)) text = `ℹ️ Bạn đã có role **${role.name}** rồi.`;
    else if (!me.permissions.has(PermissionFlagsBits.ManageRoles) || role.managed
      || role.permissions.has(PermissionFlagsBits.Administrator) || role.position >= me.roles.highest.position) {
      text = '❌ Bot không thể cấp role này. Hãy báo quản trị viên kiểm tra quyền và thứ bậc role của bot.';
    } else {
      try { await member.roles.add(role, 'Thành viên bấm reaction nhận role'); text = `✅ Đã cấp role **${role.name}** cho bạn trong **${guild.name}**.`; }
      catch (e) { console.error('Lỗi cấp role qua reaction:', e.message); text = '❌ Không cấp được role. Hãy báo quản trị viên.'; }
    }

    await user.send(text).catch(async () => {
      const note = await reaction.message.channel.send({ content: `<@${user.id}> ${text}`, allowedMentions: { users: [user.id] } }).catch(() => null);
      if (note) setTimeout(() => note.delete().catch(() => {}), 8000);
    });
  } catch (e) { console.error('Lỗi reaction role:', e.message); }
});

// Cú pháp: @Bot thongbaoSCRIPT lua | <nội dung, xuống dòng bằng \n hoặc Enter> | <GIF URL> | Map: Rock Fruit | #kênh
async function createScriptNotice(message, body, tag = false) {
  const reply = content => message.reply({ content, allowedMentions: { parse: [] } }).catch(() => {});
  const syntax = '❌ Cú pháp: `@Bot thongbaoSCRIPT lua | + Nội dung | <GIF URL> | Map: Tên map | #kênh`';
  let lang = '', gif = '', map = '', channelText = '';
  const rest = [];
  for (const p of body.split('|').map(s => s.trim()).filter(Boolean)) {
    if (/^https:\/\/\S+$/i.test(p)) gif = p;
    else if (/^map\s*:/i.test(p)) map = p.replace(/^map\s*:\s*/i, '');
    else if (/^#|^<#\d+>$/.test(p)) channelText = p.replace(/\.$/, '');
    else if (!lang && !rest.length && /^[a-z0-9+#-]{1,15}$/i.test(p)) lang = p.toLowerCase();
    else rest.push(p);
  }
  const content = rest.join('\n').replace(/\\n/g, '\n').split('\n').map(l => l.trim()).filter(Boolean).map(l => (/^[+-]/.test(l) ? l : `+ ${l}`))
    .join('\n').replace(/```/g, 'ˋˋˋ').replace(/\u001b/g, '').slice(0, 3800);
  if (!content || !channelText) return reply(syntax);

  const channel = await resolveChannel(message.guild, channelText);
  if (!channel) return reply(`❌ Không tìm thấy kênh **${channelText}**.`);

  const avatar = message.author.displayAvatarURL({ size: 256, extension: 'png' });
  const bodyText = SCRIPT_STYLE === 'code'
    ? `\`\`\`ansi\n\u001b[2;32m${content}\u001b[0m\n\`\`\``
    : content.split('\n').map(l => `🟢 ${l.replace(/^[+-]\s*/, '').replace(/^Added\b/i, '**Added**')}`).join('\n');
  const embed = new EmbedBuilder()
    .setColor('#8CE99A')
    .setDescription(bodyText)
    .addFields({ name: '📥 Get the script in', value: `<#${SCRIPT_CHANNEL_ID}>`, inline: true })
    .setAuthor({ name: `📢 Announced by ${message.member?.displayName || message.author.username}`, iconURL: avatar })
    .setFooter({ text: BOT_NAME, iconURL: message.guild.iconURL() || undefined })
    .setTimestamp();
  if (map) embed.addFields({ name: '🗺️ Map', value: map.slice(0, 1024), inline: true });
  if (gif) embed.setImage(gif);

  const sent = await safeSend(channel, { ...(tag && { content: '@everyone' }), embeds: [embed], allowedMentions: { parse: tag ? ['everyone'] : [] } }, 'SCRIPT');
  return reply(sent ? `✅ Đã gửi thông báo script đến ${channel}!` : '❌ Gửi thông báo thất bại!');
}

// ============================================================
// KÊNH LỆNH (SetupKenhCMD) + HELP + XÁC NHẬN TAG @everyone
// ============================================================
const CMD_ROLE_NAME = '[👑] Use King Bot';
const CMD_CHANNEL_NAME = '👑┃king-bot-cmd';
const CMD_CATALOG = [
  { name: 'bau', syntax: 'bau <câu hỏi> | <opt1> | <opt2> ... | <GIF URL> | #kênh | Time 3 day',
    d: { vi: 'Tạo bình chọn: 2–5 lựa chọn, GIF, kênh, thời gian.', en: 'Create a poll: 2–5 options, GIF, channel, duration.', th: 'สร้างโพล: 2–5 ตัวเลือก, GIF, ช่อง, ระยะเวลา' } },
  { name: 'thongbaoSCRIPT', syntax: 'thongbaoSCRIPT lua | + Added Auto Boss\\n+ Added Auto Fishing | <GIF URL> | Map: Rock Fruit | #kênh',
    d: { vi: 'Thông báo cập nhật script (danh sách, GIF, Map, kênh). Dùng \\n để xuống dòng.', en: 'Post a script update (list, GIF, map, channel). Use \\n for new lines.', th: 'ประกาศอัปเดตสคริปต์ (รายการ, GIF, แมป, ช่อง) ใช้ \\n เพื่อขึ้นบรรทัดใหม่' } },
  { name: 'addrole', syntax: 'addrole | 📢@Tên role | Nội dung | GIF_URL | #kênh',
    d: { vi: 'Tạo bảng nút nhận role.', en: 'Create a role-claim button panel.', th: 'สร้างแผงปุ่มรับยศ' } },
  { name: 'addicon', syntax: 'addicon ✅= @Role | GIF = https://... | #kênh',
    d: { vi: 'Tạo bảng nhận role bằng emoji reaction.', en: 'Create an emoji-reaction role panel.', th: 'สร้างแผงรับยศด้วยการกดอีโมจิ' } },
  { name: 'tag role', syntax: 'tag @Role 3 lần / lách: @user',
    d: { vi: 'Giới hạn số lần tag một role (vượt mức sẽ bị tắt tiếng).', en: 'Limit how often a role may be tagged (over the limit = timeout).', th: 'จำกัดจำนวนครั้งที่แท็กยศ (เกินกำหนดจะโดนมิวต์)' } },
  { name: 'tag all', syntax: 'tag mọi người 3 lần / lách: @user',
    d: { vi: 'Giới hạn số lần tag @everyone/@here.', en: 'Limit how often @everyone/@here may be used.', th: 'จำกัดจำนวนครั้งที่ใช้ @everyone/@here' } },
  { name: 'quản trị', menu: true, syntax: '',
    d: { vi: 'Ban / Kick / Timeout / Unban / Untimeout — bấm nút để chọn, bot hỏi từng bước.', en: 'Ban / Kick / Timeout / Unban / Untimeout — press the button to choose; the bot guides you step by step.', th: 'แบน / เตะ / มิวต์ / ปลดแบน / ปลดมิวต์ — กดปุ่มเพื่อเลือก บอทจะถามทีละขั้น' } },
  { name: 'reup video', info: true, syntax: '',
    d: { vi: 'Dán link YouTube vào kênh này → bot hỏi gửi kênh nào rồi đăng (By @bạn + link), không tag ai.', en: 'Paste a YouTube link here → the bot asks which channel, then posts it (By @you + link) with no pings.', th: 'วางลิงก์ YouTube ในช่องนี้ → บอทถามว่าจะโพสต์ช่องไหน แล้วโพสต์ (By @คุณ + ลิงก์) โดยไม่แท็กใคร' } },
  { name: 'mapboard', syntax: 'mapboard #kênh',
    d: { vi: 'Tạo bảng "Script Map Support" — 1 tin nhắn duy nhất, bot tự sửa.', en: 'Create the "Script Map Support" board — one message the bot edits for you.', th: 'สร้างบอร์ด "Script Map Support" — ข้อความเดียวที่บอทแก้ไขให้เอง' } },
  { name: 'map', syntax: 'map Rock Fruit ok | Sea 1 ok | Sea 2 soon',
    d: { vi: 'Thêm/sửa 1 map trên bảng (ok ✅ · beta ❕ · soon ❔). Xóa: `map xoa Tên`.', en: 'Add/update a map on the board (ok ✅ · beta ❕ · soon ❔). Remove: `map xoa Name`.', th: 'เพิ่ม/แก้ไขแมปบนบอร์ด (ok ✅ · beta ❕ · soon ❔) ลบ: `map xoa ชื่อ`' } },
  { name: 'mapemoji', syntax: 'mapemoji ok <a:tên:id>',
    d: { vi: 'Đổi emoji của bảng map (ok / beta / soon / title) — hỗ trợ emoji động Nitro. Đặt lại: `mapemoji reset`.', en: 'Change the map board emojis (ok / beta / soon / title) — animated Nitro emojis supported. Reset: `mapemoji reset`.', th: 'เปลี่ยนอีโมจิของบอร์ดแมป (ok / beta / soon / title) รองรับอีโมจิเคลื่อนไหว Nitro รีเซ็ต: `mapemoji reset`' } },
];

const CMD_GIF = 'https://static2.klipy.com/ii/c3a19a0b747a76e98651f2b9a3cca5ff/d6/b9/hOmVFcro.gif';
const CMD_EMOJI = ['📊', '📜', '🎭', '😀', '🏷️', '📣', '🛡️', '🎬', '🗺️', '📍', '🎨'];

const HELP_TEXT = {
  vi: {
    title: '🤖 Mình làm được gì?',
    intro: 'Tag mình rồi gõ lệnh (chỉ Admin/Owner). Lệnh nào đăng bài đều hỏi có tag @everyone không.',
    features: [
      ['📊 Bình chọn', 'Tạo bình chọn có nút bấm, GIF, hạn chót và tự tổng kết kết quả.'],
      ['📜 Thông báo script', 'Đăng cập nhật script gọn đẹp kèm GIF, Map và kênh lấy script.'],
      ['🎬 Reup video', 'Dán link YouTube vào kênh lệnh, chọn kênh và bot đăng lại (không tag ai).'],
      ['🗺️ Bảng map', 'Gõ ngắn (map Tên ok | Sea 1 ok) — bot tự dựng và tự sửa bảng Script Map Support.'],
      ['🎭 Bảng nhận role', 'Tạo bảng nút hoặc emoji để thành viên tự nhận role.'],
      ['🛡️ Quản trị', 'Ban, kick, timeout, unban — gõ lệnh hoặc nói tự nhiên, bot hiểu bằng AI.'],
      ['🚫 Chống spam tag', 'Đặt giới hạn tag role/@everyone, vượt mức sẽ bị tắt tiếng.'],
      ['📢 Thông báo (/thongbao)', 'AI viết thông báo, có nút dịch Việt/Anh/Thái.'],
      ['🎮 Nối từ', 'Trò chơi nối từ có bảng xếp hạng ngay trong server.'],
      ['💬 Chat với bot', 'Kênh riêng để trò chuyện với AI.'],
      ['👋 Chào mừng & Boost', 'Tự gửi tin khi có người vào, rời server hoặc boost.'],
    ],
    total: n => `${n} chức năng`,
  },
  en: {
    title: '🤖 What I can do',
    intro: 'Tag me and type a command (Admin/Owner only). Commands that post will ask whether to tag @everyone.',
    features: [
      ['📊 Polls', 'Button-based polls with GIF, deadline and automatic results.'],
      ['📜 Script updates', 'Clean script announcements with GIF, map and script channel.'],
      ['🎬 Reup video', 'Paste a YouTube link in the command channel, pick a channel and the bot reposts it (no pings).'],
      ['🗺️ Map board', 'Short commands (map Name ok | Sea 1 ok) — the bot builds and edits the Script Map Support board.'],
      ['🎭 Role panels', 'Button or emoji panels so members can claim roles.'],
      ['🛡️ Moderation', 'Ban, kick, timeout, unban — by command or plain language (AI).'],
      ['🚫 Tag-spam guard', 'Limit role/@everyone tags; going over means a timeout.'],
      ['📢 Announcements (/thongbao)', 'AI-written announcements with VI/EN/TH translate buttons.'],
      ['🎮 Word chain', 'Word-chain game with a leaderboard.'],
      ['💬 Chat with bot', 'A private channel to chat with the AI.'],
      ['👋 Welcome & Boost', 'Auto messages when someone joins, leaves or boosts.'],
    ],
    total: n => `${n} features`,
  },
  th: {
    title: '🤖 บอททำอะไรได้บ้าง',
    intro: 'แท็กบอทแล้วพิมพ์คำสั่ง (เฉพาะแอดมิน/เจ้าของ) คำสั่งที่โพสต์จะถามว่าจะแท็ก @everyone หรือไม่',
    features: [
      ['📊 โพลโหวต', 'สร้างโพลพร้อมปุ่มกด GIF กำหนดเวลา และสรุปผลให้อัตโนมัติ'],
      ['📜 ประกาศสคริปต์', 'โพสต์อัปเดตสคริปต์สวยงาม พร้อม GIF แมป และช่องรับสคริปต์'],
      ['🎬 รีอัปวิดีโอ', 'วางลิงก์ YouTube ในช่องคำสั่ง เลือกช่อง แล้วบอทโพสต์ให้ (ไม่แท็กใคร)'],
      ['🗺️ บอร์ดแมป', 'พิมพ์สั้นๆ (map ชื่อ ok | Sea 1 ok) บอทสร้างและแก้ไขบอร์ด Script Map Support ให้'],
      ['🎭 แผงรับยศ', 'สร้างแผงปุ่มหรืออีโมจิให้สมาชิกรับยศเอง'],
      ['🛡️ การดูแล', 'แบน เตะ มิวต์ ปลดแบน — พิมพ์คำสั่งหรือพูดธรรมดา บอทเข้าใจด้วย AI'],
      ['🚫 กันสแปมแท็ก', 'จำกัดจำนวนครั้งที่แท็กยศ/@everyone เกินกำหนดจะโดนมิวต์'],
      ['📢 ประกาศ (/thongbao)', 'AI เขียนประกาศให้ มีปุ่มแปลไทย/อังกฤษ/เวียดนาม'],
      ['🎮 เกมต่อคำ', 'เกมต่อคำพร้อมตารางอันดับในเซิร์ฟเวอร์'],
      ['💬 แชทกับบอท', 'ช่องส่วนตัวสำหรับคุยกับ AI'],
      ['👋 ต้อนรับ & บูสต์', 'ส่งข้อความอัตโนมัติเมื่อมีคนเข้า ออก หรือบูสต์เซิร์ฟเวอร์'],
    ],
    total: n => `${n} ฟีเจอร์`,
  },
};

const cmdTemplate = n => `@${BOT_NAME} ${CMD_CATALOG[n - 1].syntax}`;

// Gõ Help: liệt kê bot làm được gì (3 ngôn ngữ)
function buildHelpEmbed(lang) {
  const t = HELP_TEXT[lang] || HELP_TEXT.vi;
  return new EmbedBuilder()
    .setColor('#8CE99A')
    .setTitle(t.title)
    .setDescription(t.intro)
    .addFields(t.features.map(([name, value]) => ({ name, value })))
    .setImage(CMD_GIF)
    .setFooter({ text: t.total(t.features.length) })
    .setTimestamp();
}

// Bảng trong kênh lệnh: mỗi lệnh gồm tác dụng + mẫu lệnh để copy
function buildCmdPanelEmbed() {
  return new EmbedBuilder()
    .setColor('#8CE99A')
    .setTitle('📖 BẢNG LỆNH')
    .setDescription(`Bấm nút số bên dưới để nhận mẫu lệnh cần copy — **chỉ bạn thấy**.`)
    .addFields(CMD_CATALOG.map((c, i) => ({
      name: `${i + 1} ┃ ${CMD_EMOJI[i]} ${c.name}`,
      value: (c.menu || c.info) ? c.d.vi : `${c.d.vi}\n\`\`\`${cmdTemplate(i + 1)}\`\`\``,
    })))
    .setImage(CMD_GIF)
    .setFooter({ text: `${CMD_CATALOG.length} lệnh` })
    .setTimestamp();
}

function cmdPanelRows() {
  const rows = [];
  for (let k = 0; k < CMD_CATALOG.length; k += 5) {
    rows.push(new ActionRowBuilder().addComponents(CMD_CATALOG.slice(k, k + 5).map((_, j) =>
      new ButtonBuilder().setCustomId(`cmdshow:${k + j + 1}`).setLabel(String(k + j + 1)).setEmoji(CMD_EMOJI[k + j]).setStyle(ButtonStyle.Secondary))));
  }
  return rows;
}

async function purgeChannel(channel) {
  for (let k = 0; k < 50; k++) {
    const msgs = await channel.messages.fetch({ limit: 100 }).catch(() => null);
    if (!msgs?.size) break;
    const bulk = await channel.bulkDelete(msgs, true).catch(() => null);
    for (const m of msgs.filter(m => !bulk?.has(m.id)).values()) await m.delete().catch(() => {});
    if (msgs.size < 100) break;
  }
}

function helpRow(active = 'vi') {
  const btn = (lang, label) => new ButtonBuilder().setCustomId(`help:${lang}`).setLabel(label)
    .setStyle(lang === active ? ButtonStyle.Primary : ButtonStyle.Secondary);
  return new ActionRowBuilder().addComponents(btn('vi', 'Tiếng Việt'), btn('en', 'English'), btn('th', 'ภาษาไทย'));
}

async function handleCmdButton(i) {
  if (i.customId.startsWith('help:')) {
    const lang = i.customId.split(':')[1];
    return i.update({ embeds: [buildHelpEmbed(lang)], components: [helpRow(lang)] });
  }
  if (!canUseAdmin(i.member, i.guild)) return i.reply(eph('❌ Admin only.'));
  const n = Number(i.customId.split(':')[1]);
  const c = CMD_CATALOG[n - 1];
  if (!c) return i.reply(eph('❌ Unknown command.'));
  if (c.menu) {
    return i.reply({
      content: '🛡️ Chọn thao tác / Choose an action:', flags: EPH,
      components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
        .setCustomId('modsel').setPlaceholder('Ban · Kick · Timeout · Unban · Untimeout').addOptions(MOD_OPTIONS))],
    });
  }
  if (c.info) return i.reply({ content: `**#${n} — ${c.name}**\n${c.d.vi}`, flags: EPH });
  const cmd = cmdTemplate(n);
  await i.reply({ content: `**#${n} — ${c.name}**\n\`\`\`lua\n${cmd}\n\`\`\`\n\`\`${cmd}\`\``, flags: EPH });
}

// ============================================================
// QUẢN TRỊ QUA KÊNH LỆNH: Ban / Kick / Timeout / Unban / Untimeout
// ============================================================
// Gửi tin dưới dạng trả lời bảng lệnh → luôn hiện avatar + tên bot, không dính liền với bảng
const cmdSend = (channel, payload) => channel.send({
  ...payload,
  ...(setup.cmdPanelId && { reply: { messageReference: setup.cmdPanelId, failIfNotExists: false } }),
  allowedMentions: { parse: [], repliedUser: false },
});

const MOD_FLOW = {
  ban: { label: 'Ban', perm: 'BanMembers' },
  kick: { label: 'Kick', perm: 'KickMembers' },
  timeout: { label: 'Timeout', perm: 'ModerateMembers' },
  unban: { label: 'Unban', perm: 'BanMembers' },
  untimeout: { label: 'Untimeout', perm: 'ModerateMembers' },
};
const MOD_OPTIONS = Object.entries(MOD_FLOW).map(([value, v]) => ({ label: v.label, value }));
const modTargetId = c => c.match(/^<@!?(\d{15,25})>$/)?.[1] || c.match(/^(\d{15,25})$/)?.[1] || null;
const isModCancel = c => /^(?:huy|cancel)$/i.test(c.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim());
const REASON_YES = /^(?:yes|y|có|co)\s*:\s*\S/i;
const REASON_NO = /^(?:no|n|không|khong|ko)$/i;

// Gửi câu hỏi (tuỳ chọn) và đợi 1 phút. Tin trả lời bị xóa; câu hỏi xóa 5 giây sau khi có trả lời.
async function modAsk(channel, userId, text, accept) {
  const q = text ? await cmdSend(channel, { content: `🛡️ ${text}` }).catch(() => null) : null;
  const got = await channel.awaitMessages({
    filter: m => m.author.id === userId && (isModCancel(m.content) || accept(m.content.trim())), max: 1, time: 60e3,
  }).catch(() => null);
  const ans = got?.first();
  if (ans) ans.delete().catch(() => {});
  if (q) setTimeout(() => q.delete().catch(() => {}), ans ? 1e3 : 0);
  return ans ? ans.content.trim() : null;
}

async function execModAction(guild, key, id, ms, reason, actorId) {
  const me = guild.members.me;
  const { label, perm } = MOD_FLOW[key];
  if (!me.permissions.has(PermissionFlagsBits[perm])) return `❌ Bot is missing the **${perm}** permission.`;
  if (id === client.user.id || id === actorId) return '⚠️ Can’t apply this to the bot or yourself.';
  if (id === guild.ownerId) return '❌ Can’t act on the server owner.';
  const member = await guild.members.fetch(id).catch(() => null);
  if (member && member.roles.highest.position >= me.roles.highest.position) return `❌ <@${id}>’s role is higher than or equal to the bot’s.`;
  try {
    if (key === 'ban') await guild.bans.create(id, { reason, deleteMessageSeconds: 7 * 86400 });
    else if (key === 'unban') await guild.bans.remove(id, reason);
    else if (!member) return `❌ <@${id}> was not found in the server.`;
    else if (key === 'kick') await member.kick(reason);
    else if (key === 'untimeout') await member.timeout(null, reason);
    else {
      if (member.permissions.has(PermissionFlagsBits.Administrator)) return '❌ Can’t timeout an Admin.';
      await member.timeout(Math.min(ms, MAX_TIMEOUT_MS), reason);
    }
  } catch (e) {
    console.error(`❌ Lỗi ${key}:`, e.message);
    return `❌ ${label} failed for <@${id}>: ${e.message}`;
  }
  return `✅ Đã ${label} <@${id}>${key === 'timeout' ? ` ${formatDuration(Math.min(ms, MAX_TIMEOUT_MS))}` : ''}.`;
}

async function handleModSelect(i) {
  if (i.customId !== 'modsel') return;
  if (!canUseAdmin(i.member, i.guild)) return i.reply(eph('❌ Admin only.'));
  const key = i.values[0];
  const flow = MOD_FLOW[key];
  if (!flow) return i.update({ content: '❌ Unknown action.', components: [] });
  const { channel, guild, user } = i;
  const name = i.member?.displayName || user.username;
  const say = (text, delay = 3e3) => cmdSend(channel, { content: `🛡️ ${text}` })
    .then(m => setTimeout(() => m.delete().catch(() => {}), delay)).catch(() => {});

  const halted = v => {
    if (!v) { say('⌛ Hết thời gian — đã huỷ. / Timed out, cancelled.'); return true; }
    if (isModCancel(v)) { say('🚫 Đã huỷ lệnh. / Cancelled.'); return true; }
    return false;
  };

  await i.update({ content: `✅ OK — **${flow.label}**. Send @member (or ID) in the channel within 1 minute. Type \`Huy\` to cancel.`, components: [] });

  const target = await modAsk(channel, user.id, null, c => !!modTargetId(c));
  i.deleteReply().catch(() => {});
  if (halted(target)) return;
  const id = modTargetId(target);

  let ms = 0;
  if (key === 'timeout') {
    const t = await modAsk(channel, user.id, `Đã xác định được <@${id}> — muốn timeout bao lâu? (vd: \`5 day\`, \`5h\`, \`5 phút\`; \`Huy\` = huỷ)`, c => parseDuration(c) > 0);
    if (halted(t)) return;
    ms = parseDuration(t);
  }

  const r = await modAsk(channel, user.id,
    `${key === 'timeout' ? 'Đã nhận được lệnh' : '✔️'} — có ghi lý do không? Trả lời \`Yes: lý do\` hoặc \`No\` (\`Huy\` = huỷ).`,
    c => REASON_YES.test(c) || REASON_NO.test(c));
  if (halted(r)) return;
  const reason = REASON_YES.test(r)
    ? `${flow.label} by ${name}: ${r.replace(/^[^:]+:\s*/, '')}`
    : key === 'timeout' ? `Lệnh Quản Trị từ ${name}.` : undefined;

  return say(await execModAction(guild, key, id, ms, reason, user.id));
}

// ============================================================
// REUP VIDEO: dán link YouTube vào kênh lệnh → chọn kênh → đăng "By @bạn + link" (không tag ai)
// ============================================================
const YT_RE = /https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?\S*v=|shorts\/|live\/|embed\/)|youtu\.be\/)[\w-]{6,}\S*/i;

async function reupVideo(message, url) {
  const { channel, guild, author } = message;
  const say = (text, delay = 3e3) => cmdSend(channel, { content: `🎬 ${text}` })
    .then(m => setTimeout(() => m.delete().catch(() => {}), delay)).catch(() => {});
  await message.delete().catch(() => {});

  let target = null;
  for (let k = 0; k < 3 && !target; k++) {
    const ans = await modAsk(channel, author.id, '**Gửi vào kênh nào?** Gõ #kênh (hoặc `Huy` để huỷ) — 1 phút.', c => c.length > 0);
    if (!ans) return say('⌛ Hết thời gian — đã huỷ. / Timed out, cancelled.');
    if (isModCancel(ans)) return say('🚫 Đã huỷ lệnh. / Cancelled.');
    target = await resolveChannel(guild, ans);
    if (!target) say(`❌ Không tìm thấy kênh **${ans.slice(0, 40)}** — thử lại / try again.`);
  }
  if (!target) return say('❌ Không chọn được kênh — đã huỷ.');

  const sent = await safeSend(target, { content: `By <@${author.id}>\n${url}`, allowedMentions: { parse: [] } }, 'REUP');
  return say(sent ? `✅ Đã đăng vào ${target}.` : '❌ Đăng thất bại! / Failed to post.');
}

// @Bot SetupKenhCMD → kênh riêng chỉ Owner + role CMD_ROLE_NAME (+ bot) thấy
async function setupCmdChannel(message) {
  const guild = message.guild;
  const reply = content => message.reply({ content, allowedMentions: { parse: [] } }).catch(() => {});
  try {
    let role = guild.roles.cache.find(r => r.name === CMD_ROLE_NAME) || guild.roles.cache.find(r => /use king bot/i.test(r.name));
    if (!role) role = await guild.roles.create({ name: CMD_ROLE_NAME, reason: 'SetupKenhCMD' });

    const P = PermissionFlagsBits;
    const allow = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.ManageMessages, P.EmbedLinks, P.AttachFiles, P.UseExternalEmojis, P.AddReactions, P.MentionEveryone];
    const overwrites = [
      { id: guild.roles.everyone.id, type: 0, deny: [P.ViewChannel] },
      { id: role.id, type: 0, allow },
      { id: guild.ownerId, type: 1, allow },
      { id: client.user.id, type: 1, allow },
    ];

    let channel = setup.cmdChannelId && guild.channels.cache.get(setup.cmdChannelId);
    const existed = !!channel;
    if (channel) await channel.permissionOverwrites.set(overwrites, 'SetupKenhCMD');
    else channel = await guild.channels.create({
      name: CMD_CHANNEL_NAME, type: ChannelType.GuildText, permissionOverwrites: overwrites,
      topic: 'Private command center — Owner + [👑] Use King Bot only', reason: 'SetupKenhCMD',
    });
    setup.cmdChannelId = channel.id;
    saveSetup();

    await purgeChannel(channel);
    const panel = await channel.send({ embeds: [buildCmdPanelEmbed()], components: cmdPanelRows(), allowedMentions: { parse: [] } }).catch(() => null);
    setup.cmdPanelId = panel?.id;
    saveSetup();
    return reply(`✅ Command channel ${existed ? 'updated' : 'created'}: ${channel} — visible only to the server owner and **${role.name}**.`);
  } catch (e) {
    console.error('Lỗi SetupKenhCMD:', e.message);
    return reply(`❌ Could not set up the command channel: \`${e.message}\` (the bot needs Manage Channels + Manage Roles).`);
  }
}

// Hỏi "Tag @everyone?" trước khi chạy lệnh đăng bài. Yes → tag + xóa tin nhắn lệnh. No → không tag.
const YES_RE = /^(?:y|yes|ok|có|co)$/i;
const NO_RE = /^(?:n|no|không|khong|ko)$/i;
async function runWithTagConfirm(message, run) {
  const q = await message.reply({
    content: '📢 **Tag @everyone? / Có tag mọi người không?**\nReply `Yes` or `No` (60s).',
    allowedMentions: { parse: [], repliedUser: false },
  }).catch(() => null);
  if (!q) return true;
  const got = await message.channel.awaitMessages({
    filter: m => m.author.id === message.author.id && (YES_RE.test(m.content.trim()) || NO_RE.test(m.content.trim())),
    max: 1, time: 60e3,
  }).catch(() => null);
  const ans = got?.first();
  await q.delete().catch(() => {});
  if (!ans) {
    await message.reply({ content: '⌛ No answer — command cancelled.', allowedMentions: { parse: [], repliedUser: false } }).catch(() => {});
    return true;
  }
  const yes = YES_RE.test(ans.content.trim());
  await ans.delete().catch(() => {});
  await run(yes);
  if (yes) await message.delete().catch(() => {});
  return true;
}

// ============================================================
// BẢNG MAP SUPPORT: gõ ngắn, bot tự dựng và tự sửa 1 tin nhắn duy nhất
//   mapboard #kênh                           → tạo bảng
//   map Rock Fruit ok | Sea 1 ok | Sea 2 soon → thêm/sửa map (ok = ✅ · beta = ❕ · soon = ❔)
//   map xoa Rock Fruit                       → xóa map
// ============================================================
const MAP_STATUS = { ok: '✅', beta: '❕', soon: '❔' };
const MAP_TOKENS = [
  [/^(?:ok|working|work|1|✅|✔️?)$/i, 'ok'],
  [/^(?:beta|!|❕|❗|⚠️?)$/i, 'beta'],
  [/^(?:soon|coming|\?|❔|❓|⏳)$/i, 'soon'],
];
const mapStatusOf = tok => MAP_TOKENS.find(([re]) => re.test(tok))?.[1] || null;

function parseMapSegment(seg) {
  const parts = seg.trim().split(/\s+/);
  const st = parts.length > 1 ? mapStatusOf(parts[parts.length - 1]) : null;
  return st ? { name: parts.slice(0, -1).join(' '), st } : { name: parts.join(' '), st: null };
}

function parseMapSpec(spec) {
  const [first, ...rest] = spec.split('|').map(x => x.trim()).filter(Boolean);
  if (!first) return null;
  const main = parseMapSegment(first);
  const subs = rest.map(parseMapSegment);
  if (!main.name || subs.some(x => !x.name || !x.st)) return null;
  return { name: main.name, main: main.st, subs };
}

const MAP_GIF = 'https://static2.klipy.com/ii/4493325008d34b7bf8cd6813cd5c1619/69/52/lyDViBvS0kOHPwDJc4.gif';
const MAP_DEFAULT_EMOJI = { ok: '<a:Capture:1579117190492459038>', beta: '<a:Capture:1579118503431245944>', soon: '<:timeisticking:1579120921661284493>', title: '✨' };
const MAP_LABEL = { ok: 'Working', beta: 'Beta', soon: 'Coming Soon' };
const mapEmoji = k => setup.mapBoard?.emojis?.[k] || MAP_DEFAULT_EMOJI[k];

function renderMapBoard(guild) {
  const maps = setup.mapBoard?.maps || [];
  const E = mapEmoji;
  const count = { ok: 0, beta: 0, soon: 0 };
  for (const m of maps) for (const st of [m.main, ...m.subs.map(x => x.st)]) if (st) count[st]++;

  const SEP = '  ┃  ';
  const blocks = maps.slice(0, 25).map(m => {
    const parts = [m.main ? `${E(m.main)} **${MAP_LABEL[m.main]}**` : null, ...m.subs.map(x => `${x.name} ${E(x.st)}`)].filter(Boolean);
    return `### ➜ ${m.name}\n> ${parts.join(SEP) || '—'}`;
  });

  return new EmbedBuilder()
    .setColor('#8B5CF6')
    .setAuthor({ name: guild.name, iconURL: guild.iconURL() || undefined })
    .setTitle(`${E('title')}  SCRIPT MAP SUPPORT INFO  ${E('title')}`)
    .setDescription([
      `${E('ok')} **Working**${SEP}${E('beta')} **Beta**${SEP}${E('soon')} **Coming Soon**`,
      '━━━━━━━━━━━━━━━━━━━━━━━━━━',
      ...(blocks.length ? blocks : ['*No maps yet*']),
      '━━━━━━━━━━━━━━━━━━━━━━━━━━',
      `-# ${E('ok')} ${count.ok} ready  ·  ${E('beta')} ${count.beta} testing  ·  ${E('soon')} ${count.soon} upcoming`,
    ].join('\n').slice(0, 4000))
    .setImage(MAP_GIF)
    .setFooter({ text: 'Last updated', iconURL: guild.iconURL() || undefined })
    .setTimestamp();
}

const MAP_EMOJI_RE = /^(?:<a?:\w{2,32}:\d{15,25}>|\p{Extended_Pictographic}[\u{FE0F}\u{200D}\p{Extended_Pictographic}]*)$/u;
// mapemoji ok|beta|soon|title <emoji thường hoặc emoji động>  |  mapemoji reset
async function handleMapEmoji(message, body) {
  const reply = content => message.reply({ content, allowedMentions: { parse: [] } }).catch(() => {});
  if (!setup.mapBoard?.channelId) return reply('⚠️ Chưa có bảng. Chạy `mapboard #kênh` trước.');
  if (/^reset$/i.test(body)) {
    delete setup.mapBoard.emojis;
  } else {
    const m = body.match(/^(ok|beta|soon|title)\s+(\S+)$/i);
    if (!m || !MAP_EMOJI_RE.test(m[2])) {
      return reply('❌ Cú pháp: `mapemoji ok <emoji>` (hoặc `beta` / `soon` / `title`). Emoji động dán dạng `<a:tên:id>`. Đặt lại mặc định: `mapemoji reset`.');
    }
    (setup.mapBoard.emojis ||= {})[m[1].toLowerCase()] = m[2];
  }
  saveSetup();
  await refreshMapBoard(message.guild);
  return reply('✅ Đã cập nhật emoji cho bảng.');
}

async function refreshMapBoard(guild) {
  const b = setup.mapBoard;
  if (!b?.channelId) return null;
  const channel = await guild.channels.fetch(b.channelId).catch(() => null);
  if (!channel) return null;
  const payload = { embeds: [renderMapBoard(guild)], allowedMentions: { parse: [] } };
  const msg = b.messageId && await channel.messages.fetch(b.messageId).catch(() => null);
  if (msg) { await msg.edit(payload).catch(() => {}); return msg; }
  const sent = await safeSend(channel, payload, 'MAPBOARD');
  if (sent) { b.messageId = sent.id; saveSetup(); }
  return sent;
}

async function createMapBoard(message, arg) {
  const reply = content => message.reply({ content, allowedMentions: { parse: [] } }).catch(() => {});
  const channel = arg ? await resolveChannel(message.guild, arg) : message.channel;
  if (!channel) return reply(`❌ Không tìm thấy kênh **${arg}**.`);
  const old = setup.mapBoard;
  if (old?.channelId && old.messageId) {
    const oc = await message.guild.channels.fetch(old.channelId).catch(() => null);
    await oc?.messages.delete(old.messageId).catch(() => {});
  }
  setup.mapBoard = { channelId: channel.id, messageId: null, maps: old?.maps || [] };
  const sent = await refreshMapBoard(message.guild);
  return reply(sent ? `✅ Đã tạo bảng map ở ${channel}. Dùng \`map Tên ok | Sea 1 ok | Sea 2 soon\` để thêm/sửa.` : '❌ Không gửi được bảng (thiếu quyền?).');
}

async function handleMapCommand(message, body) {
  const reply = content => message.reply({ content, allowedMentions: { parse: [] } }).catch(() => {});
  if (!setup.mapBoard?.channelId) return reply('⚠️ Chưa có bảng. Chạy `mapboard #kênh` trước.');
  const maps = setup.mapBoard.maps ||= [];
  const del = body.match(/^(?:xoa|xóa|del|delete|remove)\s+(.+)$/i);
  if (del) {
    const i = maps.findIndex(m => m.name.toLowerCase() === del[1].trim().toLowerCase());
    if (i < 0) return reply(`❌ Không thấy map **${del[1].trim()}** trên bảng.`);
    const [gone] = maps.splice(i, 1);
    saveSetup();
    await refreshMapBoard(message.guild);
    return reply(`🗑️ Đã xóa **${gone.name}**.`);
  }
  const spec = parseMapSpec(body);
  if (!spec) {
    return reply('❌ Cú pháp: `map Rock Fruit ok | Sea 1 ok | Sea 2 soon` (ok = ✅ · beta = ❕ · soon = ❔). Xóa: `map xoa Rock Fruit`.');
  }
  const i = maps.findIndex(m => m.name.toLowerCase() === spec.name.toLowerCase());
  if (i >= 0) maps[i] = spec; else maps.push(spec);
  saveSetup();
  await refreshMapBoard(message.guild);
  return reply(`✅ ${i >= 0 ? 'Đã sửa' : 'Đã thêm'} **${spec.name}**.`);
}

// Điều phối lệnh khi admin tag bot. Trả về true nếu đã xử lý.
async function handleAdminCommand(message, text, allowAI) {
  if (/^test$/i.test(text)) {
    const ch = await sendBoostAnnouncement(message.guild, message.member, true);
    await message.reply({ content: ch ? `✅ Đã gửi thử thông báo boost vào ${ch}.` : '❌ Không gửi được (không có kênh `boost`/kênh hệ thống hoặc thiếu quyền).', allowedMentions: { parse: [] } }).catch(() => {});
    return true;
  }
  const mapBoardCmd = text.match(/^mapboard\b\s*([\s\S]*)$/i);
  if (mapBoardCmd) { await createMapBoard(message, mapBoardCmd[1].trim()); return true; }
  const mapEmojiCmd = text.match(/^mapemoji\b\s*([\s\S]*)$/i);
  if (mapEmojiCmd) { await handleMapEmoji(message, mapEmojiCmd[1].trim()); return true; }
  const mapCmd = text.match(/^map\b\s*([\s\S]*)$/i);
  if (mapCmd) { await handleMapCommand(message, mapCmd[1].trim()); return true; }
  const scriptNotice = text.match(/^thongbaoSCRIPT\b\s*([\s\S]*)$/i);
  if (/^help$/i.test(text)) { await message.channel.send({ embeds: [buildHelpEmbed('vi')], components: [helpRow('vi')] }).catch(() => {}); return true; }
  if (/^setup\s*k[eê]nh\s*cmd$/i.test(text)) { await setupCmdChannel(message); return true; }

  if (scriptNotice) return await runWithTagConfirm(message, tag => createScriptNotice(message, scriptNotice[1], tag));

  const poll = text.match(/^(?:bau|bầu|vote|poll)\s+([\s\S]+)$/i);
  if (poll) return await runWithTagConfirm(message, tag => createPoll(message, poll[1], tag));

  if (/^addicon\b/i.test(text)) { await createIconPanel(message, text); return true; }

  if (/^addrole\b/i.test(text) && text.includes('|')) { await createRolePanel(message, text); return true; }

  const randRole = text.match(/^role\s*\?\s*<@!?(\d{15,25})>/i);
  if (randRole) { await giveRandomRole(message, randRole[1]); return true; }

  const tagRule = text.match(/^tag\s+(<@(?:&|!?)\d{15,25}>)\s+(\d+)\s*lần(?:\s*\/?\s*lách\s*:?\s*(.+?))?[.!]?$/i);
  const tagAll = text.match(/^tag\s+(?:mọi\s+người|all)\s+(\d+)\s*lần(?:\s*\/?\s*lách\s*:?\s*(.+?))?[.!]?$/i);
  if (tagRule || tagAll) { await configureMentionRule(message, tagRule || tagAll, !!tagAll); return true; }

  const direct = parseModeration(text, message.author.id);
  if (direct) {
    await message.channel.sendTyping().catch(() => {});
    try { await runModeration(message, direct); }
    catch (e) { console.error('Lỗi lệnh quản trị:', e.message); await message.reply(`❌ Lỗi khi thực hiện lệnh: ${e.message}`).catch(() => {}); }
    return true;
  }

  if (!allowAI) return false;
  await message.channel.sendTyping().catch(() => {});
  try {
    const data = parseJSON(await ask(adminModel, `Tin nhắn: "${text}"`));
    const action = String(data?.action || 'NONE').toUpperCase();
    if (!data || action === 'NONE' || !MOD_KEYWORDS.some(([, a]) => a === action)) {
      if (data?.reply) await message.reply({ content: String(data.reply).slice(0, 2000), allowedMentions: { parse: [] } }).catch(() => {});
      return true;
    }
    const mentioned = extractIds(text);
    const aiIds = unique([...(data.target_ids || []).map(digits), digits(data.target_id)].filter(Boolean));
    await runModeration(message, {
      action,
      userIds: aiIds.length ? aiIds : mentioned.users,
      roleIds: mentioned.roles,
      roleNames: Array.isArray(data.role_names) ? data.role_names : [],
      minutes: Number(data.minutes) || 0,
      reason: data.reason || '',
      targetName: data.target_name || '',
    });
  } catch (e) {
    console.error('Lỗi xử lý lệnh bằng AI:', e.message);
    await message.reply('❌ Không xử lý được yêu cầu. Hãy dùng cú pháp: `@bot ban @thành-viên [lý do]`.').catch(() => {});
  }
  return true;
}

// ============================================================
// SLASH COMMANDS
// ============================================================
const guildOption = (o, desc) => o.setName('server').setDescription(desc).setAutocomplete(true).setRequired(true);
const COMMANDS = [
  new SlashCommandBuilder().setName('info_allsever').setDescription('Xem danh sách server bot đang tham gia'),
  new SlashCommandBuilder().setName('out').setDescription('Cho bot rời một server đã chọn').addStringOption(o => guildOption(o, 'Tìm và chọn server')),
  new SlashCommandBuilder().setName('out_vinhvien').setDescription('Rời server và tự rời nếu bot được mời lại').addStringOption(o => guildOption(o, 'Tìm và chọn server')),
  new SlashCommandBuilder().setName('go_out_vinhvien').setDescription('Bỏ chế độ tự rời khỏi server đã chọn').addStringOption(o => guildOption(o, 'Tìm và chọn server đã chặn')),
  new SlashCommandBuilder().setName('caprole-admin').setDescription('Cấp role Administrator sau khi xác nhận bằng mật khẩu')
    .addUserOption(o => o.setName('thanhvien').setDescription('Thành viên nhận role').setRequired(true))
    .addRoleOption(o => o.setName('role').setDescription('Role có quyền Administrator').setRequired(true)),
  new SlashCommandBuilder().setName('setup-noitu').setDescription('🎮 Tự động tạo kênh nối từ'),
  new SlashCommandBuilder().setName('setup-noitu-reset').setDescription('🔄 Reset setup kênh nối từ'),
  new SlashCommandBuilder().setName('setup-noitu-info').setDescription('ℹ️ Xem kênh nối từ'),
  new SlashCommandBuilder().setName('thongbao').setDescription('📢 Gửi thông báo')
    .addStringOption(o => o.setName('noidung').setDescription('Nội dung (gõ để xem gợi ý)').setAutocomplete(true).setRequired(true))
    .addChannelOption(o => o.setName('kenh').setDescription('Chọn kênh gửi thông báo').addChannelTypes(...TEXT_TYPES).setRequired(false))
    .addStringOption(o => o.setName('ngonngu').setDescription('Ngôn ngữ').addChoices(
      { name: '🇻🇳 VI', value: 'vi' }, { name: '🇬🇧 EN', value: 'en' }, { name: '🇹🇭 TH', value: 'th' }).setRequired(false)),
  new SlashCommandBuilder().setName('batdau-noitu').setDescription('🎮 Bắt đầu nối từ'),
  new SlashCommandBuilder().setName('ketthuc-noitu').setDescription('🛑 Kết thúc nối từ'),
  new SlashCommandBuilder().setName('bxh-noitu').setDescription('🏆 BXH nối từ'),
  new SlashCommandBuilder().setName('reset-chat').setDescription('🧹 Xóa bộ nhớ chat'),
  new SlashCommandBuilder().setName('vote').setDescription('👀 Xem ai đã vote trong một bình chọn')
    .addStringOption(o => o.setName('link').setDescription('Link tin nhắn bình chọn (bỏ trống = poll mới nhất)').setRequired(false)),
  new SlashCommandBuilder().setName('help-bot').setDescription('❓ Hướng dẫn sử dụng'),
].map(c => c.toJSON());

async function registerSlashCommands() {
  try {
    await new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN).put(Routes.applicationCommands(client.user.id), { body: COMMANDS });
    console.log(`✅ Đã đăng ký ${COMMANDS.length} lệnh`);
  } catch (e) { console.error('❌ Lỗi đăng ký lệnh:', e.message); }
}

// ============================================================
// XỬ LÝ INTERACTION
// ============================================================
const roleGrantAuth = new Map();
const pendingRoleGrant = new Map();
const OWNER_COMMANDS = ['info_allsever', 'out', 'out_vinhvien', 'go_out_vinhvien'];
const isBotOwner = id => !!process.env.BOT_OWNER_ID && id === process.env.BOT_OWNER_ID;
const adminOnly = fn => i => (canUseAdmin(i.member, i.guild) ? fn(i) : i.reply(eph('❌ Chỉ dành cho quản trị viên.')));
const findCommunityCategory = guild => guild.channels.cache.find(c => c.type === ChannelType.GuildCategory && c.name.includes('CỘNG ĐỒNG'));

async function grantRoleAfterAuth(i, { targetUserId, roleId }) {
  const guild = i.guild, me = guild.members.me, role = guild.roles.cache.get(roleId);
  if (!role || !role.permissions.has(PermissionFlagsBits.Administrator)) return i.reply(eph('❌ Role không tồn tại hoặc không có quyền Administrator.'));
  if (!me?.permissions.has(PermissionFlagsBits.ManageRoles)) return i.reply(eph('❌ Bot cần quyền Manage Roles.'));
  if (role.position >= me.roles.highest.position) return i.reply(eph('❌ Role của bot phải cao hơn role Administrator cần cấp.'));
  const target = guild.members.cache.get(targetUserId) || await guild.members.fetch(targetUserId).catch(() => null);
  if (!target) return i.reply(eph('❌ Không tìm thấy thành viên trong server.'));
  try {
    await target.roles.add(role, 'Cấp role Administrator đã xác nhận bằng mật khẩu');
    return i.reply(eph(`✅ Đã cấp role **${role.name}** cho **${target.user.tag}**.`));
  } catch (e) {
    console.error('Lỗi cấp role Administrator:', e.message);
    return i.reply(eph('❌ Không cấp được role. Kiểm tra quyền và thứ bậc role của bot.'));
  }
}

async function handleRoleButton(i) {
  const roleId = i.customId.slice('addrole:'.length);
  if (rolePanels[i.message.id] !== roleId) return i.reply(eph('❌ Bảng nhận role này không hợp lệ hoặc đã hết hiệu lực.'));
  const role = i.guild.roles.cache.get(roleId), me = i.guild.members.me;
  const member = i.guild.members.cache.get(i.user.id) || await i.guild.members.fetch(i.user.id).catch(() => null);
  if (!role || !member) return i.reply(eph('❌ Không tìm thấy role hoặc thành viên.'));
  if (!me?.permissions.has(PermissionFlagsBits.ManageRoles) || role.managed
    || role.permissions.has(PermissionFlagsBits.Administrator) || role.position >= me.roles.highest.position) {
    return i.reply(eph('❌ Bot không thể cấp role này. Kiểm tra quyền và thứ bậc role.'));
  }
  if (member.roles.cache.has(role.id)) return i.reply(eph(`ℹ️ Bạn đã có role **${role.name}** rồi.`));
  try {
    await member.roles.add(role, 'Thành viên bấm nút nhận role');
    return i.reply(eph(`✅ Đã cấp role **${role.name}** cho bạn.`));
  } catch (e) {
    console.error('Lỗi cấp role qua bảng nhận role:', e.message);
    return i.reply(eph('❌ Không cấp được role. Kiểm tra quyền và thứ bậc role của bot.'));
  }
}

// Danh sách người đã vote (dùng cho /vote)
async function buildPollVotersEmbed(guild, poll) {
  const votes = poll.votes || {};
  const allIds = Object.keys(votes);
  const names = {};
  for (let k = 0; k < allIds.length; k += 100) {
    const got = await guild.members.fetch({ user: allIds.slice(k, k + 100) }).catch(() => null);
    got?.forEach(m => { names[m.id] = m.displayName; });
  }
  const esc = t => t.replace(/([\\*_~|`>])/g, '\\$1');
  const emojis = poll.emojis || DEFAULT_EMOJIS;
  const budget = Math.floor(3400 / poll.options.length);
  const lines = poll.options.map((opt, idx) => {
    const ids = allIds.filter(u => votes[u] === idx);
    let list = '', shown = 0;
    for (const u of ids) {
      const t = (shown ? ', ' : '') + (names[u] ? esc(names[u]) : `<@${u}>`);
      if (list.length + t.length > budget) break;
      list += t; shown++;
    }
    if (shown < ids.length) list += `… +${ids.length - shown} more`;
    return `${emojiText(emojis[idx])} **${opt}** — ${ids.length}\n${list || '—'}`;
  }).join('\n\n');
  return new EmbedBuilder()
    .setColor('#FF0000')
    .setTitle('👀 Who voted')
    .setDescription(`### ${poll.question}\n\n${lines}`.slice(0, 4000))
    .setFooter({ text: `${allIds.length} voters` });
}

// Slash: /vote link:<link tin nhắn bình chọn> (bỏ trống = poll mới nhất) — chỉ người dùng lệnh thấy
async function handleVoteCommand(i) {
  await i.deferReply({ flags: EPH });
  const arg = (i.options.getString('link') || '').trim();
  const id = arg.match(/(\d{15,25})[\/>]*$/)?.[1];
  const all = Object.entries(polls).filter(([, p]) => i.guild.channels.cache.has(p.channelId));
  const found = arg ? all.find(([k, p]) => k === id || p.messageId === id) : all[all.length - 1];
  if (!found) return i.editReply({ content: '❌ Poll not found. Paste the poll message link (or leave it empty for the latest poll).' });
  return i.editReply({ embeds: [await buildPollVotersEmbed(i.guild, found[1])], allowedMentions: { parse: [] } });
}

async function handlePollVote(i) {
  const [, pollId, idx] = i.customId.split(':');
  const poll = polls[pollId], opt = Number(idx);
  if (!poll || !Number.isInteger(opt) || opt < 0 || opt >= poll.options.length) return i.reply(eph('❌ This poll contains no data or is invalid.'));
  if (pollEnded(poll)) {
    closePoll(pollId).catch(() => {});
    return i.reply(eph('❌ This poll has ended. Voting is closed and your vote was not counted.'));
  }
  await i.deferReply({ flags: EPH });
  poll.votes ||= {};
  poll.votes[i.user.id] = opt;
  savePolls();
  try {
    await i.message.edit({ embeds: [buildPollEmbed(poll)], components: buildPollRows(pollId, poll) });
    await i.editReply({ content: `✅ You have voted: **${poll.options[opt]}**` });
  } catch (e) {
    console.error('Lỗi xử lý vote:', e.message);
    await i.editReply({ content: '⚠️ Vote received, but the poll could not be updated.' }).catch(() => {});
  }
}

async function handleAutocomplete(i) {
  if (i.commandName === 'thongbao') {
    const q = i.options.getFocused().toLowerCase();
    return i.respond(TEMPLATES.filter(t => t.name.toLowerCase().includes(q) || t.content.toLowerCase().includes(q)).slice(0, 25)
      .map(t => ({ name: t.name.slice(0, 100), value: t.id }))).catch(() => {});
  }
  if (!OWNER_COMMANDS.includes(i.commandName)) return;
  if (!isBotOwner(i.user.id)) return i.respond([]).catch(() => {});
  const q = i.options.getFocused().toLowerCase();
  const source = i.commandName === 'go_out_vinhvien' ? setup.blockedGuilds : [...client.guilds.cache.values()];
  return i.respond(source.filter(g => g.name.toLowerCase().includes(q) || g.id.includes(q)).slice(0, 25)
    .map(g => ({ name: `${g.name} (${g.id})`.slice(0, 100), value: g.id }))).catch(() => {});
}

async function handleModal(i) {
  if (!i.customId.startsWith('role_admin_pass:')) return;
  const requestId = i.customId.slice('role_admin_pass:'.length);
  const request = pendingRoleGrant.get(requestId);
  pendingRoleGrant.delete(requestId);
  if (!request || request.userId !== i.user.id || request.guildId !== i.guildId || Date.now() > request.expiresAt) {
    return i.reply(eph('❌ Yêu cầu đã hết hạn. Hãy chạy lại `/caprole-admin`.'));
  }
  if (!canUseAdmin(i.member, i.guild)) return i.reply(eph('❌ Bạn không có quyền dùng lệnh này.'));
  if (!passwordsMatch(i.fields.getTextInputValue('role_admin_password'), process.env.ROLE_GRANT_PASS)) return i.reply(eph('❌ Mật khẩu không đúng.'));
  roleGrantAuth.set(`${i.guildId}:${i.user.id}`, Date.now() + ROLE_AUTH_TTL_MS); // chỉ lưu thời hạn, không lưu mật khẩu
  return grantRoleAfterAuth(i, request);
}

async function handleOwnerCommand(i) {
  if (!isBotOwner(i.user.id)) return i.reply(eph('❌ Chỉ chủ bot mới được dùng lệnh này.'));

  if (i.commandName === 'info_allsever') {
    const list = [...client.guilds.cache.values()].map(g => `• **${g.name}** (\`${g.id}\`) — ${g.memberCount} thành viên`).join('\n');
    return i.reply(eph((`📋 Bot đang ở ${client.guilds.cache.size} server:\n${list}`).slice(0, 2000)));
  }

  const guildId = i.options.getString('server', true);
  if (i.commandName === 'go_out_vinhvien') {
    const entry = setup.blockedGuilds.find(e => e.id === guildId);
    if (!entry) return i.reply(eph('⚠️ Server này không nằm trong danh sách tự rời.'));
    setup.blockedGuilds = setup.blockedGuilds.filter(e => e.id !== guildId);
    saveSetup();
    return i.reply(eph(`✅ Đã bỏ tự rời server **${entry.name}** (\`${guildId}\`).`));
  }

  const guild = client.guilds.cache.get(guildId);
  if (!guild) return i.reply(eph('❌ Bot hiện không ở server đã chọn.'));
  const permanent = i.commandName === 'out_vinhvien';
  if (permanent) {
    const existing = setup.blockedGuilds.find(e => e.id === guild.id);
    if (existing) existing.name = guild.name; else setup.blockedGuilds.push({ id: guild.id, name: guild.name });
    saveSetup();
  }
  await i.reply(eph(permanent ? `✅ Đã lưu **${guild.name}** và bot sẽ rời server ngay.` : `✅ Bot sẽ rời server **${guild.name}** ngay.`));
  try { await guild.leave(); }
  catch (e) {
    console.error('Lỗi rời server:', e.message);
    await i.followUp(eph(`❌ Không rời được server: ${e.message}`)).catch(() => {});
  }
}

async function handleCapRoleAdmin(i) {
  if (!canUseAdmin(i.member, i.guild)) return i.reply(eph('❌ Chỉ Admin cao nhất hoặc Chủ server mới được dùng lệnh này.'));
  const target = i.options.getUser('thanhvien', true), role = i.options.getRole('role', true);
  if (!role.permissions.has(PermissionFlagsBits.Administrator)) return i.reply(eph('❌ Lệnh này chỉ dùng để cấp role có quyền Administrator.'));

  const request = { userId: i.user.id, guildId: i.guildId, targetUserId: target.id, roleId: role.id, expiresAt: Date.now() + ROLE_MODAL_TTL_MS };
  if ((roleGrantAuth.get(`${i.guildId}:${i.user.id}`) || 0) > Date.now()) return grantRoleAfterAuth(i, request);
  if (!process.env.ROLE_GRANT_PASS) return i.reply(eph('❌ Chưa cấu hình ROLE_GRANT_PASS trong file .env.'));

  pendingRoleGrant.set(i.id, request);
  return i.showModal(new ModalBuilder().setCustomId(`role_admin_pass:${i.id}`).setTitle('Xác nhận cấp role Administrator')
    .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder()
      .setCustomId('role_admin_password').setLabel('Mật khẩu xác nhận').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(200))));
}

async function createSetupChannel(i, { key, name, topic, intro, embedTitle, embedBody }) {
  await i.deferReply({ flags: EPH });
  const guild = i.guild;
  try {
    const existing = setup[key] && guild.channels.cache.get(setup[key]);
    if (existing) return await i.editReply({ content: `⚠️ Kênh đã tồn tại: ${existing}` });

    let channel = guild.channels.cache.find(c => c.name === name && c.type === ChannelType.GuildText);
    if (!channel) {
      channel = await guild.channels.create({ name, type: ChannelType.GuildText, topic, parent: findCommunityCategory(guild)?.id ?? null, reason: intro });
      await channel.permissionOverwrites.edit(guild.roles.everyone, { ViewChannel: true, SendMessages: true });
    }
    setup[key] = channel.id;
    if (key === 'wordChainChannelId') setup.wordChainChannelName = channel.name;
    saveSetup();
    const embed = new EmbedBuilder().setTitle(embedTitle).setColor('#5865F2').setTimestamp()
      .setDescription(`📌 **Kênh:** ${channel}\n🆔 **Channel ID:** \`${channel.id}\`\n\n${embedBody}`);
    return await i.editReply({ embeds: [embed] });
  } catch (e) {
    console.error('Lỗi tạo kênh:', e.message);
    return i.editReply({ content: `❌ Không thể tạo kênh: \`${e.message}\`` });
  }
}

function wordChainGate(fn) {
  return async i => {
    if (!setup.wordChainChannelId) return i.reply(eph('⚠️ Chưa setup kênh nối từ!'));
    if (!isWordChainChannel(i.channelId)) return i.reply(eph(`❌ Chỉ dùng trong ${i.guild.channels.cache.get(setup.wordChainChannelId) || 'kênh nối từ đã setup'}!`));
    return fn(i, getWCState(i.channelId));
  };
}
const needGame = fn => (i, s) => (s.active ? fn(i, s) : i.reply(eph('❌ Hiện không có ván nối từ nào!')));

const SLASH_HANDLERS = {
  vote: adminOnly(handleVoteCommand),
  'caprole-admin': handleCapRoleAdmin,

  'reset-chat': i => { chatHistory.delete(i.channelId); return i.reply(eph('🧹 Đã xóa bộ nhớ chat!')); },

  'setup-noitu': adminOnly(i => createSetupChannel(i, {
    key: 'wordChainChannelId', name: '🎮┃nối-từ', topic: `Kênh chơi nối từ cùng ${BOT_NAME}`,
    intro: 'Tự động tạo kênh nối từ', embedTitle: '🎮 ĐÃ TẠO KÊNH NỐI TỪ',
    embedBody: '**Các lệnh:**\n• `/batdau-noitu` — Bắt đầu\n• `/ketthuc-noitu` — Kết thúc\n• `/bxh-noitu` — Bảng xếp hạng',
  })),
  'setup-noitu-reset': adminOnly(i => {
    setup.wordChainChannelId = setup.wordChainChannelName = null;
    saveSetup();
    return i.reply(eph('✅ Đã reset setup kênh nối từ!'));
  }),
  'setup-noitu-info': i => {
    if (!setup.wordChainChannelId) return i.reply(eph('⚠️ Chưa setup kênh nối từ!'));
    const ch = i.guild.channels.cache.get(setup.wordChainChannelId);
    return i.reply({ flags: EPH, embeds: [new EmbedBuilder().setTitle('ℹ️ SETUP NỐI TỪ').setColor('#0099FF').addFields(
      { name: '📌 Kênh', value: ch ? `${ch}` : '(không tìm thấy)' },
      { name: '🆔 ID', value: `\`${setup.wordChainChannelId}\`` })] });
  },

  thongbao: adminOnly(async i => {
    await i.deferReply({ flags: EPH });
    const target = i.options.getChannel('kenh') || findNotificationChannel(i.guild);
    if (!target) return i.editReply({ content: '❌ Không tìm thấy kênh!' });
    const input = i.options.getString('noidung');
    const result = await createAnnouncement({
      guild: i.guild, channel: target, rawContent: TEMPLATES.find(t => t.id === input)?.content || input,
      lang: i.options.getString('ngonngu') || 'vi',
    });
    return i.editReply({ content: result.ok ? `✅ Đã gửi đến ${target}!` : `❌ ${result.error}` });
  }),

  'batdau-noitu': wordChainGate((i, s) => {
    if (s.active) return i.reply(eph('⚠️ Ván nối từ đang diễn ra!'));
    Object.assign(s, { active: true, currentWord: '', lastUser: null });
    s.scores.clear();
    resetWCTimeout(i.channelId, i.channel);
    return i.reply({ embeds: [new EmbedBuilder().setTitle('🎮 NỐI TỪ BẮT ĐẦU!').setColor('#00FF88').setTimestamp().setDescription(
      `**Luật chơi:**\n1. Gửi một cụm từ bất kỳ\n2. Bot nối bằng từ cuối của bạn\n3. Người tiếp theo nối tiếp\n4. Không ai nối trong ${WORD_CHAIN_TIMEOUT / 1000}s → hết giờ\n\n🎯 Mỗi lượt đúng: **${WORD_CHAIN_POINTS} điểm**`)] });
  }),
  'ketthuc-noitu': wordChainGate(needGame((i, s) => {
    if (s.timeoutId) clearTimeout(s.timeoutId);
    s.active = false;
    const embed = new EmbedBuilder().setTitle('🛑 KẾT THÚC NỐI TỪ').setDescription(`🏆 **BXH:**\n${leaderboard(s.scores, 5)}`).setColor('#FF6B6B').setTimestamp();
    s.scores.clear();
    return i.reply({ embeds: [embed] });
  })),
  'bxh-noitu': wordChainGate(needGame((i, s) => i.reply({ embeds: [new EmbedBuilder().setTitle('🏆 BXH NỐI TỪ')
    .setDescription(leaderboard(s.scores, 10)).addFields({ name: '🎯 Từ hiện tại', value: `\`${s.currentWord || '(chưa có)'}\`` }).setColor('#FFD700').setTimestamp()] }))),

  'help-bot': i => i.reply({ flags: EPH, embeds: [new EmbedBuilder().setTitle(`📖 HƯỚNG DẪN ${BOT_NAME.toUpperCase()}`).setColor('#5865F2').addFields(
    { name: '💬 Trò chuyện', value: `Chat trong kênh chat với bot.` },
    { name: '🔨 Quản trị (Chủ server / Admin)', value: '`@bot ban @user [lý do]`\n`@bot kick @user [lý do]`\n`@bot timeout @user 10m [lý do]`\n`@bot unban @user`\n`@bot cấp role @Role cho @user`' },
    { name: '📊 Bầu chọn', value: '`@bot bau <câu hỏi> | ✅Lựa chọn 1 | ❌Lựa chọn 2 | <GIF URL> | #kênh | Time 3 day`\nKênh mặc định nếu bỏ trống; `Time` nhận `30m`, `1H`, `3 day`, `1d 12h`.' },
    { name: '📢 Thông báo', value: '`/thongbao`' },
    { name: '🎮 Nối từ', value: '`/batdau-noitu`, `/ketthuc-noitu`, `/bxh-noitu`' },
    { name: '🧹 Khác', value: '`/reset-chat` — xóa bộ nhớ chat' })] }),
};

client.on('interactionCreate', async i => {
  try {
    if (i.isButton()) {
      if (i.customId.startsWith('addrole:')) return await handleRoleButton(i);
      if (i.customId.startsWith('poll:')) return await handlePollVote(i);
      if (i.customId.startsWith('help:') || i.customId.startsWith('cmdshow:')) return await handleCmdButton(i);
      return;
    }
    if (i.isStringSelectMenu()) return await handleModSelect(i);
    if (i.isAutocomplete()) return await handleAutocomplete(i);
    if (i.isModalSubmit()) return await handleModal(i);
    if (!i.isChatInputCommand()) return;
    if (OWNER_COMMANDS.includes(i.commandName)) return await handleOwnerCommand(i);
    return await SLASH_HANDLERS[i.commandName]?.(i);
  } catch (e) {
    console.error('⚠️ Lỗi interaction:', e.message);
    try {
      if (i.isRepliable() && !i.replied && !i.deferred) await i.reply(eph('⚠️ Đã xảy ra lỗi!'));
    } catch {}
  }
});

// ============================================================
// THÀNH VIÊN: CHÀO MỪNG / TẠM BIỆT / BOOST
// ============================================================
client.on('guildMemberAdd', async member => {
  try {
    const guild = member.guild;
    const verified = guild.roles.cache.find(r => r.name === '✅ Verified');
    if (verified) await member.roles.add(verified).catch(e => console.error('Lỗi gán Verified:', e.message));

    const channel = findChannelByName(guild, WELCOME_CHANNEL_NAME);
    if (!channel) return;
    const count = guild.memberCount;
    const age = Math.floor((Date.now() - member.user.createdTimestamp) / 864e5);
    const embed = new EmbedBuilder()
      .setTitle('🎉 CHÀO MỪNG THÀNH VIÊN MỚI')
      .setDescription(`Chào mừng **${member.user.username}** đến với **${guild.name}**!\n\n📊 Bạn là thành viên thứ **${count}** của server.\n📜 **Role được tặng:** ✅ Verified\n📅 Tài khoản được tạo cách đây **${age} ngày**.\n\nChúc bạn có khoảng thời gian vui vẻ!`)
      .setColor('#FF69B4')
      .setThumbnail(member.user.displayAvatarURL({ size: 256 }))
      .setFooter({ text: `ID: ${member.id}`, iconURL: guild.iconURL() })
      .setTimestamp();
    if ([100, 500, 1000, 5000, 10000].includes(count)) {
      embed.setTitle('🎊 THÀNH VIÊN CỘT MỐC 🎊').addFields({ name: '🌟 Cột mốc', value: `Chúc mừng bạn là thành viên thứ **${count}**!` });
    }
    await safeSend(channel, { content: `👋 Chào mừng ${member}!`, embeds: [embed] }, 'WELCOME');
  } catch (e) { console.error('Lỗi guildMemberAdd:', e.message); }
});

client.on('guildMemberRemove', async member => {
  try {
    const guild = member.guild;
    const channel = findChannelByName(guild, WELCOME_CHANNEL_NAME);
    if (!channel) return;
    const days = member.joinedTimestamp ? Math.floor((Date.now() - member.joinedTimestamp) / 864e5) : null;
    const embed = new EmbedBuilder()
      .setTitle('👋 TẠM BIỆT')
      .setDescription(`**${member.user?.username || 'Một thành viên'}** đã rời server.\n\n${days === null ? '' : `📅 Thời gian ở server: **${days === 0 ? 'dưới 1 ngày' : `${days} ngày`}**.\n`}📊 Server còn **${guild.memberCount}** thành viên.\n\nChúng tôi luôn chào đón bạn quay lại.`)
      .setColor('#FF6B6B')
      .setThumbnail(member.user?.displayAvatarURL({ size: 256 }) || guild.iconURL())
      .setFooter({ text: `ID: ${member.id}`, iconURL: guild.iconURL() })
      .setTimestamp();
    await safeSend(channel, { embeds: [embed] }, 'FAREWELL');
  } catch (e) { console.error('Lỗi guildMemberRemove:', e.message); }
});

// Đăng lời chúc mừng boost + tag role. Trả về kênh đã gửi (hoặc null). isTest = gửi thử bằng lệnh `test`.
async function sendBoostAnnouncement(guild, member, isTest = false) {
  const channel = findChannelByName(guild, BOOST_CHANNEL_NAME) || guild.systemChannel;
  if (!channel) return null;
  const embed = new EmbedBuilder()
    .setTitle('🚀 CHÚC MỪNG ĐÃ TĂNG CƯỜNG MÁY CHỦ')
    .setDescription(`**${member.user.username}** vừa boost server **${guild.name}**!\n\n🌟 **Cấp boost:** Level ${guild.premiumTier}\n📊 **Số boost:** ${guild.premiumSubscriptionCount}`)
    .setColor('#FF69B4')
    .setThumbnail(member.user.displayAvatarURL({ size: 256 }))
    .setFooter({ text: 'Cảm ơn bạn đã ủng hộ server!', iconURL: guild.iconURL() })
    .setTimestamp();
  const sent = await channel.send({
    content: `${isTest ? '🧪 **TEST** — ' : ''}🎉 Chúc mừng ${member} đã tăng cường máy chủ! 🚀\n<@&${BOOST_PING_ROLE_ID}> vừa có người tăng cường máy chủ!`,
    embeds: [embed],
    allowedMentions: { users: [member.id], roles: [BOOST_PING_ROLE_ID] },
  }).catch(() => null);
  return sent ? channel : null;
}

client.on('guildMemberUpdate', async (oldM, newM) => {
  try {
    if (oldM.premiumSince || !newM.premiumSince) return;
    await sendBoostAnnouncement(newM.guild, newM);
  } catch (e) { console.error('Lỗi guildMemberUpdate:', e.message); }
});

// ============================================================
// XỬ LÝ TIN NHẮN
// ============================================================
async function handleChatChannel(message) {
  if (!canChat(message.member)) {
    const notice = new EmbedBuilder().setTitle('🚫 KHÔNG ĐỦ QUYỀN').setColor('#FF0000')
      .setDescription(`Bạn chưa đủ quyền để trò chuyện với ${BOT_NAME}. Vui lòng liên hệ quản trị viên để được cấp role phù hợp.`);
    await message.author.send({ embeds: [notice] }).catch(() => message.reply({ embeds: [notice] }).catch(() => {}));
    await message.delete().catch(() => {});
    return;
  }
  await message.channel.sendTyping().catch(() => {});
  try {
    const prompt = `${historyContext(message.channelId)}Người dùng: "${message.content}"\n\nHãy trả lời tiếp nối mạch hội thoại, không hỏi lại điều đã nói.`;
    let txt = await ask(chatModel, prompt);
    if (txt.startsWith('{')) txt = parseJSON(txt)?.reply || txt;
    remember(message.channelId, 'user', message.content);
    remember(message.channelId, 'bot', txt);
    await message.reply({ content: txt.slice(0, 2000), allowedMentions: { parse: [] } }).catch(() => {});
  } catch (e) { console.error('Lỗi chat:', e.message); }
}

// Chỉ người có role này mới được tag bot; tag sai → tắt tiếng
const BOT_TAG_ROLE_ID = '1578422116443750472';
const BOT_TAG_PUNISH_MS = 30 * 60e3;
async function punishBotTag(message) {
  const muted = await message.member.timeout(BOT_TAG_PUNISH_MS, 'Tagged the bot without the required role').then(() => true).catch(() => false);
  await message.delete().catch(() => {});
  if (!muted) return;
  const notice = await message.channel.send({
    content: `🔇 <@${message.author.id}> đã bị tắt tiếng 30 phút vì tag bot khi không có quyền.`,
    allowedMentions: { parse: [] },
  }).catch(() => null);
  if (notice) setTimeout(() => notice.delete().catch(() => {}), 10e3);
}

// Tag role bị giới hạn: không có 1 trong các role cho phép → xóa tin, tắt tiếng 1 ngày, báo vào kênh log
const PROTECTED_ROLE_ID = '1575166640318976060';
const PROTECTED_ROLE_ALLOWED = ['1575159743838822561', '1578422116443750472'];
const PROTECTED_ROLE_PUNISH_MS = 864e5;
const PROTECTED_ROLE_LOG_CHANNEL_ID = '1579337817174183976';
async function punishProtectedRoleTag(message) {
  await message.delete().catch(() => {});
  const muted = await message.member.timeout(PROTECTED_ROLE_PUNISH_MS, 'Tagged a protected role without permission').then(() => true).catch(() => false);
  const log = await client.channels.fetch(PROTECTED_ROLE_LOG_CHANNEL_ID).catch(() => null);
  if (!log?.isTextBased()) return;
  await log.send({
    content: `🔇 <@${message.author.id}> đã tag role <@&${PROTECTED_ROLE_ID}> trong <#${message.channelId}> khi không có quyền. Tin nhắn đã bị xóa${muted ? ' và bị tắt tiếng 1 ngày' : ' (⚠️ không thể tắt tiếng, kiểm tra quyền/thứ tự role của bot)'}.`,
    allowedMentions: { users: [message.author.id] },
  }).catch(() => {});
}

client.on('messageCreate', async message => {
  // Kênh lệnh: tin nhắn của bot tự xóa (trừ bảng lệnh), tin nhắn người dùng xóa sau khi xử lý xong
  const inCmdChannel = !!message.guild && !!setup.cmdChannelId && message.channelId === setup.cmdChannelId;
  if (inCmdChannel && message.author.bot) {
    if (message.author.id === client.user.id && message.embeds[0]?.title !== '📖 BẢNG LỆNH') {
      setTimeout(() => message.delete().catch(() => {}), message.components.length || (message.content.includes('**#') || /^(?:🛡️|🎬|👀)/.test(message.content)) ? 5 * 60e3 : 5e3);
    }
    return;
  }
  try {
    if (message.author.bot || !message.guild) return;
    const mentioned = botMention().test(message.content);
    if (mentioned && message.member && message.author.id !== message.guild.ownerId && !message.member.roles.cache.has(BOT_TAG_ROLE_ID)) {
      return void await punishBotTag(message);
    }
    if (message.member && message.author.id !== message.guild.ownerId
      && (message.mentions.roles.has(PROTECTED_ROLE_ID) || message.content.includes(`<@&${PROTECTED_ROLE_ID}>`))
      && !PROTECTED_ROLE_ALLOWED.some(id => message.member.roles.cache.has(id))) {
      return void await punishProtectedRoleTag(message);
    }
    const text = message.content.replace(botMention(), '').trim().normalize('NFC');
    const inWordChain = isWordChainChannel(message.channelId);
    const inChat = message.channelId === setup.chatChannelId;

    // Kênh lệnh riêng: gõ số → mẫu lệnh, gõ help → hướng dẫn (không cần tag bot)
    if (setup.cmdChannelId && message.channelId === setup.cmdChannelId && canUseAdmin(message.member, message.guild)) {
      const t = message.content.trim();
      const yt = t.match(YT_RE);
      if (yt) return void await reupVideo(message, yt[0]);
      if (/^help$/i.test(t)) {
        await message.delete().catch(() => {});
        return void await message.channel.send({ embeds: [buildHelpEmbed('vi')], components: [helpRow('vi')] }).catch(() => {});
      }
    }

    // Thành viên thường: chỉ được tự nhận role cho phép
    const selfRole = mentioned && text.match(SELF_ROLE_RE);
    if (selfRole && !canUseAdmin(message.member, message.guild)) return await handleSelfRole(message, selfRole[1]);

    // Admin tag bot để ra lệnh (bầu chọn, role, ban/kick/timeout...)
    if (mentioned && text && canUseAdmin(message.member, message.guild)) {
      console.log(`📨 [CMD] ${message.author.tag}: "${text.slice(0, 200)}"`);
      if (await handleAdminCommand(message, text, !inWordChain && !inChat)) return;
    }

    if (await checkMentionSpam(message)) return;
    if (inWordChain) return await handleWordChain(message);
    if (inChat) return await handleChatChannel(message);
  } catch (e) { console.error('⚠️ Lỗi messageCreate:', e.message); }
  finally { if (inCmdChannel) message.delete().catch(() => {}); }
});

// ============================================================
// KHI BOT ONLINE
// ============================================================
let started = false;
async function onReady() {
  if (started) return;
  started = true;
  console.log(`🟢 ${BOT_NAME} online: ${client.user.tag}`);
  loadSetup();
  polls = readJSON(FILES.polls, {});
  rolePanels = readJSON(FILES['role-panels'], {});
  iconPanels = readJSON(FILES['icon-panels'], {});
  pendingMessages = readJSON(FILES.pending_messages, []);

  sweepPolls();
  setInterval(sweepPolls, 30e3);
  setInterval(() => flushPending().catch(console.error), 5 * 60e3);
  if (pendingMessages.length) setTimeout(() => flushPending().catch(console.error), 10e3);
  await registerSlashCommands();
}
client.once('clientReady', onReady);
client.once('ready', onReady);

client.on('channelUpdate', (_, n) => {
  if (n.id === setup.wordChainChannelId && n.name !== setup.wordChainChannelName) {
    setup.wordChainChannelName = n.name;
    saveSetup();
  }
});

client.on('guildCreate', async guild => {
  if (!setup.blockedGuilds.some(e => e.id === guild.id)) return;
  console.log(`🚫 [OUT-VINHVIEN] Được mời vào ${guild.name} (${guild.id}), đang rời lại...`);
  await guild.leave().catch(e => console.error(`❌ Không thể rời server ${guild.name}:`, e.message));
});

const discordToken = process.env.DISCORD_TOKEN?.trim();
if (!discordToken) {
  console.error('DISCORD_TOKEN is missing. Add it in Render → Environment.');
  process.exit(1);
}
client.login(discordToken).catch(e => {
  console.error('Discord login failed:', e.message);
  process.exit(1);
});
