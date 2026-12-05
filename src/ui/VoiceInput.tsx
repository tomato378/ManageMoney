import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, radius, spacing } from './theme';

/**
 * ブラウザの音声認識（Web Speech API）で、話した内容を文字にする。
 * Chrome（Android・PC）と Safari（iPhone）で使える。音声はブラウザの音声認識サービス
 * （Google・Apple）で文字にされる（レシートの文字認識とちがい、端末の外で処理されることがある）。
 */

// TypeScript の標準の型にないので、使う分だけ定義する
interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: { transcript: string };
}
interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

function getSpeechRecognition(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const ERROR_MESSAGES: Record<string, string> = {
  'not-allowed': 'マイクの使用が許可されていません。ブラウザの設定でこのサイトのマイクを許可してください。',
  'service-not-allowed': 'このブラウザでは音声入力が使えない設定になっています。',
  'no-speech': '声が聞き取れませんでした。もう一度話してください。',
  'audio-capture': 'マイクが見つかりませんでした。',
  network: '音声認識に接続できませんでした。ネットワークを確認してください。',
};

export function VoiceInput({
  onResult,
  autoStart = false,
  continuous = false,
  example = '例「昨日コンビニでおにぎり 500 円、カードで」',
  keepTranscript = true,
}: {
  onResult: (text: string) => void;
  autoStart?: boolean;
  /** 間をあけても聞き続け、終了ボタンを押すまで続ける（レシート 1 枚分を続けて話すとき） */
  continuous?: boolean;
  example?: string;
  /** 聞き終わったあとも聞き取った文を表示しておくか（別の場所に表示するなら false） */
  keepTranscript?: boolean;
}) {
  const Recognition = getSpeechRecognition();
  const recognition = useRef<SpeechRecognitionLike | null>(null);
  const [listening, setListening] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [error, setError] = useState<string | null>(null);
  // 聞き終わったときに、その時点の最新の onResult を呼ぶ
  const onResultRef = useRef(onResult);
  useEffect(() => {
    onResultRef.current = onResult;
  });

  function start() {
    if (!Recognition || listening) return;
    const r = new Recognition();
    r.lang = 'ja-JP';
    r.interimResults = true;
    r.continuous = continuous;
    let finalText = '';
    r.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal) finalText += result[0].transcript;
        else interim += result[0].transcript;
      }
      setTranscript(finalText + interim);
    };
    r.onerror = (event) => {
      if (event.error !== 'aborted')
        setError(ERROR_MESSAGES[event.error] ?? `音声入力でエラーが起きました（${event.error}）`);
    };
    r.onend = () => {
      setListening(false);
      recognition.current = null;
      if (finalText.trim()) onResultRef.current(finalText.trim());
    };
    setError(null);
    setTranscript('');
    recognition.current = r;
    try {
      r.start();
      setListening(true);
    } catch (e) {
      setError(`音声入力を始められませんでした（${String((e as Error)?.message ?? e)}）`);
    }
  }

  function stop() {
    recognition.current?.stop();
  }

  // ホームの「🎤 音声入力」から開いたときはすぐ聞き始める（ブラウザが許さなければボタンを押してもらう）
  const startRef = useRef<() => void>(() => {});
  useEffect(() => {
    startRef.current = start;
  });
  useEffect(() => {
    if (autoStart) startRef.current();
    return () => recognition.current?.abort();
  }, [autoStart]);

  if (!Recognition) {
    return (
      <Text style={styles.unsupported}>
        このブラウザは音声入力に対応していません。キーボードのマイクボタンからも話して入力できます。
      </Text>
    );
  }

  return (
    <View style={styles.container}>
      <Pressable
        onPress={listening ? stop : start}
        style={({ pressed }) => [styles.button, listening && styles.listening, { opacity: pressed ? 0.8 : 1 }]}
        accessibilityRole="button"
        accessibilityLabel={listening ? '音声入力を終える' : '話して入力'}
      >
        <Text style={styles.buttonText}>
          {listening ? (continuous ? '■ 話し終えたらタップ' : '■ 聞き取り中…（タップで終了）') : '🎤 話して入力'}
        </Text>
      </Pressable>
      {transcript && (listening || keepTranscript) ? <Text style={styles.transcript}>「{transcript}」</Text> : null}
      {!transcript && !listening && !error ? <Text style={styles.hint}>{example}</Text> : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: spacing.xs },
  button: {
    backgroundColor: colors.primary,
    borderRadius: radius.md,
    paddingVertical: 12,
    alignItems: 'center',
  },
  listening: { backgroundColor: colors.expense },
  buttonText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
  transcript: { fontSize: 14, color: colors.text, lineHeight: 20 },
  hint: { fontSize: 12, color: colors.subText },
  error: { fontSize: 13, color: colors.danger },
  unsupported: { fontSize: 12, color: colors.subText },
});
