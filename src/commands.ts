import {
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type GuildMember,
  MessageFlags,
  PermissionFlagsBits,
  type RepliableInteraction,
  SlashCommandBuilder,
  type StringSelectMenuInteraction,
} from "discord.js";
import type { Player, RepeatMode, Track } from "lavalink-client";
import { lavalink } from "./bot.js";
import { config } from "./config.js";
import {
  addFavorite,
  isFavorite,
  listFavorites,
  MAX_FAVORITES,
  removeFavorite,
  removeFavoriteAt,
} from "./favorites.js";
import {
  type AddKind,
  addedPlaylistCard,
  addedTrackCard,
  CARD,
  COLOR_ERROR,
  COLOR_FAV,
  favoritesCard,
  nowPlayingCard,
  nowPlayingMessages,
  panelFor,
  pluralTracks,
  queueCard,
  simpleEmbed,
  stalePanels,
  trackKey,
  trackLink,
} from "./ui.js";

type GuildInteraction =
  | ChatInputCommandInteraction<"cached">
  | ButtonInteraction<"cached">
  | StringSelectMenuInteraction<"cached">;

// ───────────────────────── описания команд ─────────────────────────

export const commandData = [
  new SlashCommandBuilder()
    .setName("play")
    .setDescription("Включить трек или плейлист (название или ссылка)")
    .addStringOption((o) =>
      o.setName("запрос").setDescription("Название песни или ссылка (YouTube, mp3, радио…)").setRequired(true),
    ),
  new SlashCommandBuilder()
    .setName("play-next")
    .setDescription("Поставить трек следующим — заиграет сразу после текущего")
    .addStringOption((o) =>
      o.setName("запрос").setDescription("Название песни или ссылка").setRequired(true),
    ),
  new SlashCommandBuilder()
    .setName("play-list")
    .setDescription("Включить подборку (Mix) по треку, или весь плейлист/альбом по ссылке")
    .addStringOption((o) =>
      o
        .setName("запрос")
        .setDescription("Ссылка на трек/плейлист YouTube (Music) или название песни")
        .setRequired(true),
    ),
  new SlashCommandBuilder()
    .setName("fav")
    .setDescription("Избранное сервера")
    .addSubcommand((s) =>
      s
        .setName("add")
        .setDescription("Добавить в избранное (без запроса — текущий трек)")
        .addStringOption((o) => o.setName("запрос").setDescription("Название или ссылка (можно плейлист)")),
    )
    .addSubcommand((s) =>
      s
        .setName("play")
        .setDescription("Включить всё избранное")
        .addBooleanOption((o) => o.setName("перемешать").setDescription("Включить вперемешку")),
    )
    .addSubcommand((s) => s.setName("list").setDescription("Показать избранное"))
    .addSubcommand((s) =>
      s
        .setName("remove")
        .setDescription("Убрать трек из избранного")
        .addIntegerOption((o) =>
          o.setName("номер").setDescription("Номер в /fav list").setMinValue(1).setRequired(true),
        ),
    ),
  new SlashCommandBuilder().setName("skip").setDescription("Пропустить текущий трек"),
  new SlashCommandBuilder().setName("pause").setDescription("Пауза / продолжить"),
  new SlashCommandBuilder().setName("stop").setDescription("Остановить музыку, очистить очередь и выйти из канала"),
  new SlashCommandBuilder().setName("queue").setDescription("Показать очередь"),
  new SlashCommandBuilder().setName("np").setDescription("Что сейчас играет"),
  new SlashCommandBuilder()
    .setName("loop")
    .setDescription("Режим повтора")
    .addStringOption((o) =>
      o
        .setName("режим")
        .setDescription("Без выбора — переключает по кругу")
        .addChoices(
          { name: "Выключить", value: "off" },
          { name: "Повторять трек", value: "track" },
          { name: "Повторять очередь", value: "queue" },
        ),
    ),
  new SlashCommandBuilder().setName("shuffle").setDescription("Перемешать очередь"),
  new SlashCommandBuilder()
    .setName("volume")
    .setDescription("Громкость")
    .addIntegerOption((o) =>
      o.setName("уровень").setDescription("От 1 до 150").setMinValue(1).setMaxValue(150).setRequired(true),
    ),
  new SlashCommandBuilder()
    .setName("remove")
    .setDescription("Убрать трек из очереди")
    .addIntegerOption((o) =>
      o.setName("номер").setDescription("Номер трека в /queue").setMinValue(1).setRequired(true),
    ),
  new SlashCommandBuilder().setName("clear").setDescription("Очистить очередь (текущий трек доиграет)"),
].map((c) => c.toJSON());

// ───────────────────────── общие штуки ─────────────────────────

class UserError extends Error {}

/** Сколько живут короткие ответы, прежде чем удалиться (чистый чат) */
const TTL = {
  short: 12_000, // «пропустил», «пауза», «перемешал»…
  added: 30_000, // карточка «добавлено в очередь»
  nowPlaying: 8_000, // «включаю» — сразу появится панель, дублировать незачем
  info: 90_000, // /queue, /np, /fav list
  error: 15_000,
};

function autoDelete(i: RepliableInteraction, ms: number) {
  setTimeout(() => i.deleteReply().catch(() => {}), ms).unref();
}

/** Короткий ответ, который сам исчезнет */
async function say(i: RepliableInteraction, text: string, ms = TTL.short, color?: number) {
  await i.reply({ embeds: [simpleEmbed(text, color)] });
  autoDelete(i, ms);
}

function voiceChannelOf(interaction: GuildInteraction) {
  return (interaction.member as GuildMember).voice.channel;
}

/** Плеер должен существовать и юзер должен сидеть в том же канале, что и бот */
function requirePlayer(interaction: GuildInteraction): Player {
  const player = lavalink.getPlayer(interaction.guildId);
  if (!player || !player.queue.current) throw new UserError("Сейчас ничего не играет.");
  const vc = voiceChannelOf(interaction);
  if (!vc || vc.id !== player.voiceChannelId) {
    throw new UserError(`Зайди в <#${player.voiceChannelId}>, чтобы управлять музыкой.`);
  }
  return player;
}

const REPEAT_CYCLE: Record<RepeatMode, RepeatMode> = { off: "queue", queue: "track", track: "off" };
const REPEAT_TEXT: Record<RepeatMode, string> = {
  off: "➡️ Повтор выключен",
  queue: "🔁 Повторяю всю очередь",
  track: "🔂 Повторяю текущий трек",
};

/** Обновить панель «Сейчас играет» после изменения через команду */
async function refreshNowPlaying(player: Player) {
  const msg = nowPlayingMessages.get(player.guildId);
  const current = player.queue.current;
  if (!msg || !current || stalePanels.has(player.guildId)) return;
  await msg.edit({ components: await panelFor(player, current), allowedMentions: { parse: [] } }).catch(() => {});
}

// ───────────────────────── подборки (Mix) ─────────────────────────

/** Достаёт id видео и id плейлиста из ссылки YouTube / YouTube Music */
function parseYoutubeUrl(text: string): { videoId?: string; listId?: string } | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www|m|music)\./, "");
  if (host !== "youtube.com" && host !== "youtu.be") return null;

  let videoId = url.searchParams.get("v") ?? undefined;
  if (host === "youtu.be") videoId = url.pathname.slice(1).split("/")[0] || undefined;
  const shorts = url.pathname.match(/^\/(?:shorts|live)\/([\w-]{11})/);
  if (shorts) videoId = shorts[1];

  return { videoId, listId: url.searchParams.get("list") ?? undefined };
}

function mixUrl(videoId: string) {
  return `https://www.youtube.com/watch?v=${videoId}&list=RD${videoId}`;
}

/** Превращает запрос /play-list в ссылку на подборку или плейлист */
async function resolvePlaylistQuery(player: Player, query: string, user: unknown): Promise<string | null> {
  const parsed = parseYoutubeUrl(query);
  if (parsed) {
    // настоящий плейлист / альбом (не автоподборка) — включаем как есть
    if (parsed.listId && !parsed.listId.startsWith("RD")) {
      return `https://www.youtube.com/playlist?list=${parsed.listId}`;
    }
    if (parsed.videoId) return mixUrl(parsed.videoId);
    if (parsed.listId) return `https://www.youtube.com/playlist?list=${parsed.listId}`;
    return null;
  }
  // не ссылка — ищем трек и строим подборку по нему
  const res = await player.search({ query }, user);
  const first = res?.tracks[0];
  if (!first || first.info.sourceName !== "youtube" || !first.info.identifier) return null;
  return mixUrl(first.info.identifier);
}

// ───────────────────────── воспроизведение ─────────────────────────

/** Проверки + подключение к голосовому каналу. Делает deferReply. */
async function ensurePlayer(i: ChatInputCommandInteraction<"cached">): Promise<Player> {
  const vc = voiceChannelOf(i);
  if (!vc) throw new UserError("Сначала зайди в голосовой канал 🎧");

  const me = i.guild.members.me;
  const perms = me ? vc.permissionsFor(me) : null;
  if (!perms?.has([PermissionFlagsBits.Connect, PermissionFlagsBits.Speak])) {
    throw new UserError(`У меня нет прав заходить или говорить в <#${vc.id}>.`);
  }

  let player = lavalink.getPlayer(i.guildId);
  if (player?.voiceChannelId && player.voiceChannelId !== vc.id && player.queue.current) {
    throw new UserError(`Я уже играю в <#${player.voiceChannelId}>. Зайди туда.`);
  }
  if (!lavalink.useable) {
    throw new UserError("Аудио-сервер (Lavalink) ещё не запущен или не отвечает. Подожди немного и попробуй снова.");
  }

  await i.deferReply();

  if (!player) {
    player = lavalink.createPlayer({
      guildId: i.guildId,
      voiceChannelId: vc.id,
      textChannelId: i.channelId,
      selfDeaf: true,
      volume: config.defaultVolume,
    });
  } else {
    player.voiceChannelId = vc.id;
    player.textChannelId = i.channelId;
  }
  if (!player.connected) await player.connect();
  return player;
}

/** Ответ об ошибке после deferReply (публичный, но исчезает) */
async function deferredError(i: ChatInputCommandInteraction<"cached">, player: Player, text: string) {
  if (!player.queue.current && player.queue.tracks.length === 0) await player.destroy("nothing found");
  await i.editReply({ embeds: [simpleEmbed(text, COLOR_ERROR)] });
  autoDelete(i, TTL.error);
}

/** Кладёт треки в очередь (в конец или следующими), отвечает карточкой и запускает, если тихо */
async function enqueue(
  i: ChatInputCommandInteraction<"cached">,
  player: Player,
  tracks: Track[],
  opts: { next?: boolean; playlist?: { name: string; isMix?: boolean } } = {},
) {
  const wasIdle = !player.playing && !player.paused;
  const kind: AddKind = wasIdle ? "now" : opts.next ? "next" : "queue";

  if (opts.next && !wasIdle) await player.queue.add(tracks, 0);
  else await player.queue.add(tracks);

  const components = opts.playlist
    ? addedPlaylistCard(opts.playlist.name, tracks, kind, !!opts.playlist.isMix)
    : addedTrackCard(tracks[0], kind, player.queue.tracks.length);

  await i.editReply({ components, ...CARD });
  autoDelete(i, kind === "now" ? TTL.nowPlaying : TTL.added);

  if (wasIdle) await player.play();
  else await refreshNowPlaying(player); // обновить выпадающий список очереди на панели
}

async function startPlayback(i: ChatInputCommandInteraction<"cached">, mode: "track" | "next" | "playlist") {
  const query = i.options.getString("запрос", true).trim();
  const player = await ensurePlayer(i);

  let searchQuery = query;
  if (mode === "playlist") {
    const resolved = await resolvePlaylistQuery(player, query, i.user);
    if (!resolved) return deferredError(i, player, `😕 Не смог собрать подборку по запросу **${query}**`);
    searchQuery = resolved;
  }

  const res = await player.search({ query: searchQuery }, i.user);
  if (!res || res.loadType === "error" || res.loadType === "empty" || res.tracks.length === 0) {
    return deferredError(i, player, `😕 Ничего не нашёл по запросу **${query}**`);
  }

  const tracks = res.tracks as Track[];
  if (res.loadType === "playlist") {
    const name = res.playlist?.name ?? "Плейлист";
    await enqueue(i, player, tracks, {
      next: mode === "next",
      playlist: { name, isMix: name.startsWith("Mix - ") },
    });
  } else {
    await enqueue(i, player, [tracks[0]], { next: mode === "next" });
  }
}

const play = (i: ChatInputCommandInteraction<"cached">) => startPlayback(i, "track");
const playNext = (i: ChatInputCommandInteraction<"cached">) => startPlayback(i, "next");
const playList = (i: ChatInputCommandInteraction<"cached">) => startPlayback(i, "playlist");

// ───────────────────────── управление ─────────────────────────

async function skipPlayer(player: Player) {
  if (player.queue.tracks.length === 0 && player.repeatMode !== "queue") {
    await player.stopPlaying(false, false); // очередь пустая — просто останавливаем
  } else {
    await player.skip(0, false);
  }
}

async function skip(i: ChatInputCommandInteraction<"cached">) {
  const player = requirePlayer(i);
  const title = player.queue.current!.info.title;
  await skipPlayer(player);
  await say(i, `⏭️ Пропустил **${title}**`);
}

async function pause(i: ChatInputCommandInteraction<"cached">) {
  const player = requirePlayer(i);
  if (player.paused) await player.resume();
  else await player.pause();
  await refreshNowPlaying(player);
  await say(i, player.paused ? "⏸️ Пауза" : "▶️ Продолжаю");
}

async function stop(i: ChatInputCommandInteraction<"cached">) {
  const player = requirePlayer(i);
  await player.destroy("stopped by user");
  await say(i, "⏹️ Остановил и вышел. До встречи 👋");
}

async function queue(i: ChatInputCommandInteraction<"cached">) {
  const player = lavalink.getPlayer(i.guildId);
  if (!player?.queue.current) throw new UserError("Очередь пустая. Включи что-нибудь через `/play`.");
  await i.reply({ components: queueCard(player), ...CARD });
  autoDelete(i, TTL.info);
}

async function nowPlaying(i: ChatInputCommandInteraction<"cached">) {
  const player = lavalink.getPlayer(i.guildId);
  const current = player?.queue.current;
  if (!player || !current) throw new UserError("Сейчас ничего не играет.");
  await i.reply({ components: nowPlayingCard(player, current, { controls: false, progress: true }), ...CARD });
  autoDelete(i, TTL.info);
}

async function loop(i: ChatInputCommandInteraction<"cached">) {
  const player = requirePlayer(i);
  const chosen = i.options.getString("режим") as RepeatMode | null;
  const mode = chosen ?? REPEAT_CYCLE[player.repeatMode];
  await player.setRepeatMode(mode);
  await refreshNowPlaying(player);
  await say(i, REPEAT_TEXT[mode]);
}

async function shuffle(i: ChatInputCommandInteraction<"cached">) {
  const player = requirePlayer(i);
  if (player.queue.tracks.length < 2) throw new UserError("В очереди слишком мало треков, чтобы перемешивать.");
  await player.queue.shuffle();
  await refreshNowPlaying(player);
  await say(i, `🔀 Перемешал ${pluralTracks(player.queue.tracks.length)}`);
}

async function volume(i: ChatInputCommandInteraction<"cached">) {
  const player = requirePlayer(i);
  const level = i.options.getInteger("уровень", true);
  await player.setVolume(level);
  await refreshNowPlaying(player);
  await say(i, `🔊 Громкость: **${level}%**`);
}

async function remove(i: ChatInputCommandInteraction<"cached">) {
  const player = requirePlayer(i);
  const n = i.options.getInteger("номер", true);
  const track = player.queue.tracks[n - 1];
  if (!track) throw new UserError(`В очереди нет трека под номером ${n}.`);
  await player.queue.remove(n - 1);
  await refreshNowPlaying(player);
  await say(i, `🗑️ Убрал из очереди ${trackLink(track)}`);
}

async function clear(i: ChatInputCommandInteraction<"cached">) {
  const player = requirePlayer(i);
  const count = player.queue.tracks.length;
  await player.queue.splice(0, count);
  await refreshNowPlaying(player);
  await say(i, `🧹 Очистил очередь (${pluralTracks(count)})`);
}

// ───────────────────────── избранное ─────────────────────────

/** Поиск без активного плеера (для /fav add, когда музыка не играет) */
async function searchAnywhere(i: ChatInputCommandInteraction<"cached">, query: string) {
  const player = lavalink.getPlayer(i.guildId);
  if (player) return player.search({ query }, i.user);
  const node = lavalink.nodeManager.leastUsedNodes()[0];
  if (!node) throw new UserError("Аудио-сервер (Lavalink) ещё не запущен. Подожди немного.");
  return node.search({ query }, i.user);
}

async function favAdd(i: ChatInputCommandInteraction<"cached">) {
  const query = i.options.getString("запрос")?.trim();

  // без запроса — текущий трек
  if (!query) {
    const current = lavalink.getPlayer(i.guildId)?.queue.current;
    if (!current) throw new UserError("Сейчас ничего не играет. Укажи название или ссылку: `/fav add запрос:...`");
    const r = await addFavorite(i.guildId, current, i.user.id);
    if (r === "full") throw new UserError(`В избранном уже ${MAX_FAVORITES} треков — это максимум.`);
    await say(i, r === "added" ? `⭐ Добавил в избранное ${trackLink(current)}` : "Этот трек уже в избранном ⭐", TTL.short, COLOR_FAV);
    await refreshNowPlaying(lavalink.getPlayer(i.guildId)!);
    return;
  }

  await i.deferReply();
  const res = await searchAnywhere(i, query);
  if (!res || res.loadType === "error" || res.loadType === "empty" || res.tracks.length === 0) {
    await i.editReply({ embeds: [simpleEmbed(`😕 Ничего не нашёл по запросу **${query}**`, COLOR_ERROR)] });
    return autoDelete(i, TTL.error);
  }

  const tracks = (res.loadType === "playlist" ? res.tracks : [res.tracks[0]]) as Track[];
  let added = 0;
  let full = false;
  for (const t of tracks) {
    const r = await addFavorite(i.guildId, t, i.user.id);
    if (r === "added") added++;
    if (r === "full") {
      full = true;
      break;
    }
  }

  const text =
    tracks.length === 1
      ? added
        ? `⭐ Добавил в избранное ${trackLink(tracks[0])}`
        : `Трек ${trackLink(tracks[0])} уже в избранном ⭐`
      : `⭐ Добавил в избранное ${pluralTracks(added)} из ${tracks.length}` +
        (added < tracks.length && !full ? " (остальные уже были)" : "");
  await i.editReply({
    embeds: [simpleEmbed(text + (full ? `\n⚠️ Достигнут лимит в ${MAX_FAVORITES} треков.` : ""), COLOR_FAV)],
  });
  autoDelete(i, TTL.short);
  const player = lavalink.getPlayer(i.guildId);
  if (player) await refreshNowPlaying(player);
}

async function favPlay(i: ChatInputCommandInteraction<"cached">) {
  const list = await listFavorites(i.guildId);
  if (list.length === 0) throw new UserError("Избранное пустое. Добавь треки звёздочкой ☆ на панели или `/fav add`.");

  const player = await ensurePlayer(i);
  let tracks = list.map((f) =>
    lavalink.utils.buildTrack({ encoded: f.encoded, info: f.info, pluginInfo: f.pluginInfo } as Track, i.user),
  );
  if (i.options.getBoolean("перемешать")) {
    tracks = tracks
      .map((t) => ({ t, r: Math.random() }))
      .sort((a, b) => a.r - b.r)
      .map((x) => x.t);
  }
  await enqueue(i, player, tracks, { playlist: { name: "⭐ Избранное сервера" } });
}

async function favList(i: ChatInputCommandInteraction<"cached">) {
  await i.reply({ components: favoritesCard(await listFavorites(i.guildId)), ...CARD });
  autoDelete(i, TTL.info);
}

async function favRemove(i: ChatInputCommandInteraction<"cached">) {
  const n = i.options.getInteger("номер", true);
  const removed = await removeFavoriteAt(i.guildId, n);
  if (!removed) throw new UserError(`В избранном нет трека под номером ${n}.`);
  await say(i, `🗑️ Убрал из избранного ${trackLink(removed)}`, TTL.short, COLOR_FAV);
  const player = lavalink.getPlayer(i.guildId);
  if (player) await refreshNowPlaying(player);
}

async function fav(i: ChatInputCommandInteraction<"cached">) {
  const sub = i.options.getSubcommand();
  if (sub === "add") return favAdd(i);
  if (sub === "play") return favPlay(i);
  if (sub === "list") return favList(i);
  if (sub === "remove") return favRemove(i);
}

const handlers: Record<string, (i: ChatInputCommandInteraction<"cached">) => Promise<void>> = {
  play,
  "play-next": playNext,
  "play-list": playList,
  fav,
  skip,
  pause,
  stop,
  queue,
  np: nowPlaying,
  loop,
  shuffle,
  volume,
  remove,
  clear,
};

// ───────────────────────── кнопки и список на панели ─────────────────────────

const VOLUME_STEP = 10;

/** Вернуться к предыдущему треку; текущий встаёт первым в очередь */
async function playPrevious(player: Player) {
  const prev = player.queue.previous[0];
  if (!prev) throw new UserError("Предыдущих треков нет.");
  player.queue.previous.shift();
  const current = player.queue.current;
  if (current) await player.queue.add(current, 0);
  await player.play({ clientTrack: prev });
}

async function handleButton(i: ButtonInteraction<"cached">) {
  const [scope, action, arg] = i.customId.split(":");

  // листание очереди / избранного — смотреть может кто угодно
  if (action === "page") {
    const page = Number(arg) || 0;
    if (scope === "queue") {
      const player = lavalink.getPlayer(i.guildId);
      if (!player?.queue.current) throw new UserError("Очередь уже пустая.");
      await i.update({ components: queueCard(player, page) });
    } else if (scope === "fav") {
      await i.update({ components: favoritesCard(await listFavorites(i.guildId), page) });
    }
    return;
  }

  if (action === "queue") {
    const player = lavalink.getPlayer(i.guildId);
    if (!player?.queue.current) throw new UserError("Очередь пустая.");
    await i.reply({ components: queueCard(player), ...CARD, flags: CARD.flags | MessageFlags.Ephemeral });
    return;
  }

  const player = requirePlayer(i);
  const updatePanel = async () => i.update({ components: await panelFor(player, player.queue.current!) });

  switch (action) {
    case "pause":
      if (player.paused) await player.resume();
      else await player.pause();
      await updatePanel();
      return;
    case "skip":
      await i.deferUpdate();
      await skipPlayer(player);
      return;
    case "prev":
      await i.deferUpdate();
      await playPrevious(player);
      return;
    case "stop":
      await i.deferUpdate();
      await player.destroy("stopped by user");
      return;
    case "loop":
      await player.setRepeatMode(REPEAT_CYCLE[player.repeatMode]);
      await updatePanel();
      return;
    case "shuffle":
      if (player.queue.tracks.length < 2) throw new UserError("В очереди слишком мало треков, чтобы перемешивать.");
      await player.queue.shuffle();
      await updatePanel();
      return;
    case "voldown":
    case "volup": {
      const delta = action === "volup" ? VOLUME_STEP : -VOLUME_STEP;
      await player.setVolume(Math.min(150, Math.max(10, player.volume + delta)));
      await updatePanel();
      return;
    }
    case "fav": {
      const current = player.queue.current!;
      if (await isFavorite(i.guildId, current)) {
        await removeFavorite(i.guildId, current);
      } else if ((await addFavorite(i.guildId, current, i.user.id)) === "full") {
        throw new UserError(`В избранном уже ${MAX_FAVORITES} треков — это максимум.`);
      }
      await updatePanel();
      return;
    }
  }
}

/** Выбор трека в выпадающем списке — сразу его включаем */
async function handleSelect(i: StringSelectMenuInteraction<"cached">) {
  const player = requirePlayer(i);
  const [idxRaw, key] = (i.values[0] ?? "").split(":");
  let idx = Number(idxRaw);

  // очередь могла поменяться с момента отрисовки списка — ищем трек по id
  const at = player.queue.tracks[idx];
  if (key && (!at || trackKey(at) !== key)) {
    idx = player.queue.tracks.findIndex((t) => trackKey(t) === key);
  }
  if (!Number.isInteger(idx) || idx < 0 || !player.queue.tracks[idx]) {
    throw new UserError("Этого трека уже нет в очереди.");
  }

  await i.deferUpdate();
  await player.skip(idx + 1, false);
}

// ───────────────────────── общий обработчик ─────────────────────────

export async function handleInteraction(i: GuildInteraction) {
  try {
    if (i.isChatInputCommand()) {
      const handler = handlers[i.commandName];
      if (handler) await handler(i);
    } else if (i.isButton() && /^(music|queue|fav):/.test(i.customId)) {
      await handleButton(i);
    } else if (i.isStringSelectMenu() && i.customId === "music:jump") {
      await handleSelect(i);
    }
  } catch (err) {
    const isUser = err instanceof UserError;
    if (!isUser) console.error("Ошибка при обработке команды:", err);
    const text = isUser ? `⚠️ ${err.message}` : "💥 Что-то пошло не так. Подробности — в консоли бота.";
    const payload = { embeds: [simpleEmbed(text, COLOR_ERROR)] };
    try {
      // для кнопок editReply затёр бы панель «Сейчас играет», поэтому только followUp
      if (i.isChatInputCommand() && i.deferred && !i.replied) {
        await i.editReply(payload);
        autoDelete(i, TTL.error);
      } else if (!i.deferred && !i.replied) await i.reply({ ...payload, flags: MessageFlags.Ephemeral });
      else await i.followUp({ ...payload, flags: MessageFlags.Ephemeral });
    } catch {
      /* интеракция уже протухла — ничего не поделать */
    }
  }
}
