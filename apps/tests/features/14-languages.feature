@mode:serial
Feature: Languages
  The sign-in pages, My profile and the emails come in the languages an admin turns on. An app
  can ask for one with ui_locales, and anyone can choose one in the language menu.

  Scenario: An admin turns on Dutch and Tamil, and people see sign-in in their language
    Given I am signed in as an admin
    When I turn on Dutch and Tamil on the Languages screen
    Then a visitor whose app asks for Dutch sees the sign-in page in Dutch
    And signing in to the example app in Dutch shows the sign-in page in Dutch
    When they choose Tamil in the language menu
    Then they see the sign-in page in Tamil
    When I turn every language but English off
    Then a visitor whose app asks for Dutch sees the sign-in page in English
