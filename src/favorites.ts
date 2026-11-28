import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Track } from "lavalink-client";

/**
 * Избранное сервера: data/favorites.json
 * Храним закодированный трек Lavalink целиком — так включение не требует повторного поиска.
 */

export interface FavTrack {
  encoded: string;
  info: Track["info"];
  pluginInfo: Track["pluginInfo"];
  addedBy: string; // id пользователя
  addedAt: number;
}

type Store = Record<string, FavTrack[]>; // guildId -> треки

export const MAX_FAVORITES = 500;

const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../data");
const FILE = path.join(DATA_DIR, "favorites.json");

let store: Store | null = null;
let writing: Promise<void> = Promise.resolve();

async function load(): Promise<Store> {
  if (store) return store;
  try {
    store = JSON.parse(await readFile(FILE, "utf8")) as Store;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error("⚠️ favorites.json повреждён, начинаю с пустого избранного:", (err as Error).message);
    }
    store = {};
  }
  return store;
}

/** Пишем во временный файл и переименовываем — файл не побьётся, если комп выключится посреди записи */
function save(): Promise<void> {
  writing = writing.then(async () => {
    await mkdir(DATA_DIR, { recursive: true });
    const tmp = FILE + ".tmp";
    await writeFile(tmp, JSON.stringify(store, null, 2), "utf8");
    await rename(tmp, FILE);
  });
  return writing;
}

const sameTrack = (a: { info: Track["info"] }, b: { info: Track["info"] }) =>
  a.info.identifier === b.info.identifier && a.info.sourceName === b.info.sourceName;

export async function listFavorites(guildId: string): Promise<FavTrack[]> {
  return (await load())[guildId] ?? [];
}

export async function isFavorite(guildId: string, track: Track): Promise<boolean> {
  return (await listFavorites(guildId)).some((f) => sameTrack(f, track));
}

export type AddResult = "added" | "exists" | "full";

export async function addFavorite(guildId: string, track: Track, userId: string): Promise<AddResult> {
  const s = await load();
  const list = (s[guildId] ??= []);
  if (!track.encoded) return "exists";
  if (list.some((f) => sameTrack(f, track))) return "exists";
  if (list.length >= MAX_FAVORITES) return "full";
  list.push({
    encoded: track.encoded,
    info: track.info,
    pluginInfo: track.pluginInfo ?? {},
    addedBy: userId,
    addedAt: Date.now(),
  });
  await save();
  return "added";
}

/** Убрать по номеру (с 1). Возвращает удалённый трек или null */
export async function removeFavoriteAt(guildId: string, n: number): Promise<FavTrack | null> {
  const s = await load();
  const list = s[guildId];
  if (!list || n < 1 || n > list.length) return null;
  const [removed] = list.splice(n - 1, 1);
  await save();
  return removed;
}

/** Убрать конкретный трек (для кнопки-звёздочки) */
export async function removeFavorite(guildId: string, track: Track): Promise<boolean> {
  const s = await load();
  const list = s[guildId];
  const idx = list?.findIndex((f) => sameTrack(f, track)) ?? -1;
  if (!list || idx < 0) return false;
  list.splice(idx, 1);
  await save();
  return true;
}
