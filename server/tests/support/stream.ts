import {
  type AgUiBaseEvent,
  type AgUiEventStream,
  type AgUiObserver,
  createEventStream,
} from "@openbot/toolkit/turn";

export type StreamOperator<A, B> = (
  source: TestEventStream<A>,
) => TestEventStream<B>;

export interface TestEventStream<T> extends AgUiEventStream<T> {
  pipe<B>(op1: StreamOperator<T, B>): TestEventStream<B>;
  pipe<B, C>(
    op1: StreamOperator<T, B>,
    op2: StreamOperator<B, C>,
  ): TestEventStream<C>;
}

function runPipe<T, B>(
  source: TestEventStream<T>,
  op1: StreamOperator<T, B>,
): TestEventStream<B>;
function runPipe<T, B, C>(
  source: TestEventStream<T>,
  op1: StreamOperator<T, B>,
  op2: StreamOperator<B, C>,
): TestEventStream<C>;
function runPipe<T, B, C>(
  source: TestEventStream<T>,
  op1: StreamOperator<T, B>,
  op2?: StreamOperator<B, C>,
): TestEventStream<B> | TestEventStream<C> {
  const first = op1(source);
  return op2 ? op2(first) : first;
}

function wrap<T>(stream: AgUiEventStream<T>): TestEventStream<T> {
  function pipe<B>(op1: StreamOperator<T, B>): TestEventStream<B>;
  function pipe<B, C>(
    op1: StreamOperator<T, B>,
    op2: StreamOperator<B, C>,
  ): TestEventStream<C>;
  function pipe<B, C>(
    op1: StreamOperator<T, B>,
    op2?: StreamOperator<B, C>,
  ): TestEventStream<B> | TestEventStream<C> {
    return op2 ? runPipe(wrapped, op1, op2) : runPipe(wrapped, op1);
  }
  const wrapped: TestEventStream<T> = {
    subscribe: stream.subscribe,
    [Symbol.asyncIterator]: stream[Symbol.asyncIterator],
    pipe,
  };
  return wrapped;
}

export class TestObservable<T = AgUiBaseEvent> implements TestEventStream<T> {
  private readonly inner: TestEventStream<T>;
  constructor(producer: (subscriber: AgUiObserver<T>) => unknown) {
    this.inner = wrap(createEventStream<T>(producer));
  }
  subscribe(
    observer?: AgUiObserver<T> | ((value: T) => void),
    error?: (err: unknown) => void,
    complete?: () => void,
  ) {
    return this.inner.subscribe(observer, error, complete);
  }
  [Symbol.asyncIterator]() {
    return this.inner[Symbol.asyncIterator]();
  }
  pipe<B>(op1: StreamOperator<T, B>): TestEventStream<B>;
  pipe<B, C>(
    op1: StreamOperator<T, B>,
    op2: StreamOperator<B, C>,
  ): TestEventStream<C>;
  pipe<B, C>(
    op1: StreamOperator<T, B>,
    op2?: StreamOperator<B, C>,
  ): TestEventStream<B> | TestEventStream<C> {
    return op2 ? runPipe(this.inner, op1, op2) : runPipe(this.inner, op1);
  }
}

export function of<T>(...items: T[]): TestEventStream<T> {
  return wrap(
    createEventStream<T>((obs) => {
      for (const item of items) {
        if (obs.closed) return;
        obs.next?.(item);
      }
      obs.complete?.();
    }),
  );
}

export function from<T>(iterable: Iterable<T>): TestEventStream<T> {
  return of(...iterable);
}

export const EMPTY: TestEventStream<never> = wrap(
  createEventStream<never>((obs) => {
    obs.complete?.();
  }),
);

export function throwError(factory: () => unknown): TestEventStream<never> {
  return wrap(
    createEventStream<never>((obs) => {
      obs.error?.(factory());
    }),
  );
}

export function toArray<T>(): StreamOperator<T, T[]> {
  return (source) =>
    wrap(
      createEventStream<T[]>((obs) => {
        const items: T[] = [];
        const sub = source.subscribe({
          next: (v) => items.push(v),
          error: (e) => obs.error?.(e),
          complete: () => {
            obs.next?.(items);
            obs.complete?.();
          },
        });
        return () => sub.unsubscribe();
      }),
    );
}

export function finalize<T>(callback: () => void): StreamOperator<T, T> {
  return (source) =>
    wrap(
      createEventStream<T>((obs) => {
        let called = false;
        const done = () => {
          if (called) return;
          called = true;
          callback();
        };
        const sub = source.subscribe({
          next: (v) => obs.next?.(v),
          error: (e) => {
            obs.error?.(e);
            done();
          },
          complete: () => {
            obs.complete?.();
            done();
          },
        });
        return () => {
          sub.unsubscribe();
          done();
        };
      }),
    );
}

export function collectStream<T>(
  stream: AgUiEventStream<T>,
  onFinalize?: () => void,
): Promise<T[]> {
  return new Promise<T[]>((resolve, reject) => {
    const items: T[] = [];
    let finalized = false;
    const finish = () => {
      if (finalized) return;
      finalized = true;
      onFinalize?.();
    };
    stream.subscribe({
      next: (v) => items.push(v),
      error: (err) => {
        finish();
        reject(err);
      },
      complete: () => {
        finish();
        resolve(items);
      },
    });
  });
}

export function lastValueFrom<T, D = T>(
  stream: AgUiEventStream<T>,
  config?: { defaultValue: D },
): Promise<T | D> {
  return new Promise<T | D>((resolve, reject) => {
    let hasValue = false;
    let last: T | undefined;
    stream.subscribe({
      next: (v) => {
        hasValue = true;
        last = v;
      },
      error: reject,
      complete: () => {
        if (!hasValue) {
          if (config && "defaultValue" in config) {
            resolve(config.defaultValue);
          } else {
            reject(new Error("Empty stream"));
          }
        } else {
          resolve(last as T);
        }
      },
    });
  });
}

export function firstValueFrom<T>(stream: AgUiEventStream<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let resolved = false;
    const sub = stream.subscribe({
      next: (v) => {
        if (resolved) return;
        resolved = true;
        resolve(v);
        sub.unsubscribe();
      },
      error: (e) => {
        if (!resolved) {
          resolved = true;
          reject(e);
        }
      },
      complete: () => {
        if (!resolved) {
          resolved = true;
          reject(new Error("Empty stream"));
        }
      },
    });
  });
}
