Feature: A Python app signs me in with nextidp
  apps/example-py plays a FastAPI app on nextidp for Python: it signs people in through the
  auth server, reads the email from userinfo, keeps sessions in a store, and signs out of the
  auth server too when asked (RP-initiated logout).

  Scenario: Signing in to the Python app
    Given the example Python app is set up
    And I have an account
    When I open a page of the Python app that needs me signed in
    And I sign in with my email and password
    And I allow it
    Then the Python app shows who I am

  Scenario: Signing out of the Python app and of the auth server
    Given the example Python app is set up
    And I have signed in to the Python app
    When I sign out of the Python app and of the auth server
    Then I am back on the Python app, signed out
    And I am signed out of the auth server
