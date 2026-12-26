/**
 * Leaf Web Speech recognition types shared by browser narration and desktop speech IPC.
 */

export type RecognitionAlternative = { readonly transcript: string };

export type RecognitionResult = {
  readonly isFinal: boolean;
  readonly length: number;
  readonly [index: number]: RecognitionAlternative | undefined;
};

/** A `SpeechRecognitionEvent`: every result of this recognition so far, and the lowest one that changed. */
export type RecognitionResultEvent = {
  readonly resultIndex: number;
  readonly results: {
    readonly length: number;
    readonly [index: number]: RecognitionResult | undefined;
  };
};

/** The parts of `SpeechRecognition` used here. */
export type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((event: RecognitionResultEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};

export type RecognitionConstructor = new () => Recognition;
