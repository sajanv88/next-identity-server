Feature: Admins see who has access to an app, and what happened
  The activity log keeps sign-ins, consent, and the tokens apps were given or refused. Admins
  see it on /admin/activity, on a person's page and on an app's page, and can take an app's
  access to someone's account away. The example app plays the app's part.

  Scenario: An admin sees who signed in to an app, and what happened
    Given someone has signed in to the example app and allowed it
    And I am signed in as an admin
    When I open their page
    Then the example app is among the apps with access to their account
    And their recent activity shows, newest first:
      | Token issued   |
      | Allowed an app |
      | Signed in      |
    When I open the example app's page from their recent activity
    Then they are among the people with access to it
    When I look for their activity on the activity page
    Then the activity shows, newest first:
      | Token issued   |
      | Allowed an app |
      | Signed in      |
    When I export what the activity page shows
    Then a spreadsheet is downloaded

  Scenario: Removing someone's access makes the app ask them again
    Given someone has signed in to the example app and allowed it
    And I am signed in as an admin
    When I open their page
    And I remove the example app's access to their account
    Then they are told by email that an app's access to their account was removed
    And their recent activity shows, newest first:
      | Access removed |
    When they sign in to the example app again
    Then the example app asks them to allow it again

  Scenario: A token refused for an API shows up as refused
    Given I am signed in as an admin
    And the server offers an API with a scope
    When I create a service for that API
    And I take the API away from the service
    Then the service gets no token for the API
    And the activity page shows the service was refused a token with "invalid_target"

  Scenario: A failed sign-in is kept with the account it was for
    Given there is someone with an account
    And I am signed in as an admin
    When they sign in with a wrong password
    And I open their page
    Then their recent activity shows, newest first:
      | Sign-in failed |
    And the failed sign-in was refused with "INVALID_EMAIL_OR_PASSWORD"

  Scenario: Only admins see the activity
    Given I am signed in
    When I open the activity page
    Then I am told the page can't be found
