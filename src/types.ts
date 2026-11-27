export type MusicPlatform = 'netease' | 'qq'
export type SendMode = 'voice' | 'audio-url-model' | 'music-card'

export interface Song {
  platform: MusicPlatform
  id: number
  sourceId?: string
  name: string
  artists: string
  albumName: string
}

export interface MusicInput {
  query: string
  index?: number
  sendMode?: SendMode | 'default'
}

export interface VoiceTask {
  label: string
  run(signal: AbortSignal, progress: (text: string) => void): Promise<string>
}

export interface MusicResult {
  text: string
  endTurn?: boolean
  voice?: VoiceTask
}
