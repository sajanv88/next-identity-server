import { boolean, index, integer, snakeCase, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { timestamptz } from "./_columns";
import { users } from "./users";

// @better-auth/scim: a company's directory (Okta, Entra ID) provisioning its people over SCIM 2.0.
// The plugin writes every column; `provisioningDomainId` is the organization's id. The `*Key`
// columns are the plugin's own uniqueness keys. Rows that point at an account go with it.

export const scimManagedConnections = snakeCase.table(
  "scim_managed_connections",
  {
    id: uuid().primaryKey().defaultRandom(),
    creationRequestId: text().notNull(),
    connectionId: text().notNull(),
    provisioningDomainId: text().notNull(),
    status: text().notNull(),
    revision: integer().notNull(),
    createdAt: timestamptz().notNull(),
    createdBy: text().notNull(),
    decommissionStartedAt: timestamptz(),
    decommissionStartedBy: text(),
    decommissionedAt: timestamptz(),
    decommissionedBy: text(),
  },
  (t) => [
    uniqueIndex("scim_managed_connections_creation_request_id_key").on(t.creationRequestId),
    uniqueIndex("scim_managed_connections_connection_id_key").on(t.connectionId),
    index("scim_managed_connections_provisioning_domain_id_idx").on(t.provisioningDomainId),
  ],
);

export const scimManagedCredentials = snakeCase.table(
  "scim_managed_credentials",
  {
    id: uuid().primaryKey().defaultRandom(),
    connectionRecordId: uuid()
      .notNull()
      .references(() => scimManagedConnections.id, { onDelete: "cascade" }),
    credentialId: text().notNull(),
    tokenDigest: text().notNull(),
    hashVersion: text().notNull(),
    activeSlotKey: text().notNull(),
    status: text().notNull(),
    serializedScopes: text().notNull(),
    expiresAt: timestamptz().notNull(),
    createdAt: timestamptz().notNull(),
    createdBy: text().notNull(),
    lastUsedAt: timestamptz(),
    revokedAt: timestamptz(),
    revokedBy: text(),
    decommissionedAt: timestamptz(),
  },
  (t) => [
    index("scim_managed_credentials_connection_record_id_idx").on(t.connectionRecordId),
    uniqueIndex("scim_managed_credentials_credential_id_key").on(t.credentialId),
    uniqueIndex("scim_managed_credentials_active_slot_key_key").on(t.activeSlotKey),
  ],
);

export const scimManagedConnectionEvents = snakeCase.table(
  "scim_managed_connection_events",
  {
    id: uuid().primaryKey().defaultRandom(),
    connectionRecordId: uuid()
      .notNull()
      .references(() => scimManagedConnections.id, { onDelete: "cascade" }),
    eventKey: text().notNull(),
    sequence: integer().notNull(),
    type: text().notNull(),
    actorId: text().notNull(),
    credentialId: text(),
    createdAt: timestamptz().notNull(),
  },
  (t) => [
    index("scim_managed_connection_events_connection_record_id_idx").on(t.connectionRecordId),
    uniqueIndex("scim_managed_connection_events_event_key_key").on(t.eventKey),
  ],
);

export const scimConnectionBindings = snakeCase.table(
  "scim_connection_bindings",
  {
    id: uuid().primaryKey().defaultRandom(),
    connectionId: text().notNull(),
    connectionKey: text().notNull(),
    provisioningDomainId: text().notNull(),
    createdAt: timestamptz().notNull(),
    decommissionedAt: timestamptz(),
    decommissionStatus: text().notNull().default("active"),
    decommissionCursorUserId: text(),
    decommissionReconciledUserCount: integer().notNull().default(0),
    decommissionBatchCount: integer().notNull().default(0),
    decommissionRevision: integer().notNull().default(0),
    decommissionCompletedAt: timestamptz(),
    decommissionLeaseId: text(),
    decommissionLeaseExpiresAt: timestamptz(),
  },
  (t) => [
    index("scim_connection_bindings_connection_id_idx").on(t.connectionId),
    uniqueIndex("scim_connection_bindings_connection_key_key").on(t.connectionKey),
  ],
);

export const scimIdentityTombstones = snakeCase.table(
  "scim_identity_tombstones",
  {
    id: uuid().primaryKey().defaultRandom(),
    connectionId: text().notNull(),
    provisioningDomainId: text().notNull(),
    externalId: text().notNull(),
    externalIdKey: text().notNull(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    profile: text().notNull(),
    deletedAt: timestamptz().notNull(),
  },
  (t) => [
    index("scim_identity_tombstones_connection_id_idx").on(t.connectionId),
    index("scim_identity_tombstones_provisioning_domain_id_idx").on(t.provisioningDomainId),
    uniqueIndex("scim_identity_tombstones_external_id_key_key").on(t.externalIdKey),
    index("scim_identity_tombstones_user_id_idx").on(t.userId),
  ],
);

export const scimSubjects = snakeCase.table(
  "scim_subjects",
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    profileSourceId: text(),
    revision: integer().notNull(),
    createdAt: timestamptz().notNull(),
    updatedAt: timestamptz().notNull(),
  },
  (t) => [
    uniqueIndex("scim_subjects_user_id_key").on(t.userId),
    index("scim_subjects_profile_source_id_idx").on(t.profileSourceId),
  ],
);

export const scimUsers = snakeCase.table(
  "scim_users",
  {
    id: uuid().primaryKey().defaultRandom(),
    connectionId: text().notNull(),
    provisioningDomainId: text().notNull(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    connectionUserKey: text().notNull(),
    userName: text().notNull(),
    userNameKey: text().notNull(),
    primaryEmail: text().notNull(),
    workEmailValueIndex: text().notNull(),
    emailValueIndex: text().notNull(),
    displayName: text().notNull(),
    formattedName: text().notNull(),
    givenName: text(),
    familyName: text(),
    serializedEmails: text().notNull(),
    serializedAttributes: text(),
    externalId: text(),
    externalIdKey: text(),
    active: boolean().notNull(),
    orderKey: text().notNull(),
    createdAt: timestamptz().notNull(),
    updatedAt: timestamptz().notNull(),
  },
  (t) => [
    index("scim_users_connection_id_idx").on(t.connectionId),
    index("scim_users_provisioning_domain_id_idx").on(t.provisioningDomainId),
    index("scim_users_user_id_idx").on(t.userId),
    uniqueIndex("scim_users_connection_user_key_key").on(t.connectionUserKey),
    uniqueIndex("scim_users_user_name_key_key").on(t.userNameKey),
    uniqueIndex("scim_users_external_id_key_key").on(t.externalIdKey),
    uniqueIndex("scim_users_order_key_key").on(t.orderKey),
  ],
);

export const scimProjectionGrants = snakeCase.table(
  "scim_projection_grants",
  {
    id: uuid().primaryKey().defaultRandom(),
    connectionId: text().notNull(),
    provisioningDomainId: text().notNull(),
    scimUserId: uuid()
      .notNull()
      .references(() => scimUsers.id, { onDelete: "cascade" }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sourceKind: text().notNull(),
    sourceId: text().notNull(),
    sourceValue: text(),
    role: text().notNull(),
    grantKey: text().notNull(),
    createdAt: timestamptz().notNull(),
    updatedAt: timestamptz().notNull(),
  },
  (t) => [
    index("scim_projection_grants_connection_id_idx").on(t.connectionId),
    index("scim_projection_grants_provisioning_domain_id_idx").on(t.provisioningDomainId),
    index("scim_projection_grants_scim_user_id_idx").on(t.scimUserId),
    index("scim_projection_grants_user_id_idx").on(t.userId),
    uniqueIndex("scim_projection_grants_grant_key_key").on(t.grantKey),
  ],
);

export const scimGroups = snakeCase.table(
  "scim_groups",
  {
    id: uuid().primaryKey().defaultRandom(),
    connectionId: text().notNull(),
    provisioningDomainId: text().notNull(),
    revision: integer().notNull().default(0),
    displayName: text().notNull(),
    displayNameKey: text().notNull(),
    externalId: text(),
    externalIdKey: text(),
    orderKey: text().notNull(),
    createdAt: timestamptz().notNull(),
    updatedAt: timestamptz().notNull(),
  },
  (t) => [
    index("scim_groups_connection_id_idx").on(t.connectionId),
    index("scim_groups_provisioning_domain_id_idx").on(t.provisioningDomainId),
    uniqueIndex("scim_groups_display_name_key_key").on(t.displayNameKey),
    uniqueIndex("scim_groups_external_id_key_key").on(t.externalIdKey),
    uniqueIndex("scim_groups_order_key_key").on(t.orderKey),
  ],
);

export const scimGroupMembers = snakeCase.table(
  "scim_group_members",
  {
    id: uuid().primaryKey().defaultRandom(),
    connectionId: text().notNull(),
    groupId: uuid()
      .notNull()
      .references(() => scimGroups.id, { onDelete: "cascade" }),
    scimUserId: uuid()
      .notNull()
      .references(() => scimUsers.id, { onDelete: "cascade" }),
    membershipKey: text().notNull(),
    createdAt: timestamptz().notNull(),
  },
  (t) => [
    index("scim_group_members_connection_id_idx").on(t.connectionId),
    index("scim_group_members_group_id_idx").on(t.groupId),
    index("scim_group_members_scim_user_id_idx").on(t.scimUserId),
    uniqueIndex("scim_group_members_membership_key_key").on(t.membershipKey),
  ],
);
