export interface Settings {
  endpoint: string;
  model: string;
  apiKey: string;
  targetLanguage: string;
  glossary: string;
}

export interface Segment { id: string; text: string }
export interface TranslateRequest {
  segments: Segment[];
  context: string;
  title?: string;
}
export interface TranslateResult {
  segments: Segment[];
  cached: boolean;
}
export type TranslationReply =
  | { ok: true; result: TranslateResult }
  | { ok: false; error: string };
