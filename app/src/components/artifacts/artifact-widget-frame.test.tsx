import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { EventSourceLike, SignedFrameUrlResponse } from "@/lib/artifacts";
import { ArtifactWidgetFrame } from "./artifact-widget-frame";

beforeAll(() => {
  GlobalRegistrator.register();
});

afterAll(() => {
  GlobalRegistrator.unregister();
});

function createIdleEventSource(): EventSourceLike {
  return {
    readyState: 1,
    onopen: null,
    onmessage: null,
    onerror: null,
    close() {},
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  cleanup();
});

describe("<ArtifactWidgetFrame> B1 & B2 security regressions", () => {
  test("B1: switching from artifact A to artifact B while B mint is pending never delivers A's state.patch or db.insert into B", async () => {
    const mintB = deferred<SignedFrameUrlResponse>();
    const patchedTargets: string[] = [];
    const insertedTargets: string[] = [];

    const mintFrameUrl = async (artifactId: string) => {
      if (artifactId === "art-A") {
        return {
          url: "/api/artifacts/art-A/frame/1?sig=aaa&exp=9999999999&ch=nonce-A",
          nonce: "nonce-A",
          expiresAt: "2099-01-01T00:00:00.000Z",
          version: 1,
        };
      }
      return mintB.promise;
    };

    const patchState = async (
      artifactId: string,
      input: { patch: Record<string, unknown>; batchId?: string },
    ) => {
      patchedTargets.push(artifactId);
      return {
        state: input.patch,
        revision: 2,
        batchId: input.batchId ?? null,
        deduplicated: false,
      };
    };

    const bridgeApi = {
      insertRecord: async (
        artifactId: string,
        collectionName: string,
        input: { data: Record<string, unknown> },
      ) => {
        insertedTargets.push(artifactId);
        return {
          id: "rec-1",
          artifactId,
          collectionName,
          data: input.data,
          revision: 1,
          createdBy: "user-1",
          createdAt: "2026-12-22T00:00:00.000Z",
          updatedAt: "2026-12-22T00:00:00.000Z",
        };
      },
    };

    const view = render(
      <ArtifactWidgetFrame
        artifactId="art-A"
        bridgeApi={bridgeApi}
        createEventSource={createIdleEventSource}
        mintFrameUrl={mintFrameUrl}
        patchState={patchState}
        title="Artifact A"
      />,
    );

    const iframeA = await waitFor(() => {
      const el = view.container.querySelector("iframe");
      expect(el).not.toBeNull();
      return el as HTMLIFrameElement;
    });
    const winA = iframeA.contentWindow;
    expect(winA).not.toBeNull();

    // Switch to artifact B while B's frame mint is still pending.
    view.rerender(
      <ArtifactWidgetFrame
        artifactId="art-B"
        bridgeApi={bridgeApi}
        createEventSource={createIdleEventSource}
        mintFrameUrl={mintFrameUrl}
        patchState={patchState}
        title="Artifact B"
      />,
    );

    // Stale iframe A must be cleared immediately while B is minting.
    expect(view.container.querySelector("iframe")).toBeNull();

    // Even if a late message arrives from A's window with A's nonce, it must NEVER reach B.
    window.dispatchEvent(
      new MessageEvent("message", {
        source: winA as MessageEventSource,
        data: {
          channel: "nonce-A",
          type: "supabots.state.patch",
          requestId: "req-stale-patch",
          patch: { leaked: true },
        },
      }),
    );
    window.dispatchEvent(
      new MessageEvent("message", {
        source: winA as MessageEventSource,
        data: {
          channel: "nonce-A",
          type: "supabots.db.insert",
          requestId: "req-stale-insert",
          collection: "leads",
          data: { leaked: true },
        },
      }),
    );

    await Promise.resolve();
    await Promise.resolve();

    expect(patchedTargets).toEqual([]);
    expect(insertedTargets).toEqual([]);

    // Resolve B so no dangling promise remains.
    mintB.resolve({
      url: "/api/artifacts/art-B/frame/1?sig=bbb&exp=9999999999&ch=nonce-B",
      nonce: "nonce-B",
      expiresAt: "2099-01-01T00:00:00.000Z",
      version: 1,
    });
    await waitFor(() => {
      const el = view.container.querySelector("iframe");
      expect(el?.getAttribute("data-artifact-id")).toBe("art-B");
    });
  });

  test("B2: second load event on the same iframe mount tears down the bridge and blocks subsequent RPCs", async () => {
    const patched: Array<Record<string, unknown>> = [];

    const mintFrameUrl = async () => ({
      url: "/api/artifacts/art-nav/frame/1?sig=nav&exp=9999999999&ch=nonce-nav",
      nonce: "nonce-nav",
      expiresAt: "2099-01-01T00:00:00.000Z",
      version: 1,
    });

    const patchState = async (
      _artifactId: string,
      input: { patch: Record<string, unknown>; batchId?: string },
    ) => {
      patched.push(input.patch);
      return {
        state: input.patch,
        revision: patched.length + 1,
        batchId: input.batchId ?? null,
        deduplicated: false,
      };
    };

    const view = render(
      <ArtifactWidgetFrame
        artifactId="art-nav"
        createEventSource={createIdleEventSource}
        mintFrameUrl={mintFrameUrl}
        patchState={patchState}
        title="Nav Widget"
      />,
    );

    const iframe = await waitFor(() => {
      const el = view.container.querySelector("iframe");
      expect(el).not.toBeNull();
      return el as HTMLIFrameElement;
    });
    const frameWin = iframe.contentWindow;
    expect(frameWin).not.toBeNull();

    // Before any second navigation load: RPCs from the mounted widget succeed.
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frameWin as MessageEventSource,
        data: {
          channel: "nonce-nav",
          type: "supabots.state.patch",
          requestId: "req-before-nav",
          patch: { step: 1 },
        },
      }),
    );
    await waitFor(() => {
      expect(patched).toEqual([{ step: 1 }]);
    });

    // Ensure initial load + unexpected second load (self-navigation) fire on the same iframe mount.
    fireEvent.load(iframe);
    if (view.container.querySelector("iframe")) {
      fireEvent.load(iframe);
    }

    await waitFor(() => {
      expect(
        view.container.querySelector('[data-slot="artifact-widget-error"]'),
      ).not.toBeNull();
    });
    expect(view.container.querySelector("iframe")).toBeNull();

    // Subsequent RPCs using the old window & nonce must be ignored completely.
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frameWin as MessageEventSource,
        data: {
          channel: "nonce-nav",
          type: "supabots.state.patch",
          requestId: "req-after-nav",
          patch: { step: 2, hijacked: true },
        },
      }),
    );
    await Promise.resolve();
    await Promise.resolve();

    expect(patched).toEqual([{ step: 1 }]);
  });
});
