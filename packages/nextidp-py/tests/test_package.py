from importlib.metadata import version
from importlib.resources import files

import nextidp


def test_version_matches_the_installed_distribution() -> None:
    assert nextidp.__version__ == version("nextidp")


def test_ships_type_information() -> None:
    assert files("nextidp").joinpath("py.typed").is_file()
