import os from "node:os";
import dotenv from "dotenv";

dotenv.config({ quiet: true });

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    console.error(`❌ Не задана переменная ${name} в файле .env`);
    process.exit(1);
  }
  return value;
}

function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n));
}

export const config = {
  token: required("DISCORD_TOKEN"),
  lavalink: {
    host: process.env.LAVALINK_HOST?.trim() || "127.0.0.1",
    port: Number(process.env.LAVALINK_PORT) || 2333,
    password: required("LAVALINK_PASSWORD"),
  },
  defaultVolume: clamp(Number(process.env.DEFAULT_VOLUME) || 60, 1, 150),
  /** Как подписывать хоста в профиле бота (у каждого друга своё имя в .env) */
  hostName: (process.env.HOST_NAME?.trim() || os.userInfo().username || "кто-то").replace(/\s+/g, " ").slice(0, 32),
  /** Через сколько бот выходит, если в канале никого не осталось */
  aloneLeaveMs: 60_000,
  /** Через сколько бот выходит, если очередь закончилась */
  idleLeaveMs: 3 * 60_000,
};
