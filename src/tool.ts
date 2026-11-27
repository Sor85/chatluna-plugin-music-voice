import type { Context } from 'cordis'
import { Schema } from '@chatluna/schema'
import { ChatMessage } from '@chatluna/message'
import type {} from '@chatluna/chat'
import type {} from '@chatluna/tool'
import type {} from '@chatluna/background'
import type { Config } from './config'
import { MODEL_LINK_DELIVERY_HINT, TOOL_DESCRIPTION, TOOL_NAME, VOICE_DELIVERY_HINT } from './constants'
import type { MusicPlayer } from './player'
import type { MusicInput, VoiceTask } from './types'

/** `call.agent` is typed `object`; a chat agent records an observe notice without starting a turn. */
function observe(agent: object | undefined, text: string) {
  const receive: unknown = agent && 'receive' in agent ? agent.receive : undefined
  if (typeof receive !== 'function') return
  void Promise.resolve(receive.call(agent, ChatMessage.notice('music-voice', `[music-voice] ${text}`), 'observe'))
    .catch(() => {})
}

/** Run detached from the tool call: tracked by the background service when loaded, otherwise bound to the plugin lifetime. */
function startVoice(ctx: Context, task: VoiceTask, agent: object | undefined, lifetime: AbortSignal) {
  const abort = new AbortController()
  const signal = AbortSignal.any([abort.signal, lifetime])
  const run = (progress: (text: string) => void = () => {}) => task.run(signal, progress).then((text) => {
    observe(agent, text)
    return text
  }, (error: unknown) => {
    if (signal.aborted) observe(agent, `${task.label} 已取消。`)
    throw error
  })
  const tasks = ctx.get('background')
  if (!tasks) return void run().catch(() => {})
  tasks.adopt({
    wait: (handle) => run((text) => handle.progress(text)).then((text) => {
      handle.write(text)
      return text
    }),
    cancel: () => abort.abort()
  }, { kind: 'music-voice', label: task.label, notify: 'silent', ...agent ? { owner: agent } : {} })
}

export function musicArgs(config: Config): Schema<MusicInput> {
  const shape = {
    query: Schema.string().min(1).required().description('Song name, artist, style or natural-language music search keywords.'),
    index: Schema.number().min(1).step(1).optional()
      .description('1-based candidate index. Reuse the same query. Do not select again when candidate audio links are already returned.')
  }
  if (!config.allowAISendMode) return Schema.object(shape)
  return Schema.object({
    ...shape,
    sendMode: Schema.enum(['default', 'voice', 'audio-url-model', 'music-card'])
      .default('default').description(`Per-call delivery mode; default uses ${config.sendMode}. voice downloads and sends the song as voice in the background; audio-url-model returns original links without sending so ChatLuna can deliver them as audio, files or links; music-card sends a OneBot music card.`)
  })
}

export function registerTool(ctx: Context, config: Config, player: MusicPlayer, lifetime: AbortSignal) {
  const instructions = config.sendMode === 'audio-url-model'
    ? 'Candidate results include audio links. Use the returned links without selecting an index again; ChatLuna handles delivery as audio, files or links according to the request.'
    : 'When numbered candidates without links are returned, call again with the same query and the chosen 1-based index.'
  const linkHint = config.sendMode === 'audio-url-model' || config.allowAISendMode
    ? ` 返回模型链接时：${MODEL_LINK_DELIVERY_HINT}` : ''
  const voiceHint = config.sendMode === 'voice' || config.allowAISendMode
    ? ` 后台发送语音时：${VOICE_DELIVERY_HINT}` : ''
  ctx.tools.define({
    name: TOOL_NAME,
    description: `${TOOL_DESCRIPTION}${voiceHint}${linkHint} ${instructions}${config.allowAISendMode
      ? ` Use sendMode=default unless another delivery mode is requested. Default: ${config.sendMode}. In audio-url-model mode, use candidate links directly.` : ''}`,
    locales: {
      zh: {
        description: `${TOOL_DESCRIPTION}${voiceHint}${linkHint}`,
        args: {
          query: '歌曲名、歌手名、风格或自然语言音乐搜索词。',
          index: '不带链接的候选列表中的歌曲序号，从 1 开始。已有链接的结果不需要再次选歌。',
          sendMode: `本次调用的发送方式。default 使用已保存的 ${config.sendMode}，临时切换不修改配置。`
        }
      }
    },
    args: musicArgs(config),
    traits: { effect: 'write', parallel: false, background: false, timeout: 120000 },
    async run(input, call) {
      const session = call.routeId ? ctx.chat.inbound(call.routeId) : undefined
      if (!session) return '音乐工具无法获取当前会话。'
      const signal = AbortSignal.any([call.signal, lifetime])
      const result = await player.play(session, input, signal)
      if (result.voice) startVoice(ctx, result.voice, call.agent, lifetime)
      if (result.endTurn) call.end()
      return result.text
    }
  })
}
