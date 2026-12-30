export type Site = 'chatgpt' | 'deepseek'
export type Mode = 'page' | 'api'

export interface Turn {
  question: string
  answer: string
}

export interface Message {
  role: 'user' | 'assistant'
  text: string
}
