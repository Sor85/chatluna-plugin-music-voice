import { describe, expect, it } from 'vitest'
import { Config } from '../src/config'
import { musicArgs } from '../src/tool'

const config = (input: object = {}) => Config.parse(input)
const groups = Config.list ?? []
const field = (key: string) => groups.find((group) => group.dict?.[key])?.dict?.[key]

describe('配置与工具参数', () => {
  it('默认使用插件后台语音模式', () => {
    expect(config()).toEqual({
      searchLimit: 5, enableNetEaseSearch: true, enableQQMusicSearch: false,
      sourceMode: 'preset', customMetingApi: 'https://api.injahow.cn/meting/',
      allowAISendMode: false, sendMode: 'voice', debug: false
    })
  })
  it('插件配置不提供工具名称与描述', () => {
    const fields = Object.assign({}, ...(Config.list ?? []).map((group) => group.dict))
    expect(fields).not.toHaveProperty('toolName')
    expect(fields).not.toHaveProperty('toolDescription')
    expect(config()).not.toHaveProperty('toolName')
    expect(config()).not.toHaveProperty('toolDescription')
  })
  it('不提供短链配置', () => {
    const fields = Object.assign({}, ...(Config.list ?? []).map((group) => group.dict))
    for (const key of ['enableAudioUrlModelShortLink', 'audioShortLinkBaseUrl']) {
      expect(fields).not.toHaveProperty(key)
      expect(config()).not.toHaveProperty(key)
    }
  })
  it('常用分组在前展开，低频分组在后默认折叠', () => {
    expect(groups.map((group) => [group.meta.description, !!group.meta.collapse])).toEqual([
      ['基础设置', false], ['发送设置', false], ['音源设置', true], ['开发者选项', true]
    ])
  })
  it.each([0, 11, 1.5, -1])('拒绝无效候选数量 %s', (searchLimit) => {
    expect(() => config({ searchLimit })).toThrow()
  })
  it.each(['voice', 'audio-url-model', 'music-card'])('支持模式 %s', (sendMode) => {
    expect(config({ sendMode }).sendMode).toBe(sendMode)
  })
  it('模式 Schema 只有三个选项，不含隐藏转换分支', () => {
    const modes = field('sendMode')?.list ?? []
    expect(modes.map((mode) => mode.value)).toEqual(['voice', 'audio-url-model', 'music-card'])
    expect(modes.every((mode) => mode.type === 'const' && !mode.meta.hidden)).toBe(true)
  })
  it.each(['audio-buffer', 'audio-url', 'file', 'invalid'])('拒绝不支持的配置模式 %s，不自动转换', (sendMode) => {
    expect(() => config({ sendMode })).toThrow()
  })
  it('关闭 AI 切换时不暴露 sendMode', () => {
    expect(musicArgs(config()).dict).not.toHaveProperty('sendMode')
  })
  it('开启 AI 切换时只提供 default 与三种模式', () => {
    const schema = musicArgs(config({ allowAISendMode: true }))
    expect(schema.parse({ query: '歌曲' }).sendMode).toBe('default')
    expect(schema.dict?.['sendMode'].list?.map((item) => item.value)).toEqual([
      'default', 'voice', 'audio-url-model', 'music-card'
    ])
    expect(schema.parse({ query: '歌曲', sendMode: 'audio-url-model' }).sendMode).toBe('audio-url-model')
    for (const sendMode of ['audio-buffer', 'audio-url', 'file', 'invalid']) {
      expect(() => schema.parse({ query: '歌曲', sendMode })).toThrow()
    }
  })
  it.each([{}, { query: '' }, { query: 1 }, { query: 'x', index: 0 }, { query: 'x', index: 1.5 }])('拒绝无效参数 %j', (input) => {
    expect(() => musicArgs(config()).parse(input)).toThrow()
  })
})
