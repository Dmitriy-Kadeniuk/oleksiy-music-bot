import { Client, GatewayIntentBits } from "discord.js";
import { LavalinkManager } from "lavalink-client";
import { config } from "./config.js";

export const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
});

export const lavalink = new LavalinkManager({
  nodes: [
    {
      id: "local",
      host: config.lavalink.host,
      port: config.lavalink.port,
      authorization: config.lavalink.password,
      secure: false,
      // Lavalink при первом запуске качает плагин — даём ему время подняться
      retryAmount: 100,
      retryDelay: 3_000,
    },
  ],
  sendToShard: (guildId, payload) => client.guilds.cache.get(guildId)?.shard?.send(payload),
  autoSkip: true,
  autoSkipOnResolveError: true,
  playerOptions: {
    defaultSearchPlatform: "ytmsearch", // поиск через YouTube Music — меньше каверов и мусора
    volumeDecrementer: 1,
    clientBasedPositionUpdateInterval: 250,
    onDisconnect: {
      autoReconnect: true,
      destroyPlayer: false,
    },
    onEmptyQueue: {
      destroyAfterMs: config.idleLeaveMs,
    },
    useUnresolvedData: true,
  },
  queueOptions: {
    maxPreviousTracks: 25,
  },
});
