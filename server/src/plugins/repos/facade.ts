import { AccountsRepo } from "./accounts-repo";
import { AppAccessRepo } from "./app-access-repo";
import { CallsRepo } from "./calls-repo";
import { ConnectionsRepo } from "./connections-repo";
import { createStoreContext } from "./context";
import { GrantsRepo } from "./grants-repo";
import { ServersRepo } from "./servers-repo";
import { SkillsRepo } from "./skills-repo";
import type { PluginStoreOptions } from "./types";

/**
 * Composes explicit constructor-injected repositories into the flat compat `PluginStore`
 * interface without any `this`-mixin spreads.
 */
export function buildPluginStoreFacade(options: PluginStoreOptions) {
  const ctx = createStoreContext(options);
  const servers = new ServersRepo(ctx);
  const skills = new SkillsRepo(ctx);
  const grants = new GrantsRepo(ctx);
  const accounts = new AccountsRepo(ctx);
  const connections = new ConnectionsRepo(ctx);
  const calls = new CallsRepo(ctx, accounts);
  const appAccess = new AppAccessRepo(ctx);

  return {
    brokerProvider: servers.brokerProvider,
    accountRefFor: servers.accountRefFor.bind(servers),
    addServer: servers.addServer.bind(servers),
    storeServerKey: servers.storeServerKey.bind(servers),
    revokeServerKey: servers.revokeServerKey.bind(servers),
    addCustomServer: servers.addCustomServer.bind(servers),
    addBrokeredApp: servers.addBrokeredApp.bind(servers),
    removeServer: servers.removeServer.bind(servers),
    refreshTools: servers.refreshTools.bind(servers),
    refreshOwnListings: servers.refreshOwnListings.bind(servers),
    relistOutdatedBrokeredApps:
      servers.relistOutdatedBrokeredApps.bind(servers),
    discoverToolsOnConnect: servers.discoverToolsOnConnect.bind(servers),
    listServers: servers.listServers.bind(servers),
    serverAddress: servers.serverAddress.bind(servers),
    remoteSignIn: servers.remoteSignIn.bind(servers),
    serverUrls: servers.serverUrls.bind(servers),
    accountsOn: servers.accountsOn.bind(servers),
    setAccountModeColumns: servers.setAccountModeColumns.bind(servers),
    listSkills: skills.listSkills.bind(skills),
    skillOwner: skills.skillOwner.bind(skills),
    agentCanHandOn: skills.agentCanHandOn.bind(skills),
    agentIsRegistered: skills.agentIsRegistered.bind(skills),
    serverExists: skills.serverExists.bind(skills),
    serverPublishesAction: skills.serverPublishesAction.bind(skills),
    agentOwner: skills.agentOwner.bind(skills),
    installSkill: skills.installSkill.bind(skills),
    uninstallSkill: skills.uninstallSkill.bind(skills),
    botsReachableFrom: skills.botsReachableFrom.bind(skills),
    grant: grants.grant.bind(grants),
    grantTools: grants.grantTools.bind(grants),
    revokeOwnerGrants: grants.revokeOwnerGrants.bind(grants),
    grantAuthority: grants.grantAuthority.bind(grants),
    revokeOwnerGrant: grants.revokeOwnerGrant.bind(grants),
    recordGrantsChanged: grants.recordGrantsChanged.bind(grants),
    revoke: grants.revoke.bind(grants),
    listForAgent: grants.listForAgent.bind(grants),
    registerOAuthClient: connections.oauth.registerOAuthClient.bind(
      connections.oauth,
    ),
    ensureOAuthClient: connections.oauth.ensureOAuthClient.bind(
      connections.oauth,
    ),
    recordConnection: connections.oauth.recordConnection.bind(
      connections.oauth,
    ),
    recordRemoteConnection: connections.oauth.recordRemoteConnection.bind(
      connections.oauth,
    ),
    recordOAuthClientReadFailure:
      connections.oauth.recordOAuthClientReadFailure.bind(connections.oauth),
    oauthClientFor: connections.oauth.oauthClientFor.bind(connections.oauth),
    connectionsFor: connections.oauth.connectionsFor.bind(connections.oauth),
    disconnectUserOAuth: connections.oauth.disconnectUserOAuth.bind(
      connections.oauth,
    ),
    brokeredConnectionsFor: connections.brokered.brokeredConnectionsFor.bind(
      connections.brokered,
    ),
    ownConnections: connections.brokered.ownConnections.bind(
      connections.brokered,
    ),
    deploymentConnectionFor: connections.brokered.deploymentConnectionFor.bind(
      connections.brokered,
    ),
    sharedConnections: connections.brokered.sharedConnections.bind(
      connections.brokered,
    ),
    brokeredConnection: connections.brokered.brokeredConnection.bind(
      connections.brokered,
    ),
    probeActionFor: connections.brokered.probeActionFor.bind(
      connections.brokered,
    ),
    recordBrokeredConnection:
      connections.brokered.recordBrokeredConnection.bind(connections.brokered),
    personAccount: connections.brokered.personAccount.bind(
      connections.brokered,
    ),
    siblingApps: connections.brokered.siblingApps.bind(connections.brokered),
    claimAuthorizationAttempt:
      connections.authFlow.claimAuthorizationAttempt.bind(connections.authFlow),
    recordAuthorizationMint: connections.authFlow.recordAuthorizationMint.bind(
      connections.authFlow,
    ),
    discardAuthorizationAttempt:
      connections.authFlow.discardAuthorizationAttempt.bind(
        connections.authFlow,
      ),
    settledAuthorizationOutcome:
      connections.authFlow.settledAuthorizationOutcome.bind(
        connections.authFlow,
      ),
    completeAuthorizationAttempt:
      connections.authFlow.completeAuthorizationAttempt.bind(
        connections.authFlow,
      ),
    failAuthorizationAttempt:
      connections.authFlow.failAuthorizationAttempt.bind(connections.authFlow),
    markAuthorizationUnreconciled:
      connections.authFlow.markAuthorizationUnreconciled.bind(
        connections.authFlow,
      ),
    markAuthorizationWithdrawn:
      connections.authFlow.markAuthorizationWithdrawn.bind(
        connections.authFlow,
      ),
    authorizationAttemptCompleted:
      connections.authFlow.authorizationAttemptCompleted.bind(
        connections.authFlow,
      ),
    authorizationAttemptFor: connections.authFlow.authorizationAttemptFor.bind(
      connections.authFlow,
    ),
    recordAuthorizationCancelled:
      connections.authFlow.recordAuthorizationCancelled.bind(
        connections.authFlow,
      ),
    recordCancelledGrantLeftLive:
      connections.authFlow.recordCancelledGrantLeftLive.bind(
        connections.authFlow,
      ),
    probeBrokeredConnection: connections.brokered.probeBrokeredConnection.bind(
      connections.brokered,
    ),
    confirmBrokeredConnection:
      connections.brokered.confirmBrokeredConnection.bind(connections.brokered),
    connectBrokeredWithFields:
      connections.brokered.connectBrokeredWithFields.bind(connections.brokered),
    recheckBrokeredConnection:
      connections.brokered.recheckBrokeredConnection.bind(connections.brokered),
    disconnectBrokered: connections.retire.disconnectBrokered.bind(
      connections.retire,
    ),
    clearWithdrawnAccount: connections.retire.clearWithdrawnAccount.bind(
      connections.retire,
    ),
    retireConnectionsFor: connections.retire.retireConnectionsFor.bind(
      connections.retire,
    ),
    decide: calls.decide.bind(calls),
    callTool: calls.callTool.bind(calls),
    appAccessForBot: appAccess.appAccessForBot.bind(appAccess),
    inspectApp: appAccess.inspectApp.bind(appAccess),
    giveableApps: appAccess.giveableApps.bind(appAccess),
    setOwnerGrants: appAccess.setOwnerGrants.bind(appAccess),
    appTools: appAccess.appTools.bind(appAccess),
    fileAppAccessRequest: appAccess.fileAppAccessRequest.bind(appAccess),
    countPendingAppAccessRequests:
      appAccess.countPendingAppAccessRequests.bind(appAccess),
    claimAppAccessRequest: appAccess.claimAppAccessRequest.bind(appAccess),
    releaseAppAccessRequest: appAccess.releaseAppAccessRequest.bind(appAccess),
    appAccessRequest: appAccess.appAccessRequest.bind(appAccess),
    pendingAppAccessRequests:
      appAccess.pendingAppAccessRequests.bind(appAccess),
    closeAppAccessRequest: appAccess.closeAppAccessRequest.bind(appAccess),
    recordAppAccessEvent: appAccess.recordAppAccessEvent.bind(appAccess),
    syncBrokeredAccounts: accounts.syncBrokeredAccounts.bind(accounts),
    accountChoicesFor: accounts.accountChoicesFor.bind(accounts),
    accountChoicesForServers: accounts.accountChoicesForServers.bind(accounts),
    setDefaultBrokeredAccount:
      accounts.setDefaultBrokeredAccount.bind(accounts),
    disconnectBrokeredAccount:
      accounts.disconnectBrokeredAccount.bind(accounts),
    forgetBrokeredAccounts: accounts.forgetBrokeredAccounts.bind(accounts),
  };
}
