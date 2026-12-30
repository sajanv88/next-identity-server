@mode:serial
Feature: Webhooks tell a service what happened
  An admin turns webhooks on and adds one for a service, choosing its events. The server sends
  each event as a Security Event Token signed with its own keys, and the service checks it
  against the server's JWKS. The example MCP server plays the service, through nextidp.

  Scenario: A service gets the events it asked for
    Given the example MCP server is set up
    And I am signed in as an admin
    And webhooks are on
    When I add a webhook for the example MCP server for new accounts and removed access
    Then the webhook is listed for the example MCP server
    Given someone has signed in to the example app and allowed it
    When I open their page
    And I remove the example app's access to their account
    And I open the webhook's page
    Then its deliveries show, delivered:
      | access.removed |
      | user.created   |
    When I delete the webhook
    Then no webhook is listed
    When I turn webhooks off
    Then I am told webhooks are off

  Scenario: A service refuses a webhook meant for another service
    Given the example MCP server is set up
    And the management API is set up
    And I am signed in as an admin
    When I add a webhook for the operator console at the example MCP server's address
    Then I am told the address answered 400, and the webhook wasn't saved
