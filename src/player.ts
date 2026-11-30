import type { Context } from 'cordis'
import { h, type Fragment, type Session } from '@satorijs/core'
import { ChatOfflineError } from '@chatluna/chat'
import { hasFfmpeg, isVoiceIn, transcodeVoice, VOICE_FORMATS } from '@chatluna/transform'
import type { Config } from './config'
import { DOWNLOAD_SIZE_LIMIT, MODEL_LINK_DELIVERY_HINT, VOICE_DELIVERY_HINT } from './constants'
import type { MusicClient } from './network'
import { qqSongPageUrl } from './parsers'
import type { MusicInput, MusicResult, SendMode, Song, VoiceTask } from './types'

export interface Audio {
  data: Buffer
  mediaType: string
}

/** Convert to the platform's voice format before sending, so a failed transcode is known before anything is submitted. */
export type Transcode = (audio: Audio, platform: string, signal: AbortSignal) => Promise<Audio>

export const platformVoice: Transcode = async (audio, platform, signal) => {
  const format = VOICE_FORMATS[platform]
  if (format === undefined || (await isVoiceIn(format, audio.data, audio.mediaType)) || !(await hasFfmpeg())) return audio
  const { data, mediaType } = await transcodeVoice(audio.data, format, signal)
  return { data, mediaType }
}

const elapsed = (start: number) => `${((performance.now() - start) / 1000).toFixed(1)}s`

export class MusicPlayer {
  constructor(
    private ctx: Context,
    private config: Config,
    private client: Pick<MusicClient, 'search' | 'resolve' | 'download'>,
    private transcode: Transcode = platformVoice
  ) {}

  private async candidates(songs: Song[], mode: SendMode, signal: AbortSignal) {
    const linked = mode === 'audio-url-model'
    const urls = linked ? await Promise.all(songs.map(async (song) => {
      try {
        return await this.client.resolve(song, signal)
      } catch (error) {
        signal.throwIfAborted()
        this.ctx.logger.warn('Audio URL unavailable: %s', error)
        return '获取失败'
      }
    })) : []
    const multiple = new Set(songs.map((song) => song.platform)).size > 1
    const lines = multiple ? [] : ['找到以下候选歌曲：']
    let previous: Song['platform'] | undefined
    songs.forEach((song, index) => {
      if (multiple && previous !== song.platform) {
        if (lines.length) lines.push('')
        lines.push(song.platform === 'qq' ? 'QQ音乐搜索结果：' : '网易云音乐搜索结果：')
      }
      previous = song.platform
      lines.push(`${index + 1}. ${song.name} - ${song.artists}（${song.albumName}）`)
      if (linked) lines.push(`链接：${urls[index]}`)
    })
    return `${lines.join('\n')}\n\n${linked
      ? `请直接从以上链接中选择，不要再次调用本工具传入 index。\n${MODEL_LINK_DELIVERY_HINT}`
      : '请根据用户想听的歌曲，再次调用本工具并传入对应 index。'}`
  }

  /**
   * Background voice delivery. Before submission every failure falls back to one text link; once submitted, a missing
   * receipt only means the outcome is unknown (the adapter may still deliver late), so nothing is resent.
   */
  private voice(session: Session, song: Song, source: string): VoiceTask {
    const title = `${song.name} - ${song.artists}`
    return {
      label: `语音：${title}`,
      run: async (signal, progress) => {
        const started = performance.now()
        const phases: string[] = []
        const mark = (phase: string, start: number) => phases.push(`${phase} ${elapsed(start)}`)
        const log = (outcome: string) => this.ctx.logger.info('Voice %s for %s: %s', outcome, title, phases.join(', '))
        let audio: Audio
        try {
          let start = performance.now()
          progress('下载音频')
          const downloaded = await this.client.download(source, signal)
          mark(`download ${downloaded.data.byteLength}B`, start)
          start = performance.now()
          progress('转码语音')
          audio = await this.transcode(downloaded, session.platform, signal)
          mark(`transcode ${audio.data.byteLength}B`, start)
        } catch (error) {
          signal.throwIfAborted()
          this.ctx.logger.warn('Voice preparation failed for %s: %s', title, error)
          log('fallback')
          try {
            await this.deliver(session, h.text(`${title}\n${source}`), signal)
            return `《${title}》语音准备失败，语音未提交，已改发音频链接。`
          } catch (error) {
            signal.throwIfAborted()
            this.ctx.logger.warn('Voice fallback link failed for %s: %s', title, error)
            return `《${title}》语音准备失败，语音未提交，音频链接也未能发送。`
          }
        }
        signal.throwIfAborted()
        const start = performance.now()
        progress('已提交语音，等待平台回执')
        try {
          const result = await this.ctx.chat.send(session.route,
            h.audio(`data:${audio.mediaType};base64,${audio.data.toString('base64')}`))
          mark('submit', start)
          if (result.messageIds.length) {
            log('sent')
            return `《${title}》语音已发送，用时 ${elapsed(started)}。`
          }
          log('unconfirmed')
          return `《${title}》语音已提交，但未收到平台回执，发送状态未知，可能稍后送达；不要重发。`
        } catch (error) {
          mark('submit', start)
          if (error instanceof ChatOfflineError) {
            log('offline')
            return `《${title}》语音未发送：机器人离线。`
          }
          this.ctx.logger.warn('Voice submission unconfirmed for %s: %s', title, error)
          log('unconfirmed')
          return `《${title}》语音已提交，但发送状态未知，可能稍后送达；不要重发。`
        }
      }
    }
  }

  private async deliver(session: Session, content: Fragment, signal: AbortSignal) {
    signal.throwIfAborted()
    const result = await this.ctx.chat.send(session.route, content)
    if (!result.messageIds.length) throw new Error('No message was delivered')
  }

  private async sendCard(session: Session, song: Song, signal: AbortSignal) {
    if (session.platform !== 'onebot') throw new Error('Music cards require OneBot')
    try {
      await this.deliver(session, h('onebot:music', {
        type: song.platform === 'netease' ? '163' : 'qq', id: String(song.id)
      }), signal)
    } catch (error) {
      signal.throwIfAborted()
      if (song.platform !== 'qq') throw error
      await this.deliver(session, h.text(qqSongPageUrl(song)), signal)
    }
  }

  async play(session: Session, input: MusicInput, signal: AbortSignal): Promise<MusicResult> {
    signal.throwIfAborted()
    const query = input.query.trim()
    if (!query) return { text: '没有找到合适歌曲。' }
    const mode = this.config.allowAISendMode && input.sendMode && input.sendMode !== 'default'
      ? input.sendMode : this.config.sendMode
    let songs: Song[]
    try {
      songs = await this.client.search(query, signal)
    } catch (error) {
      signal.throwIfAborted()
      this.ctx.logger.warn('Music search unavailable: %s', error)
      return { text: '音乐服务暂时不可用。' }
    }
    if (!songs.length) return { text: '没有找到合适歌曲。' }
    if (this.config.searchLimit > 1 && input.index === undefined) {
      return { text: await this.candidates(songs, mode, signal) }
    }
    const index = this.config.searchLimit === 1 ? 1 : input.index ?? 1
    if (!Number.isInteger(index) || index < 1 || index > songs.length) {
      return { text: `序号无效，请选择 1-${songs.length} 之间的数字。` }
    }
    const song = songs[index - 1]
    if (mode !== 'music-card') {
      try {
        const source = await this.client.resolve(song, signal, mode === 'voice' ? DOWNLOAD_SIZE_LIMIT : undefined)
        signal.throwIfAborted()
        if (mode === 'voice') {
          return {
            text: `正在后台发送语音：${song.name} - ${song.artists}\n\n${VOICE_DELIVERY_HINT}`,
            voice: this.voice(session, song, source)
          }
        }
        return { text: `远程音频链接：${source}\n\n${MODEL_LINK_DELIVERY_HINT}` }
      } catch (error) {
        signal.throwIfAborted()
        this.ctx.logger.warn('Audio URL unavailable: %s', error)
        return { text: '找到了歌曲，但暂时无法获取播放地址。' }
      }
    }
    try {
      await this.sendCard(session, song, signal)
      return {
        text: `已发送：${song.name} - ${song.artists}`,
        endTurn: this.config.searchLimit > 1
      }
    } catch (error) {
      signal.throwIfAborted()
      this.ctx.logger.warn('Music delivery failed: %s', error)
      return { text: '找到了歌曲，但音乐卡片发送失败。' }
    }
  }
}
