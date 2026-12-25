@mode:serial
Feature: Organizations connect their directories
  A company's identity provider (Okta, Entra ID) keeps its people's accounts in step over SCIM:
  it creates them before their first sign-in, turns them off when someone leaves, and pushes its
  groups, which the platform reads to give roles. The steps play the identity provider with
  SCIM's own requests, as Okta sends them.

  Background:
    Given the organization API is set up
    And directory sync is on
    And I am signed in as an admin
    And I choose the operator console as the platform

  Scenario: An organization's admin makes a directory token from a setup link
    Given the platform creates Umbrella, at its domain
    And Umbrella's domain is proven
    When the platform gives Umbrella's admin a setup link, which they open and start
    And they make Umbrella's directory token
    Then they are shown the SCIM base URL and the token, once
    And the token reaches Umbrella's directory

  Scenario: The directory turns someone's account off and on again
    Given Umbrella's directory has a token
    When the directory creates Alice at Umbrella's domain
    And Alice sets a password from a reset email and signs in on her device
    And the directory turns Alice off
    Then Alice's device is signed out, and her sign-in is refused
    When the directory turns Alice back on
    Then Alice can sign in again

  Scenario: The platform reads a group the directory pushed
    Given Umbrella's directory has a token
    And the directory creates Alice at Umbrella's domain
    When the directory pushes an Engineering group with Alice in it
    Then the platform reads Engineering among Umbrella's groups, with Alice as a member
