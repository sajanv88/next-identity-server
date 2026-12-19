@mode:serial
Feature: Organizations a platform manages
  A product built on the auth server, the platform, keeps its customers' companies here as
  organizations, through the organization API. An organization's own admin sets up its company
  sign-in from a setup link, and apps send its people there with the organization's id. Keycloak
  plays Initech's identity provider.

  Background:
    Given the organization API is set up

  Scenario: An admin makes a service the platform, and it creates an organization
    Given I am signed in as an admin
    When I choose the operator console as the platform
    And the platform creates Initech, at its domain
    Then the platform reads Initech back, its domain waiting for a DNS record

  Scenario: An organization's admin sets up its company sign-in from a setup link
    Given Keycloak plays the companies' identity providers
    When the platform gives Initech's admin a setup link, which they open and start
    Then they are asked to prove Initech's domain with a DNS record
    Given Initech's domain is proven
    When they add Initech's OpenID Connect provider
    And they test signing in through it as Ian
    Then they are told the test sign-in worked
    When they turn it on
    Then Initech's identity provider is on

  Scenario: An app sends someone to their organization's sign-in
    Given Keycloak plays the companies' identity providers
    When the example app signs someone in for Initech
    Then the sign-in page is for Initech, and offers to sign in with it
    When Ian signs in with Initech
    Then the example app has signed Ian in through Initech

  Scenario: An organization that requires two-factor
    Given the platform creates Hooli, at its domain
    And Hooli's domain is proven
    And Gavin from Hooli has signed up with a password
    When the platform requires two-factor of Hooli
    Then Gavin signs in with a password and must set up two-factor first
