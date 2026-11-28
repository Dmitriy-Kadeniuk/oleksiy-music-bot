import { randomBytes } from "node:crypto";
import { REST, Routes } from "discord.js";

/**
 * «Замок хоста»: не даёт двум людям запустить бота одновременно.
 *
 * Метка хранится в описании приложения бота (его видно в профиле бота):
 *   🟢 Хост: Dima · с 01:20
 *   -# 🔒 a1b2c3d4 · 1764290000
 * Пока бот работает, он раз в минуту обновляет время. Если метка свежая и чужая —
 * второй экземпляр не запускается. Если хост упал (свет, синий экран), метка
 * «протухает» через STALE_MS, и запускать снова можно.
 */

const HEARTBEAT_MS = 60_000;
const STALE_MS = 3 * 60_000;
const MAX_DESCRIPTION = 400; // лимит Discord

const HOST_LINE = /^🟢 Хост: (.*) · с \d{1,2}:\d{2}$/;
const LOCK_LINE = /^-# 🔒 ([a-f0-9]+) · (\d+)$/;

interface LockInfo {
  id: string;
  host: string;
  ts: number; // мс
}

export type AcquireResult = { ok: true } | { ok: false; host: string; minutesLeft: number };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class HostLock {
  readonly id = randomBytes(4).toString("hex");
  private readonly rest: REST;
  private readonly since = new Date();
  private timer?: NodeJS.Timeout;

  constructor(
    token: string,
    private readonly hostName: string,
  ) {
    this.rest = new REST().setToken(token);
  }

  private async read(): Promise<string> {
    const app = (await this.rest.get(Routes.currentApplication())) as { description?: string };
    return app.description ?? "";
  }

  private async write(description: string) {
    await this.rest.patch(Routes.currentApplication(), { body: { description } });
  }

  private parse(description: string): LockInfo | null {
    const lines = description.split("\n");
    const lock = lines.map((l) => l.match(LOCK_LINE)).find(Boolean);
    if (!lock) return null;
    const host = lines.map((l) => l.match(HOST_LINE)).find(Boolean)?.[1] ?? "кто-то";
    return { id: lock[1], host, ts: Number(lock[2]) * 1000 };
  }

  /** Описание без наших служебных строк (чтобы не затереть то, что написано в профиле руками) */
  private userPart(description: string): string {
    return description
      .split("\n")
      .filter((l) => !HOST_LINE.test(l) && !LOCK_LINE.test(l))
      .join("\n")
      .trimEnd();
  }

  private withLock(description: string): string {
    const hh = String(this.since.getHours()).padStart(2, "0");
    const mm = String(this.since.getMinutes()).padStart(2, "0");
    const block = `🟢 Хост: ${this.hostName} · с ${hh}:${mm}\n-# 🔒 ${this.id} · ${Math.floor(Date.now() / 1000)}`;
    const user = this.userPart(description);
    const room = MAX_DESCRIPTION - block.length - 2;
    return (user ? user.slice(0, Math.max(0, room)).trimEnd() + "\n\n" : "") + block;
  }

  private isAlive(lock: LockInfo | null): lock is LockInfo {
    return !!lock && Date.now() - lock.ts < STALE_MS;
  }

  async acquire(): Promise<AcquireResult> {
    const current = this.parse(await this.read());
    if (this.isAlive(current) && current.id !== this.id) {
      return { ok: false, host: current.host, minutesLeft: Math.ceil((STALE_MS - (Date.now() - current.ts)) / 60_000) };
    }

    await this.write(this.withLock(await this.read()));

    // если двое стартанули в одну секунду — побеждает тот, чья запись осталась последней
    await sleep(2500);
    const after = this.parse(await this.read());
    if (after && after.id !== this.id) {
      return { ok: false, host: after.host, minutesLeft: Math.ceil(STALE_MS / 60_000) };
    }

    this.timer = setInterval(() => void this.heartbeat(), HEARTBEAT_MS);
    this.timer.unref();
    return { ok: true };
  }

  private async heartbeat() {
    try {
      const description = await this.read();
      const lock = this.parse(description);
      if (lock && lock.id !== this.id && this.isAlive(lock)) {
        console.warn(`⚠️ Похоже, бот запустил ещё и ${lock.host}! Два хоста одновременно будут мешать друг другу.`);
      }
      await this.write(this.withLock(description));
    } catch (err) {
      console.warn("⚠️ Не удалось обновить метку хоста:", (err as Error)?.message ?? err);
    }
  }

  /** Снять метку при выключении — чтобы следующий хост мог запуститься сразу */
  async release() {
    if (this.timer) clearInterval(this.timer);
    try {
      const description = await this.read();
      if (this.parse(description)?.id === this.id) await this.write(this.userPart(description));
    } catch {
      /* не получилось — метка сама протухнет через 3 минуты */
    }
  }
}
