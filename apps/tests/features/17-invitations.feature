Feature: Apps invite people to sign up
  An app that invites someone sends them to sign in with prompt=create and their email as the
  login hint. They land on the sign-up page with the email filled in, and once they've
  confirmed it the app has them signed in.

  Scenario: Someone signs up from an app's invitation
    Given I am a new visitor
    When the example app invites me to sign up
    Then I am on the sign-up page with my email filled in
    When I sign up there with my name and a password
    Then I receive an email asking me to confirm my address
    When I open the confirmation link
    And I allow it
    Then the example app has signed me in with a verified ID token
