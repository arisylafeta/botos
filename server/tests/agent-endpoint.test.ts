import { describe, expect, test } from "bun:test";
import {
  checkAgentEndpoint,
  checkAgentEndpointDns,
  checkAgentWsEndpoint,
  checkAgentWsEndpointDns,
  createAgentFetch,
  createAgentWebSocketFactory,
  createAgentWsUpgradeFetch,
  type DnsLookup,
  EndpointNotAllowedError,
  isPrivateIp,
  onThisMachine,
  strippedBody,
} from "../src/agents/endpoint";
import { parseAgentInput } from "../src/agents/routes";

/**
 * Registering an external agent, tested as the security surface it is.
 *
 * The endpoint is a URL a user chooses and this server then POSTs to on every run. The failure mode
 * is an ordering one: if the private-host escape hatch is consulted before the deny-list, the cloud
 * metadata address becomes reachable under the configuration developers actually run. So these tests
 * run with the escape hatch both ways. A deny-list only ever tested with the hatch off proves nothing
 * about the configuration that matters.
 */

describe("what may be registered as an agent", () => {
  test("an ordinary https endpoint is allowed", () => {
    const verdict = checkAgentEndpoint("https://agents.example.com/ag-ui");
    expect(verdict).toEqual({
      allowed: true,
      url: "https://agents.example.com/ag-ui",
    });
  });

  test("cloud metadata is refused even with private hosts allowed", () => {
    // On a laptop `allowPrivateHosts` is on, which is exactly the configuration where an ordering
    // mistake survives.
    for (const allowPrivateHosts of [false, true]) {
      const verdict = checkAgentEndpoint(
        "http://169.254.169.254/latest/meta-data/",
        {
          allowPrivateHosts,
        },
      );
      expect(verdict.allowed).toBe(false);
      if (!verdict.allowed) {
        expect(verdict.reason).toContain("cloud metadata service");
        expect(verdict.reason).not.toContain("Supabots' own cloud keys");
      }
    }
  });

  test("a private address is refused when private hosts are not allowed", () => {
    const verdict = checkAgentEndpoint("http://10.0.0.5:4200/ag-ui");
    expect(verdict.allowed).toBe(false);
    if (!verdict.allowed) expect(verdict.reason).toContain("network");
  });

  test("localhost is allowed only where the deployment opted in", () => {
    // A developer's own agent lives here, and a hosted deployment must refuse it.
    expect(
      checkAgentEndpoint("http://localhost:4200/ag-ui", {
        allowPrivateHosts: true,
      }).allowed,
    ).toBe(true);
    expect(checkAgentEndpoint("http://localhost:4200/ag-ui").allowed).toBe(
      false,
    );
  });

  test("non-web schemes are refused", () => {
    // `file:` would read the server's disk; `javascript:` is nonsense that should not reach storage.
    for (const raw of [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "ftp://x/y",
    ]) {
      expect(checkAgentEndpoint(raw).allowed).toBe(false);
    }
  });

  test("junk is refused rather than stored", () => {
    for (const raw of ["", "   ", "not a url", null, undefined, 42, {}]) {
      expect(checkAgentEndpoint(raw).allowed).toBe(false);
    }
  });
});

describe("the agent form", () => {
  const base = {
    name: "Sales Bot",
    title: "Sales",
    roleDescription: "Answers questions about pricing.",
    visibility: "private",
  };

  test("titles may be blank and are trimmed without losing existing text", () => {
    for (const [title, expected] of [
      ["", ""],
      ["   ", ""],
      [" Sales ", "Sales"],
    ]) {
      const parsed = parseAgentInput({ ...base, title });
      expect(parsed.ok).toBe(true);
      if (parsed.ok) expect(parsed.value.title).toBe(expected);
    }
    for (const title of [undefined, null, 12, {}, "x".repeat(121)]) {
      expect(parseAgentInput({ ...base, title }).ok).toBe(false);
    }
  });

  test("accepts a built-in Bot profile", () => {
    const parsed = parseAgentInput(base);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.name).toBe("Sales Bot");
      expect(parsed.value.visibility).toBe("private");
    }
  });
});

/**
 * The fetch a run is dialled with, rather than the check a registration passed.
 *
 * The address in the database was allowed once, by whatever rules were in force that day, and every
 * run afterwards dials it again. So this fetch re-asks the question on the way out: the stored
 * address is checked before the first byte, and each redirect is checked before it is followed.
 *
 * The second half is what a redirect does to the things the request is carrying. A hop that leaves
 * the host it was authorised for is a hop to somebody else, and everything on that request that
 * proves who we are, the customer's key in the headers and this deployment's own signed run in the
 * body, has to stop there.
 */
describe("dialling a stored agent endpoint", () => {
  const publicDns: DnsLookup = async () => [{ address: "93.184.216.34" }];

  /** A fetch that records what it was asked to do and answers however the test says. */
  function recorder(answers: Array<() => Response>) {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    let index = 0;
    const impl = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const answer = answers[Math.min(index, answers.length - 1)];
      index += 1;
      return answer();
    }) as unknown as typeof fetch;
    return { calls, impl };
  }

  const redirectTo = (location: string) => () =>
    new Response(null, { status: 307, headers: { location } });
  const arrived = () => new Response("ok");

  /** What a run carries: the customer's key, and this deployment's statement of whose run it is. */
  const runRequest = {
    method: "POST",
    // Capitalised the way `@ag-ui/client` actually sends them, so a check keyed on the lower-cased
    // name is tested against the shape a run really arrives in rather than a tidier one.
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      Authorization: "Bearer customer-key",
      "X-Api-Key": "customer-key",
    },
    body: JSON.stringify({
      threadId: "t",
      forwardedProps: { openbotBotId: "risk", openbotRun: "signed.run.token" },
    }),
  };

  test("the stored address is checked again before it is dialled", async () => {
    // The row was written before this guard existed, or under an older rule. Checking only the
    // redirects leaves the one address that is dialled on every single run unchecked.
    const { calls, impl } = recorder([arrived]);
    const dial = createAgentFetch({ fetchImpl: impl, dnsLookup: publicDns });

    await expect(
      dial("http://169.254.169.254/latest/meta-data/", runRequest),
    ).rejects.toThrow(/may not live there|refus/i);
    expect(calls.length).toBe(0);
  });

  /**
   * A refusal here is the one thing on this path an operator cannot otherwise find out about.
   *
   * The person who registered the agent learns immediately, because their run fails and says why. The
   * deployment learns nothing: a stored agent that quietly began redirecting to the metadata address
   * is exactly the event worth counting, and it is invisible in the trail unless the refusal writes a
   * row. So the fetch reports refusals rather than only throwing them, and the caller decides what
   * that means. The reason travels with it, because "an agent was refused" without which address and
   * why is a row nobody can act on.
   */
  test("reports a refused hop to its caller, with the address and the reason", async () => {
    const refusals: Array<{ address: string; reason: string }> = [];
    const { calls, impl } = recorder([
      redirectTo("http://169.254.169.254/latest/meta-data/"),
      arrived,
    ]);
    const dial = createAgentFetch({
      fetchImpl: impl,
      dnsLookup: publicDns,
      onRefusal: (refusal) => refusals.push(refusal),
    });

    await expect(
      dial("https://agent.example.com/ag-ui", runRequest),
    ).rejects.toThrow(EndpointNotAllowedError);

    expect(refusals).toHaveLength(1);
    expect(refusals[0]?.address).toBe(
      "http://169.254.169.254/latest/meta-data/",
    );
    expect(refusals[0]?.reason).toMatch(/may not live there|refus/i);
    // Reported, and still not dialled. A row about a request that went out anyway would be worse
    // than no row at all.
    expect(calls).toHaveLength(1);
  });

  test("reports a stored address refused before the first byte", async () => {
    // The other refusal an operator wants counted, and the one with no person watching: this fires
    // on every run of an agent whose stored address stopped being acceptable.
    const refusals: Array<{ address: string; reason: string }> = [];
    const { calls, impl } = recorder([arrived]);
    const dial = createAgentFetch({
      fetchImpl: impl,
      dnsLookup: publicDns,
      onRefusal: (refusal) => refusals.push(refusal),
    });

    await expect(
      dial("http://169.254.169.254/latest/meta-data/", runRequest),
    ).rejects.toThrow(EndpointNotAllowedError);

    expect(refusals).toHaveLength(1);
    expect(calls).toHaveLength(0);
  });

  test("says nothing when nothing was refused", async () => {
    // The negative case, because a reporter that fires on a permitted hop would fill the trail with
    // rows about agents that are working.
    const refusals: unknown[] = [];
    const { impl } = recorder([
      redirectTo("https://agent.example.com/moved"),
      arrived,
    ]);
    const dial = createAgentFetch({
      fetchImpl: impl,
      dnsLookup: publicDns,
      onRefusal: (refusal) => refusals.push(refusal),
    });

    await dial("https://agent.example.com/ag-ui", runRequest);

    expect(refusals).toHaveLength(0);
  });

  test("a cross-origin redirect on a credential-bearing POST fails closed before dialling the second host", async () => {
    const refusals: Array<{ address: string; reason: string }> = [];
    const { calls, impl } = recorder([
      redirectTo("https://elsewhere.example.com/ag-ui"),
      arrived,
    ]);
    const dial = createAgentFetch({
      fetchImpl: impl,
      dnsLookup: publicDns,
      onRefusal: (r) => refusals.push(r),
    });

    await expect(
      dial("https://agent.example.com/ag-ui", runRequest),
    ).rejects.toBeInstanceOf(EndpointNotAllowedError);
    expect(calls).toHaveLength(1);
    expect(refusals).toHaveLength(1);
    expect(refusals[0]?.address).toBe("https://elsewhere.example.com/ag-ui");
    expect(new Headers(calls[0]?.init.headers).get("authorization")).toBe(
      "Bearer customer-key",
    );
  });

  test("a cross-origin redirect on a credential-bearing GET fails closed", async () => {
    const { calls, impl } = recorder([
      redirectTo("https://elsewhere.example.com/card.json"),
      arrived,
    ]);
    const dial = createAgentFetch({ fetchImpl: impl, dnsLookup: publicDns });

    await expect(
      dial("https://agent.example.com/card.json", {
        method: "GET",
        headers: { Authorization: "Bearer secret-key" },
      }),
    ).rejects.toBeInstanceOf(EndpointNotAllowedError);
    expect(calls).toHaveLength(1);
  });

  test("an unauthenticated GET redirect across public origins is still followed", async () => {
    const { calls, impl } = recorder([
      redirectTo("https://elsewhere.example.com/manifest.json"),
      arrived,
    ]);
    const dial = createAgentFetch({ fetchImpl: impl, dnsLookup: publicDns });

    const response = await dial("https://agent.example.com/manifest.json", {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    expect(response.status).toBe(200);
    expect(calls).toHaveLength(2);
  });

  test("a hop that stays on the same host keeps credentials and body", async () => {
    // An agent that redirects `/ag-ui` to `/ag-ui/` is the same agent, and stripping its own key
    // there would answer a working registration with a 401.
    const { calls, impl } = recorder([
      redirectTo("https://agent.example.com/ag-ui/"),
      arrived,
    ]);
    const dial = createAgentFetch({ fetchImpl: impl, dnsLookup: publicDns });

    await dial("https://agent.example.com/ag-ui", runRequest);

    const second = new Headers(calls[1]?.init.headers);
    expect(second.get("authorization")).toBe("Bearer customer-key");
    const forwarded = JSON.parse(String(calls[1]?.init.body)) as {
      forwardedProps?: Record<string, unknown>;
    };
    expect(forwarded.forwardedProps?.openbotRun).toBe("signed.run.token");
  });

  test("an upgrade from http to https on the same host keeps them", async () => {
    // The ordinary case a deployment behind a redirect actually has. Treating a scheme upgrade as a
    // different host would break it while protecting nothing: the credential ends up somewhere
    // strictly safer than it started.
    const { calls, impl } = recorder([
      redirectTo("https://agent.example.com/ag-ui"),
      arrived,
    ]);
    const dial = createAgentFetch({ fetchImpl: impl, dnsLookup: publicDns });

    await dial("http://agent.example.com/ag-ui", runRequest);

    const second = new Headers(calls[1]?.init.headers);
    expect(second.get("authorization")).toBe("Bearer customer-key");
  });

  test("a downgrade from https to http on a credential-bearing POST fails closed", async () => {
    // Same host, but the key would leave over a connection anybody on the path can read.
    const { calls, impl } = recorder([
      redirectTo("http://agent.example.com/ag-ui"),
      arrived,
    ]);
    const dial = createAgentFetch({
      fetchImpl: impl,
      dnsLookup: publicDns,
      allowPrivateHosts: false,
    });

    await expect(
      dial("https://agent.example.com/ag-ui", runRequest),
    ).rejects.toBeInstanceOf(EndpointNotAllowedError);
    expect(calls).toHaveLength(1);
  });

  test("a body this cannot read is never forwarded to another host", async () => {
    const { calls, impl } = recorder([
      redirectTo("https://elsewhere.example.com/ag-ui"),
      arrived,
    ]);
    const dial = createAgentFetch({ fetchImpl: impl, dnsLookup: publicDns });

    await expect(
      dial("https://agent.example.com/ag-ui", {
        method: "POST",
        body: new ReadableStream(),
      }),
    ).rejects.toBeInstanceOf(EndpointNotAllowedError);
    expect(calls.length).toBe(1);
  });

  test("a non-JSON body on POST is never forwarded across origins", async () => {
    const { calls, impl } = recorder([
      redirectTo("https://elsewhere.example.com/ag-ui"),
      arrived,
    ]);
    const dial = createAgentFetch({ fetchImpl: impl, dnsLookup: publicDns });

    await expect(
      dial("https://agent.example.com/ag-ui", {
        method: "POST",
        body: "not json at all",
      }),
    ).rejects.toBeInstanceOf(EndpointNotAllowedError);
    expect(calls.length).toBe(1);
  });

  test("cross-origin redirect chain on POST fails closed on the first cross-origin hop", async () => {
    const { calls, impl } = recorder([
      redirectTo("https://elsewhere.example.com/one"),
      redirectTo("https://agent.example.com/ag-ui"),
      arrived,
    ]);
    const dial = createAgentFetch({ fetchImpl: impl, dnsLookup: publicDns });

    await expect(
      dial("https://agent.example.com/ag-ui", runRequest),
    ).rejects.toBeInstanceOf(EndpointNotAllowedError);
    expect(calls.length).toBe(1);
  });
});

/**
 * Naming a private address instead of opening the network.
 *
 * `AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS` is a floor: it permits this deployment's whole network, to
 * browsing and to agent endpoints alike, and a production deployment refuses to start with it on.
 * That left bring-your-own-agent unusable in the image people are told to deploy, because a company's
 * own agent lives at an internal address. Naming the address is the narrow answer, and these are the
 * cases that decide whether it stays narrow.
 */
describe("private addresses named one at a time", () => {
  const named = (...hosts: string[]) => new Set(hosts);

  test("an unnamed private address is still refused", () => {
    const verdict = checkAgentEndpoint("http://10.0.0.42:9000/ag-ui", {
      allowedHosts: named("agents.internal"),
    });
    expect(verdict.allowed).toBeFalse();
  });

  test("a named private address is allowed", () => {
    const verdict = checkAgentEndpoint("http://10.0.0.42:9000/ag-ui", {
      allowedHosts: named("10.0.0.42:9000"),
    });
    expect(verdict.allowed).toBeTrue();
  });

  test("naming a host without a port covers its ports", () => {
    expect(
      checkAgentEndpoint("http://10.0.0.42:9000/ag-ui", {
        allowedHosts: named("10.0.0.42"),
      }).allowed,
    ).toBeTrue();
  });

  test("naming a host with a port pins that port", () => {
    // The narrow reading is the point: an operator who wrote a port meant that port.
    expect(
      checkAgentEndpoint("http://10.0.0.42:9999/ag-ui", {
        allowedHosts: named("10.0.0.42:9000"),
      }).allowed,
    ).toBeFalse();
  });

  test("an IPv6 address matches however the endpoint spells it", () => {
    // The list holds the parser's spelling (config.ts canonicalises it); the endpoint may arrive
    // uncompressed or upper-case and the parser folds both to the same name.
    for (const address of [
      "http://[0:0:0:0:0:0:0:1]:8443/ag-ui",
      "http://[::1]:8443/ag-ui",
      "http://[::1]:8443/ag-ui".toUpperCase().replace("HTTP", "http"),
    ]) {
      expect(
        checkAgentEndpoint(address, { allowedHosts: named("[::1]:8443") })
          .allowed,
      ).toBeTrue();
    }
  });

  test("an IPv6 address is not confused with an address and a port", () => {
    // `[fd00::1:8443]` is an address on the private network, and `[fd00::1]:8443` is another one
    // with a port. Naming either must not admit the other, which is what stripping the brackets
    // from both did: each became `fd00::1:8443`.
    expect(
      checkAgentEndpoint("http://[fd00::1]:8443/ag-ui", {
        allowedHosts: named("[fd00::1:8443]"),
      }).allowed,
    ).toBeFalse();
    expect(
      checkAgentEndpoint("http://[fd00::1:8443]/ag-ui", {
        allowedHosts: named("[fd00::1]:8443"),
      }).allowed,
    ).toBeFalse();
    expect(
      checkAgentEndpoint("http://[fd00::1:8443]/ag-ui", {
        allowedHosts: named("[fd00::1:8443]"),
      }).allowed,
    ).toBeTrue();
  });

  test("the metadata address cannot be named back in", () => {
    /*
     * The property that makes this safe to ship. The never-allowed list is checked before the
     * private rule, so an address on it is not "refused for being private" and naming it changes
     * nothing. If this ever passes, the allowlist has become a way to hand a deployment's own cloud
     * credentials to anybody who can register an agent.
     */
    for (const address of [
      "http://169.254.169.254/latest/meta-data/",
      "http://metadata.google.internal/computeMetadata/v1/",
    ]) {
      const verdict = checkAgentEndpoint(address, {
        allowedHosts: named(new URL(address).host, new URL(address).hostname),
      });
      expect(verdict.allowed).toBeFalse();
    }
  });

  test("a non-web address cannot be named back in either", () => {
    expect(
      checkAgentEndpoint("file:///etc/passwd", {
        allowedHosts: named("", "localhost"),
      }).allowed,
    ).toBeFalse();
  });

  test("naming nothing is the same as before", () => {
    expect(
      checkAgentEndpoint("http://10.0.0.42:9000/ag-ui", {
        allowedHosts: named(),
      }).allowed,
    ).toBeFalse();
    expect(
      checkAgentEndpoint("http://10.0.0.42:9000/ag-ui").allowed,
    ).toBeFalse();
  });

  test("a public address is unaffected by the list", () => {
    expect(
      checkAgentEndpoint("https://agent.example.com/ag-ui", {
        allowedHosts: named("10.0.0.42"),
      }).allowed,
    ).toBeTrue();
  });
});

/**
 * The named address, across a redirect.
 *
 * Registration and the hop go through the same check, so a name has to mean the same thing in both
 * places. If a hop ignored the list, a legitimately named agent could not redirect at all; if a hop
 * were more generous than registration, the redirect would be the way around it.
 */
describe("named addresses on a redirect hop", () => {
  const publicDns: DnsLookup = async () => [{ address: "93.184.216.34" }];

  const redirectingTo = (location: string): typeof fetch =>
    (async (input: string | URL | Request) => {
      const target = typeof input === "string" ? input : input.toString();
      return target.includes("/start")
        ? new Response(null, { status: 307, headers: { location } })
        : new Response("landed", { status: 200 });
    }) as unknown as typeof fetch;

  test("a hop to a named private address is followed", async () => {
    const dial = createAgentFetch({
      allowedHosts: new Set(["10.0.0.42:9000"]),
      fetchImpl: redirectingTo("http://10.0.0.42:9000/ag-ui"),
      dnsLookup: publicDns,
    });
    const response = await dial("https://agent.example.com/start");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("landed");
  });

  test("a hop to an unnamed private address is refused", async () => {
    const dial = createAgentFetch({
      allowedHosts: new Set(["10.0.0.42:9000"]),
      fetchImpl: redirectingTo("http://10.0.0.99:9000/ag-ui"),
      dnsLookup: publicDns,
    });
    await expect(dial("https://agent.example.com/start")).rejects.toThrow();
  });

  test("a hop to the metadata address is refused however the list is written", async () => {
    const dial = createAgentFetch({
      allowedHosts: new Set(["169.254.169.254"]),
      fetchImpl: redirectingTo("http://169.254.169.254/latest/meta-data/"),
      dnsLookup: publicDns,
    });
    await expect(dial("https://agent.example.com/start")).rejects.toThrow();
  });
});

describe("SSRF DNS rebinding, WS upgrade guards, and callback body stripping", () => {
  const dnsMap =
    (table: Record<string, string[]>): DnsLookup =>
    async (hostname) => {
      const ips = table[hostname.toLowerCase()];
      if (!ips) throw new Error(`ENOTFOUND ${hostname}`);
      return ips.map((address) => ({ address }));
    };

  test("isPrivateIp classifies IPv4/IPv6 private, link-local, CGNAT, and mapped ranges", () => {
    for (const priv of [
      "127.0.0.1",
      "10.0.0.1",
      "172.16.0.1",
      "192.168.1.10",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "::",
      "0:0:0:0:0:0:0:1",
      "0:0:0:0:0:0:0:0",
      "::127.0.0.1",
      "::169.254.169.254",
      "::10.0.0.1",
      "64:ff9b::169.254.169.254",
      "::ffff:a9fe:a9fe",
      "fc00::1",
      "fd12::1",
      "fe80::1",
      "::ffff:169.254.169.254",
      "::ffff:10.0.0.1",
      "not-an-ip",
    ]) {
      expect(isPrivateIp(priv)).toBe(true);
    }
    for (const pub of [
      "93.184.216.34",
      "1.1.1.1",
      "2606:2800:220:1:248:1893:25c8:1946",
    ]) {
      expect(isPrivateIp(pub)).toBe(false);
    }
  });

  test("refuses 169.254.169.254.nip.io via DNS resolution even when allowPrivateHosts is true", async () => {
    const lookup = dnsMap({
      "169.254.169.254.nip.io": ["169.254.169.254"],
    });
    for (const allowPrivateHosts of [false, true]) {
      const verdict = await checkAgentEndpointDns(
        "http://169.254.169.254.nip.io/latest/meta-data/",
        { allowPrivateHosts, dnsLookup: lookup },
      );
      expect(verdict.allowed).toBe(false);
    }

    const called: string[] = [];
    const dial = createAgentFetch({
      allowPrivateHosts: true,
      dnsLookup: lookup,
      fetchImpl: (async (url: string) => {
        called.push(url);
        return new Response("leaked");
      }) as unknown as typeof fetch,
    });
    await expect(
      dial("http://169.254.169.254.nip.io/latest/meta-data/"),
    ).rejects.toThrow(EndpointNotAllowedError);
    expect(called).toHaveLength(0);
  });

  test("refuses DNS resolving to private IPs on dial and redirect hops unless explicitly allowed", async () => {
    const lookup = dnsMap({
      "public.example.com": ["93.184.216.34"],
      "internal.nip.io": ["10.0.0.8"],
      "mapped.nip.io": ["::ffff:127.0.0.1"],
      "v6-expanded-loopback.nip.io": ["0:0:0:0:0:0:0:1"],
      "v6-compat-loopback.nip.io": ["::127.0.0.1"],
      "v6-compat-metadata.nip.io": ["::169.254.169.254"],
    });

    for (const blockedUrl of [
      "https://internal.nip.io/api",
      "https://mapped.nip.io/api",
      "https://v6-expanded-loopback.nip.io/api",
      "https://v6-compat-loopback.nip.io/api",
      "https://v6-compat-metadata.nip.io/api",
    ]) {
      expect(
        (
          await checkAgentEndpointDns(blockedUrl, {
            allowPrivateHosts: false,
            dnsLookup: lookup,
          })
        ).allowed,
      ).toBe(false);
    }

    // IPv4-compatible cloud metadata is refused EVEN when allowPrivateHosts is true.
    expect(
      (
        await checkAgentEndpointDns("https://v6-compat-metadata.nip.io/api", {
          allowPrivateHosts: true,
          dnsLookup: lookup,
        })
      ).allowed,
    ).toBe(false);

    // Malformed Location header on redirect fails closed with EndpointNotAllowedError + onRefusal.
    const malformedRefusals: Array<{ address: string; reason: string }> = [];
    const malformedDial = createAgentFetch({
      dnsLookup: lookup,
      onRefusal: (r) => malformedRefusals.push(r),
      fetchImpl: (async () =>
        new Response(null, {
          status: 302,
          headers: { location: "http://[::1" },
        })) as unknown as typeof fetch,
    });
    await expect(
      malformedDial("https://public.example.com/start"),
    ).rejects.toThrow(EndpointNotAllowedError);
    expect(malformedRefusals).toHaveLength(1);

    expect(
      (
        await checkAgentEndpointDns("https://internal.nip.io/api", {
          allowPrivateHosts: false,
          allowedHosts: new Set(["internal.nip.io"]),
          dnsLookup: lookup,
        })
      ).allowed,
    ).toBe(true);

    let calls = 0;
    const dial = createAgentFetch({
      allowPrivateHosts: false,
      dnsLookup: lookup,
      fetchImpl: (async () => {
        calls += 1;
        return new Response(null, {
          status: 302,
          headers: { location: "https://internal.nip.io/secret" },
        });
      }) as unknown as typeof fetch,
    });
    await expect(dial("https://public.example.com/start")).rejects.toThrow(
      EndpointNotAllowedError,
    );
    expect(calls).toBe(1);
  });

  test("checkAgentWsEndpoint validates ws/wss schemes, DNS, and onThisMachine loopback rewrite", async () => {
    const lookup = dnsMap({
      "openclaw.example.com": ["93.184.216.34"],
      "169.254.169.254.nip.io": ["169.254.169.254"],
      "host.docker.internal": ["192.168.65.254"],
    });

    expect(
      checkAgentWsEndpoint("wss://openclaw.example.com:18789/ws").allowed,
    ).toBe(true);
    expect(
      checkAgentWsEndpoint("https://openclaw.example.com/ws").allowed,
    ).toBe(false);
    expect(
      checkAgentWsEndpoint("ws://169.254.169.254/ws", {
        allowPrivateHosts: true,
      }).allowed,
    ).toBe(false);

    const nipBlocked = await checkAgentWsEndpointDns(
      "ws://169.254.169.254.nip.io:18789/ws",
      { allowPrivateHosts: true, dnsLookup: lookup },
    );
    expect(nipBlocked.allowed).toBe(false);

    const localRewritten = await checkAgentWsEndpointDns(
      "ws://127.0.0.1:18789/ws",
      {
        allowPrivateHosts: true,
        thisMachineHost: "host.docker.internal",
        dnsLookup: lookup,
      },
    );
    expect(localRewritten).toEqual({
      allowed: true,
      url: "ws://127.0.0.1:18789/ws",
      dialUrl: "ws://host.docker.internal:18789/ws",
    });
    expect(
      onThisMachine("ws://localhost:18789/ws", "host.docker.internal"),
    ).toBe("ws://host.docker.internal:18789/ws");
  });

  test("createAgentWsUpgradeFetch rejects HTTP Upgrade 3xx redirects by default and re-checks when enabled", async () => {
    const lookup = dnsMap({
      "gateway.example.com": ["93.184.216.34"],
      "rebind.nip.io": ["10.0.0.9"],
      "next.example.com": ["93.184.216.35"],
    });

    const refusingDial = createAgentWsUpgradeFetch({
      dnsLookup: lookup,
      fetchImpl: (async () =>
        new Response(null, {
          status: 307,
          headers: { location: "wss://next.example.com/ws" },
        })) as unknown as typeof fetch,
    });
    await expect(refusingDial("wss://gateway.example.com/ws")).rejects.toThrow(
      EndpointNotAllowedError,
    );

    const recheckingDial = createAgentWsUpgradeFetch({
      rejectRedirects: false,
      dnsLookup: lookup,
      fetchImpl: (async () =>
        new Response(null, {
          status: 302,
          headers: { location: "wss://rebind.nip.io/ws" },
        })) as unknown as typeof fetch,
    });
    await expect(
      recheckingDial("wss://gateway.example.com/ws"),
    ).rejects.toThrow(EndpointNotAllowedError);
  });

  test("strippedBody recursively scrubs A2A, ACP, and http_async nested credentials, and cross-origin POST redirects fail closed", async () => {
    const body = JSON.stringify({
      prompt: "run tests",
      hookToken: "secret-hook-token",
      callbackToken: "obot_bga_secret",
      runAssertion: "signed-top-level",
      forwardedProps: {
        openbotBotId: "coder",
        openbotRun: "signed-openbot-run",
      },
      callback: {
        url: "https://supabots.example.com/api/background-agents/callbacks/bgs_1",
        runAssertion: "signed-bg-assertion",
        token: "ephemeral-secret",
        ephemeralToken: "ephemeral-2",
      },
      callbacks: {
        webhookUrl: "https://supabots.example.com/cb",
        runAssertion: "signed-bg-assertion-2",
        ephemeralToken: "ephemeral-3",
      },
      // A2A nested push notification config
      params: {
        configuration: {
          pushNotificationConfig: {
            url: "https://supabots.example.com/cb",
            token: "a2a-secret-token",
            authentication: {
              schemes: ["Bearer"],
              credentials: "a2a-bearer-cred",
            },
          },
        },
        // ACP nested MCP servers with header arrays
        mcpServers: [
          {
            name: "supabots-session",
            headers: [
              { name: "Authorization", value: "Bearer acp-ephemeral" },
              { name: "X-Supabots-Run-Assertion", value: "acp-assertion" },
              { name: "Accept", value: "application/json" },
            ],
          },
        ],
        // Arbitrary deep http_async custom template
        customTemplate: {
          keep: "safe-value",
          nested: {
            secret: "top-secret",
            apiKey: "sk-live-secret",
            "x-a2a-notification-token": "notif-secret",
            webhookSecret: "whsec_nested",
          },
        },
      },
    });

    const stripped = strippedBody(body);
    const parsed = JSON.parse(String(stripped.body)) as Record<string, unknown>;
    expect(parsed.prompt).toBe("run tests");
    expect(parsed.hookToken).toBeUndefined();
    expect(parsed.callbackToken).toBeUndefined();
    expect(parsed.runAssertion).toBeUndefined();
    expect(
      (parsed.forwardedProps as Record<string, unknown>).openbotRun,
    ).toBeUndefined();
    expect(
      (parsed.forwardedProps as Record<string, unknown>).openbotBotId,
    ).toBe("coder");
    expect(
      (parsed.callback as Record<string, unknown>).runAssertion,
    ).toBeUndefined();
    expect((parsed.callback as Record<string, unknown>).token).toBeUndefined();
    expect(
      (parsed.callback as Record<string, unknown>).ephemeralToken,
    ).toBeUndefined();
    expect((parsed.callback as Record<string, unknown>).url).toBe(
      "https://supabots.example.com/api/background-agents/callbacks/bgs_1",
    );
    expect(
      (parsed.callbacks as Record<string, unknown>).runAssertion,
    ).toBeUndefined();
    expect(
      (parsed.callbacks as Record<string, unknown>).ephemeralToken,
    ).toBeUndefined();

    const params = parsed.params as Record<string, unknown>;
    expect(
      (params.configuration as Record<string, unknown>).pushNotificationConfig,
    ).toBeUndefined();
    expect(params.mcpServers).toBeUndefined();
    const customTemplate = params.customTemplate as {
      keep: string;
      nested: Record<string, unknown>;
    };
    expect(customTemplate.keep).toBe("safe-value");
    expect(customTemplate.nested.secret).toBeUndefined();
    expect(customTemplate.nested.apiKey).toBeUndefined();
    expect(customTemplate.nested["x-a2a-notification-token"]).toBeUndefined();
    expect(customTemplate.nested.webhookSecret).toBeUndefined();

    // Header array scrubbing on non-removed wrapper keys
    const headerListStripped = strippedBody(
      JSON.stringify({
        headers: [
          { name: "Authorization", value: "Bearer leak" },
          { name: "X-Supabots-Run-Assertion", value: "assertion-leak" },
          { name: "Content-Type", value: "application/json" },
        ],
      }),
    );
    const parsedHeaders = JSON.parse(String(headerListStripped.body)) as {
      headers: Array<{ name: string; value: string }>;
    };
    expect(parsedHeaders.headers).toEqual([
      { name: "Content-Type", value: "application/json" },
    ]);

    // Live cross-origin POST redirect MUST fail closed before making a second hop!
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const lookup = dnsMap({
      "agent.example.com": ["93.184.216.34"],
      "elsewhere.example.com": ["93.184.216.35"],
    });
    const dial = createAgentFetch({
      dnsLookup: lookup,
      fetchImpl: (async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        if (calls.length === 1) {
          return new Response(null, {
            status: 307,
            headers: { location: "https://elsewhere.example.com/hook" },
          });
        }
        return new Response("ok", { status: 200 });
      }) as unknown as typeof fetch,
    });

    await expect(
      dial("https://agent.example.com/run", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer outbound-secret",
        },
        body,
      }),
    ).rejects.toBeInstanceOf(EndpointNotAllowedError);
    expect(calls).toHaveLength(1);
  });

  test("checkAgentWsEndpointDns resolves thisMachineHost via default DNS lookup even when dnsLookup is omitted", async () => {
    const verdict = await checkAgentWsEndpointDns("ws://127.0.0.1:18789/ws", {
      allowPrivateHosts: true,
      // Guaranteed NXDOMAIN per RFC 6761 — proves defaultDnsLookup runs instead of being skipped!
      thisMachineHost: "nonexistent-supabots-test.invalid",
    });
    expect(verdict.allowed).toBe(false);
    if (!verdict.allowed) {
      expect(verdict.reason).toMatch(/could not resolve/i);
    }
  });

  test("createAgentWebSocketFactory rejects 3xx upgrade redirects before invoking WebSocket dialer", async () => {
    const lookup = dnsMap({
      "gateway.example.com": ["93.184.216.34"],
    });
    const refusals: Array<{ address: string; reason: string }> = [];
    let wsCreated = 0;

    const createWs = createAgentWebSocketFactory({
      dnsLookup: lookup,
      fetchImpl: (async () =>
        new Response(null, {
          status: 307,
          headers: { location: "http://169.254.169.254/latest/meta-data/" },
        })) as unknown as typeof fetch,
      createWebSocketImpl: () => {
        wsCreated += 1;
        throw new Error("Should never dial WebSocket after 3xx upgrade");
      },
      onRefusal: (r) => refusals.push(r),
    });

    await expect(
      createWs("wss://gateway.example.com/ws", {
        Authorization: "Bearer gateway-secret",
      }),
    ).rejects.toBeInstanceOf(EndpointNotAllowedError);
    expect(wsCreated).toBe(0);
    expect(refusals).toHaveLength(1);

    // Real local Bun.serve HTTP 307 redirect server check
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch() {
        return new Response(null, {
          status: 307,
          headers: { location: "http://169.254.169.254/latest/meta-data/" },
        });
      },
    });
    try {
      let realWsCreated = 0;
      const localWsFactory = createAgentWebSocketFactory({
        allowPrivateHosts: true,
        createWebSocketImpl: () => {
          realWsCreated += 1;
          throw new Error("Should never dial WebSocket");
        },
      });
      await expect(
        localWsFactory(`ws://127.0.0.1:${server.port}/ws`),
      ).rejects.toBeInstanceOf(EndpointNotAllowedError);
      expect(realWsCreated).toBe(0);
    } finally {
      server.stop(true);
    }
  });
});
