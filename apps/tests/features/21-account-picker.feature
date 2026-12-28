Feature: Several accounts in a browser
  With the account picker on, someone keeps two accounts signed in in one browser. An app's
  sign-in then asks which one to continue with, the top bar switches between them, and signing
  out signs out of both.

  Background:
    Given the account picker is on
    And I am signed in with two accounts in this browser

  Scenario: An app's sign-in asks which account to continue with
    When I sign in to the example app with OIDC again
    Then I am asked which account to continue with, and both are listed
    When I continue as my first account
    And I allow it
    Then the example app has signed me in with a verified ID token

  Scenario: Removing an account from the browser
    When I sign in to the example app with OIDC again
    And I remove my other account from this browser
    And I allow it
    Then the example app has signed me in with a verified ID token

  Scenario: Switching in the top bar, then signing out of both
    When I switch to my first account in the top bar
    Then I am signed in to the security page
    When I sign out of all accounts
    Then neither account is signed in here
