import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  EmbedBuilder,
  type Message,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
} from "discord.js";
import type { Player, RepeatMode, Track, UnresolvedTrack } from "lavalink-client";
import { icon } from "./emojis.js";
import { type FavTrack, isFavorite } from "./favorites.js";

export const COLOR = 0x8b5cf6; // фиолетовый — играет
export const COLOR_PAUSED = 0xf59e0b; // янтарный — пауза
export const COLOR_IDLE = 0x4b5563; // серый — остановлено
export const COLOR_ADDED = 0x22c55e; // зелёный — добавлено
export const COLOR_FAV = 0xeab308; // золотой — избранное
export const COLOR_ERROR = 0xef4444;

/** Флаги для сообщений-карточек: новый формат Discord + без пингов от упоминаний */
export const CARD = {
  flags: MessageFlags.IsComponentsV2,
  allowedMentions: { parse: [] },
} as const;

const REPEAT_LABEL: Record<RepeatMode, string> = {
  off: "выкл",
  track: "трек",
  queue: "очередь",
};

type AnyTrack = Track | UnresolvedTrack | FavTrack;

// ───────────────────────── форматирование ─────────────────────────

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0:00";
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

export function truncate(text: string, max: number): string {
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
}

/** Убирает символы markdown, чтобы названия треков не ломали разметку */
export function escapeMd(text: string): string {
  return text.replace(/([\\*_`~|[\]()>])/g, "\\$1");
}

export function trackLink(track: AnyTrack, max = 60): string {
  const title = escapeMd(truncate(track.info.title ?? "Без названия", max));
  return track.info.uri ? `[${title}](${track.info.uri})` : title;
}

export function trackDuration(track: AnyTrack): string {
  if (track.info.isStream) return "🔴 LIVE";
  return formatDuration(track.info.duration ?? 0);
}

export function requesterMention(track: Track | UnresolvedTrack): string {
  const r = track.requester as { id?: string } | undefined;
  return r?.id ? `<@${r.id}>` : "—";
}

/** Короткий идентификатор трека для value в выпадающем списке (лимит Discord — 100 символов) */
export function trackKey(track: AnyTrack): string {
  return (track.info.identifier ?? "").replace(/:/g, "").slice(0, 80);
}

function sumDuration(tracks: AnyTrack[]): number {
  return tracks.reduce((sum, t) => sum + (t.info.isStream ? 0 : (t.info.duration ?? 0)), 0);
}

export function pluralTracks(n: number): string {
  const d10 = n % 10;
  const d100 = n % 100;
  if (d10 === 1 && d100 !== 11) return `${n} трек`;
  if (d10 >= 2 && d10 <= 4 && (d100 < 12 || d100 > 14)) return `${n} трека`;
  return `${n} треков`;
}

function progressLine(position: number, duration: number, size = 18): string {
  const ratio = duration > 0 ? Math.min(1, Math.max(0, position / duration)) : 0;
  const knob = Math.min(size - 1, Math.round(ratio * (size - 1)));
  const bar = "━".repeat(knob) + "●" + "─".repeat(size - 1 - knob);
  return `\`${formatDuration(position)}\` ${bar} \`${formatDuration(duration)}\``;
}

const text = (content: string) => new TextDisplayBuilder().setContent(content);
const divider = (spacing = SeparatorSpacingSize.Small) => new SeparatorBuilder().setDivider(true).setSpacing(spacing);

/** Текст + обложка справа (если она есть) */
function withArtwork(container: ContainerBuilder, artworkUrl: string | null | undefined, ...lines: string[]) {
  const texts = lines.map(text);
  if (artworkUrl) {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(...texts)
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(artworkUrl)),
    );
  } else {
    container.addTextDisplayComponents(...texts);
  }
}

function pageButtons(prefix: string, page: number, pages: number) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${prefix}:page:${page - 1}`)
      .setEmoji(icon("prev"))
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page === 0),
    new ButtonBuilder()
      .setCustomId(`${prefix}:noop`)
      .setLabel(`${page + 1} / ${pages}`)
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(true),
    new ButtonBuilder()
      .setCustomId(`${prefix}:page:${page + 1}`)
      .setEmoji(icon("next"))
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page >= pages - 1),
  );
}

// ───────────────────────── карточка «Сейчас играет» ─────────────────────────

function controlRows(player: Player, fav: boolean) {
  const loopOn = player.repeatMode !== "off";

  const transport = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId("music:shuffle").setEmoji(icon("shuffle")).setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("music:prev")
      .setEmoji(icon("prev"))
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(player.queue.previous.length === 0),
    new ButtonBuilder()
      .setCustomId("music:pause")
      .setEmoji(icon(player.paused ? "play" : "pause"))
      .setStyle(player.paused ? ButtonStyle.Success : ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("music:skip").setEmoji(icon("next")).setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("music:loop")
      .setEmoji(icon(player.repeatMode === "track" ? "repeat_one" : "repeat"))
      .setStyle(loopOn ? ButtonStyle.Success : ButtonStyle.Secondary),
  );

  const extra = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId("music:voldown")
      .setEmoji(icon("vol_down"))
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(player.volume <= 10),
    new ButtonBuilder()
      .setCustomId("music:volup")
      .setEmoji(icon("vol_up"))
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(player.volume >= 150),
    new ButtonBuilder()
      .setCustomId("music:fav")
      .setEmoji(icon(fav ? "star_fill" : "star"))
      .setStyle(fav ? ButtonStyle.Primary : ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("music:queue").setEmoji(icon("queue")).setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("music:stop").setEmoji(icon("stop")).setStyle(ButtonStyle.Danger),
  );

  return [transport, extra];
}

/** Выпадающий список ближайших треков — выбор сразу включает трек */
function queueSelect(player: Player) {
  const tracks = player.queue.tracks;
  const menu = new StringSelectMenuBuilder().setCustomId("music:jump");

  if (tracks.length === 0) {
    menu
      .setPlaceholder("Очередь пуста — добавь через /play")
      .setDisabled(true)
      .addOptions({ label: "пусто", value: "none" });
  } else {
    const shown = tracks.slice(0, 25);
    menu
      .setPlaceholder(
        `Дальше: ${pluralTracks(tracks.length)}${tracks.length > 25 ? " (первые 25)" : ""} — выбери, чтобы включить`,
      )
      .addOptions(
        shown.map((t, idx) => ({
          label: truncate(`${idx + 1}. ${t.info.title ?? "Без названия"}`, 100),
          description: truncate(`${t.info.author ?? "—"} · ${trackDuration(t)}`, 100),
          // индекс + id трека: если очередь успела поменяться, найдём трек по id
          value: `${idx}:${trackKey(t)}`,
        })),
      );
  }
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
}

export function nowPlayingCard(
  player: Player,
  track: Track,
  opts: { controls?: boolean; progress?: boolean; fav?: boolean } = {},
) {
  const { controls = true, progress = false, fav = false } = opts;
  const container = new ContainerBuilder().setAccentColor(player.paused ? COLOR_PAUSED : COLOR);

  withArtwork(
    container,
    track.info.artworkUrl,
    player.paused ? "-# ⏸️  НА ПАУЗЕ" : "-# 🎶  СЕЙЧАС ИГРАЕТ",
    `### ${trackLink(track, 80)}\n**${escapeMd(truncate(track.info.author || "Неизвестный исполнитель", 80))}**`,
    `\`${trackDuration(track)}\`  ·  поставил ${requesterMention(track)}`,
  );

  if (progress && !track.info.isStream) {
    container.addTextDisplayComponents(text(progressLine(player.position, track.info.duration)));
  }

  if (controls) {
    container.addSeparatorComponents(divider());
    container.addActionRowComponents(...controlRows(player, fav));
    container.addSeparatorComponents(divider());
    container.addActionRowComponents(queueSelect(player));
  }

  const footer = [
    `📃 ${pluralTracks(player.queue.tracks.length)}`,
    player.queue.tracks.length ? `⏱️ ${formatDuration(sumDuration(player.queue.tracks))}` : null,
    `🔁 ${REPEAT_LABEL[player.repeatMode]}`,
    `🔊 ${player.volume}%`,
  ]
    .filter(Boolean)
    .join("  ·  ");
  container.addTextDisplayComponents(text(`-# ${footer}`));

  return [container];
}

/** Панель управления с учётом того, в избранном ли текущий трек */
export async function panelFor(player: Player, track: Track) {
  const fav = await isFavorite(player.guildId, track).catch(() => false);
  return nowPlayingCard(player, track, { fav });
}

/** Маленькая карточка-статус (вместо панели, когда музыка закончилась/остановлена) */
export function statusCard(message: string, color = COLOR_IDLE) {
  return [new ContainerBuilder().setAccentColor(color).addTextDisplayComponents(text(message))];
}

// ───────────────────────── «Добавлено в очередь» ─────────────────────────

export type AddKind = "now" | "queue" | "next";

const ADD_HEADER: Record<AddKind, string> = {
  now: "-# ▶️  ВКЛЮЧАЮ",
  queue: "-# ➕  ДОБАВЛЕНО В ОЧЕРЕДЬ",
  next: "-# ⏭️  ЗАИГРАЕТ СЛЕДУЮЩИМ",
};

export function addedTrackCard(track: Track, kind: AddKind, position: number) {
  const container = new ContainerBuilder().setAccentColor(COLOR_ADDED);
  const where = kind === "queue" ? `  ·  **#${position}** в очереди` : "";
  withArtwork(
    container,
    track.info.artworkUrl,
    ADD_HEADER[kind] + where,
    `**${trackLink(track, 80)}**`,
    `-# ${escapeMd(truncate(track.info.author || "—", 60))}  ·  \`${trackDuration(track)}\`  ·  ${requesterMention(track)}`,
  );
  return [container];
}

export function addedPlaylistCard(name: string, tracks: Track[], kind: AddKind, isMix: boolean) {
  const container = new ContainerBuilder().setAccentColor(COLOR_ADDED);
  const header = isMix ? "-# 🎛️  ПОДБОРКА" : "-# 📃  ПЛЕЙЛИСТ";
  const action = kind === "next" ? "встанет следующим в очередь" : kind === "now" ? "включаю" : "добавлен в очередь";
  const preview = tracks
    .slice(0, 3)
    .map((t) => `-# • ${escapeMd(truncate(t.info.title, 60))}`)
    .join("\n");
  withArtwork(
    container,
    tracks[0]?.info.artworkUrl,
    `${header}  ·  ${action}`,
    `**${escapeMd(truncate(name, 100))}**\n${pluralTracks(tracks.length)}  ·  ⏱️ ${formatDuration(sumDuration(tracks))}`,
    preview + (tracks.length > 3 ? `\n-# …и ещё ${tracks.length - 3}` : ""),
  );
  return [container];
}

// ───────────────────────── очередь (с листанием) ─────────────────────────

export const PAGE_SIZE = 10;

export function queueCard(player: Player, page = 0) {
  const tracks = player.queue.tracks;
  const pages = Math.max(1, Math.ceil(tracks.length / PAGE_SIZE));
  page = Math.min(Math.max(0, page), pages - 1);

  const container = new ContainerBuilder().setAccentColor(COLOR).addTextDisplayComponents(text("## 📜 Очередь"));

  const current = player.queue.current;
  if (current) {
    container.addTextDisplayComponents(
      text(
        `**${player.paused ? "⏸️" : "▶️"} Сейчас:** ${trackLink(current, 70)}\n-# ${escapeMd(truncate(current.info.author ?? "—", 60))} · \`${formatDuration(player.position)} / ${trackDuration(current)}\``,
      ),
    );
  }
  container.addSeparatorComponents(divider());

  if (tracks.length === 0) {
    container.addTextDisplayComponents(text("*Дальше ничего нет — добавь через `/play` или `/play-list`*"));
  } else {
    const start = page * PAGE_SIZE;
    const lines = tracks.slice(start, start + PAGE_SIZE).map((t, idx) => {
      const n = String(start + idx + 1).padStart(2, " ");
      return `\`${n}\`  ${trackLink(t, 55)}\n-# ↳ ${escapeMd(truncate(t.info.author ?? "—", 50))} · ${trackDuration(t)}`;
    });
    container.addTextDisplayComponents(text(lines.join("\n")));
  }

  container.addSeparatorComponents(divider());
  container.addTextDisplayComponents(
    text(
      `-# ${pluralTracks(tracks.length)}  ·  ⏱️ ${formatDuration(sumDuration(tracks))}  ·  🔁 ${REPEAT_LABEL[player.repeatMode]}`,
    ),
  );
  if (pages > 1) container.addActionRowComponents(pageButtons("queue", page, pages));

  return [container];
}

// ───────────────────────── избранное ─────────────────────────

export function favoritesCard(list: FavTrack[], page = 0) {
  const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  page = Math.min(Math.max(0, page), pages - 1);

  const container = new ContainerBuilder()
    .setAccentColor(COLOR_FAV)
    .addTextDisplayComponents(text("## ⭐ Избранное сервера"))
    .addSeparatorComponents(divider());

  if (list.length === 0) {
    container.addTextDisplayComponents(
      text("*Пока пусто.* Жми ☆ на панели «Сейчас играет» или `/fav add`, чтобы добавить трек."),
    );
  } else {
    const start = page * PAGE_SIZE;
    const lines = list.slice(start, start + PAGE_SIZE).map((t, idx) => {
      const n = String(start + idx + 1).padStart(2, " ");
      return `\`${n}\`  ${trackLink(t, 55)}\n-# ↳ ${escapeMd(truncate(t.info.author ?? "—", 40))} · ${trackDuration(t)} · добавил <@${t.addedBy}>`;
    });
    container.addTextDisplayComponents(text(lines.join("\n")));
  }

  container.addSeparatorComponents(divider());
  container.addTextDisplayComponents(
    text(`-# ${pluralTracks(list.length)}  ·  ⏱️ ${formatDuration(sumDuration(list))}  ·  включить всё: \`/fav play\``),
  );
  if (pages > 1) container.addActionRowComponents(pageButtons("fav", page, pages));

  return [container];
}

// ───────────────────────── простые ответы ─────────────────────────

export function simpleEmbed(content: string, color = COLOR) {
  return new EmbedBuilder().setColor(color).setDescription(content);
}

/** Сообщения-панели по серверам — чтобы обновлять их и убирать старые */
export const nowPlayingMessages = new Map<string, Message>();

/** Сервера, где панель уже превращена в серую карточку — её не обновляем, удалим при следующем треке */
export const stalePanels = new Set<string>();

/** Превратить панель в серую карточку-статус (сообщение остаётся до следующего трека) */
export async function disableNowPlaying(guildId: string, note: string) {
  const msg = nowPlayingMessages.get(guildId);
  if (!msg) return;
  stalePanels.add(guildId);
  await msg.edit({ components: statusCard(note), allowedMentions: { parse: [] } }).catch(() => {});
}
