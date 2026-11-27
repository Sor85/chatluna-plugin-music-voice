import { Context } from 'cordis'
import { Satori, Session, type Fragment } from '@satorijs/core'
import type {} from '@chatluna/chat'
import Permissions from '@chatluna/permission'
import Tools from '@chatluna/tool'
import Background from '@chatluna/background'
import { vi } from 'vitest'
import { Config } from '../src/config'
import { TOOL_NAME } from '../src/constants'
import { MusicPlayer, type Audio } from '../src/player'
import { registerTool } from '../src/tool'
import type { Song } from '../src/types'

export const songs: Song[] = [
  { platform: 'netease', id: 1, name: '第一首', artists: '歌手一', albumName: '专辑一' },
  { platform: 'netease', id: 2, name: '第二首', artists: '歌手二', albumName: '专辑二' },
  { platform: 'qq', id: 3, sourceId: 'MID', name: 'QQ歌曲', artists: 'QQ歌手', albumName: 'QQ专辑' }
]

export async function host(overrides: Partial<Config> = {}, options: { background?: boolean } = {}) {
  const ctx = new Context()
  await ctx.plugin(Satori)
  await ctx.plugin(Permissions, {})
  await ctx.plugin(Tools, {})
  if (options.background) await ctx.plugin(Background, { after: 180, keep: 200 })
  // Existing link and card cases pin the earlier mode; voice cases opt in explicitly.
  const config = Config.parse({ sendMode: 'audio-url-model', ...overrides })
  const sent: Fragment[] = []
  const send = vi.fn(async (_route: unknown, content: Fragment) => {
    sent.push(content)
    return { messageIds: ['sent'] }
  })
  const bot = { ctx, platform: 'onebot', selfId: 'bot', user: { id: 'bot' }, logger: ctx.logger }
  const session = new Session(bot, {
    type: 'message', platform: 'onebot', selfId: 'bot', user: { id: 'user' },
    channel: { id: 'group', type: 0 }, guild: { id: 'group' }, message: { id: 'message' }
  })
  ctx.provide('chat', { inbound: (route: string) => route === 'test-route' ? session : undefined, send })
  const client = {
    search: vi.fn(async () => songs),
    resolve: vi.fn(async (song: Song) => `https://audio.example/${song.id}.mp3`),
    download: vi.fn(async (_url: string, _signal: AbortSignal): Promise<Audio> => ({ data: Buffer.from('mp3'), mediaType: 'audio/mpeg' }))
  }
  const transcode = vi.fn(async (audio: Audio, _platform: string, _signal: AbortSignal): Promise<Audio> => ({
    data: Buffer.concat([Buffer.from('silk:'), audio.data]), mediaType: 'audio/silk'
  }))
  const notices: { text: string; intent: unknown }[] = []
  const agent = {
    session: { id: 'agent-session' },
    receive: vi.fn(async (message: { content: readonly { text?: string }[] }, intent?: unknown) => {
      notices.push({ text: message.content.map((block) => block.text ?? '').join(''), intent })
      return undefined
    })
  }
  const lifetime = new AbortController()
  let player: MusicPlayer
  const fiber = await ctx.plugin({
    inject: ['tools', 'chat'],
    apply(ctx: Context) {
      ctx.effect(() => () => lifetime.abort())
      player = new MusicPlayer(ctx, config, client, transcode)
      registerTool(ctx, config, player, lifetime.signal)
    }
  })
  return {
    ctx, config, sent, send, client, transcode, session, fiber, lifetime, agent, notices,
    play: (input: { query: string; index?: number; sendMode?: Config['sendMode'] | 'default' }, signal = lifetime.signal) => player.play(session, input, signal),
    execute: (args: Record<string, string | number>, routeId: string | undefined = 'test-route', withAgent = false) =>
      ctx.tools.execute({ name: TOOL_NAME, routeId, args, ...withAgent ? { agent } : {} }),
    close: () => ctx.fiber.dispose()
  }
}
