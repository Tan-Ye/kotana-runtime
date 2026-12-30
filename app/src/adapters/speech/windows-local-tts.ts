import { execFile } from "node:child_process";
import type { SpeechSynthesizer } from "../../ports/speech.js";

/**
 * Windows 本地语音合成适配器（System.Speech.Synthesis.SpeechSynthesizer）。
 *
 * 通过环境变量向 PowerShell 传入待朗读文本，彻底杜绝命令行注入；
 * 仅在用户显式启用 `ttsEnabled` 与 `speech_tts` 开关后才会被调用。
 */
export class WindowsLocalTtsAdapter implements SpeechSynthesizer {
  readonly name = "windows-system-speech";

  isAvailable(): boolean {
    return process.platform === "win32";
  }

  async speak(input: {
    readonly text: string;
    readonly signal?: AbortSignal;
  }): Promise<{ readonly spoken: boolean; readonly engine: string }> {
    if (!this.isAvailable()) {
      throw new Error("当前操作系统不支持 Windows 本地语音合成");
    }

    const script = [
      "Add-Type -AssemblyName System.Speech;",
      "$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer;",
      "try { $synth.Speak($env:KOTANA_TTS_TEXT); } finally { $synth.Dispose(); }",
    ].join(" ");

    await new Promise<void>((resolve, reject) => {
      const child = execFile(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", script],
        {
          env: { ...process.env, KOTANA_TTS_TEXT: input.text },
          windowsHide: true,
          timeout: 30_000,
          signal: input.signal,
        },
        (error) => {
          if (error) {
            reject(new Error(`本地语音朗读失败：${error.message}`));
            return;
          }
          resolve();
        },
      );
      child.stdin?.end();
    });

    return { spoken: true, engine: this.name };
  }
}
