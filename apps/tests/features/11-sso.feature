@mode:serial
Feature: Signing in through a company's identity provider
  A company's people sign in through its own identity provider, over OpenID Connect or SAML,
  once an admin has added it and its email domain is verified. Keycloak plays two companies:
  Acme over OpenID Connect, Globex over SAML. Keycloak asks for signed SAML requests, so this
  server signs Globex's, and Keycloak checks them against the certificate in our metadata.

  Background:
    Given Keycloak plays the companies' identity providers

  Scenario: An admin adds a company's OpenID Connect provider
    Given I am signed in as an admin
    When I add Acme's OpenID Connect provider
    Then its page gives the redirect URI for Acme's identity provider
    When I check its domain's DNS record
    Then I am told the record isn't there yet
    And nobody can sign in with single sign-on as someone from Acme

  Scenario: Someone from the company signs in through it
    Given Acme's domain is verified
    When Ada signs in with single sign-on
    Then Ada is signed in, with her company email confirmed

  Scenario: An app's sign-in goes through the company's provider
    Given Acme's domain is verified
    When Ada signs in to the example app with single sign-on
    Then the example app has signed Ada in

  Scenario: An app that knows who is signing in sends them straight to their company
    Given Acme's domain is verified
    When the example app signs Ada in with her email as the login hint
    Then Ada goes straight to Acme's sign-in page, without this server's
    When Ada enters her company password
    Then the example app has signed Ada in

  Scenario: An admin adds a company's SAML provider from its metadata URL
    Given I am signed in as an admin
    When I add Globex's SAML provider from its metadata URL
    Then its page gives the ACS URL and the entity ID for Globex's identity provider
    Given Globex's identity provider checks our signed requests
    And Globex's domain is verified
    When Grace signs in with single sign-on
    Then Grace is signed in, with her company email confirmed

  Scenario: A company that requires single sign-on
    Given Acme's domain is verified
    And Pat from Acme has a password here
    And I am signed in as an admin
    When I require single sign-on of Acme
    Then Pat is refused when signing in with the password, and told to use single sign-on
    When Pat signs in with single sign-on
    Then Pat is signed in, with her company email confirmed

  Scenario: Turning a provider off signs out everyone who came through it
    Given Grace is signed in with single sign-on on her device
    And I am signed in as an admin
    When I turn off Globex's provider
    Then Grace's device is signed out
