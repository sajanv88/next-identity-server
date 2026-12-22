Feature: Passkeys
  People add a passkey on their security page, after their password, and then sign in with it
  instead of a password and a code, here and in an app's sign-in. Removing it, or an admin's
  reset of their two-factor, stops it signing them in.

  Background:
    Given passkeys are on

  Scenario: Adding a passkey, then signing in with it
    Given I am signed in on a device that can hold a passkey
    When I add a passkey on my security page
    Then my passkey is listed on my security page
    And I am told by email that a passkey was added
    When I sign out and sign in with my passkey
    Then I am signed in to the security page

  Scenario: The browser offers my passkey in the email field
    Given I am signed in on a device that offers its passkeys in the email field
    And I have added a passkey
    When I sign out and pick my passkey from the email field
    Then I am signed in to the security page

  Scenario: Signing in to an app with a passkey
    Given I am signed in on a device that can hold a passkey
    And I have added a passkey
    When I sign out
    And I sign in to the example app with OIDC
    And I sign in with my passkey
    And I allow it
    Then the example app has signed me in with a verified ID token

  Scenario: A removed passkey no longer signs in
    Given I am signed in on a device that can hold a passkey
    And I have added a passkey
    When I remove my passkey
    And I sign out and sign in with my passkey
    Then I am told this passkey isn't registered here

  Scenario: An admin's reset of two-factor removes someone's passkeys
    Given someone has added a passkey on their device
    And I am signed in as an admin
    When I reset their two-factor authentication
    Then they are told by email that their passkeys were removed
    And their device is signed out
    And their passkey no longer signs them in
