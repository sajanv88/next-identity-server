Feature: A .NET app signs me in with nextidp
  apps/example-dotnet plays an ASP.NET Core app on nextidp for .NET: it signs people in through
  the auth server, reads the email from userinfo, keeps sessions in a store, and signs out of the
  auth server too when asked (RP-initiated logout).

  Scenario: Signing in to the .NET app
    Given the example .NET app is set up
    And I have an account
    When I open a page of the .NET app that needs me signed in
    And I sign in with my email and password
    And I allow it
    Then the .NET app shows who I am

  Scenario: Signing out of the .NET app and of the auth server
    Given the example .NET app is set up
    And I have signed in to the .NET app
    When I sign out of the .NET app and of the auth server
    Then I am back on the .NET app, signed out
    And I am signed out of the auth server
