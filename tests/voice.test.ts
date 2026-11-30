import { spawnSync } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { h } from '@satorijs/core'
import { ChatOfflineError } from '@chatluna/chat'
import { host } from './host'
import { VOICE_DELIVERY_HINT } from '../src/constants'
import { platformVoice } from '../src/player'

const running: Awaited<ReturnType<typeof host>>[] = []
async function setup(...args: Parameters<typeof host>) {
  const app = await host(...args)
  running.push(app)
  return app
}
afterEach(async () => { await Promise.all(running.splice(0).map((app) => app.close())) })

const voice = { sendMode: 'voice' as const, searchLimit: 1 }
const settled = (app: Awaited<ReturnType<typeof host>>, count = 1) =>
  vi.waitFor(() => expect(app.notices).toHaveLength(count))

describe('插件后台发送语音', () => {
  it('默认配置即为后台语音模式', async () => {
    const app = await setup({ sendMode: undefined })
    expect(app.config.sendMode).toBe('voice')
  })
  it('工具立即返回进行中提示，后台只发送一个已转码语音，并写入 observe 备注', async () => {
    const app = await setup(voice)
    const pending = Promise.withResolvers<void>()
    app.client.download.mockImplementationOnce(async () => {
      await pending.promise
      return { data: Buffer.from('mp3'), mediaType: 'audio/mpeg' }
    })
    const result = await app.execute({ query: 'x' }, 'test-route', true)
    expect(result).toMatchObject({ ok: true, value: `正在后台发送语音：第一首 - 歌手一\n\n${VOICE_DELIVERY_HINT}` })
    expect(result).not.toHaveProperty('ends')
    expect(app.send).not.toHaveBeenCalled()
    pending.resolve()
    await settled(app)
    expect(app.client.download).toHaveBeenCalledTimes(1)
    expect(app.client.download.mock.calls[0]?.[0]).toBe('https://audio.example/1.mp3')
    expect(app.client.resolve.mock.calls[0]?.[2]).toBe(20 * 1024 * 1024)
    expect(app.transcode.mock.calls[0]?.[1]).toBe('onebot')
    expect(app.sent).toHaveLength(1)
    const [audio] = h.normalize(app.sent[0])
    expect(audio.type).toBe('audio')
    expect(audio.attrs.src).toBe(`data:audio/silk;base64,${Buffer.from('silk:mp3').toString('base64')}`)
    expect(audio.attrs.src).not.toContain('audio.example')
    expect(app.notices[0]).toEqual({ text: expect.stringMatching(/^\[music-voice\] 《第一首 - 歌手一》语音已发送，用时 /), intent: 'observe' })
  })
  it('下载失败只发送一次文字链接兜底，语音未提交', async () => {
    const app = await setup(voice)
    app.client.download.mockRejectedValueOnce(new Error('timeout'))
    await app.execute({ query: 'x' }, 'test-route', true)
    await settled(app)
    expect(app.sent).toHaveLength(1)
    expect(String(app.sent[0])).toBe('第一首 - 歌手一\nhttps://audio.example/1.mp3')
    expect(app.transcode).not.toHaveBeenCalled()
    expect(app.notices[0].text).toContain('语音准备失败，语音未提交，已改发音频链接')
  })
  it('转码失败同样在提交前兜底', async () => {
    const app = await setup(voice)
    app.transcode.mockRejectedValueOnce(new Error('ffmpeg'))
    await app.execute({ query: 'x' }, 'test-route', true)
    await settled(app)
    expect(app.sent.map(String)).toEqual(['第一首 - 歌手一\nhttps://audio.example/1.mp3'])
  })
  it('提交后无回执只记录状态未知，不重发语音也不发链接', async () => {
    const app = await setup(voice)
    app.send.mockResolvedValueOnce({ messageIds: [] })
    await app.execute({ query: 'x' }, 'test-route', true)
    await settled(app)
    expect(app.send).toHaveBeenCalledTimes(1)
    expect(app.notices[0].text).toContain('发送状态未知，可能稍后送达；不要重发')
  })
  it('提交时报错（如回执超时）同样不重发', async () => {
    const app = await setup(voice)
    app.send.mockRejectedValueOnce(new Error('Timeout with request send_group_msg'))
    await app.execute({ query: 'x' }, 'test-route', true)
    await settled(app)
    expect(app.send).toHaveBeenCalledTimes(1)
    expect(app.notices[0].text).toContain('发送状态未知')
  })
  it('机器人离线明确报告未发送', async () => {
    const app = await setup(voice)
    app.send.mockRejectedValueOnce(new ChatOfflineError('onebot:bot'))
    await app.execute({ query: 'x' }, 'test-route', true)
    await settled(app)
    expect(app.send).toHaveBeenCalledTimes(1)
    expect(app.notices[0].text).toContain('语音未发送：机器人离线')
  })
  it('直链解析失败在前台返回，不启动后台任务', async () => {
    const app = await setup(voice)
    app.client.resolve.mockRejectedValueOnce(new Error('source'))
    expect(await app.execute({ query: 'x' }, 'test-route', true)).toMatchObject({ value: '找到了歌曲，但暂时无法获取播放地址。' })
    expect(app.client.download).not.toHaveBeenCalled()
    expect(app.agent.receive).not.toHaveBeenCalled()
  })
  it('多候选先返回不带链接的列表，选歌后才后台发送', async () => {
    const app = await setup({ sendMode: 'voice' })
    const candidates = await app.execute({ query: 'x' })
    expect(candidates).toMatchObject({ ok: true, value: expect.stringContaining('再次调用本工具并传入对应 index') })
    expect(candidates).toMatchObject({ value: expect.not.stringContaining('https://') })
    expect(app.client.resolve).not.toHaveBeenCalled()
    await app.execute({ query: 'x', index: 2 }, 'test-route', true)
    await settled(app)
    expect(app.client.download.mock.calls[0]?.[0]).toBe('https://audio.example/2.mp3')
  })
  it('无 agent 时仍在后台发送，只是不写备注', async () => {
    const app = await setup(voice)
    await app.execute({ query: 'x' })
    await vi.waitFor(() => expect(app.sent).toHaveLength(1))
    expect(app.agent.receive).not.toHaveBeenCalled()
  })
  it('后台服务可用时登记为静默任务，可查询进度与结果', async () => {
    const app = await setup(voice, { background: true })
    const pending = Promise.withResolvers<void>()
    app.client.download.mockImplementationOnce(async () => {
      await pending.promise
      return { data: Buffer.from('mp3'), mediaType: 'audio/mpeg' }
    })
    await app.execute({ query: 'x' }, 'test-route', true)
    const [item] = app.ctx.background.list({ owner: 'agent-session' })
    expect(item).toMatchObject({ kind: 'music-voice', label: '语音：第一首 - 歌手一', status: 'running', progress: '下载音频' })
    pending.resolve()
    const snapshot = await item.wait()
    expect(snapshot).toMatchObject({ status: 'completed', notify: 'silent' })
    expect(item.read().text).toContain('语音已发送')
    await settled(app)
    expect(app.sent).toHaveLength(1)
  })
  it('后台任务被停止时取消下载，不发送消息并记录已取消', async () => {
    const app = await setup(voice, { background: true })
    app.client.download.mockImplementationOnce((_url, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    }))
    await app.execute({ query: 'x' }, 'test-route', true)
    const [item] = app.ctx.background.list()
    await vi.waitFor(() => expect(app.client.download).toHaveBeenCalled())
    await item.cancel('user')
    await settled(app)
    expect(app.notices[0].text).toContain('已取消')
    expect(app.send).not.toHaveBeenCalled()
  })
  it('插件卸载取消未完成的后台语音', async () => {
    const app = await setup(voice)
    let aborted: AbortSignal | undefined
    app.client.download.mockImplementationOnce((_url, signal) => new Promise((_resolve, reject) => {
      aborted = signal
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    }))
    await app.execute({ query: 'x' })
    await vi.waitFor(() => expect(aborted).toBeDefined())
    await app.fiber.dispose()
    expect(aborted?.aborted).toBe(true)
    expect(app.send).not.toHaveBeenCalled()
  })
  it('工具描述在语音模式包含后台发送提示', async () => {
    const app = await setup(voice)
    const definition = app.ctx.tools.list().find((tool) => tool.name === 'music_voice')
    expect(definition?.description).toContain(VOICE_DELIVERY_HINT)
    expect(definition?.locales?.zh?.description).toContain(VOICE_DELIVERY_HINT)
  })
})

const ffmpeg = spawnSync('ffmpeg', ['-version']).status === 0

describe.skipIf(!ffmpeg)('真实转码', () => {
  it('OneBot 平台把 WAV 转为 SILK，无语音格式的平台保留原音频', async () => {
    const wav = spawnSync('ffmpeg', ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-f', 'wav', 'pipe:1']).stdout
    const silk = await platformVoice({ data: wav, mediaType: 'audio/wav' }, 'onebot', new AbortController().signal)
    expect(silk.mediaType).toBe('audio/silk')
    expect(silk.data.subarray(0, 10).toString('latin1')).toContain('#!SILK')
    const kept = await platformVoice({ data: wav, mediaType: 'audio/wav' }, 'slack', new AbortController().signal)
    expect(kept.data).toBe(wav)
  })
})
