"""Checks the shape of the path EvasionMouse takes, not only that it arrives."""

import math
import random
import statistics
from unittest.mock import AsyncMock, patch

import pytest

from app.services.browser.actions import EvasionMouse

START = (100.0, 500.0)
TARGET = (900.0, 200.0)
DISTANCE = math.dist(START, TARGET)


async def _record_path(
    start: tuple[float, float] = START, target: tuple[float, float] = TARGET
) -> list[tuple[float, float]]:
    page = AsyncMock()
    page.viewport_size = {"width": 1280, "height": 800}
    mouse = EvasionMouse(page)
    mouse.x, mouse.y = start
    with patch("app.services.browser.actions.asyncio.sleep", AsyncMock()):
        await mouse._move_mouse_internal(*target, steps=60)
    return [call.args for call in page.mouse.move.await_args_list]


def _bend(path: list[tuple[float, float]]) -> float:
    """Furthest distance from the straight line, as a share of its length."""
    dx, dy = TARGET[0] - START[0], TARGET[1] - START[1]
    return max(
        abs(dx * (y - START[1]) - dy * (x - START[0])) / DISTANCE**2 for x, y in path
    )


def _detour(path: list[tuple[float, float]]) -> float:
    """Length of the path compared with the straight line."""
    points = [START, *path]
    return sum(map(math.dist, points, points[1:])) / DISTANCE


@pytest.fixture
async def paths() -> list[list[tuple[float, float]]]:
    state = random.getstate()
    random.seed(54)
    try:
        return [await _record_path() for _ in range(300)]
    finally:
        random.setstate(state)


@pytest.mark.anyio
async def test_path_visibly_bends(paths: list[list[tuple[float, float]]]) -> None:
    bends = [_bend(path) for path in paths]

    assert statistics.median(bends) > 0.04
    assert max(bends) < 0.2


@pytest.mark.anyio
async def test_path_never_goes_in_circles(
    paths: list[list[tuple[float, float]]],
) -> None:
    assert max(_detour(path) for path in paths) < 1.25


@pytest.mark.anyio
async def test_path_ends_on_the_target(
    paths: list[list[tuple[float, float]]],
) -> None:
    assert {path[-1] for path in paths} == {TARGET}


@pytest.mark.anyio
@pytest.mark.parametrize(
    ("start", "target"),
    [((100, 5), (1200, 5)), ((640, 400), (1275, 5)), ((5, 795), (1275, 795))],
)
async def test_path_stays_inside_the_window(
    start: tuple[float, float], target: tuple[float, float]
) -> None:
    for _ in range(100):
        for x, y in await _record_path(start, target):
            # The path itself stays inside. Hand jitter adds up to 0.4 px.
            assert -0.4 <= x <= 1280.4
            assert -0.4 <= y <= 800.4
