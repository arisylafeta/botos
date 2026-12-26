import { recordAuditEvent } from "../../audit";
import { brokeredConnections } from "../../db/schema";
import { appsPage } from "../../edition";
import { BROKERED_PROFILE } from "../access";
import {
  BrokerRefusalError,
  BrokerUnconfiguredError,
  type Decides,
  isFieldScheme,
  type SchemeKind,
} from "../broker";
import { askAction as composioAskAction } from "../composio";
import { VERSION_ARG } from "../connector-types";
import {
  sharedAccountOnly,
  sharedAccountOnlySentence,
} from "../deployment-clients";
import type { AccountRef } from "../shared-accounts";
import { BrokerConnectionQueries } from "./connections-broker-queries";
import type { StoreContext } from "./context";
import { iso } from "./tool-helpers";
import { type BrokeredProbe, PluginRefusedError } from "./types";

export class BrokerConnectionsRepo {
  private readonly queries: BrokerConnectionQueries;

  constructor(private readonly ctx: StoreContext) {
    this.queries = new BrokerConnectionQueries(ctx);
  }

  personAccount(userId: string) {
    return this.ctx.personAccountOf(userId);
  }

  siblingApps(input: { toolkit: string; account: AccountRef }) {
    return this.ctx.resolveSiblings(input);
  }

  brokeredConnectionsFor(userId: string) {
    return this.queries.brokeredConnectionsFor(userId);
  }

  ownConnections(userId: string) {
    return this.queries.ownConnections(userId);
  }

  deploymentConnectionFor(serverId: string) {
    return this.queries.deploymentConnectionFor(serverId);
  }

  sharedConnections() {
    return this.queries.sharedConnections();
  }

  brokeredConnection(input: { toolkit: string; account: AccountRef }) {
    return this.queries.brokeredConnection(input);
  }

  probeActionFor(serverId: string) {
    return this.queries.probeActionFor(serverId);
  }

  recordBrokeredConnection(input: {
    toolkit: string;
    account: AccountRef;
    connectedBy?: string;
    verified: boolean;
    probeAction: string | null;
    only?: "a row that is still there";
  }) {
    return this.queries.recordBrokeredConnection(input);
  }

  async probeBrokeredConnection(input: {
    toolkit: string;
    account: AccountRef;
    accountId?: string;
  }): Promise<BrokeredProbe> {
    const app = await this.ctx.brokeredAppRow(input.toolkit);
    const candidate = app ? await this.probeActionFor(app.id) : null;
    if (candidate === null) return { outcome: "nothing", probe: null };
    if (this.ctx.brokerProvider !== "composio") {
      return {
        outcome: "unreachable",
        probe: null,
        attempted: candidate.name,
        sentence:
          "Supabots can't check this kind of connection yet. Nothing was asked about it, so nothing is recorded about it.",
      };
    }
    const { result, answered } = await composioAskAction(
      {
        url: `${BROKERED_PROFILE[this.ctx.brokerProvider].scheme}${input.toolkit}`,
        actorId: input.account.vendorUserId,
        ...(input.accountId === undefined
          ? {}
          : { accountId: input.accountId }),
      },
      candidate.name,
      { [VERSION_ARG]: candidate.version },
    );
    if (!answered) {
      return {
        outcome: "unreachable",
        probe: null,
        attempted: candidate.name,
        sentence: result.text,
      };
    }
    return result.isError
      ? { outcome: "complained", probe: candidate.name, sentence: result.text }
      : { outcome: "answered", probe: candidate.name };
  }

  async confirmBrokeredConnection(input: {
    toolkit: string;
    account: AccountRef;
    by: string;
    pressed?: "connect";
  }): Promise<{ connected: boolean }> {
    const { database, broker, brokerProvider, accountRow, auditStore } =
      this.ctx;
    if (!broker) throw new BrokerUnconfiguredError(brokerProvider, "person");
    const connected = await broker.isConnected({
      account: input.account,
      toolkit: input.toolkit,
    });
    if (!connected) {
      await database
        .delete(brokeredConnections)
        .where(accountRow(input.toolkit, input.account));
      return { connected: false };
    }
    const [held] = await database
      .select({ verified: brokeredConnections.verified })
      .from(brokeredConnections)
      .where(accountRow(input.toolkit, input.account))
      .limit(1);
    const existing = held !== undefined;
    const kind = await this.ctx.brokeredAppKind(input.toolkit);
    type _ConfirmDecides = Decides<
      SchemeKind,
      {
        key: "unchecked";
        consent: "verified";
        none: "noop";
        unreadable: "unchecked";
      }
    >;
    if (kind === "none") return { connected: true };
    if (kind === "consent" && !held?.verified) {
      await this.recordBrokeredConnection({
        toolkit: input.toolkit,
        account: input.account,
        connectedBy: input.by,
        verified: true,
        probeAction: null,
      });
    } else if (kind !== "consent" && !existing) {
      await this.recordBrokeredConnection({
        toolkit: input.toolkit,
        account: input.account,
        connectedBy: input.by,
        verified: false,
        probeAction: null,
      });
    }
    if (input.pressed === "connect" && existing) {
      await database
        .update(brokeredConnections)
        .set({ connectedAt: new Date(), updatedAt: new Date() })
        .where(accountRow(input.toolkit, input.account));
    }
    if (!existing) {
      await recordAuditEvent(auditStore, {
        eventType: "mcp.account_connected",
        targetType: "mcp_server",
        targetId: input.toolkit,
        payload: {
          actor: input.by,
          server: input.toolkit,
          scope: "",
          reconnected: false,
          holder: input.account.holder,
        },
      });
    }
    return { connected: true };
  }

  async connectBrokeredWithFields(input: {
    toolkit: string;
    account: AccountRef;
    by: string;
    values: Record<string, string>;
  }): Promise<{ connected: true; verified: boolean; probe: string | null }> {
    const { broker, brokerProvider, auditStore } = this.ctx;
    if (!broker) throw new BrokerUnconfiguredError(brokerProvider, "person");
    const authScheme = await this.ctx.brokeredAppScheme(input.toolkit);
    if (!isFieldScheme(authScheme)) {
      throw new BrokerRefusalError(
        `${input.toolkit} is not an app this deployment connects with values somebody types, so nothing was sent. Open the app on the ${appsPage()} page and connect it the way it asks for; if it is not listed there at all, an administrator has to enable it first.`,
      );
    }
    if (input.account.holder === "person" && sharedAccountOnly(authScheme)) {
      throw new PluginRefusedError(
        sharedAccountOnlySentence(input.toolkit),
        null,
      );
    }
    const { accountId } = await broker.connectWithFields({
      account: input.account,
      toolkit: input.toolkit,
      authScheme,
      values: input.values,
    });
    const probed = await this.probeBrokeredConnection({
      toolkit: input.toolkit,
      account: input.account,
      accountId,
    });
    const existing = await this.brokeredConnection({
      toolkit: input.toolkit,
      account: input.account,
    });
    await recordAuditEvent(auditStore, {
      eventType: "mcp.account_connected",
      targetType: "mcp_server",
      targetId: input.toolkit,
      payload: {
        actor: input.by,
        server: input.toolkit,
        scope: "",
        reconnected: existing !== null,
        holder: input.account.holder,
        fields: Object.keys(input.values).sort(),
      },
    });
    if (probed.outcome === "complained") {
      await this.recordBrokeredConnection({
        toolkit: input.toolkit,
        account: input.account,
        connectedBy: input.by,
        verified: false,
        probeAction: probed.probe,
      });
      await recordAuditEvent(auditStore, {
        eventType: "mcp.connection_verified",
        targetType: "mcp_server",
        targetId: input.toolkit,
        payload: {
          actor: input.by,
          holder: input.account.holder,
          action: probed.probe,
          verified: false,
        },
      });
      throw new PluginRefusedError(
        `${input.toolkit} was connected, and the check this deployment then ran against it did not come back clean: ${probed.sentence} That may be the key, and it may be the app — what came back does not say which — so the account is left standing and recorded as unchecked. Re-check it on the ${appsPage()} page once, and if it still will not answer, disconnect it and connect it again with a fresh key.`,
        null,
      );
    }
    const probe = probed.probe;
    const verified = probed.outcome === "answered";
    await this.recordBrokeredConnection({
      toolkit: input.toolkit,
      account: input.account,
      connectedBy: input.by,
      verified,
      probeAction: probe,
    });
    await recordAuditEvent(auditStore, {
      eventType: "mcp.connection_verified",
      targetType: "mcp_server",
      targetId: input.toolkit,
      payload: {
        actor: input.by,
        holder: input.account.holder,
        action: probe,
        verified,
        ...(probed.outcome === "unreachable"
          ? { unreachable: probed.sentence.slice(0, 400) }
          : {}),
      },
    });
    return { connected: true, verified, probe };
  }

  async recheckBrokeredConnection(input: {
    toolkit: string;
    account: AccountRef;
    by: string;
  }): Promise<{
    verified: boolean;
    verifiedAt: string | null;
    probe: string | null;
  }> {
    const { broker, brokerProvider, database, accountRow, auditStore } =
      this.ctx;
    if (!broker) throw new BrokerUnconfiguredError(brokerProvider, "person");
    if ((await this.ctx.brokeredAppKind(input.toolkit)) !== "key") {
      throw new PluginRefusedError(
        `${input.toolkit} is not an app this deployment holds a key for, so there is nothing here to re-check. It was connected at ${input.toolkit}'s own sign-in screen, and if it has stopped working, disconnecting it on the ${appsPage()} page and connecting it again is what fixes it.`,
        null,
      );
    }
    const [held] = await database
      .select({
        verified: brokeredConnections.verified,
        verifiedAt: brokeredConnections.verifiedAt,
      })
      .from(brokeredConnections)
      .where(accountRow(input.toolkit, input.account))
      .limit(1);
    if (!held) {
      throw new PluginRefusedError(
        `You have no connection to ${input.toolkit} here, so there is nothing to re-check. Connect it on the ${appsPage()} page and it will be checked as it is made.`,
        null,
      );
    }
    const probed = await this.probeBrokeredConnection({
      toolkit: input.toolkit,
      account: input.account,
    });
    if (probed.outcome === "unreachable") {
      throw new PluginRefusedError(
        `${input.toolkit} couldn't be checked just now: ${probed.sentence} Nothing changed, and your connection still shows the last check. Press Re-check again in a moment.`,
        null,
      );
    }
    if (probed.outcome === "nothing") {
      return {
        verified: held.verified,
        verifiedAt: iso(held.verifiedAt),
        probe: null,
      };
    }
    const probe = probed.probe;
    const verified = probed.outcome === "answered";
    const { verifiedAt, wrote } = await this.recordBrokeredConnection({
      toolkit: input.toolkit,
      account: input.account,
      verified,
      probeAction: probe,
      only: "a row that is still there",
    });
    if (!wrote) {
      throw new PluginRefusedError(
        `Your connection to ${input.toolkit} was disconnected while this check was still running, so nothing was recorded about it: what the check found is about an account you no longer have here. Connect ${input.toolkit} again on the ${appsPage()} page if that was not what you meant.`,
        null,
      );
    }
    await recordAuditEvent(auditStore, {
      eventType: "mcp.connection_verified",
      targetType: "mcp_server",
      targetId: input.toolkit,
      payload: {
        actor: input.by,
        holder: input.account.holder,
        action: probe,
        verified,
      },
    });
    if (probed.outcome === "complained") {
      throw new PluginRefusedError(
        `The check this deployment ran against ${input.toolkit} did not come back clean: ${probed.sentence} That may be the key and it may be the app — what came back does not say which — so your connection here is recorded as unchecked until a check does come back clean. Nothing was disconnected: press Re-check again in a few minutes, and fix the key at ${input.toolkit} if it keeps answering the same way.`,
        null,
      );
    }
    return { verified: true, verifiedAt: iso(verifiedAt), probe };
  }
}
