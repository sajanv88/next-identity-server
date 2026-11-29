Feature: MCP clients call tools that call APIs for me
  An MCP client (an agent such as Cursor) finds the auth server from the MCP server itself,
  registers itself, and signs me in. The MCP server's tool then calls another API for me: it
  trades my token for one meant for that API (token exchange), instead of passing mine on.
  apps/example-mcp plays the MCP server, with an orders API beside it.

  Scenario: An MCP client signs me in, and its tool lists my orders
    Given the example MCP server is set up
    And I have an account
    When an MCP client calls the MCP server without a token
    Then it is told where to sign in
    When it registers itself, and I sign in and allow it
    And it calls the list_orders tool
    Then the tool answers with my orders, fetched for me by the MCP server
    And the token I gave the MCP client is refused by the orders API
