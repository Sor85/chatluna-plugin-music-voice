export const TOOL_NAME = 'music_voice'
export const TOOL_DESCRIPTION =
  '搜索网易云音乐或 QQ 音乐，由插件在后台下载并发送语音，或返回原始音频链接供 ChatLuna 发送，或在 OneBot 中发送音乐卡片。'

export const VOICE_DELIVERY_HINT =
  '语音由插件在后台下载、转码并发送，耗时可能超过一分钟；不要再发送这首歌的音频或链接，也不要重复调用本工具发送同一首歌。发送结果会以 music-voice 备注写入会话，用户询问进度时依据备注或后台任务状态回答。'

export const MODEL_LINK_DELIVERY_HINT =
  '用户未指定发送形式时，优先使用原始链接发送音频；明确要求文件或链接时遵从用户要求，音频无法发送时回退为原始链接。'

export const PRESET_METING_APIS = [
  'https://api.injahow.cn/meting/',
  'https://api.qijieya.cn/meting/',
  'https://api.moeyao.cn/meting/',
  'https://meting.jinghuashang.cn/',
  'https://meting.qjqq.cn/',
  'https://api.crowya.com/meting/',
  'https://meting-api.mlj-dragon.cn/meting/',
  'https://api.amarea.cn/meting/'
]

export const SEARCH_TIMEOUT_MS = 5000
export const SOURCE_TIMEOUT_MS = 5000
export const DOWNLOAD_TIMEOUT_MS = 90000
export const DOWNLOAD_SIZE_LIMIT = 20 * 1024 * 1024
/** Music CDNs throttle each connection (NetEase ~30KB/s), so large files are fetched as parallel ranges. */
export const DOWNLOAD_MAX_PARTS = 32
export const DOWNLOAD_MIN_PART_SIZE = 256 * 1024
