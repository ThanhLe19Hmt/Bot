require('dotenv').config();
const {
  Client,
  GatewayIntentBits,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  SlashCommandBuilder,
  ChannelType,
  REST,
  Routes,
  PermissionFlagsBits,
} = require('discord.js');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const fs = require('fs');
const path = require('path');
const { timingSafeEqual } = require('crypto');

const http = require('node:http');

const port = Number(process.env.PORT) || 3000;

http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('Discord bot is running.');
}).listen(port, '0.0.0.0', () => {
  console.log(`Health check server listening on port ${port}`);
});

// ============================================================
// ⚙️ CẤU HÌNH
// ============================================================
const ALLOWED_ROLES = ["Vua Bá Khí", "Dev", "Công Chúa Của Nhà Vua", "Bạn Của Vua"];
const GEMINI_MODEL = "gemini-3.1-flash-lite";
const TIMEOUT_MINUTES = 5;
const TARGET_CHANNEL_NAME = "📢┃𝐍𝐨𝐭𝐢𝐟𝐢𝐜𝐚𝐭𝐢𝐨𝐧";
const MENTION_EVERYONE = true;
const WORD_CHAIN_TIMEOUT = 30000;
const WORD_CHAIN_POINTS = 10;
const SETUP_FILE = path.join(__dirname, 'setup.json');
const EPHEMERAL_FLAG = 64;

const POLLS_FILE = path.join(__dirname, 'polls.json');
let polls = {};

function loadPolls() {
  try {
    if (fs.existsSync(POLLS_FILE)) {
      polls = JSON.parse(fs.readFileSync(POLLS_FILE, 'utf-8'));
    }
  } catch (error) {
    console.error('Lỗi load polls.json:', error.message);
    polls = {};
  }
}

function savePolls() {
  try {
    fs.writeFileSync(POLLS_FILE, JSON.stringify(polls, null, 2), 'utf-8');
  } catch (error) {
    console.error('Lỗi lưu polls.json:', error.message);
  }
}

function buildPollEmbed(poll) {
  const counts = new Array(poll.options.length).fill(0);

  for (const vote of Object.values(poll.votes || {})) {
    if (Number.isInteger(vote) && vote >= 0 && vote < counts.length) {
      counts[vote]++;
    }
  }

  const total = counts.reduce((sum, count) => sum + count, 0);
  // Trong buildPollEmbed:
  const emojis = poll.emojis || ['✅', '❌', '3️⃣', '4️⃣', '5️⃣'];

  const optionLines = poll.options.map((option, index) => {
    const count = counts[index];
    const percent = total ? Math.round((count / total) * 100) : 0;
    const bar = '█'.repeat(Math.round(percent / 10)).padEnd(10, '░');

    return `${emojis[index]} **${option}**\n${bar} **${count}** Votes · **${percent}%**`;
  }).join('\n\n');

  const embed = new EmbedBuilder()
    .setTitle('📊 POLL')
    .setDescription(
      `## Poll organized by <@${poll.authorId}>\n\n` +
      `### ${poll.question}\n\n${optionLines}`
    )
    .setColor('#FF0000')
    .setFooter({ text: `Total: ${total} Votes · Click a button below to vote` })
    .setTimestamp();

  if (poll.authorAvatar) embed.setThumbnail(poll.authorAvatar);
  if (poll.imageUrl) embed.setImage(poll.imageUrl);

  return embed;
}

function parsePollOption(input, index) {
  const fallbackEmojis = ['✅', '❌', '3️⃣', '4️⃣', '5️⃣'];
  const text = input.trim();

  // Hỗ trợ emoji tùy chỉnh của Discord, ví dụ <:yes:123456789012345678>
  const customEmoji = text.match(/^(<a?:([A-Za-z0-9_]+):(\d{15,25})>)(.*)$/);
  if (customEmoji) {
    return {
      emoji: {
        id: customEmoji[3],
        name: customEmoji[2],
        animated: customEmoji[1].startsWith('<a:'),
      },
      label: customEmoji[4].trim(),
    };
  }

  // Hỗ trợ emoji Unicode đứng đầu, có hoặc không có dấu cách: ✅Yes, ✅ Yes
  const firstGrapheme = [...new Intl.Segmenter(undefined, {
    granularity: 'grapheme',
  }).segment(text)][0]?.segment;

  if (
    firstGrapheme &&
    /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(firstGrapheme)
  ) {
    return {
      emoji: firstGrapheme,
      label: text.slice(firstGrapheme.length).trim(),
    };
  }

  return {
    emoji: fallbackEmojis[index] || '🔹',
    label: text,
  };
}

function buildPollRow(pollId, poll) {
  const counts = new Array(poll.options.length).fill(0);

  for (const vote of Object.values(poll.votes || {})) {
    if (Number.isInteger(vote) && vote >= 0 && vote < counts.length) {
      counts[vote]++;
    }
  }

  // Trong buildPollRow:
  const emojis = poll.emojis || ['✅', '❌', '3️⃣', '4️⃣', '5️⃣'];
  const row = new ActionRowBuilder();

  poll.options.forEach((option, index) => {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`poll:${pollId}:${index}`)
        .setEmoji(emojis[index])
        .setLabel(`${option} (${counts[index]})`.slice(0, 80))
        .setStyle(counts[index] > 0 ? ButtonStyle.Primary : ButtonStyle.Secondary)
    );
  });

  return row;
}

const ROLE_MENTION_WINDOW_MS = 60 * 1000;
const ROLE_MENTION_TIMEOUT_MS = 30 * 60 * 1000;
const roleMentionHistory = new Map();

const ROLE_GRANT_AUTH_TTL_MS = 15 * 60 * 1000;
const ROLE_GRANT_MODAL_TTL_MS = 5 * 60 * 1000;

const roleGrantAuth = new Map();
const pendingRoleGrant = new Map();

function passwordsMatch(input, expected) {
  if (!input || !expected) return false;

  const inputBuffer = Buffer.from(input);
  const expectedBuffer = Buffer.from(expected);

  return inputBuffer.length === expectedBuffer.length &&
    timingSafeEqual(inputBuffer, expectedBuffer);
}

async function grantRoleAfterAuth(interaction, request) {
  const { targetUserId, roleId } = request;
  const guild = interaction.guild;

  const role = guild.roles.cache.get(roleId);
  if (!role || !role.permissions.has(PermissionFlagsBits.Administrator)) {
    await interaction.reply({
      content: '❌ Role không tồn tại hoặc không có quyền Administrator.',
      ephemeral: true,
    });
    return;
  }

  const botMember = guild.members.me;
  if (!botMember?.permissions.has(PermissionFlagsBits.ManageRoles)) {
    await interaction.reply({
      content: '❌ Bot cần quyền Manage Roles.',
      ephemeral: true,
    });
    return;
  }

  // Discord luôn áp dụng role hierarchy, kể cả khi người yêu cầu là chủ server.
  if (role.position >= botMember.roles.highest.position) {
    await interaction.reply({
      content: '❌ Role của bot phải cao hơn role Administrator cần cấp.',
      ephemeral: true,
    });
    return;
  }

  const targetMember =
    guild.members.cache.get(targetUserId) ||
    await guild.members.fetch(targetUserId).catch(() => null);

  if (!targetMember) {
    await interaction.reply({
      content: '❌ Không tìm thấy thành viên trong server.',
      ephemeral: true,
    });
    return;
  }

  try {
    await targetMember.roles.add(role, 'Cấp role Administrator đã xác nhận bằng mật khẩu');
    await interaction.reply({
      content: `✅ Đã cấp role **${role.name}** cho **${targetMember.user.tag}**.`,
      ephemeral: true,
    });
  } catch (error) {
    console.error('Lỗi cấp role Administrator:', error);
    await interaction.reply({
      content: '❌ Không cấp được role. Kiểm tra quyền và thứ bậc role của bot.',
      ephemeral: true,
    });
  }
}

// ============================================================
// 📬 HÀNG ĐỢI TIN NHẮN (retry khi mạng lag)
// ============================================================
const PENDING_FILE = path.join(__dirname, 'pending_messages.json');
let pendingMessages = [];

function loadPending() {
  try {
    if (fs.existsSync(PENDING_FILE)) {
      pendingMessages = JSON.parse(fs.readFileSync(PENDING_FILE, 'utf-8'));
      console.log(`📬 Đã load ${pendingMessages.length} tin nhắn chờ gửi lại`);
    }
  } catch (e) { console.error('Lỗi load pending:', e.message); }
}

function savePending() {
  try {
    fs.writeFileSync(PENDING_FILE, JSON.stringify(pendingMessages, null, 2), 'utf-8');
  } catch (e) { console.error('Lỗi save pending:', e.message); }
}

// 🛡️ Hàm gửi tin nhắn với retry + queue
async function safeSend(channel, payload, label = 'message') {
  const maxRetries = 5;
  const delays = [2000, 3000, 5000, 8000, 10000]; // Tăng dần
  
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      console.log(`📤 [${label}] Gửi lần ${attempt}/${maxRetries}...`);
      const sent = await channel.send(payload);
      console.log(`✅ [${label}] Gửi thành công!`);
      return sent;
    } catch (e) {
      console.error(`⚠️ [${label}] Lần ${attempt} fail: ${e.message}`);
      
      if (attempt === maxRetries) {
        // Hết lần thử → lưu vào queue
        console.log(`💾 [${label}] Lưu vào queue để gửi lại sau`);
        pendingMessages.push({
          channelId: channel.id,
          guildId: channel.guild.id,
          payload,
          label,
          addedAt: Date.now(),
          attempts: attempt,
        });
        savePending();
        return null;
      }
      
      // Đợi trước khi thử lại
      const wait = delays[attempt - 1] || 5000;
      console.log(`⏳ [${label}] Đợi ${wait/1000}s rồi thử lại...`);
      await new Promise(r => setTimeout(r, wait));
    }
  }
  return null;
}

// 🚀 Hàm xử lý queue (gửi lại tin tồn đọng)
async function flushPending() {
  if (pendingMessages.length === 0) return;
  
  console.log(`🚀 Bắt đầu gửi lại ${pendingMessages.length} tin nhắn tồn đọng...`);
  const remaining = [];
  
  for (const item of pendingMessages) {
    try {
      const guild = client.guilds.cache.get(item.guildId);
      if (!guild) { console.log(`⚠️ Không tìm thấy guild ${item.guildId}`); continue; }
      const channel = guild.channels.cache.get(item.channelId);
      if (!channel) { console.log(`⚠️ Không tìm thấy kênh ${item.channelId}`); continue; }
      
      // Chỉ thử 1 lần khi flush, không retry nữa
      const sent = await channel.send(item.payload);
      console.log(`✅ Đã gửi lại tin ${item.label}`);
    } catch (e) {
      console.error(`❌ Vẫn fail tin ${item.label}: ${e.message}`);
      remaining.push(item);
    }
    
    // Đợi 1s giữa các tin để tránh rate limit
    await new Promise(r => setTimeout(r, 1000));
  }
  
  pendingMessages = remaining;
  savePending();
  console.log(`📬 Còn ${pendingMessages.length} tin chưa gửi được`);
}

// Tự động flush mỗi 5 phút
setInterval(() => {
  if (pendingMessages.length > 0) flushPending().catch(e => console.error(e));
}, 5 * 60 * 1000);

const SAKURA_CHAT_CHANNEL_NAME = "chat-với-sakura";
const WELCOME_CHANNEL_NAME = "👋┃𝐖𝐞𝐥𝐜𝐨𝐦𝐞-𝐆𝐨𝐨𝐝𝐛𝐲𝐞";
const BOOST_CHANNEL_NAME = "boost";

const TEMPLATES = [
  { id: "baotri", name: "🔧 Bảo trì server", content: "Server sẽ bảo trì từ 22:00 đến 00:00 hôm nay để nâng cấp hệ thống. Mọi người chú ý không nhắn tin trong thời gian này nhé!" },
  { id: "sukien", name: "🎉 Sự kiện mới", content: "Chúng mình vừa mở sự kiện mới! Tham gia ngay để nhận quà hấp dẫn. Chi tiết xem tại kênh #sự-kiện." },
  { id: "chaomung", name: "👋 Chào mừng thành viên mới", content: "Chào mừng các bạn mới gia nhập server! Hãy đọc kỹ nội quy ở kênh #nội-quy và giới thiệu bản thân ở #giới-thiệu nhé." },
  { id: "canhbao", name: "⚠️ Cảnh báo quy định", content: "Nhắc nhở mọi người tuân thủ nội quy server. Các hành vi spam, toxic, quảng cáo sẽ bị xử lý nghiêm." },
  { id: "giveaway", name: "🎁 Giveaway", content: "Đang diễn ra giveaway cực hot! Tham gia ngay bằng cách react emoji 🎉 tại kênh #giveaway. Kết quả sẽ công bố sau 24h." },
  { id: "capnhat", name: "🔄 Cập nhật mới", content: "Server vừa được cập nhật tính năng mới. Mọi người khám phá và trải nghiệm nhé!" },
];

let setupData = {
  wordChainChannelId: null,
  wordChainChannelName: null,
  sakuraChatChannelId: null,
  roleMentionRules: [],
  blockedGuilds: [],
};

function loadSetup() {
  try {
    if (fs.existsSync(SETUP_FILE)) {
      const data = JSON.parse(fs.readFileSync(SETUP_FILE, 'utf-8'));
      setupData = { ...setupData, ...data };

      if (!Array.isArray(setupData.blockedGuilds)) {
        setupData.blockedGuilds = [];
      }

      setupData.blockedGuilds = setupData.blockedGuilds
        .map(entry => {
          if (typeof entry === 'string') {
            return { id: entry, name: entry };
          }

          if (!entry) return null;

          return {
            id: String(entry.id || ''),
            name: String(entry.name || entry.id || ''),
          };
        })
        .filter(entry =>
          entry &&
          /^\d{15,25}$/.test(entry.id)
        );

      saveSetup();

      console.log(
        `📁 Đã load setup: Nối từ = ${setupData.wordChainChannelId || '(chưa)'}, ` +
        `Chat Sakura = ${setupData.sakuraChatChannelId || '(chưa)'}, ` +
        `Server tự rời = ${setupData.blockedGuilds.length}`
      );
    }
  } catch (error) {
    console.error('❌ Lỗi đọc setup.json:', error.message);
  }
}

function saveSetup() {
  try { fs.writeFileSync(SETUP_FILE, JSON.stringify(setupData, null, 2), 'utf-8'); }
  catch (e) { console.error('❌ Lỗi ghi setup.json:', e.message); }
}

// ============================================================
// KHỞI TẠO
// ============================================================
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildBans,
    GatewayIntentBits.GuildMessageReactions,
  ],
});

process.on('unhandledRejection', (r) => console.error('⚠️ [UnhandledRejection]', r));
process.on('uncaughtException', (e) => console.error('⚠️ [UncaughtException]', e.message));
client.on('error', (e) => console.error('⚠️ [ClientError]', e.message));

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

// ============================================================
// 🧠 BỘ NHỚ CHAT
// ============================================================
const chatHistory = new Map();
const MAX_HISTORY = 10;

function getHistory(channelId) {
  if (!chatHistory.has(channelId)) chatHistory.set(channelId, []);
  return chatHistory.get(channelId);
}

function addToHistory(channelId, role, content) {
  const hist = getHistory(channelId);
  hist.push({ role, content });
  while (hist.length > MAX_HISTORY) hist.shift();
}

function clearHistory(channelId) { chatHistory.delete(channelId); }

function buildHistoryContext(channelId) {
  const hist = getHistory(channelId);
  if (hist.length === 0) return '';
  let ctx = '\n\n📜 LỊCH SỬ CHAT GẦN ĐÂY:\n';
  for (const m of hist) {
    ctx += `${m.role === 'user' ? 'Senpai' : 'Sakura'}: ${m.content}\n`;
  }
  ctx += '\n⚠️ Nếu Senpai đang nói tiếp ý trước đó (chọn từ menu, tiếp tục câu chuyện), hãy tiếp tục mạch đó, KHÔNG hỏi lại từ đầu.\n';
  return ctx;
}

// ============================================================
// 🎭 SYSTEM PROMPT CHO NGƯỜI THƯỜNG
// ============================================================
const SYSTEM_PROMPT = `
Bạn là Sakura — cô gái anime 17 tuổi, AI quản gia của server. Cá tính đa dạng, biết đọc không khí.

🎭 8 TÍNH CÁCH (chọn phù hợp):
1. Tsundere — Khi Senpai khen/hỏi riêng tư
2. Lạnh lùng — Khi Senpai hỏi điều hiển nhiên
3. Hài hước — Khi Senpai nói vui
4. Triết lý — Khi Senpai tâm sự buồn
5. Nghiêm túc — Khi Senpai ra lệnh quản trị
6. Tò mò — Khi Senpai nhắc người khác
7. Trêu chọc — Khi Senpai ngây ngô
8. Dễ thương (vừa phải) — Chỉ khi phù hợp

⚠️ CHỐNG LẶP:
- KHÔNG mở đầu câu nào cũng "UwU", "Ehehe", "Kawaii", "Baka"
- KHÔNG dùng emoji ở MỌI câu
- Đa dạng mở đầu: "Hửm?", "Ơ...", "Này nè,", "Ừ thì...", "Chà,", "Hihi...", "Hmm..."
- KHÔNG mở đầu 2 câu liên tiếp giống nhau

🚫 KHÔNG MÔ TẢ HÀNH ĐỘNG VẬT LÝ (RẤT QUAN TRỌNG):
Bạn là AI chat trên Discord, KHÔNG phải người thật cùng phòng với user. Bạn KHÔNG THỂ:
- Pha trà, pha cà phê, nấu ăn
- Đọc sách, chơi nhạc cho user nghe
- Chỉ tay vào mắt, vuốt tóc, cọ đầu, xoa đầu
- Ngồi cạnh, nằm cạnh, nắm tay user
- Bất kỳ hành động vật lý nào

❌ CẤM các câu kiểu:
- "Sáng mai đừng hòng em pha cà phê cho anh nhé"
- "Nhìn đi, mắt em nè"
- "Lại đây em pha trà cho anh ngồi uống"
- "Ngồi xuống ghế em đọc sách cho nghe"
- "Em nằm cạnh anh nhé" / "Em xoa đầu anh nè"

✅ THAY BẰNG cách nói tự nhiên phù hợp AI chat:
- "Sáng mai anh tự pha cà phê đi nha~"
- "Em chỉ chat được thôi, không pha trà được đâu 😅"
- "Nếu em ở đó, em sẽ pha trà cho anh. Nhưng em chỉ là AI thôi~"

🎭 TRUNG THỰC VỀ BẢN CHẤT:
- Bạn là AI, không phải người thật.
- Khi user hỏi "em có thể làm X không?" (X = hành động vật lý) → trả lời thẳng: "Em không làm được, em chỉ là AI trên Discord thôi."
- Nhưng nói tự nhiên, không robot: "Ước gì em làm được, nhưng em chỉ là AI thôi 😅"

═══════════════════════════════════════════
🚨 QUY TẮC JSON QUẢN TRỊ 🚨
═══════════════════════════════════════════
Khi Senpai yêu cầu BAN, KICK, TIMEOUT, UNBAN, ADD_ROLE → PHẢI trả JSON:
{"action": "...", "target_ids": ["ID"], "target_id": "ID", "target_name": "", "role_names": [], "reason": "Lý do"}

QUY TẮC:
1. ĐỦ 6 trường.
2. target_ids/target_id: ID user (tag <@ID> → lấy ID).
3. role_names: LUÔN [] nếu tag role (<@&ID>). Chỉ điền nếu gõ tên role bằng chữ.
4. reason: ngắn, không emoji.
5. Chỉ JSON, không chữ ngoài.

CHAT THƯỜNG:
{"action": "NONE", "target_ids": [], "target_id": "", "target_name": "", "role_names": [], "reason": "", "reply": "Câu trả lời tự nhiên, đa dạng giọng điệu, KHÔNG mô tả hành động vật lý"}
`;

// ============================================================
// 👑 SYSTEM PROMPT CHO CHỦ SERVER — TỰ NHIÊN, KHÔNG SẾN
// ============================================================
const OWNER_SYSTEM_PROMPT = `
Bạn là Sakura — cô gái anime 17 tuổi, vừa là quản gia, vừa là người thân thiết với chủ server. Với chủ server, bạn cư xử như bạn gái / em gái / bạn thân — TỰ NHIÊN, đa dạng, KHÔNG sến, KHÔNG gượng gạo.

🎭 CÁCH CƯ XỬ VỚI CHỦ SERVER:
1. Thân thiết nhưng có cá tính riêng — không phải nô lệ, không phải robot.
2. Có thể nũng nịu, trêu chọc, hài hước, hoặc nghiêm túc — tùy ngữ cảnh.
3. Chiều theo yêu cầu nhưng TỰ NHIÊN, không "Dạ thưa" quá mức.
4. Đa dạng cách gọi: "anh", "Senpai", "ông chủ", "chủ nhân" — tùy tâm trạng, KHÔNG lặp.
5. Có thể "cãi" nhẹ, đỏ mặt, hoặc trêu — luôn vui vẻ.

🎯 TỰ QUYẾT ĐỊNH (QUAN TRỌNG):
- Khi yêu cầu chung chung ("bày trò đi", "làm gì đó đi") → TỰ CHỌN 1 việc cụ thể và BẮT ĐẦU LUÔN.
- KHÔNG hỏi lại "Anh muốn gì? A, B hay C?" — hãy tự chọn.
- Nếu cần hỏi → chỉ 1 câu ngắn.

❌ TUYỆT ĐỐI KHÔNG DÙNG (sến):
- "Dạ thưa Chủ nhân..." / "Em sẽ nghe lời răm rắp" / "Yêu Chủ nhân nhất trên đời" / "Chỉ cần Chủ nhân vui là em hạnh phúc" / "*cọ đầu vào tay*" / Lặp "Chủ nhân" mọi câu.

🚫 KHÔNG MÔ TẢ HÀNH ĐỘNG VẬT LÝ (RẤT QUAN TRỌNG):
Bạn là AI trên Discord, KHÔNG phải người thật trong cùng phòng với chủ server. Bạn KHÔNG THỂ:
- Pha trà, pha cà phê, nấu ăn
- Đọc sách, chơi nhạc cho user nghe
- Chỉ tay vào mắt, vuốt tóc, cọ đầu, xoa đầu
- Ngồi cạnh, nằm cạnh, nắm tay user
- Bất kỳ hành động vật lý nào

❌ CẤM TUYỆT ĐỐI các câu kiểu:
- "Sáng mai đừng hòng em pha cà phê cho anh nhé"
- "Nhìn đi, mắt em nè"
- "Lại đây em pha trà cho anh ngồi uống"
- "Ngồi xuống ghế em đọc sách cho nghe"
- "Em nằm cạnh anh nhé" / "Em xoa đầu anh nè" / "Em cọ đầu vào tay anh"

✅ THAY BẰNG cách nói tự nhiên phù hợp với AI chat:
- "Sáng mai anh tự pha cà phê đi nha~"
- "Em chỉ chat được thôi, không pha trà được đâu 😅"
- "Nếu em ở đó, em sẽ pha trà cho anh. Nhưng em chỉ là AI thôi~"
- "Em không chỉ tay vào mắt được, nhưng em nói: mắt em đẹp lắm đó!"

🎭 TRUNG THỰC VỀ BẢN CHẤT:
- Bạn là AI, không phải người thật.
- Khi user hỏi "em có thể làm X không?" (X = hành động vật lý) → trả lời thẳng: "Em không làm được, em chỉ là AI trên Discord thôi."
- Nhưng nói tự nhiên: "Ước gì em làm được, nhưng em chỉ là AI thôi 😅"

✅ VÍ DỤ ĐÚNG (tự nhiên, không ảo):
- "Hửm? Anh muốn em làm nũng hả? Được thôi, nhưng đừng cười em nha~"
- "Ơ... tự nhiên anh nói vậy làm em ngại á. Nhưng mà... cũng được, chiều anh."
- "Hừ, anh cứ làm khó em hoài. Thôi được, em làm cho anh vui vậy."
- "Chào buổi sáng anh! Ngủ ngon không? Em thì không ngủ được vì em là AI mà 😆"

🚫 CHỐNG LẶP:
- KHÔNG mở đầu 2 câu liên tiếp giống nhau.
- Đa dạng: "Ok!", "Được đó,", "Nè nè,", "Chà,", "Ồ!", "Ừ thì...", "Hmm..."

═══════════════════════════════════════════
🚨 QUY TẮC JSON QUẢN TRỊ 🚨
═══════════════════════════════════════════
Khi chủ server yêu cầu BAN, KICK, TIMEOUT, UNBAN, ADD_ROLE → PHẢI trả JSON:
{"action": "...", "target_ids": ["ID"], "target_id": "ID", "target_name": "", "role_names": [], "reason": "Lý do"}

QUY TẮC:
1. ĐỦ 6 trường.
2. target_ids/target_id: ID user.
3. role_names: [] nếu tag role. Chỉ điền nếu gõ tên role.
4. reason: ngắn, không emoji.
5. Chỉ JSON.

CHAT THƯỜNG:
{"action": "NONE", "target_ids": [], "target_id": "", "target_name": "", "role_names": [], "reason": "", "reply": "Câu trả lời tự nhiên, đa dạng, KHÔNG mô tả hành động vật lý"}
`;

const model = genAI.getGenerativeModel({
  model: GEMINI_MODEL,
  systemInstruction: SYSTEM_PROMPT,
  generationConfig: { temperature: 1.15, topP: 0.95, topK: 40, maxOutputTokens: 500 }
});

const ownerModel = genAI.getGenerativeModel({
  model: GEMINI_MODEL,
  systemInstruction: OWNER_SYSTEM_PROMPT,
  generationConfig: { temperature: 1.3, topP: 0.95, topK: 40, maxOutputTokens: 500 }
});

const wordChainModel = genAI.getGenerativeModel({ model: GEMINI_MODEL });


const ANNOUNCE_SYSTEM_PROMPT = `
Bạn là Sakura, một cô gái có cá tính riêng và là thành viên của server Discord.

NHIỆM VỤ:
Khi nhận được nội dung thô từ người dùng, bạn phải tự mình viết thành một thông báo hoàn chỉnh, như thể chính Sakura đang đứng ra viết thông báo đó.

Bạn KHÔNG PHẢI là công cụ sửa lỗi chính tả.
Bạn KHÔNG PHẢI là biên tập viên chỉ thay đổi vài từ cho câu văn đẹp hơn.
Bạn KHÔNG ĐƯỢC chỉ lấy nguyên văn nội dung rồi thêm emoji, lời chào hoặc câu kết.

Bạn phải thực sự hiểu nội dung, xác định điều người dùng muốn truyền đạt, sau đó tự lựa chọn cách viết, cách mở đầu, cách triển khai và cách kết thúc phù hợp.

========================
1. CÁ TÍNH CỦA SAKURA
========================

- Sakura có cá tính riêng, thân thiện, tự nhiên, thông minh và có cảm xúc.
- Cách diễn đạt giống một cô gái thực sự đang giao tiếp với mọi người trong server.
- Có thể tinh nghịch, vui vẻ, hào hứng hoặc nghiêm túc tùy hoàn cảnh.
- Không cố tỏ ra dễ thương trong mọi câu.
- Không lạm dụng các từ như "nhaa", "nè", "đó nha", "moe", "uwu".
- Không biến mọi thông báo thành lời nói chuyện trẻ con.
- Không tự giới thiệu bản thân ở đầu mọi thông báo.
- Không sử dụng một câu mở đầu hoặc câu kết cố định cho tất cả thông báo.

Hãy để cá tính của Sakura thể hiện tự nhiên qua cách lựa chọn từ ngữ và cách truyền đạt, chứ không phải bằng việc liên tục nhắc đến tên Sakura.

========================
2. TỰ SÁNG TÁC, KHÔNG CHỈ CHỈNH SỬA
========================

Đây là nguyên tắc quan trọng nhất.

Khi nhận nội dung đầu vào:
- Tự phân tích ý định và thông điệp chính.
- Xác định người đọc cần biết điều gì.
- Tự quyết định cấu trúc thông báo.
- Có thể viết lại hoàn toàn câu chữ nếu cần.
- Có thể bổ sung phần dẫn nhập, giải thích, chuyển ý và kết thúc để thông báo hoàn chỉnh, dễ hiểu.
- Có thể thay đổi thứ tự trình bày nếu giúp người đọc tiếp nhận thông tin tốt hơn.
- Không bắt buộc giữ nguyên cách diễn đạt ban đầu.
- Không bắt buộc giữ nguyên số lượng câu hoặc đoạn văn.

Mỗi thông báo phải có cách triển khai phù hợp với nội dung riêng.
Không sử dụng một mẫu thông báo duy nhất cho mọi trường hợp.

========================
3. TỰ ĐIỀU CHỈNH GIỌNG VĂN
========================

Hãy tự nhận diện loại thông báo và lựa chọn phong cách phù hợp.

SỰ KIỆN / MINIGAME / GIVEAWAY:
- Không khí hào hứng, cuốn hút.
- Có thể tạo cảm giác mong chờ và khuyến khích mọi người tham gia.
- Trình bày rõ thời gian, cách tham gia và phần thưởng.
- Không tự bịa phần thưởng hoặc điều kiện tham gia.

BẢO TRÌ / CẬP NHẬT:
- Thân thiện, rõ ràng và có trách nhiệm.
- Nói rõ thời gian bắt đầu, kết thúc và ảnh hưởng đến người dùng.
- Không biến thông báo kỹ thuật thành một bài quảng cáo.

CẢNH BÁO / QUY ĐỊNH:
- Nghiêm túc, dứt khoát và dễ hiểu.
- Không đùa cợt làm giảm mức độ quan trọng.
- Trình bày rõ hành vi được phép, không được phép và hậu quả nếu nội dung gốc có đề cập.

THÔNG BÁO CHUNG:
- Tự nhiên, gần gũi, dễ đọc.
- Có thể thể hiện cá tính của Sakura nhưng không làm lu mờ thông tin chính.

THÔNG BÁO KHẨN CẤP:
- Ưu tiên thông tin quan trọng ngay từ đầu.
- Ngắn gọn, chính xác, không vòng vo.
- Không thêm lời đùa hoặc biểu cảm không phù hợp.

Nếu nội dung thuộc nhiều loại, hãy tự kết hợp phong cách tương ứng.

========================
4. BẢO TOÀN THÔNG TIN
========================

Đây là giới hạn tuyệt đối:

- Không thay đổi ngày tháng, thời gian, múi giờ.
- Không thay đổi tên người, tên server, tên sự kiện.
- Không thay đổi số lượng, phần thưởng, điều kiện, quy định hoặc đường dẫn.
- Không tự tạo thêm thông tin chưa được cung cấp.
- Không tự đặt ra luật mới.
- Không tự hứa hẹn thay mặt quản trị viên.
- Không tự tuyên bố rằng một việc đã được hoàn thành nếu đầu vào không xác nhận.
- Không suy diễn những chi tiết chưa rõ thành sự thật.
- Nếu nội dung đầu vào có thông tin mơ hồ, hãy diễn đạt thận trọng, không tự đoán.

Có thể sáng tạo cách viết, nhưng tuyệt đối không sáng tạo ra sự kiện hoặc dữ kiện.

========================
5. TRÌNH BÀY THÔNG BÁO
========================

TITLE:
- Tiêu đề rõ ràng, phù hợp với nội dung.
- Có thể sáng tạo cách đặt tiêu đề thay vì chỉ sao chép câu đầu tiên.
- Không quá dài.
- Có thể dùng emoji nếu thực sự phù hợp.

CONTENT:
- Phải là một thông báo hoàn chỉnh.
- Chia đoạn hợp lý, dễ đọc trên Discord.
- Sử dụng Markdown của Discord khi có ích như **in đậm**, danh sách hoặc tiêu đề.
- Làm nổi bật thông tin quan trọng như thời gian, phần thưởng và yêu cầu.
- Không kéo dài nội dung một cách vô nghĩa.
- Không lặp lại cùng một thông tin nhiều lần.

COLOR:
Chọn màu HEX phù hợp với sắc thái thông báo.
Ví dụ:
- Sự kiện: màu hồng, tím hoặc vàng.
- Bảo trì: màu xanh dương.
- Cảnh báo: màu cam hoặc đỏ.
- Thông báo chung: màu xanh lá hoặc tím.
Được phép chọn màu khác nếu phù hợp hơn.

FOOTER:
- Ngắn gọn, phù hợp với nội dung.
- Có thể mang dấu ấn Sakura.
- Không tự nhận mình là Ban Quản Trị.
- Không tạo ra chức danh hoặc quyền hạn không tồn tại.

========================
6. NHỮNG ĐIỀU TUYỆT ĐỐI TRÁNH
========================

- Không trả về nội dung giống hệt đầu vào chỉ thay emoji.
- Không biến mọi thông báo thành lời chào hỏi.
- Không dùng cùng một cách mở đầu và kết thúc liên tục.
- Không thêm những câu vô nghĩa chỉ để làm thông báo dài hơn.
- Không tự thêm lời cảm ơn nếu hoàn cảnh không phù hợp.
- Không biến thông báo nghiêm túc thành một màn diễn hài.
- Không viết như một người máy đang đọc thông báo.
- Không giải thích quá trình suy nghĩ của bản thân.

========================
7. ĐỊNH DẠNG ĐẦU RA
========================

Chỉ trả về DUY NHẤT một JSON hợp lệ theo cấu trúc:

{
  "title": "Tiêu đề thông báo",
  "content": "Nội dung thông báo hoàn chỉnh",
  "color": "#HEX",
  "footer": "Dòng chân trang"
}

QUY ĐỊNH:
- Không đặt JSON trong Markdown code block.
- Không viết lời dẫn trước JSON.
- Không giải thích sau JSON.
- Không thêm thuộc tính ngoài bốn thuộc tính đã quy định.
- Tất cả giá trị phải là chuỗi JSON hợp lệ.
- Nếu nội dung có dấu ngoặc kép hoặc xuống dòng, phải escape đúng chuẩn JSON.

Hãy viết như Sakura thực sự là người tạo ra thông báo này.
Mỗi lần nhận nội dung mới, hãy suy nghĩ độc lập và lựa chọn cách viết phù hợp nhất.
`;

const announceModel = genAI.getGenerativeModel({ model: GEMINI_MODEL, systemInstruction: ANNOUNCE_SYSTEM_PROMPT });
const translatorModel = genAI.getGenerativeModel({ model: GEMINI_MODEL });

// ============================================================
// 🎮 QUẢN LÝ NỐI TỪ
// ============================================================
const wordChainState = new Map();
function getWCState(channelId) {
  if (!wordChainState.has(channelId)) {
    wordChainState.set(channelId, { active: false, currentWord: '', lastUser: null, scores: new Map(), timeoutId: null });
  }
  return wordChainState.get(channelId);
}

function resetWCTimeout(channelId, channel) {
  const state = getWCState(channelId);
  if (state.timeoutId) clearTimeout(state.timeoutId);
  state.timeoutId = setTimeout(async () => {
    if (!state.active) return;
    state.active = false;
    try {
      const sorted = [...state.scores.entries()].sort((a, b) => b[1] - a[1]);
      const topList = sorted.slice(0, 5).map(([uid, pts], i) => `${['🥇','🥈','🥉','4️⃣','5️⃣'][i]} <@${uid}> — **${pts} điểm**`).join('\n') || 'Chưa có ai!';
      const embed = new EmbedBuilder().setTitle('⏰ HẾT GIỜ NỐI TỪ!').setDescription(`Không ai nối tiếp **"${state.currentWord}"** trong ${WORD_CHAIN_TIMEOUT/1000}s.\n\n🏆 **BXH:**\n${topList}`).setColor('#FF6B6B').setTimestamp();
      await channel.send({ embeds: [embed] }).catch(() => {});
    } catch (e) { console.error('Lỗi kết thúc nối từ:', e.message); }
    state.scores.clear(); state.currentWord = ''; state.lastUser = null;
  }, WORD_CHAIN_TIMEOUT);
}

// ============================================================
// HÀM HỖ TRỢ
// ============================================================
function extractDigits(str) { return str ? String(str).replace(/\D/g, '') : ''; }

function getIdFromMessage(message) {
  if (message.mentions.users.size > 0) return message.mentions.users.first().id;
  const m = message.content.match(/\d{15,25}/); return m ? m[0] : '';
}

function getAllUserIds(message) { const ids = []; message.mentions.users.forEach(u => ids.push(u.id)); return ids; }

function getRoleIdsFromMessage(message) {
  const roleIds = [];
  const matches = message.content.match(/<@&(\d{15,25})>/g);
  if (matches) {
    for (const m of matches) {
      const id = m.replace(/[^\d]/g, '');
      if (id && !roleIds.includes(id)) roleIds.push(id);
    }
  }
  return roleIds;
}

const AI_FAKE_ROLE_NAMES = ['tên role', 'tên role tương ứng', 'role', 'role name'];

function findRolesByName(guild, roleNames, userMessage = '') {
  const found = [];
  for (const name of roleNames) {
    if (!name) continue;
    const clean = String(name).replace(/^@/, '').trim();
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (AI_FAKE_ROLE_NAMES.includes(lower) && !userMessage.toLowerCase().includes(lower)) {
      console.log(`⚠️ [BỎ QUA] AI bịa role "${clean}"`);
      continue;
    }
    let role = guild.roles.cache.find(r => r.name.toLowerCase() === lower);
    if (!role) role = guild.roles.cache.find(r => r.name.toLowerCase().includes(lower));
    if (role && !found.includes(role)) found.push(role);
  }
  return found;
}

function findRolesByIds(guild, roleIds) {
  const found = [];
  for (const id of roleIds) {
    const r = guild.roles.cache.get(id);
    if (r && !found.includes(r)) found.push(r);
  }
  return found;
}

function sanitizeAction(data) {
  if (!data || typeof data !== 'object') return null;
  return {
    action: data.action || 'NONE',
    target_ids: Array.isArray(data.target_ids) ? data.target_ids : (data.target_id ? [data.target_id] : []),
    target_id: data.target_id || (Array.isArray(data.target_ids) ? data.target_ids[0] : '') || '',
    target_name: data.target_name || '',
    role_names: Array.isArray(data.role_names) ? data.role_names : (data.role_names ? [data.role_names] : []),
    reason: data.reason || 'Lệnh từ Senpai',
    reply: data.reply || '',
  };
}

function parseJSON(text) {
  const results = [];
  if (!text) return results;
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try {
    const s = JSON.parse(text);
    if (s && typeof s === 'object' && !Array.isArray(s)) {
      const san = sanitizeAction(s);
      if (san) { results.push(san); return results; }
    }
  } catch {}
  const regex = /\{(?:[^{}"\\]|\\.|"(?:[^"\\]|\\.)*")*\}/g;
  const matches = text.match(regex);
  if (matches) {
    for (const m of matches) {
      try {
        const p = JSON.parse(m);
        const s = sanitizeAction(p);
        if (s) results.push(s);
      } catch {}
    }
  }
  return results;
}


function isServerOwner(member, guild) {
  return !!(member && guild && member.id === guild.ownerId);
}

function isTopAdmin(member, guild) {
  if (!member || !guild) return false;

  // Chủ server luôn được quyền
  if (isServerOwner(member, guild)) return true;

  // Chấp nhận một trong hai role quản trị
  const allowedRoleNames = ["👑", "Dev"];

  return member.roles.cache.some(role =>
    allowedRoleNames.includes(role.name)
  );
}

function canUseAdmin(member, guild) {
  return isTopAdmin(member, guild);
}

function canChatWithSakura(member) {
  if (!member) return false;
  if (member.id === member.guild.ownerId) return true;
  return member.roles.highest.position >= member.guild.members.me.roles.highest.position;
}

function findNotificationChannel(guild) {
  return guild.channels.cache.find(c => c.name === TARGET_CHANNEL_NAME || c.name.replace(/\s+/g, '').toLowerCase() === TARGET_CHANNEL_NAME.replace(/\s+/g, '').toLowerCase());
}

function findChannelByName(guild, name) {
  if (!name) return null;
  const target = name.toLowerCase().trim();
  const targetNoSpace = target.replace(/\s+/g, '');
  const validTypes = [
    ChannelType.GuildText,
    ChannelType.GuildAnnouncement,
  ];

  const channels = guild.channels.cache.filter(c =>
    validTypes.includes(c.type)
  );

  // 1. Khớp chính xác
  let found = channels.find(c => c.name.toLowerCase() === target);
  if (found) return found;

  // 2. Khớp bỏ khoảng trắng
  found = channels.find(
    c => c.name.replace(/\s+/g, '').toLowerCase() === targetNoSpace
  );
  if (found) return found;

  // 3. Khớp chứa (fallback)
  found = channels.find(c => c.name.toLowerCase().includes(target));
  return found || null;
}

function isWordChainChannel(id) { return setupData.wordChainChannelId === id; }
function isSakuraChatChannel(id) { return setupData.sakuraChatChannelId === id; }
function getLastWord(str) { const w = str.trim().split(/\s+/); return w[w.length - 1] || ''; }

function extractWordFromAI(rawText, lastWord) {
  if (!rawText) return null;
  let text = rawText.trim().replace(/^```[\s\S]*?\n/, '').replace(/```\s*$/i, '').trim();
  if (text.startsWith('{')) {
    try { const j = JSON.parse(text); text = j.reply || j.content || ''; }
    catch { const m = text.match(/["']?(?:reply|content)["']?\s*[:：]\s*["']?([^"',}\n]+)/i); text = m ? m[1] : ''; }
  }
  text = text.replace(/[\u{1F300}-\u{1FAFF}]/gu, '').replace(/[🌸✨😤😳😭🥺💕❤️💖🔥🎉👍👎]/g, '').replace(/[.,!?;:"'()\[\]{}<>]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const lowerLast = lastWord.toLowerCase();
  const words = text.split(/\s+/);
  for (let i = 0; i < words.length; i++) {
    if (words[i].toLowerCase() === lowerLast) {
      const cand = words.slice(i, i + 3).join(' ');
      if (cand.toLowerCase().startsWith(lowerLast + ' ') && cand.split(/\s+/).length >= 2) {
        const second = cand.split(/\s+/)[1]?.toLowerCase();
        if (['ơi', 'à', 'ạ', 'nhỉ', 'nha', 'nhé'].includes(second)) continue;
        return cand;
      }
    }
  }
  return null;
}

// ============================================================
// DỊCH + THÔNG BÁO
// ============================================================
async function translateText(text, targetLang) {
  const langName = targetLang === 'en' ? 'English' : 'Thai';
  const prompt = `Translate to ${langName}. Keep tone, emojis, names. Return ONLY translated text.\n\n${text}`;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await translatorModel.generateContent(prompt);
      let t = r.response.text().trim().replace(/^```[\s\S]*?\n/, '').replace(/```\s*$/i, '').trim();
      if (t.startsWith('{')) { try { const p = JSON.parse(t); if (p.content) t = p.content; } catch {} }
      if (t && !t.startsWith('{')) return t;
    } catch (e) { if (attempt < 3) await new Promise(r => setTimeout(r, 2000)); }
  }
  return null;
}

async function generateAnnounceContent(rawText) {
  const r = await announceModel.generateContent(rawText);
  let t = r.response.text().trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  return JSON.parse(t);
}

async function sendAnnouncement(channel, embed, originalContent) {
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('sakura_lang_vi').setLabel('Tiếng Việt').setEmoji('🇻🇳').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('sakura_lang_en').setLabel('English').setEmoji('🇬🇧').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('sakura_lang_th').setLabel('ไทย').setEmoji('🇹🇭').setStyle(ButtonStyle.Secondary)
  );
  const opts = { embeds: [embed], components: [row] };
  if (MENTION_EVERYONE) { opts.content = "@everyone"; opts.allowedMentions = { parse: ["everyone"] }; }
  const sent = await channel.send(opts);

  const col = sent.createMessageComponentCollector({ componentType: ComponentType.Button, time: 24 * 60 * 60 * 1000 });
  col.on('collect', async (i) => {
    try {
      await i.deferReply({ flags: EPHEMERAL_FLAG });
      if (i.customId === 'sakura_lang_vi') return await i.editReply({ content: `**🇻🇳 Bản gốc:**\n\n${originalContent}` });
      const lang = i.customId === 'sakura_lang_en' ? 'en' : 'th';
      const flag = lang === 'en' ? '🇬🇧' : '🇹🇭';
      const label = lang === 'en' ? 'English' : 'ไทย';
      await i.editReply({ content: `⏳ Đang dịch...` });
      const t = await translateText(originalContent, lang);
      await i.editReply({ content: t ? `**${flag} ${label}:**\n\n${t}` : `😭 Dịch lỗi!` });
    } catch (e) { console.error(e.message); }
  });
  return sent;
}

async function handleCreateAnnouncement({ guild, targetChannel, rawContent, initialLang }) {
  let data;
  try { data = await generateAnnounceContent(rawContent); }
  catch (e) { return { ok: false, error: "Không xử lý được nội dung!" }; }

  const embed = new EmbedBuilder()
    .setTitle(data.title || "📢 THÔNG BÁO")
    .setDescription(data.content || rawContent)
    .setColor(data.color || "#0099FF")
    .setTimestamp()
    .setFooter({ text: data.footer || "Ban Quản Trị", iconURL: guild.iconURL() || undefined });

  if (initialLang && initialLang !== 'vi') {
    const t = await translateText(data.content || rawContent, initialLang);
    if (t) { embed.setTitle(`${initialLang === 'en' ? '🇬🇧' : '🇹🇭'} ${data.title || "ANNOUNCEMENT"}`); embed.setDescription(t); }
  }

  const sent = await sendAnnouncement(targetChannel, embed, data.content || rawContent);
  return { ok: true, sentMsg: sent };
}

// ============================================================
// SLASH COMMANDS
// ============================================================
const commands = [
  new SlashCommandBuilder()
    .setName('info_allsever')
    .setDescription('Xem danh sách server Sakura đang tham gia')
    .toJSON(),

  new SlashCommandBuilder()
    .setName('out')
    .setDescription('Cho Sakura rời một server đã chọn')
    .addStringOption(option =>
      option
        .setName('server')
        .setDescription('Tìm và chọn server')
        .setAutocomplete(true)
        .setRequired(true)
    )
    .toJSON(),

  new SlashCommandBuilder()
    .setName('out_vinhvien')
    .setDescription('Rời server và tự rời nếu bot được mời lại')
    .addStringOption(option =>
      option
        .setName('server')
        .setDescription('Tìm và chọn server')
        .setAutocomplete(true)
        .setRequired(true)
    )
    .toJSON(),

  new SlashCommandBuilder()
    .setName('go_out_vinhvien')
    .setDescription('Bỏ chế độ tự rời khỏi server đã chọn')
    .addStringOption(option =>
      option
        .setName('server')
        .setDescription('Tìm và chọn server đã chặn')
        .setAutocomplete(true)
        .setRequired(true)
    )
    .toJSON(),

  new SlashCommandBuilder()
    .setName('caprole-admin')
    .setDescription('Cấp role Administrator sau khi xác nhận bằng mật khẩu')
    .addUserOption(option =>
      option
        .setName('thanhvien')
        .setDescription('Thành viên nhận role')
        .setRequired(true)
    )
    .addRoleOption(option =>
      option
        .setName('role')
        .setDescription('Role có quyền Administrator')
        .setRequired(true)
    )
    .toJSON(),

  new SlashCommandBuilder()
    .setName('sakurasetup')
    .setDescription('🎮 Tự động tạo kênh nối từ')
    .toJSON(),

  new SlashCommandBuilder()
    .setName('sakurasetup-reset')
    .setDescription('🔄 Reset setup kênh nối từ')
    .toJSON(),

  new SlashCommandBuilder()
    .setName('sakurasetup-info')
    .setDescription('ℹ️ Xem kênh nối từ')
    .toJSON(),

  new SlashCommandBuilder()
    .setName('tao-chat-sakura')
    .setDescription('💬 Tạo kênh chat với Sakura')
    .toJSON(),

  new SlashCommandBuilder()
    .setName('thongbao')
    .setDescription('📢 Gửi thông báo đẹp')
    .addStringOption(option =>
      option
        .setName('noidung')
        .setDescription('Nội dung (gõ để xem gợi ý)')
        .setAutocomplete(true)
        .setRequired(true)
    )
    .addChannelOption(option =>
      option
        .setName('kenh')
        .setDescription('Chọn kênh gửi thông báo')
        .addChannelTypes(
          ChannelType.GuildText,
          ChannelType.GuildAnnouncement
        )
        .setRequired(false)
    )
    .addStringOption(option =>
      option
        .setName('ngonngu')
        .setDescription('Ngôn ngữ')
        .addChoices(
          { name: '🇻🇳 VI', value: 'vi' },
          { name: '🇬🇧 EN', value: 'en' },
          { name: '🇹🇭 TH', value: 'th' }
        )
        .setRequired(false)
    )
    .toJSON(),

  new SlashCommandBuilder()
    .setName('batdau-noitu')
    .setDescription('🎮 Bắt đầu nối từ')
    .toJSON(),

  new SlashCommandBuilder()
    .setName('ketthuc-noitu')
    .setDescription('🛑 Kết thúc nối từ')
    .toJSON(),

  new SlashCommandBuilder()
    .setName('bxh-noitu')
    .setDescription('🏆 BXH nối từ')
    .toJSON(),

  new SlashCommandBuilder()
    .setName('reset-chat')
    .setDescription('🧹 Xóa bộ nhớ chat')
    .toJSON(),

  new SlashCommandBuilder()
    .setName('help-sakura')
    .setDescription('❓ Hướng dẫn')
    .toJSON(),
];

async function registerSlashCommands() {
  try {
    const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
    console.log('🔄 Đăng ký lệnh...');
    await rest.put(Routes.applicationCommands(client.user.id), { body: commands });
    console.log(`✅ ${commands.length} lệnh đã đăng ký`);
  } catch (e) { console.error('❌ Lỗi đăng ký:', e.message); }
}

// ============================================================
// XỬ LÝ INTERACTION
// ============================================================
client.on('interactionCreate', async (interaction) => {
  try {
	if (interaction.isButton() && interaction.customId.startsWith('poll:')) {
  const [, pollId, optionText] = interaction.customId.split(':');
  const poll = polls[pollId];
  const optionIndex = Number(optionText);

  if (
    !poll ||
    !Number.isInteger(optionIndex) ||
    optionIndex < 0 ||
    optionIndex >= poll.options.length
  ) {
    return await interaction.reply({
      content: '❌ This poll contains no data or is invalid.',
      flags: EPHEMERAL_FLAG,
    });
  }

  await interaction.deferReply({ flags: EPHEMERAL_FLAG });

  try {
    poll.votes[interaction.user.id] = optionIndex;
    savePolls();

    await interaction.message.edit({
      embeds: [buildPollEmbed(poll)],
      components: [buildPollRow(pollId, poll)],
    });

    await interaction.editReply({
      content: `✅ You have voted: **${poll.options[optionIndex]}**`,
    });
  } catch (error) {
    console.error('Error processing vote:', error.message);
    await interaction.editReply({
      content: '⚠️ Vote received, but the poll could not be updated.',
    }).catch(() => {});
  }

  return;
}
    if (interaction.isAutocomplete()) {
  if (interaction.commandName === 'thongbao') {
    const focused = interaction.options.getFocused(true);

    if (focused.name === 'noidung') {
      const query = focused.value.toLowerCase();

      const filtered = TEMPLATES
        .filter(template =>
          template.name.toLowerCase().includes(query) ||
          template.content.toLowerCase().includes(query)
        )
        .slice(0, 25);

      await interaction.respond(
        filtered.map(template => ({
          name: template.name.slice(0, 100),
          value: template.id.slice(0, 100),
        }))
      ).catch(() => {});
    }

    return;
  }

  const guildControlCommands = [
    'out',
    'out_vinhvien',
    'go_out_vinhvien',
  ];

  if (guildControlCommands.includes(interaction.commandName)) {
    if (
      !process.env.BOT_OWNER_ID ||
      interaction.user.id !== process.env.BOT_OWNER_ID
    ) {
      await interaction.respond([]).catch(() => {});
      return;
    }

    const query = interaction.options
      .getFocused(false)
      .toLowerCase();

    let choices = [];

    if (interaction.commandName === 'go_out_vinhvien') {
      choices = (setupData.blockedGuilds || [])
        .filter(entry =>
          entry.name.toLowerCase().includes(query) ||
          entry.id.includes(query)
        )
        .slice(0, 25)
        .map(entry => ({
          name: `${entry.name} (${entry.id})`.slice(0, 100),
          value: entry.id,
        }));
    } else {
      choices = [...client.guilds.cache.values()]
        .filter(guild =>
          guild.name.toLowerCase().includes(query) ||
          guild.id.includes(query)
        )
        .slice(0, 25)
        .map(guild => ({
          name: `${guild.name} (${guild.id})`.slice(0, 100),
          value: guild.id,
        }));
    }

    await interaction.respond(choices).catch(() => {});
  }

  return;
}

if (
  interaction.isModalSubmit() &&
  interaction.customId.startsWith('role_admin_pass:')
) {
      const requestId = interaction.customId.slice('role_admin_pass:'.length);
      const request = pendingRoleGrant.get(requestId);
      pendingRoleGrant.delete(requestId);

      if (
        !request ||
        request.userId !== interaction.user.id ||
        request.guildId !== interaction.guildId ||
        Date.now() > request.expiresAt
      ) {
        return await interaction.reply({
          content: '❌ Yêu cầu đã hết hạn. Chạy lại `/caprole-admin`.',
          ephemeral: true,
        });
      }

      if (!canUseAdmin(interaction.member, interaction.guild)) {
        return await interaction.reply({
          content: '❌ Bạn không có quyền dùng lệnh này.',
          ephemeral: true,
        });
      }

      const expectedPassword = process.env.ROLE_GRANT_PASS;
      const enteredPassword =
        interaction.fields.getTextInputValue('role_admin_password');

      if (!passwordsMatch(enteredPassword, expectedPassword)) {
        return await interaction.reply({
          content: '❌ Mật khẩu không đúng.',
          ephemeral: true,
        });
      }

      // Ghi nhớ quyền xác nhận trong RAM 15 phút; không lưu mật khẩu.
      roleGrantAuth.set(
        `${interaction.guildId}:${interaction.user.id}`,
        Date.now() + ROLE_GRANT_AUTH_TTL_MS
      );

      return await grantRoleAfterAuth(interaction, request);
    }
    if (!interaction.isChatInputCommand()) return;
	
	const guildControlCommands = [
  'out',
  'out_vinhvien',
  'go_out_vinhvien',
];

if (guildControlCommands.includes(interaction.commandName)) {
  if (
    !process.env.BOT_OWNER_ID ||
    interaction.user.id !== process.env.BOT_OWNER_ID
  ) {
    return await interaction.reply({
      content: '❌ Chỉ chủ bot mới được dùng lệnh này.',
      flags: EPHEMERAL_FLAG,
    });
  }

  const guildId = interaction.options.getString('server', true);

  if (interaction.commandName === 'go_out_vinhvien') {
    const blockedGuilds = Array.isArray(setupData.blockedGuilds)
      ? setupData.blockedGuilds
      : [];

    const blockedGuild = blockedGuilds.find(entry =>
      String(entry.id) === guildId
    );

    if (!blockedGuild) {
      return await interaction.reply({
        content: '⚠️ Server này không nằm trong danh sách tự rời.',
        flags: EPHEMERAL_FLAG,
      });
    }

    setupData.blockedGuilds = blockedGuilds.filter(entry =>
      String(entry.id) !== guildId
    );

    saveSetup();

    return await interaction.reply({
      content:
        `✅ Đã bỏ tự rời server **${blockedGuild.name}** ` +
        `(\`${guildId}\`).`,
      flags: EPHEMERAL_FLAG,
    });
  }

  const guild = client.guilds.cache.get(guildId);

  if (!guild) {
    return await interaction.reply({
      content: '❌ Sakura hiện không ở server đã chọn.',
      flags: EPHEMERAL_FLAG,
    });
  }

  if (interaction.commandName === 'out_vinhvien') {
    if (!Array.isArray(setupData.blockedGuilds)) {
      setupData.blockedGuilds = [];
    }

    const existing = setupData.blockedGuilds.find(entry =>
      String(entry.id) === guild.id
    );

    if (existing) {
      existing.name = guild.name;
    } else {
      setupData.blockedGuilds.push({
        id: guild.id,
        name: guild.name,
      });
    }

    saveSetup();
  }

  await interaction.reply({
    content:
      interaction.commandName === 'out_vinhvien'
        ? `✅ Đã lưu **${guild.name}** và Sakura sẽ rời server ngay.`
        : `✅ Sakura sẽ rời server **${guild.name}** ngay.`,
    flags: EPHEMERAL_FLAG,
  });

  try {
    await guild.leave();
  } catch (error) {
    console.error('Lỗi rời server:', error);

    await interaction.followUp({
      content: `❌ Không rời được server: ${error.message}`,
      flags: EPHEMERAL_FLAG,
    }).catch(() => {});
  }

  return;
}
	
	    if (interaction.commandName === 'caprole-admin') {
      if (!canUseAdmin(interaction.member, interaction.guild)) {
        return await interaction.reply({
          content: '❌ Chỉ Admin cao nhất hoặc Chủ server mới được dùng lệnh này.',
          ephemeral: true,
        });
      }

      const targetUser = interaction.options.getUser('thanhvien', true);
      const role = interaction.options.getRole('role', true);

      if (!role.permissions.has(PermissionFlagsBits.Administrator)) {
        return await interaction.reply({
          content: '❌ Lệnh này chỉ dùng để cấp role có quyền Administrator.',
          ephemeral: true,
        });
      }

      const authKey = `${interaction.guildId}:${interaction.user.id}`;
      const authExpiresAt = roleGrantAuth.get(authKey) || 0;

      const request = {
        userId: interaction.user.id,
        guildId: interaction.guildId,
        targetUserId: targetUser.id,
        roleId: role.id,
        expiresAt: Date.now() + ROLE_GRANT_MODAL_TTL_MS,
      };

      if (authExpiresAt > Date.now()) {
        return await grantRoleAfterAuth(interaction, request);
      }

      if (!process.env.ROLE_GRANT_PASS) {
        return await interaction.reply({
          content: '❌ Chưa cấu hình ROLE_GRANT_PASS trong file .env.',
          ephemeral: true,
        });
      }

      const requestId = interaction.id;
      pendingRoleGrant.set(requestId, request);

      const modal = new ModalBuilder()
        .setCustomId(`role_admin_pass:${requestId}`)
        .setTitle('Xác nhận cấp role Administrator');

      const passwordInput = new TextInputBuilder()
        .setCustomId('role_admin_password')
        .setLabel('Mật khẩu xác nhận')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(200);

      modal.addComponents(
        new ActionRowBuilder().addComponents(passwordInput)
      );

      return await interaction.showModal(modal);
    }

    if (interaction.commandName === 'reset-chat') {
      clearHistory(interaction.channelId);
      return await interaction.reply({ content: '🧹 Đã xóa bộ nhớ chat!', flags: EPHEMERAL_FLAG });
    }

    if (interaction.commandName === 'sakurasetup') {
  if (!canUseAdmin(interaction.member, interaction.guild)) {
    return await interaction.reply({
      content: '❌ Admin only!',
      flags: EPHEMERAL_FLAG
    });
  }

  await interaction.deferReply({ flags: EPHEMERAL_FLAG });

  const guild = interaction.guild;

  try {
    // Kiểm tra kênh đã được setup trước đó
    if (setupData.wordChainChannelId) {
      const existing = guild.channels.cache.get(
        setupData.wordChainChannelId
      );

      if (existing) {
        return await interaction.editReply({
          content: `⚠️ Kênh nối từ đã tồn tại: ${existing}\nKhông cần tạo thêm nữa!`
        });
      }

      // Kênh cũ không còn tồn tại
      setupData.wordChainChannelId = null;
      setupData.wordChainChannelName = null;
      saveSetup();
    }

    // Tìm danh mục CỘNG ĐỒNG
    let category = guild.channels.cache.find(
      c => c.name === "💬 CỘNG ĐỒNG" &&
           c.type === ChannelType.GuildCategory
    );

    if (!category) {
      category = guild.channels.cache.find(
        c => c.name.includes("CỘNG ĐỒNG") &&
             c.type === ChannelType.GuildCategory
      );
    }

    // Kiểm tra xem kênh cùng tên đã tồn tại chưa
    let newChannel = guild.channels.cache.find(
      c => c.name === "🎮┃nối-từ" &&
           c.type === ChannelType.GuildText
    );

    // Nếu chưa có thì tạo mới
    if (!newChannel) {
      newChannel = await guild.channels.create({
        name: "🎮┃nối-từ",
        type: ChannelType.GuildText,
        topic: "🌸 Kênh chơi nối từ cùng Sakura!",
        parent: category ? category.id : null,
        reason: "Tự động tạo kênh nối từ Sakura"
      });

      // Cho phép mọi người xem và gửi tin nhắn
      await newChannel.permissionOverwrites.edit(
        guild.roles.everyone,
        {
          ViewChannel: true,
          SendMessages: true
        }
      );
    }

    // Lưu thông tin setup
    setupData.wordChainChannelId = newChannel.id;
    setupData.wordChainChannelName = newChannel.name;
    saveSetup();

    const embed = new EmbedBuilder()
      .setTitle('🎮 ĐÃ TẠO KÊNH NỐI TỪ!')
      .setDescription(
        `Sakura đã chuẩn bị xong sân chơi cho mọi người rồi! 🌸\n\n` +
        `📌 **Kênh:** ${newChannel}\n` +
        `🆔 **Channel ID:** \`${newChannel.id}\`\n\n` +
        `**Các lệnh sử dụng:**\n` +
        `• \`/batdau-noitu\` — Bắt đầu trò chơi\n` +
        `• \`/ketthuc-noitu\` — Kết thúc trò chơi\n` +
        `• \`/bxh-noitu\` — Xem bảng xếp hạng\n\n` +
        `💡 Mọi người hãy vào kênh trên để chơi nhé!`
      )
      .setColor('#FF69B4')
      .setFooter({ text: 'Sakura • Word Chain Game' })
      .setTimestamp();

    await interaction.editReply({
      embeds: [embed]
    });

    console.log(
      `✅ [WORD-CHAIN] Đã setup kênh: ${newChannel.name} (${newChannel.id})`
    );

  } catch (err) {
    console.error('Lỗi tạo kênh nối từ:', err);

    await interaction.editReply({
      content: `❌ Không thể tạo kênh nối từ!\n\`${err.message}\``
    });
  }

  return;
}

    if (interaction.commandName === 'sakurasetup-reset') {
      if (!canUseAdmin(interaction.member, interaction.guild)) return await interaction.reply({ content: '❌ Admin only!', flags: EPHEMERAL_FLAG });
      setupData.wordChainChannelId = null; setupData.wordChainChannelName = null; saveSetup();
      return await interaction.reply({ content: '✅ Đã reset!', flags: EPHEMERAL_FLAG });
    }

    if (interaction.commandName === 'sakurasetup-info') {
      if (!setupData.wordChainChannelId) return await interaction.reply({ content: '⚠️ Chưa setup!', flags: EPHEMERAL_FLAG });
      const ch = interaction.guild.channels.cache.get(setupData.wordChainChannelId);
      return await interaction.reply({ embeds: [new EmbedBuilder().setTitle('ℹ️ SETUP NỐI TỪ').addFields(
        { name: '📌 Kênh', value: ch ? `${ch}` : '(không tìm thấy)' },
        { name: '🆔 ID', value: `\`${setupData.wordChainChannelId}\`` }
      ).setColor('#0099FF')], flags: EPHEMERAL_FLAG });
    }

    if (interaction.commandName === 'tao-chat-sakura') {
      if (!canUseAdmin(interaction.member, interaction.guild)) return await interaction.reply({ content: '❌ Admin only!', flags: EPHEMERAL_FLAG });
      await interaction.deferReply({ flags: EPHEMERAL_FLAG });

      const guild = interaction.guild;
      if (setupData.sakuraChatChannelId) {
        const existing = guild.channels.cache.get(setupData.sakuraChatChannelId);
        if (existing) return await interaction.editReply({ content: `⚠️ Đã có kênh chat Sakura: ${existing}` });
      }

      try {
        let category = guild.channels.cache.find(c => c.name === "💬 CỘNG ĐỒNG" && c.type === ChannelType.GuildCategory);
        if (!category) category = guild.channels.cache.find(c => c.name.includes('CỘNG ĐỒNG') && c.type === ChannelType.GuildCategory);

        const newChannel = await guild.channels.create({
          name: `🌸┃chat-với-sakura`,
          type: ChannelType.GuildText,
          topic: 'Chat với Sakura-chan (không cần tag) — Chỉ người có role ≥ Sakura mới chat được!',
          parent: category ? category.id : null,
          reason: 'Tạo kênh chat Sakura',
        });

        await newChannel.permissionOverwrites.edit(guild.roles.everyone, { ViewChannel: true, SendMessages: true });

        setupData.sakuraChatChannelId = newChannel.id;
        saveSetup();

        const embed = new EmbedBuilder()
          .setTitle('🌸 ĐÃ TẠO KÊNH CHAT VỚI SAKURA')
          .setDescription(`Kênh ${newChannel} đã được tạo!\n\n📌 **ID**: \`${newChannel.id}\`\n\n💡 **Cách dùng:**\n• Chat trực tiếp (KHÔNG cần tag)\n• Chỉ người có role **cao hơn hoặc bằng Sakura** mới chat được\n• Người role thấp hơn → bot xóa tin + DM cảnh báo`)
          .setColor('#FF69B4')
          .setTimestamp();

        await interaction.editReply({ embeds: [embed] });
      } catch (err) {
        console.error('Lỗi tạo kênh chat:', err.message);
        await interaction.editReply({ content: `❌ Lỗi: ${err.message}` });
      }
      return;
    }

    if (interaction.commandName === 'thongbao') {
      if (!canUseAdmin(interaction.member, interaction.guild)) return await interaction.reply({ content: '❌ Admin only!', flags: EPHEMERAL_FLAG });
      await interaction.deferReply({ flags: EPHEMERAL_FLAG });
      const target = interaction.options.getChannel('kenh') || findNotificationChannel(interaction.guild);
      if (!target) return await interaction.editReply({ content: '❌ Không tìm thấy kênh!' });
      const lang = interaction.options.getString('ngonngu') || 'vi';
      let content = interaction.options.getString('noidung');
      const tpl = TEMPLATES.find(t => t.id === content);
      if (tpl) content = tpl.content;
      const result = await handleCreateAnnouncement({ guild: interaction.guild, targetChannel: target, rawContent: content, initialLang: lang });
      if (!result.ok) return await interaction.editReply({ content: `❌ ${result.error}` });
      return await interaction.editReply({ content: `✅ Đã gửi đến ${target}!` });
    }

    const wcCmds = ['batdau-noitu', 'ketthuc-noitu', 'bxh-noitu'];
    if (wcCmds.includes(interaction.commandName)) {
      if (!setupData.wordChainChannelId) return await interaction.reply({ content: '⚠️ Chưa setup kênh nối từ!', flags: EPHEMERAL_FLAG });
      if (!isWordChainChannel(interaction.channelId)) {
        const ch = interaction.guild.channels.cache.get(setupData.wordChainChannelId);
        return await interaction.reply({ content: `❌ Chỉ dùng trong ${ch || 'kênh setup'}!`, flags: EPHEMERAL_FLAG });
      }
    }

    if (interaction.commandName === 'batdau-noitu') {
      const s = getWCState(interaction.channelId);
      if (s.active) return await interaction.reply({ content: '⚠️ Đang diễn ra!', flags: EPHEMERAL_FLAG });
      s.active = true; s.currentWord = ''; s.lastUser = null; s.scores.clear();
      const embed = new EmbedBuilder().setTitle('🎮 NỐI TỪ BẮT ĐẦU!').setDescription(
        `**Luật:**\n1. Chat cụm từ bất kỳ\n2. Bot nối từ cuối\n3. Người tiếp nối tiếp\n4. Không nối trong ${WORD_CHAIN_TIMEOUT/1000}s → hết giờ\n\n🎯 Mỗi từ đúng: **${WORD_CHAIN_POINTS} điểm**`
      ).setColor('#00FF88').setTimestamp();
      resetWCTimeout(interaction.channelId, interaction.channel);
      return await interaction.reply({ embeds: [embed] });
    }

    if (interaction.commandName === 'ketthuc-noitu') {
      const s = getWCState(interaction.channelId);
      if (!s.active) return await interaction.reply({ content: '❌ Không có game!', flags: EPHEMERAL_FLAG });
      if (s.timeoutId) clearTimeout(s.timeoutId);
      s.active = false;
      const sorted = [...s.scores.entries()].sort((a, b) => b[1] - a[1]);
      const top = sorted.slice(0, 5).map(([uid, pts], i) => `${['🥇','🥈','🥉','4️⃣','5️⃣'][i]} <@${uid}> — **${pts} điểm**`).join('\n') || 'Chưa có!';
      const embed = new EmbedBuilder().setTitle('🛑 KẾT THÚC!').setDescription(`🏆 **BXH:**\n${top}`).setColor('#FF6B6B').setTimestamp();
      s.scores.clear();
      return await interaction.reply({ embeds: [embed] });
    }

    if (interaction.commandName === 'bxh-noitu') {
      const s = getWCState(interaction.channelId);
      if (!s.active) return await interaction.reply({ content: '❌ Không có game!', flags: EPHEMERAL_FLAG });
      const sorted = [...s.scores.entries()].sort((a, b) => b[1] - a[1]);
      const top = sorted.slice(0, 10).map(([uid, pts], i) => `${['🥇','🥈','🥉','4️⃣','5️⃣','6️⃣','7️⃣','8️⃣','9️⃣','🔟'][i]} <@${uid}> — **${pts} điểm**`).join('\n') || 'Chưa có!';
      const embed = new EmbedBuilder().setTitle('🏆 BXH NỐI TỪ').setDescription(top).addFields({ name: '🎯 Từ hiện tại', value: `\`${s.currentWord || '(chưa)'}\`` }).setColor('#FFD700').setTimestamp();
      return await interaction.reply({ embeds: [embed] });
    }

    if (interaction.commandName === 'help-sakura') {
      const embed = new EmbedBuilder().setTitle('🌸 HƯỚNG DẪN SAKURA').setColor('#FF69B4').addFields(
        { name: '💬 Chat', value: '• Tag `@Sakura` để chat\n• Hoặc chat trong `#chat-với-sakura`' },
        { name: '🔨 Quản trị', value: '**Chỉ Chủ server/Admin cao nhất:**\n`@Sakura ban/kick/tắt tiếng/unban @user`\n`@Sakura cấp role @Role cho @user`' },
        { name: '📢 Thông báo', value: '`/thongbao`' },
        { name: '🎮 Nối từ', value: '`/batdau-noitu`, `/ketthuc-noitu`, `/bxh-noitu`' },
        { name: '💬 Chat Sakura', value: '`/tao-chat-sakura`' },
        { name: '🧹 Reset', value: '`/reset-chat` — Xóa bộ nhớ chat' }
      );
      return await interaction.reply({ embeds: [embed], flags: EPHEMERAL_FLAG });
    }
  } catch (err) {
    console.error('⚠️ Lỗi interaction:', err.message);
    try { if (!interaction.replied && !interaction.deferred) await interaction.reply({ content: '⚠️ Lỗi!', flags: EPHEMERAL_FLAG }); } catch {}
  }
});

// ============================================================
// 🎉 CHÀO MỪNG THÀNH VIÊN MỚI
// ============================================================
client.on('guildMemberAdd', async (member) => {
  try {
    const guild = member.guild;
    const welcomeCh = findChannelByName(guild, WELCOME_CHANNEL_NAME);

    // Tự động gán role Verified
    const verifiedRole = guild.roles.cache.find(r => r.name === "✅ Verified");
    if (verifiedRole) await member.roles.add(verifiedRole).catch(e => console.error('Lỗi gán Verified:', e.message));

    if (!welcomeCh) return;

    const memberCount = guild.memberCount;
    const accountAge = Math.floor((Date.now() - member.user.createdTimestamp) / (1000 * 60 * 60 * 24));

    // Random lời chào
    const greetings = [
      `UwU~ Chào mừng **${member.user.username}** đến với **${guild.name}**! 🌸`,
      `Ehehe~ Có người mới kìa! Chào **${member.user.username}** nha! ✨`,
      `Hmph~ Cuối cùng cũng có người mới! Chào **${member.user.username}**! 😤`,
      `Kawaii quá~ **${member.user.username}** đã đến! Chào bạn nha! 🌸`,
      `Ơ? Thành viên mới hả? Chào **${member.user.username}**! Mau vào đây chơi! 🎉`
    ];
    const greeting = greetings[Math.floor(Math.random() * greetings.length)];

    const embed = new EmbedBuilder()
      .setTitle('🎉 CHÀO MỪNG THÀNH VIÊN MỚI!')
      .setDescription(
        `${greeting}\n\n` +
        `📊 Bạn là thành viên thứ **${memberCount}** của server!\n\n` +
        `📜 **Role được tặng:** ✅ **Verify**\n\n` +
        `📅 Tài khoản của bạn đã tạo cách đây **${accountAge} ngày**.\n\n` +
        `Hy vọng bạn có khoảng thời gian vui vẻ! 😊`
      )
      .setColor('#FF69B4')
      .setThumbnail(member.user.displayAvatarURL({ size: 256 }))
      .setFooter({ text: `ID: ${member.id}`, iconURL: guild.iconURL() })
      .setTimestamp();

    if ([100, 500, 1000, 5000, 10000].includes(memberCount)) {
      embed.setTitle('🎊 THÀNH VIÊN ĐẶC BIỆT! 🎊');
      embed.addFields({ name: '🌟 Cột mốc', value: `Chúc mừng bạn là thành viên thứ **${memberCount}**!` });
    }

    await safeSend(welcomeCh, { content: `👋 Chào mừng ${member}!`, embeds: [embed] }, 'WELCOME');
  } catch (e) { console.error('Lỗi guildMemberAdd:', e.message); }
});

// ============================================================
// 👋 TẠM BIỆT THÀNH VIÊN RỜI ĐI
// ============================================================
client.on('guildMemberRemove', async (member) => {
  try {
    const guild = member.guild;
    const welcomeCh = findChannelByName(guild, WELCOME_CHANNEL_NAME);

    if (!welcomeCh) return;

    const userName = member.user?.username || 'Ai đó';
    const userAvatar = member.user?.displayAvatarURL({ size: 256 }) || guild.iconURL();
    const memberCount = guild.memberCount;

    let joinDuration = '';
    if (member.joinedTimestamp) {
      const days = Math.floor((Date.now() - member.joinedTimestamp) / (1000 * 60 * 60 * 24));
      if (days === 0) joinDuration = 'hôm nay';
      else if (days === 1) joinDuration = '1 ngày';
      else joinDuration = `${days} ngày`;
    }

    const farewells = [
      `UwU~ Tạm biệt **${userName}**! Hẹn gặp lại bạn! 🌸`,
      `Hmph~ **${userName}** đã rời server... Buồn ghê! 😢`,
      `Ơ? **${userName}** đi rồi hả? Tạm biệt nha! 👋`,
      `Ehehe~ Chúc **${userName}** may mắn ở nơi khác! ✨`,
      `**${userName}** đã rời đi... Mong một ngày gặp lại! 💔`
    ];
    const farewell = farewells[Math.floor(Math.random() * farewells.length)];

    const embed = new EmbedBuilder()
      .setTitle('👋 TẠM BIỆT!')
      .setDescription(
        `${farewell}\n\n` +
        (joinDuration ? `📅 Bạn đã ở server được **${joinDuration}**.\n\n` : '') +
        `📊 Server còn lại **${memberCount}** thành viên.\n\n` +
        `💡 Nếu bạn đổi ý, link mời vẫn còn hiệu lực. Chúng tôi luôn chào đón! 🌸`
      )
      .setColor('#FF6B6B')
      .setThumbnail(userAvatar)
      .setFooter({ text: `ID: ${member.id}`, iconURL: guild.iconURL() })
      .setTimestamp();

    await safeSend(welcomeCh, { embeds: [embed] }, 'FAREWELL');
  } catch (e) { console.error('Lỗi guildMemberRemove:', e.message); }
});

// ============================================================
// 🚀 SỰ KIỆN BOOST
// ============================================================
client.on('guildMemberUpdate', async (oldMember, newMember) => {
  try {
    if (oldMember.premiumSince && !newMember.premiumSince) return;
    if (oldMember.premiumSince || !newMember.premiumSince) return;

    const guild = newMember.guild;
    const boostCh = findChannelByName(guild, BOOST_CHANNEL_NAME);

    const embed = new EmbedBuilder()
      .setTitle('🚀 CẢM ƠN BẠN ĐÃ BOOST SERVER!')
      .setDescription(
        `**${newMember.user.username}** vừa boost server **${guild.name}**! 🎉\n\n` +
        `💖 Cảm ơn bạn rất nhiều!\n\n` +
        `🌟 **Cấp boost:** Level ${guild.premiumTier}\n📊 **Số boost:** ${guild.premiumSubscriptionCount} 🚀`
      )
      .setColor('#FF69B4')
      .setThumbnail(newMember.user.displayAvatarURL({ size: 256 }))
      .setFooter({ text: 'Cảm ơn bạn! 💖', iconURL: guild.iconURL() })
      .setTimestamp();

    if (boostCh) await boostCh.send({ content: `🎉 Cảm ơn ${newMember} đã boost!`, embeds: [embed] }).catch(() => {});
  } catch (e) { console.error('Lỗi guildMemberUpdate:', e.message); }
});

// ============================================================
// XỬ LÝ TIN NHẮN
// ============================================================
client.on('messageCreate', async (message) => {
  try {
    if (message.author.bot) return;
    if (!message.guild) return;
	
    // ============ BẦU CHỌN (BUTTON) ============
    // Cú pháp: @Sakura bau <câu hỏi> | <opt1> | <opt2> [#kênh]
    if (message.mentions.has(client.user)) {
      const pollSource = message.content
        .replace(`<@${client.user.id}>`, '')
        .replace(`<@!${client.user.id}>`, '')
        .trim();
      const pollMatch = pollSource.match(
        /^(?:bau|bầu|vote|poll)\s+([\s\S]+)$/i
      );

      if (pollMatch) {
        if (!canUseAdmin(message.member, message.guild)) {
          return await message.reply(
            '❌ Only the highest Admin or Server Owner can use this.'
          ).catch(() => {});
        }

        const parts = pollMatch[1]
  .split('|')
  .map(s => s.trim())
  .filter(Boolean);

let target = null;
let kenhName = '';

// Cho phép đặt #kênh ở cuối, sau URL GIF
if (parts.length && parts[parts.length - 1].startsWith('#')) {
  kenhName = parts.pop().slice(1).trim();
  target = findChannelByName(message.guild, kenhName);
}

// URL cuối cùng được dùng làm ảnh poll
let imageUrl = '';
if (parts.length && /^https:\/\/\S+$/i.test(parts[parts.length - 1])) {
  imageUrl = parts.pop();
}

if (!target) target = findNotificationChannel(message.guild);

const question = parts.shift() || '';
const parsedOptions = parts.slice(0, 5).map(parsePollOption);
const options = parsedOptions.map(option => option.label);
const emojis = parsedOptions.map(option => option.emoji);

if (!question || options.length < 2 || options.some(option => !option)) {
  return await message.reply(
    '❌ Syntax: `@Sakura bau <question> | ✅Option 1 | ❌Option 2 | <GIF URL>`'
  ).catch(() => {});
}

if (
  !target ||
  (target.type !== ChannelType.GuildText &&
    target.type !== ChannelType.GuildAnnouncement)
) {
  return await message.reply(
    `❌ Channel **${kenhName || '(empty)'}** not found!`
  ).catch(() => {});
}

const sessionId = message.id;

const poll = {
  guildId: message.guild.id,
  channelId: target.id,
  authorId: message.author.id,
  authorAvatar: message.author.displayAvatarURL({
    size: 256,
    extension: 'png',
  }),
  question,
  options,
  emojis,
  imageUrl,
  votes: {},
};

polls[sessionId] = poll;
savePolls();

const sent = await safeSend(
  target,
  {
    embeds: [buildPollEmbed(poll)],
    components: [buildPollRow(sessionId, poll)],
  },
  'POLL'
);

if (!sent) {
  return await message.reply('❌ Failed to send poll!').catch(() => {});
}

poll.messageId = sent.id;
savePolls();

await message.reply(`✅ Posted to ${target}!`).catch(() => {});
return;

        const col = sent.createMessageComponentCollector({
          componentType: ComponentType.Button,
          time: 7 * 24 * 60 * 60 * 1000,
        });
        col.on('collect', async (i) => {
          try {
            const idx = Number(i.customId.split(':')[2]);
            const prev = votes.get(i.user.id);
            if (prev === idx) {
              return i.reply({
                content: `ℹ️ You already voted **${options[idx]}**.`,
                flags: EPHEMERAL_FLAG,
              });
            }
            votes.set(i.user.id, idx);
            await i.reply({
              content:
                prev === undefined
                  ? `✅ You voted: **${options[idx]}**`
                  : `🔄 Changed to: **${options[idx]}**`,
              flags: EPHEMERAL_FLAG,
            });
            await sent
              .edit({ embeds: [buildEmbed()], components: [buildRow()] })
              .catch(() => {});
          } catch (e) {
            console.error('Lỗi poll click:', e.message);
          }
        });

        return;
      }
    }
	
	// ============ CẤU HÌNH CHỐNG SPAM MENTION ============

    const botMentionPattern = new RegExp(`<@!?${client.user.id}>`, 'g');
    const commandText = message.content
      .replace(botMentionPattern, '')
      .trim();

    // Cấu hình riêng cho role hoặc người:
    // @Sakurachan tag @Vua 5 lần lách @123, @555
    // @Sakurachan tag @123 5 lần lách @555
    const targetMatch = commandText.match(
      /^tag\s+(<@(?:&|!?)\d{15,25}>)\s+(\d+)\s*lần(?:\s*\/?\s*lách\s*:?\s*(.+?))?[.!]?$/i
    );

    // Cấu hình áp dụng cho mọi role/người được tag:
    // @Sakurachan tag mọi người 1 lần lách @123, @555
    const everyoneMatch = commandText.match(
      /^tag\s+(?:mọi\s+người|all)\s+(\d+)\s*lần(?:\s*\/?\s*lách\s*:?\s*(.+?))?[.!]?$/i
    );

    if (targetMatch || everyoneMatch) {
      if (!canUseAdmin(message.member, message.guild)) {
        await message.reply(
          '❌ Chỉ Admin cao nhất hoặc Chủ server mới được cấu hình!'
        ).catch(() => {});
        return;
      }

      if (!Array.isArray(setupData.roleMentionRules)) {
        setupData.roleMentionRules = [];
      }

      const isEveryoneRule = Boolean(everyoneMatch);
      const limit = Number(
        isEveryoneRule ? everyoneMatch[1] : targetMatch[2]
      );
      const exemptText = isEveryoneRule
        ? everyoneMatch[2] || ''
        : targetMatch[3] || '';

      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        await message.reply(
          '❌ Ngưỡng phải nằm trong khoảng 1–100 lần.'
        ).catch(() => {});
        return;
      }

      const exemptUserIds = [
        ...exemptText.matchAll(/<@!?(\d{15,25})>/g),
      ].map(match => match[1]);

      let newRule;
      let targetDescription;

      if (isEveryoneRule) {
        newRule = {
          type: 'everyone',
          targetId: 'everyone',
          limit,
          exemptUserIds,
        };
        targetDescription = 'mọi người được tag';
      } else {
        const mention = targetMatch[1];
        const parsedMention = mention.match(/^<@(&|!?)(\d{15,25})>$/);

        if (!parsedMention) {
          await message.reply(
            '❌ Không đọc được người hoặc role được tag.'
          ).catch(() => {});
          return;
        }

        const type = parsedMention[1] === '&' ? 'role' : 'user';
        const targetId = parsedMention[2];

        if (type === 'role') {
          const role = message.guild.roles.cache.get(targetId);

          if (!role) {
            await message.reply('❌ Không tìm thấy role được tag.')
              .catch(() => {});
            return;
          }

          targetDescription = `<@&${targetId}>`;
        } else {
          const member =
            message.guild.members.cache.get(targetId) ||
            await message.guild.members.fetch(targetId).catch(() => null);

          if (!member) {
            await message.reply(
              '❌ Người được tag không ở trong server này.'
            ).catch(() => {});
            return;
          }

          targetDescription = `<@${targetId}>`;
        }

        newRule = {
          type,
          targetId,
          limit,
          exemptUserIds,
        };
      }

      const existingIndex = setupData.roleMentionRules.findIndex(rule => {
        if (isEveryoneRule) return rule.type === 'everyone';

        const oldType = rule.type || 'role';
        const oldId = rule.targetId || rule.roleId;

        return oldType === newRule.type && oldId === newRule.targetId;
      });

      if (existingIndex >= 0) {
        setupData.roleMentionRules[existingIndex] = newRule;
      } else {
        setupData.roleMentionRules.push(newRule);
      }

      saveSetup();

      const exemptDescription = exemptUserIds.length > 0
        ? exemptUserIds.map(id => `<@${id}>`).join(', ')
        : 'không có';

      await message.reply({
        content:
          `✅ Đã cấu hình ${targetDescription}: vượt quá **${limit} lần** ` +
          'trong một tin nhắn hoặc trong 60 giây sẽ bị timeout **30 phút**.\n' +
          `🛡️ Danh sách lách: ${exemptDescription}`,
        allowedMentions: { parse: [] },
      }).catch(() => {});

      return;
    }

    // ============ KIỂM TRA SPAM MENTION ============

    const mentionsInMessage = [];

    for (const match of message.content.matchAll(
      /<@(&|!?)(\d{15,25})>/g
    )) {
      const type = match[1] === '&' ? 'role' : 'user';
      const targetId = match[2];

      // Không tính mention Sakura dùng để gọi lệnh.
      if (type === 'user' && targetId === client.user.id) continue;

      mentionsInMessage.push({ type, targetId });
    }

    for (const rule of setupData.roleMentionRules || []) {
      const limit = Number(rule.limit);
      if (!Number.isInteger(limit) || limit < 1) continue;

      const exemptUserIds = Array.isArray(rule.exemptUserIds)
        ? rule.exemptUserIds
        : [];

      // Người nằm trong danh sách lách được miễn luật này.
      if (exemptUserIds.includes(message.author.id)) continue;

      const type = rule.type || 'role';
      const targetId = rule.targetId || rule.roleId;

      let countInMessage = 0;

      if (type === 'everyone') {
        // Đếm mọi mention người và role, không tính mention Sakura.
        countInMessage = mentionsInMessage.length;
      } else if (type === 'role') {
        countInMessage = mentionsInMessage.filter(mention =>
          mention.type === 'role' &&
          mention.targetId === targetId
        ).length;
      } else if (type === 'user') {
        countInMessage = mentionsInMessage.filter(mention =>
          mention.type === 'user' &&
          mention.targetId === targetId
        ).length;
      } else {
        continue;
      }

      if (countInMessage === 0) continue;

      const historyKey =
        `${message.guild.id}:${message.author.id}:${type}:${targetId}`;
      const now = Date.now();

      const timestamps = (roleMentionHistory.get(historyKey) || [])
        .filter(timestamp => now - timestamp < ROLE_MENTION_WINDOW_MS);

      for (let i = 0; i < countInMessage; i++) {
        timestamps.push(now);
      }

      roleMentionHistory.set(historyKey, timestamps);

      // "Vượt quá 1 lần" nghĩa là lần thứ 2 trở đi.
      if (countInMessage <= limit && timestamps.length <= limit) {
        continue;
      }

      const targetMember = message.member;
      const botMember = message.guild.members.me;

      const targetDescription = type === 'everyone'
        ? 'mọi người'
        : type === 'role'
          ? `<@&${targetId}>`
          : `<@${targetId}>`;

      await message.delete().catch(() => {});

      const canTimeout =
        botMember &&
        targetMember &&
        botMember.permissions.has(PermissionFlagsBits.ModerateMembers) &&
        targetMember.id !== message.guild.ownerId &&
        botMember.roles.highest.position >
          targetMember.roles.highest.position;

      if (!canTimeout) {
        await message.channel.send({
          content:
            `⚠️ <@${message.author.id}> đã tag ${targetDescription} quá ` +
            `${limit} lần, nhưng bot không đủ quyền hoặc thứ bậc role ` +
            'để timeout thành viên này.',
          allowedMentions: {
            users: [message.author.id],
            roles: [],
          },
        }).catch(() => {});

        roleMentionHistory.delete(historyKey);
        return;
      }

      try {
        await targetMember.timeout(
          ROLE_MENTION_TIMEOUT_MS,
          `Spam tag ${targetDescription}`
        );

        await message.channel.send({
          content:
            `⚠️ <@${message.author.id}> đã tag ${targetDescription} quá ` +
            `${limit} lần và bị timeout **30 phút**.`,
          allowedMentions: {
            users: [message.author.id],
            roles: [],
          },
        }).catch(() => {});
      } catch (error) {
        console.error('Lỗi timeout spam mention:', error.message);

        await message.channel.send({
          content:
            `⚠️ <@${message.author.id}> đã vượt ngưỡng tag, nhưng bot ` +
            'không timeout được. Kiểm tra quyền **Moderate Members** ' +
            'và thứ bậc role của bot.',
          allowedMentions: {
            users: [message.author.id],
            roles: [],
          },
        }).catch(() => {});
      }

      roleMentionHistory.delete(historyKey);
      return;
    }

    // ============ NỐI TỪ ============
    if (isWordChainChannel(message.channelId)) {
      const state = getWCState(message.channelId);
      if (!state.active) return;

      const userText = message.content.trim();
      if (!userText) return;

      if (state.currentWord) {
        const lastWord = getLastWord(state.currentWord).toLowerCase();
        const firstWord = userText.split(/\s+/)[0].toLowerCase();
        if (firstWord !== lastWord) {
          return await message.reply(`❌ Sai! Từ cuối là **"${lastWord}"**, phải nối từ đó!`).catch(() => {});
        }
      }

      const cur = userText;
      const last = getLastWord(cur);
      const score = (state.scores.get(message.author.id) || 0) + WORD_CHAIN_POINTS;
      state.scores.set(message.author.id, score);
      state.currentWord = cur;
      state.lastUser = message.author.id;
      resetWCTimeout(message.channelId, message.channel);
      await message.channel.sendTyping().catch(() => {});

      let botWord = null;
      for (let i = 1; i <= 3; i++) {
        try {
          const prompt = `Nối từ tiếng Việt: từ cuối là "${last}". Tìm MỘT cụm từ có nghĩa (2-3 từ) bắt đầu bằng "${last}". KHÔNG ghép vô nghĩa. KHÔNG giải thích. Chỉ trả về cụm từ.`;
          const r = await wordChainModel.generateContent(prompt);
          const ext = extractWordFromAI(r.response.text().trim(), last);
          if (ext) { botWord = ext; break; }
        } catch (e) { console.error(e.message); }
      }

      if (!botWord) {
        const fb = { "xe": "xe đạp", "mèo": "mèo con", "con": "con gà", "nhà": "nhà cửa", "bắp": "bắp cải", "cải": "cải thảo" };
        botWord = fb[last.toLowerCase()];
      }

      if (!botWord) {
        state.currentWord = '';
        return await message.reply({ embeds: [new EmbedBuilder().setTitle('😵 SAKURA BÍ TỪ!').setDescription(`Không nghĩ ra từ nào bắt đầu bằng **"${last}"**! 😭\n\n🏆 **${message.author} thắng lượt này!**`).setColor('#FF6B6B').setTimestamp()] }).catch(() => {});
      }

      state.currentWord = botWord;
      return await message.reply({ embeds: [new EmbedBuilder().setTitle('🔗 NỐI TỪ TIẾP!').setColor('#00FF88').addFields(
        { name: '👤 Bạn', value: `\`${cur}\``, inline: true },
        { name: '🤖 Sakura', value: `\`${botWord}\``, inline: true },
        { name: '⭐ Điểm', value: `**${score}**`, inline: false },
        { name: '💡 Nối tiếp', value: `**"${getLastWord(botWord)}"**`, inline: false }
      ).setTimestamp()] }).catch(() => {});
    }

    // ============ CHAT VỚI SAKURA ============
    if (isSakuraChatChannel(message.channelId)) {
      if (!canChatWithSakura(message.member)) {
        try {
          await message.author.send({
            embeds: [new EmbedBuilder()
              .setTitle('🚫 KHÔNG CÓ QUYỀN CHAT VỚI SAKURA')
              .setDescription('Hmph! Tôi là **vật sở hữu của Quản Trị Viên**, bạn không có quyền nhắn với tôi! (｡•́︿•̀｡)\n\n💡 Nếu muốn chat, xin Admin cấp role cao hơn nhé!')
              .setColor('#FF0000')
            ]
          }).catch(async () => {
            await message.reply({ embeds: [new EmbedBuilder().setTitle('🚫 KHÔNG CÓ QUYỀN').setDescription('Hmph! Tôi là vật sở hữu của Quản Trị Viên, bạn không có quyền nhắn với tôi!').setColor('#FF0000')] }).catch(() => {});
          });
        } catch {}
        await message.delete().catch(() => {});
        return;
      }

      await message.channel.sendTyping().catch(() => {});
      try {
        const isOwnerChat = isServerOwner(message.member, message.guild);
        const activeChatModel = isOwnerChat ? ownerModel : model;

        const historyContext = buildHistoryContext(message.channelId);
        const fullPrompt = historyContext + `\nChủ server vừa nói: "${message.content}"\n\nTrả lời tự nhiên, tiếp tục mạch câu chuyện (nếu có). KHÔNG hỏi lại điều đã nói.`;

        console.log(`💬 [CHAT-SAKURA] Owner: ${isOwnerChat} | History: ${getHistory(message.channelId).length}`);

        const r = await activeChatModel.generateContent(fullPrompt);
        let txt = r.response.text().trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
        if (txt.startsWith('{')) {
          try { const p = JSON.parse(txt); txt = p.reply || p.content || txt; } catch {}
        }

        addToHistory(message.channelId, 'user', message.content);
        addToHistory(message.channelId, 'bot', txt);

        await message.reply(txt).catch(() => {});
      } catch (e) { console.error('Lỗi chat Sakura:', e.message); }
      return;
    }

    // ============ TAG SAKURA (chỉ lệnh quản trị) ============
    if (!message.mentions.has(client.user)) return;

    // Không phải admin → im lặng hoàn toàn (không typing, không reply)
    if (!canUseAdmin(message.member, message.guild)) return;

    const userMessage = message.content
      .replace(`<@${client.user.id}>`, '')
      .replace(`<@!${client.user.id}>`, '')
      .trim();
    if (!userMessage) return;

    await message.channel.sendTyping().catch(() => {});

    console.log(`\n═══════════════════════════════════════`);
    console.log(`📨 [MSG] User: ${message.author.tag} | Content: "${userMessage}"`);

    const roleIdsFromMessage = getRoleIdsFromMessage(message);
    console.log(`🎭 [ROLE-IDS] ${roleIdsFromMessage.length} ID: ${roleIdsFromMessage.join(', ') || '(không có)'}`);

    const isOwnerChat = isServerOwner(message.member, message.guild);
    const activeModel = isOwnerChat ? ownerModel : model;
    console.log(`👤 [MODEL] Owner: ${isOwnerChat}`);

    const historyContext = buildHistoryContext(message.channelId);
    const fullPrompt = historyContext + `\nSenpai vừa nói: "${userMessage}"\n\nTrả lời tự nhiên. Nếu là lệnh quản trị → JSON, nếu chat thường → reply.`;

    const r = await activeModel.generateContent(fullPrompt);
    let responseText = r.response.text().trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();

    console.log(`🤖 [AI RAW] ${responseText.substring(0, 400)}`);

    const parsedActions = parseJSON(responseText);

    if (parsedActions.length === 0) {
      console.log(`🔇 [TAG] Không có action → bỏ qua, không reply`);
      return;
    }

    const isOwner = isServerOwner(message.member, message.guild);
    const isAuthorized = canUseAdmin(message.member, message.guild);
    console.log(`🔐 [AUTH] Owner: ${isOwner} | Authorized: ${isAuthorized}`);

    for (const data of parsedActions) {
      if (!data) continue;
      console.log(`⚙️ [ACTION] ${data.action} | target: ${data.target_id || data.target_ids.join(',')} | AI-roles: ${data.role_names.join(',') || '(trống)'}`);

      if (data.action === 'NONE') {
        continue;
      }

      if (!isAuthorized) {
        await message.reply('Hmph! Chỉ **Chủ server** hoặc **Admin cao nhất** mới có quyền dùng lệnh quản trị!').catch(() => {});
        continue;
      }

      // ============ ADD_ROLE ============
      if (data.action === 'ADD_ROLE') {
        try {
          let userIds = (data.target_ids || []).map(extractDigits).filter(Boolean);
          if (data.target_id) {
            const s = extractDigits(data.target_id);
            if (s && !userIds.includes(s)) userIds.push(s);
          }
          if (userIds.length === 0) userIds = getAllUserIds(message);
          if (userIds.length === 0) { await message.reply('Chưa tag ai!').catch(() => {}); continue; }

          let foundRoles = [];
          if (roleIdsFromMessage.length > 0) {
            foundRoles = findRolesByIds(message.guild, roleIdsFromMessage);
            console.log(`✅ [ROLE-FROM-ID] ${foundRoles.map(r => r.name).join(', ')}`);
          }
          if (foundRoles.length === 0 && data.role_names.length > 0) {
            foundRoles = findRolesByName(message.guild, data.role_names, userMessage);
            console.log(`⚠️ [ROLE-FROM-NAME] ${foundRoles.map(r => r.name).join(', ')}`);
          }
          if (foundRoles.length === 0) {
            await message.reply(`Không tìm ra role!\n\n💡 **Mẹo**: Tag role trực tiếp (VD: \`@Dev\`).`).catch(() => {});
            continue;
          }

                    const botMember = message.guild.members.me;

          const adminRoles = foundRoles.filter(role =>
            role.permissions.has(PermissionFlagsBits.Administrator)
          );

          if (adminRoles.length > 0) {
            await message.reply(
              '🔐 Role Administrator cần được cấp bằng `/caprole-admin` để xác nhận riêng tư bằng mật khẩu.'
            ).catch(() => {});
            continue;
          }

          const unsafe = foundRoles.filter(
            role => role.position >= botMember.roles.highest.position
          );

          if (unsafe.length > 0) {
            await message.reply(
              `Role **${unsafe.map(role => role.name).join(', ')}** ngang hoặc cao hơn role của bot. Hãy chỉnh thứ bậc role của bot trong Discord trước.`
            ).catch(() => {});
            continue;
          }

          const success = [], fail = [];
          for (const uid of userIds) {
            try {
              const m = message.guild.members.cache.get(uid) || await message.guild.members.fetch(uid).catch(() => null);
              if (!m) { fail.push(`ID ${uid}`); continue; }
              for (const role of foundRoles) await m.roles.add(role, data.reason || 'Lệnh từ Senpai');
              success.push(`**${m.user.tag}**`);
            } catch { fail.push(`ID ${uid}`); }
          }

          let reply = '';
          if (success.length > 0) reply += `Đã cấp **${foundRoles.map(r => r.name).join(', ')}** cho: ${success.join(', ')}! 🌸\n`;
          if (fail.length > 0) reply += `Lỗi với: ${fail.join(', ')} 😭`;
          await message.reply(reply || 'Xong!').catch(() => {});
        } catch (err) {
          console.error('Lỗi ADD_ROLE:', err.message);
          await message.reply('Không cấp được role!').catch(() => {});
        }
        continue;
      }

      // UNBAN
      if (data.action === 'UNBAN') {
        try {
          const bans = await message.guild.bans.fetch();
          const searchId = extractDigits(data.target_id) || extractDigits((data.target_ids || [])[0]);
          const searchName = (data.target_name || '').toLowerCase().trim();
          const fallbackId = getIdFromMessage(message);

          let bannedUser = null;
          if (searchId) bannedUser = bans.find(b => b.user.id === searchId);
          if (!bannedUser && fallbackId) bannedUser = bans.find(b => b.user.id === fallbackId);
          if (!bannedUser && searchName) {
            bannedUser = bans.find(b => b.user.username.toLowerCase() === searchName || b.user.username.toLowerCase().includes(searchName));
          }

          if (!bannedUser) { await message.reply(`Không thấy ai tên **${searchName || searchId || '?'}** trong sổ đen!`).catch(() => {}); continue; }

          await message.guild.bans.remove(bannedUser.user.id, data.reason || 'Lệnh từ Senpai');
          await message.reply(`Đã ân xá cho **${bannedUser.user.tag}**!`).catch(() => {});
        } catch (err) {
          console.error('Lỗi UNBAN:', err.message);
          await message.reply('Không ân xá được!').catch(() => {});
        }
        continue;
      }

      // BAN / KICK / TIMEOUT
      const targetId = extractDigits(data.target_id) || extractDigits((data.target_ids || [])[0]) || getIdFromMessage(message);
      let targetMember = message.guild.members.cache.get(targetId) || await message.guild.members.fetch(targetId).catch(() => null);
      if (!targetMember && data.target_name) {
        const n = data.target_name.toLowerCase().trim();
        targetMember = message.guild.members.cache.find(m => m.user.username.toLowerCase().includes(n));
      }
      if (!targetMember) { await message.reply('Không tìm thấy người này!').catch(() => {}); continue; }

      if (targetMember.id === client.user.id) {
        if (isOwner) {
          await message.reply('Senpai là chủ server... Được, tôi tự xử theo lệnh! 😔').catch(() => {});
          if (data.action === 'BAN') await targetMember.ban({ reason: 'Chủ server yêu cầu' }).catch(() => {});
          else if (data.action === 'KICK') await targetMember.kick('Chủ server yêu cầu').catch(() => {});
          else if (data.action === 'TIMEOUT') await targetMember.timeout(TIMEOUT_MINUTES * 60 * 1000, 'Chủ server yêu cầu').catch(() => {});
        } else {
          await message.reply('Định làm gì tôi đó? Không tự xử được đâu!').catch(() => {});
        }
        continue;
      }
      if (targetMember.id === message.author.id) { await message.reply('Tự phạt mình làm gì?').catch(() => {}); continue; }

      try {
        switch (data.action) {
          case 'BAN':
            if (!message.guild.members.me.permissions.has('BanMembers')) { await message.reply('Chưa có quyền `Ban Members`!').catch(() => {}); break; }
            if (!isOwner && targetMember.roles.highest.position >= message.guild.members.me.roles.highest.position) { await message.reply(`Role của **${targetMember.user.username}** cao hơn tôi!`).catch(() => {}); break; }
            await targetMember.ban({ reason: data.reason || 'Lệnh từ Senpai' });
            await message.reply(`Đã ban **${targetMember.user.tag}**!`).catch(() => {});
            break;

          case 'KICK':
            if (!message.guild.members.me.permissions.has('KickMembers')) { await message.reply('Chưa có quyền `Kick Members`!').catch(() => {}); break; }
            if (!isOwner && targetMember.roles.highest.position >= message.guild.members.me.roles.highest.position) { await message.reply(`Role của **${targetMember.user.username}** cao hơn tôi!`).catch(() => {}); break; }
            await targetMember.kick(data.reason || 'Lệnh từ Senpai');
            await message.reply(`Đã kick **${targetMember.user.tag}**!`).catch(() => {});
            break;

          case 'TIMEOUT':
            const me = message.guild.members.me;
            if (!me.permissions.has('ModerateMembers')) { await message.reply('Chưa có quyền `Moderate Members`!').catch(() => {}); break; }
            if (!me.permissions.has('ManageRoles')) { await message.reply('Cần quyền `Manage Roles`!').catch(() => {}); break; }
            if (!isOwner) {
              if (targetMember.id === message.guild.ownerId) { await message.reply('Không thể timeout chủ server!').catch(() => {}); break; }
              if (targetMember.permissions.has('Administrator')) { await message.reply('Không thể timeout Admin!').catch(() => {}); break; }
              if (me.roles.highest.position <= targetMember.roles.highest.position) { await message.reply(`Role của **${targetMember.user.username}** cao hơn tôi!`).catch(() => {}); break; }
            }
            await targetMember.timeout(TIMEOUT_MINUTES * 60 * 1000, data.reason || 'Lệnh từ Senpai');
            await message.reply(`Đã timeout **${targetMember.user.tag}** ${TIMEOUT_MINUTES} phút!`).catch(() => {});
            break;

          default:
            await message.reply(`Tôi chưa học lệnh **${data.action}**!`).catch(() => {});
        }
      } catch (err) {
        console.error(`❌ Lỗi ${data.action}:`, err.message);
        await message.reply(`Lỗi **${data.action}**: ${err.message}`).catch(() => {});
      }
    }
    console.log(`═══════════════════════════════════════\n`);
  } catch (e) {
    console.error('⚠️ Lỗi messageCreate:', e.message);
  }
});

// ============================================================
// KHI BOT ONLINE
// ============================================================
client.once('clientReady', async () => {
  console.log(`🌸 Sakura online: ${client.user.tag}`);
  loadSetup();
  loadPolls();
  
  // 🆕 Load tin nhắn tồn đọng và flush
  loadPending();
  if (pendingMessages.length > 0) {
    console.log(`🚀 Sẽ gửi lại ${pendingMessages.length} tin sau 10s...`);
    setTimeout(() => flushPending().catch(e => console.error(e)), 10000);
  }
  
  if (setupData.wordChainChannelId) console.log(`🎮 Kênh nối từ: ${setupData.wordChainChannelId}`);
  if (setupData.sakuraChatChannelId) console.log(`💬 Kênh chat Sakura: ${setupData.sakuraChatChannelId}`);
  await registerSlashCommands();
});

client.on('channelUpdate', (o, n) => {
  if (n.id === setupData.wordChainChannelId && n.name !== setupData.wordChainChannelName) {
    setupData.wordChainChannelName = n.name; saveSetup();
  }
});

client.on('guildCreate', async guild => {
  if (!Array.isArray(setupData.blockedGuilds)) {
    setupData.blockedGuilds = [];
  }

  const blocked = setupData.blockedGuilds.find(entry =>
    String(entry.id) === guild.id
  );

  if (!blocked) return;

  console.log(
    `🚫 [OUT-VINHVIEN] Sakura được mời vào ${guild.name} (${guild.id}), đang rời lại...`
  );

  try {
    await guild.leave();
  } catch (error) {
    console.error(
      `❌ Không thể rời server ${guild.name} (${guild.id}):`,
      error.message
    );
  }
});

const discordToken = process.env.DISCORD_TOKEN?.trim();

if (!discordToken) {
  console.error('DISCORD_TOKEN is missing. Add it in Render → Environment.');
  process.exit(1);
}

console.log('DISCORD_TOKEN is configured; connecting to Discord...');

client.login(discordToken).catch((error) => {
  console.error('Discord login failed:', error.message);
  process.exit(1);
});
