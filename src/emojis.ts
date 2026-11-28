import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Client, ComponentEmojiResolvable } from "discord.js";

/**
 * Свои иконки для кнопок. PNG лежат в assets/icons/png, исходники — SVG рядом.
 * При запуске бот загружает их как «эмодзи приложения» (видны только боту, работают на любом сервере).
 * Если загрузить не вышло — кнопки показывают обычные эмодзи из FALLBACK.
 */

const PREFIX = "mb_"; // чтобы не путать с другими эмодзи приложения

const FALLBACK = {
  play: "▶️",
  pause: "⏸️",
  next: "⏭️",
  prev: "⏮️",
  stop: "⏹️",
  shuffle: "🔀",
  repeat: "🔁",
  repeat_one: "🔂",
  vol_down: "🔉",
  vol_up: "🔊",
  queue: "📜",
  star: "⭐",
  star_fill: "🌟",
} as const;

export type IconName = keyof typeof FALLBACK;

const custom = new Map<IconName, { id: string; name: string }>();

/** Эмодзи для кнопки: своя иконка, если загружена, иначе обычный эмодзи */
export function icon(name: IconName): ComponentEmojiResolvable {
  return custom.get(name) ?? FALLBACK[name];
}

const ICONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../assets/icons/png");

export async function syncIcons(client: Client<true>) {
  try {
    const existing = await client.application.emojis.fetch();
    const files = (await readdir(ICONS_DIR)).filter((f) => f.endsWith(".png"));
    let uploaded = 0;

    for (const file of files) {
      const name = file.slice(0, -4) as IconName;
      if (!(name in FALLBACK)) continue;
      const emojiName = PREFIX + name;

      let emoji = existing.find((e) => e.name === emojiName);
      if (!emoji) {
        emoji = await client.application.emojis.create({
          attachment: await readFile(path.join(ICONS_DIR, file)),
          name: emojiName,
        });
        uploaded++;
      }
      custom.set(name, { id: emoji.id, name: emojiName });
    }

    console.log(
      `🎨 Иконки: ${custom.size}/${Object.keys(FALLBACK).length}` + (uploaded ? ` (загружено новых: ${uploaded})` : ""),
    );
  } catch (err) {
    console.warn("⚠️ Не удалось загрузить свои иконки, будут обычные эмодзи:", (err as Error)?.message ?? err);
  }
}
