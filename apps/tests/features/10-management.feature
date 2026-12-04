Feature: Services ask, admins decide
  A product built on the auth server manages accounts from its own screens, through the
  management API and with its own token. Nothing it asks for happens until an admin approves
  it on the requests screen; the service checks back to see how its request went.

  Scenario: An admin approves a service's request to disable someone
    Given the management API is set up
    And I am signed in as an admin
    And there is someone with an account
    When a service asks to disable their account
    Then they can sign in
    And their admin page says a service's request is waiting
    When I approve the service's request
    Then they are told by email that their account is disabled
    And they are told their account is disabled when they sign in
    And the service is told its request was approved

  Scenario: An admin denies a service's request, and nothing happens
    Given the management API is set up
    And I am signed in as an admin
    And someone is signed in on their device
    When a service asks to sign them out everywhere
    And I deny the service's request, noting why
    Then their device is still signed in
    And the service is told its request was denied, with my note

  Scenario: A service can't lift a disable an admin made
    Given the management API is set up
    And I am signed in as an admin
    And there is someone with an account
    When I disable their account
    Then the service is refused when it asks to enable their account
