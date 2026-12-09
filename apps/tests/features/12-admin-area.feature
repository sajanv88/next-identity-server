Feature: The admin area
  Admins have one place for every admin screen: an overview with a card for each part, and a
  sidebar to all of them. Trusted origins is one of them: the deployment's origins are shown
  locked, and admins add and remove their own.

  Scenario: The overview leads to every part of the admin area
    Given I am signed in as an admin
    When I open the admin area
    Then I see a card for each part:
      | Users            |
      | OIDC clients     |
      | Trusted origins  |
      | Single sign-on   |
    When I open "Trusted origins" in the admin sidebar
    Then I am on the trusted origins screen

  Scenario: An admin adds a trusted origin, then removes it
    Given I am signed in as an admin
    When I add a trusted origin
    Then the origin is listed as one an admin added
    And the deployment's origins can't be removed
    When I remove the origin
    Then the origin is no longer trusted

  Scenario: A wildcard origin is refused
    Given I am signed in as an admin
    When I try to add the origin "https://*.example.com"
    Then I am told to enter an origin

  Scenario: Someone who isn't an admin can't open the admin area
    Given I am signed in
    When I open the admin area
    Then I am told the page can't be found
