/** 语音转写（STT）结果。 */
export interface SpeechTranscriptionResult {
  readonly text: string;
  readonly language?: string;
  readonly usedCloudApi: boolean;
}

/** 可插拔语音识别（STT）端口。 */
export interface SpeechRecognizer {
  readonly name: string;
  readonly isAvailable: () => boolean;
  transcribe(input: {
    readonly audioBytes: Uint8Array;
    readonly mimeType: string;
    readonly fileName: string;
    readonly signal?: AbortSignal;
  }): Promise<SpeechTranscriptionResult>;
}

/** 可插拔语音合成（TTS）端口。 */
export interface SpeechSynthesizer {
  readonly name: string;
  readonly isAvailable: () => boolean;
  speak(input: {
    readonly text: string;
    readonly signal?: AbortSignal;
  }): Promise<{ readonly spoken: boolean; readonly engine: string }>;
}
