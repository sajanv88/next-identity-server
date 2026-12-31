// The package's public surface for apps: the database, inferred types, query functions and
// the Better Auth adapter. Never the pool, never drizzle-kit, and not the tables: queries live
// in this package. drizzle-kit reads the tables through the "./schema" export instead.

export { type AuthAdapter, createAuthAdapter } from "./auth-adapter";
export { type Db, db } from "./client";
export type { Executor } from "./executor";
export { getSignInMethods, type SignInMethods } from "./queries/accounts";
export {
  ACTIVITY_EVENT_TYPES,
  type ActivityFilter,
  type ActivityRow,
  countActivity,
  deleteActivityBefore,
  listActivity,
  type NewActivityEvent,
  recordActivity,
  ssoProviderOrganization,
} from "./queries/activity";
export {
  type AdminActionEntry,
  type AdminActor,
  latestAdminAction,
  listAdminActions,
  type NewAdminAction,
  recordAdminAction,
} from "./queries/admin-actions";
export {
  countUsers,
  deleteUnconfirmedUser,
  getUserDetail,
  listUsers,
  resetTwoFactor,
  setTwoFactorRequired,
  type UserDetail,
  type UserFilter,
  type UserStatus,
  type UserSummary,
  userStatus,
} from "./queries/admin-users";
export {
  type ClientRegistrationTokenSummary,
  createClientRegistrationToken,
  deleteClientRegistrationToken,
  listClientRegistrationTokens,
  type NewClientRegistrationToken,
  useClientRegistrationToken,
} from "./queries/client-registration-tokens";
export {
  countDirectoryGroups,
  type DirectoryGroup,
  directoryHasAccountOff,
  directoryUserAccount,
  getDirectoryGroup,
  listAccountDirectoryGroups,
  listDirectoryGroups,
} from "./queries/directory";
export { createEmailLink, findEmailLink, type NewEmailLink } from "./queries/email-links";
export { type DatabasePing, PING_TIMEOUT_MS, pingDatabase } from "./queries/health";
export {
  getLocaleSettings,
  type NewLocaleSettings,
  type StoredLocaleSettings,
  saveLocaleSettings,
} from "./queries/locale-settings";
export {
  type ClientRequestFilter,
  countClientManagementRequests,
  countManagementRequests,
  countPendingManagementRequests,
  createManagementRequest,
  decideManagementRequest,
  expireManagementRequests,
  failManagementRequest,
  filedRecently,
  getManagementRequest,
  listClientManagementRequests,
  listManagementRequests,
  type ManagementRequestEntry,
  type ManagementRequestView,
  type NewManagementRequest,
} from "./queries/management-requests";
export {
  countOAuthClients,
  findOAuthClientsByName,
  getOAuthClient,
  getOAuthClientById,
  getOAuthClientPublicInfo,
  listAdminServiceClients,
  listOAuthClients,
  type OAuthClientPublicInfo,
  type OAuthClientRegistration,
  type OAuthClientSummary,
} from "./queries/oauth-clients";
export {
  countClientGrants,
  listClientGrants,
  listUserGrants,
  type OAuthGrant,
  removeUserGrant,
} from "./queries/oauth-grants";
export {
  consumePushedRequest,
  createPushedRequest,
  type NewPushedRequest,
} from "./queries/oauth-pushed-requests";
export {
  revokeUserOAuthTokens,
  type StoredAccessToken,
  storedAccessToken,
  storedRefreshToken,
} from "./queries/oauth-tokens";
export {
  createSetupLink,
  endOrganizationSetupLinks,
  endSetupSession,
  type NewSetupLink,
  redeemSetupLink,
  type SetupTarget,
  setupSession,
  usableSetupLink,
} from "./queries/organization-setup";
export {
  addOrganizationSsoProvider,
  claimedDomains,
  countOrganizations,
  countPlatformOrganizations,
  createOrganization,
  deleteOrganization,
  deleteOrphanOrganization,
  getOrganization,
  getPlatformClientId,
  linkSsoProvider,
  listOrganizationActions,
  listOrganizations,
  markOrganizationDomainsVerified,
  type NewOrganizationAction,
  type NewOrganizationSsoProvider,
  type OrganizationActionEntry,
  type OrganizationDomainState,
  type OrganizationSignIn,
  type OrganizationSummary,
  organizationChoices,
  organizationForSignIn,
  organizationIdUsedBefore,
  organizationManagingEmail,
  organizationOfProvider,
  recordOrganizationAction,
  removeOrganizationDomain,
  renameOrganization,
  sessionsOutsideOrganizationPolicy,
  setOrganizationDomains,
  setOrganizationRequireSso,
  setOrganizationRequireTwoFactor,
  setPlatformClient,
  ssoProviderAwaitsSetup,
  twoFactorRequiredDomains,
  verifiedDomainsOf,
} from "./queries/organizations";
export {
  countPasskeys,
  listPasskeys,
  type PasskeySummary,
  passkeysForOtherRpIds,
} from "./queries/passkeys";
export {
  type ClientOrigin,
  clientOrigin,
  deleteUnusedRegisteredClients,
  linkClientToResources,
  setSelfRegisteredClientDisabled,
  syncSelfRegisteredClientResources,
} from "./queries/registered-clients";
export {
  countActiveSessions,
  getSessionToken,
  listActiveSessions,
  type SessionEvidence,
  type SessionListOptions,
  type SessionSummary,
  sessionEvidence,
} from "./queries/sessions";
export {
  countSsoProviders,
  deleteSsoProvider,
  emailInSsoDomains,
  endSsoProviderSessions,
  findSsoProviderForEmail,
  getSsoProvider,
  listSsoProviders,
  type SsoProtocol,
  type SsoProviderDetail,
  type SsoProviderSummary,
  setSsoProviderOidcConfig,
  setSsoProviderSamlConfig,
  ssoDomains,
  ssoProviderHasSignedIn,
  ssoProviderIdTaken,
  ssoProviderSessions,
  ssoProvidersReady,
  startSsoProviderTest,
  turnOnSsoProvider,
  updateSsoProvider,
} from "./queries/sso-providers";
export {
  addTrustedOrigin,
  countTrustedOrigins,
  listTrustedOrigins,
  type NewTrustedOrigin,
  removeTrustedOrigin,
  type TrustedOriginSummary,
  trustedOriginValues,
} from "./queries/trusted-origins";
export {
  activeAdminEmails,
  confirmUserEmail,
  getUserSecurityByEmail,
  setUserLocale,
  type UserAccess,
  type UserSecurity,
  updateUserAccess,
} from "./queries/users";
export {
  type ClaimedDelivery,
  type ClaimOptions,
  claimDisableLapses,
  claimWebhookDeliveries,
  claimWebhookFailureNotice,
  countWebhookDeliveries,
  countWebhooks,
  createWebhook,
  type DeliveryAnswer,
  deleteWebhook,
  deleteWebhookDeliveriesBefore,
  endWebhookDelivery,
  getWebhook,
  getWebhookSettings,
  listWebhookDeliveries,
  listWebhooks,
  markWebhookDelivered,
  type NewWebhook,
  type NewWebhookDelivery,
  queueWebhookDeliveries,
  resendWebhookDelivery,
  retryWebhookDelivery,
  saveWebhookSettings,
  updateWebhook,
  verifiedOrganizationDomains,
  type WebhookDeliveryRow,
  type WebhookSummary,
  type WebhookTarget,
  webhookExists,
  webhookPerson,
  webhookTargets,
} from "./queries/webhooks";
export type { ActivityEvent, ActivityEventType } from "./schema/activity-events";
export type { AdminActionKind } from "./schema/admin-actions";
export type {
  ManagementRequest,
  ManagementRequestAction,
  ManagementRequestStatus,
} from "./schema/management-requests";
export type { OAuthClient } from "./schema/oauth-clients";
export type {
  Organization,
  OrganizationActionKind,
  OrganizationDomain,
} from "./schema/organizations";
export type { Session } from "./schema/sessions";
export type { SsoProvider } from "./schema/sso-providers";
export type { User, UserRole } from "./schema/users";
export type { Webhook, WebhookDelivery, WebhookDeliveryStatus } from "./schema/webhooks";
