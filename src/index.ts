import { ActivityType, Events, type Guild } from "discord.js";
import type { Player } from "lavalink-client";
import { client, lavalink } from "./bot.js";
import { commandData, handleInteraction } from "./commands.js";
import { config } from "./config.js";
import { syncIcons } from "./emojis.js";
import { HostLock } from "./hostlock.js";
import {
  CARD,
  COLOR_ERROR,
  disableNowPlaying,
  nowPlayingMessages,
  panelFor,
  simpleEmbed,
  stalePanels,
} from "./ui.js";

// ───────────────────────── Discord ─────────────────────────

/** Регистрируем команды прямо на сервере — так они появляются мгновенно */
async function registerCommands(guild: Guild) {
  try {
    await guild.commands.set(commandData);
    console.log(`📝 Команды зарегистрированы на сервере «${guild.name}»`);
  } catch (err) {
    console.error(`Не удалось зарегистрировать команды на «${guild.name}»:`, err);
  }
}

client.once(Events.ClientReady, async (c) => {
  console.log(`🤖 Вошёл как ${c.user.tag}`);
  c.user.setActivity(`/play · хост: ${config.hostName}`, { type: ActivityType.Listening });
  await lavalink.init({ id: c.user.id, username: c.user.username });
  await syncIcons(c);
  for (const guild of c.guilds.cache.values()) await registerCommands(guild);
});

client.on(Events.GuildCreate, registerCommands);

// голосовые события нужно пробрасывать в Lavalink, иначе звука не будет
client.on(Events.Raw, (d) => lavalink.sendRawData(d));

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.inCachedGuild()) return;
  if (interaction.isChatInputCommand() || interaction.isButton() || interaction.isStringSelectMenu()) {
    await handleInteraction(interaction);
  }
});

// ───────────────────────── автовыход, если все ушли ─────────────────────────

const aloneTimers = new Map<string, NodeJS.Timeout>();

function clearAloneTimer(guildId: string) {
  const t = aloneTimers.get(guildId);
  if (t) clearTimeout(t);
  aloneTimers.delete(guildId);
}

client.on(Events.VoiceStateUpdate, (_old, state) => {
  const guild = state.guild;
  const player = lavalink.getPlayer(guild.id);
  if (!player?.voiceChannelId) return;

  const channel = guild.channels.cache.get(player.voiceChannelId);
  if (!channel?.isVoiceBased()) return;

  const listeners = channel.members.filter((m) => !m.user.bot).size;
  if (listeners > 0) {
    clearAloneTimer(guild.id);
    return;
  }
  if (aloneTimers.has(guild.id)) return;

  aloneTimers.set(
    guild.id,
    setTimeout(async () => {
      aloneTimers.delete(guild.id);
      const p = lavalink.getPlayer(guild.id);
      if (!p) return;
      await sendToTextChannel(p, "👋 Все ушли из канала — я тоже отключаюсь.");
      await p.destroy("everyone left");
    }, config.aloneLeaveMs),
  );
});

// ───────────────────────── Lavalink ─────────────────────────

/** Служебное сообщение в чат плеера; само удалится через 30 секунд */
async function sendToTextChannel(player: Player, text: string, error = false) {
  const channel = player.textChannelId ? client.channels.cache.get(player.textChannelId) : null;
  if (!channel?.isSendable()) return null;
  const msg = await channel.send({ embeds: [simpleEmbed(text, error ? COLOR_ERROR : undefined)] }).catch(() => null);
  if (msg) setTimeout(() => msg.delete().catch(() => {}), 30_000).unref();
  return msg;
}

// Пока Lavalink стартует, бот несколько раз не может к нему подключиться — это нормально,
// поэтому до первого успешного подключения не пугаем предупреждениями.
let lavalinkEverConnected = false;
let waitingShown = false;

lavalink.nodeManager.on("connect", (node) => {
  lavalinkEverConnected = true;
  console.log(`🎵 Подключился к Lavalink (${node.id}) — можно включать музыку!`);
});
lavalink.nodeManager.on("reconnecting", () => {
  if (lavalinkEverConnected) console.log("⏳ Переподключаюсь к Lavalink…");
  else if (!waitingShown) {
    waitingShown = true;
    console.log("⏳ Жду, пока запустится Lavalink…");
  }
});
lavalink.nodeManager.on("disconnect", (node, reason) => {
  if (!lavalinkEverConnected) return;
  console.warn(`⚠️ Lavalink отключился (${node.id}):`, reason?.reason ?? reason);
});
lavalink.nodeManager.on("error", (node, error) => {
  if (!lavalinkEverConnected) return;
  console.error(`❌ Ошибка Lavalink (${node.id}):`, error?.message ?? error);
});

lavalink.on("trackStart", async (player, track) => {
  if (!track) return;
  const channel = player.textChannelId ? client.channels.cache.get(player.textChannelId) : null;
  if (!channel?.isSendable()) return;

  // старую панель (или серую карточку «очередь закончилась») убираем, чтобы в чате не копились
  const old = nowPlayingMessages.get(player.guildId);
  nowPlayingMessages.delete(player.guildId);
  stalePanels.delete(player.guildId);
  if (old) await old.delete().catch(() => {});

  const msg = await channel.send({ components: await panelFor(player, track), ...CARD }).catch((err) => {
    console.error("Не удалось отправить панель «Сейчас играет»:", err?.message ?? err);
    return null;
  });
  if (msg) nowPlayingMessages.set(player.guildId, msg);
});

lavalink.on("queueEnd", async (player) => {
  await disableNowPlaying(player.guildId, "-# ✅  Очередь закончилась — добавь ещё через `/play` или `/fav play`");
});

/**
 * YouTube иногда отвечает 403 «через раз» — повторная попытка часто проходит.
 * Один раз на трек тихо ставим его обратно в начало очереди: lavalink-client после ошибки
 * сам берёт следующий трек из очереди, то есть сразу этот же.
 */
const retried = new Map<string, { id: string; at: number }>(); // guildId -> последний повторённый трек

lavalink.on("trackError", async (player, track, payload) => {
  const id = track?.info.identifier;
  const last = retried.get(player.guildId);
  const alreadyRetried = !!id && last?.id === id && Date.now() - last.at < 60_000;
  if (track && id && "encoded" in track && track.encoded && !alreadyRetried) {
    retried.set(player.guildId, { id, at: Date.now() });
    player.queue.tracks.unshift(track); // синхронно, до того как lavalink-client возьмёт следующий трек
    console.warn(`↻ «${track.info.title}» не загрузился (${payload.exception?.message?.split("\n")[2]?.trim() ?? "ошибка"}) — пробую ещё раз`);
    return;
  }

  console.warn(`Ошибка трека «${track?.info.title}»:`, payload.exception);
  // в Discord — только первая строка, без стектрейса
  const firstLine = (payload.exception?.message ?? "неизвестная ошибка").split("\n")[0];
  const reason = firstLine.replace(/^\(yts\.version:[^)]*\)\s*/, "").slice(0, 200);
  await sendToTextChannel(player, `⚠️ Не получилось воспроизвести **${track?.info.title ?? "трек"}**: ${reason}`, true);
});

lavalink.on("trackStuck", async (player, track) => {
  await sendToTextChannel(player, `⚠️ Трек **${track?.info.title ?? ""}** завис — пропускаю.`, true);
});

lavalink.on("playerDestroy", async (player) => {
  clearAloneTimer(player.guildId);
  await disableNowPlaying(player.guildId, "-# ⏹️  Музыка остановлена.");
  // бот вышел из канала — серую карточку через минуту убираем совсем
  const msg = nowPlayingMessages.get(player.guildId);
  nowPlayingMessages.delete(player.guildId);
  stalePanels.delete(player.guildId);
  if (msg) setTimeout(() => msg.delete().catch(() => {}), 60_000).unref();
});

// ───────────────────────── запуск ─────────────────────────

process.on("unhandledRejection", (err) => console.error("Необработанная ошибка:", err));

const hostLock = new HostLock(config.token, config.hostName);

/** Аккуратное выключение: снимаем метку хоста, чтобы другой мог запуститься сразу */
let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n👋 Выключаюсь (${signal})…`);
  const forceExit = setTimeout(() => process.exit(0), 4_000); // Windows даёт ~5 сек при закрытии окна
  forceExit.unref();
  await hostLock.release();
  await client.destroy().catch(() => {});
  process.exit(0);
}
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const) {
  process.on(sig, () => void shutdown(sig));
}

async function start() {
  console.log(`🔐 Проверяю, не запущен ли бот у кого-то ещё… (ты: ${config.hostName})`);
  try {
    const lock = await hostLock.acquire();
    if (!lock.ok) {
      console.error(`\n⛔ Бот уже запущен у «${lock.host}». Два хоста одновременно будут мешать друг другу.`);
      console.error(`   Попроси ${lock.host} выключить бота. Если он точно выключен (например, пропал свет) —`);
      console.error(`   подожди ~${lock.minutesLeft} мин., метка устареет сама, и запусти снова.\n`);
      process.exit(2);
    }
    console.log("✅ Ты хост — запускаюсь.");
  } catch (err) {
    const msg = (err as Error)?.message ?? String(err);
    if (/401|Unauthorized/i.test(msg)) {
      console.error("❌ Discord не принял токен. Проверь DISCORD_TOKEN в .env");
      process.exit(1);
    }
    // если не удалось прочитать/записать метку (сеть и т.п.) — не блокируем запуск
    console.warn("⚠️ Не смог проверить, запущен ли бот у других:", msg);
  }

  await client.login(config.token).catch(async (err) => {
    console.error("❌ Не удалось войти в Discord. Проверь DISCORD_TOKEN в .env");
    console.error(err?.message ?? err);
    await hostLock.release();
    process.exit(1);
  });
}

void start();
