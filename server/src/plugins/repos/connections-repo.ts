import { AuthFlowRepo } from "./connections-auth-flow-repo";
import { BrokerConnectionsRepo } from "./connections-broker-repo";
import { BrokerRetireRepo } from "./connections-broker-retire";
import { OAuthConnectionsRepo } from "./connections-oauth-repo";
import type { StoreContext } from "./context";

export class ConnectionsRepo {
  readonly oauth: OAuthConnectionsRepo;
  readonly authFlow: AuthFlowRepo;
  readonly brokered: BrokerConnectionsRepo;
  readonly retire: BrokerRetireRepo;

  constructor(ctx: StoreContext) {
    this.oauth = new OAuthConnectionsRepo(ctx);
    this.authFlow = new AuthFlowRepo(ctx);
    this.brokered = new BrokerConnectionsRepo(ctx);
    this.retire = new BrokerRetireRepo(ctx);
  }
}
