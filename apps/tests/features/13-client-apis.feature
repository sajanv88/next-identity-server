Feature: APIs for OIDC clients
  Admins choose which APIs a client may ask tokens for, and which API scopes. A service calls
  them as itself with client credentials: it gets tokens for the APIs it's given, and none for
  one taken away.

  Scenario: An admin makes a service for an API, then takes the API away
    Given I am signed in as an admin
    And the server offers an API with a scope
    When I create a service for that API
    Then the service is listed with the API
    And the service gets a token for the API
    When I take the API away from the service
    Then the service gets no token for the API
