from decimal import Decimal

import pytest

from app.services.mwa import calculate_mwa_cost


def test_mwa_demo_example_10_at_10_plus_10_at_14_equals_12() -> None:
    result = calculate_mwa_cost(
        current_total_qty=10,
        current_unit_cost=Decimal("10.0000"),
        received_qty=10,
        received_unit_cost=Decimal("14.0000"),
    )
    assert result == Decimal("12.0000")


def test_mwa_resets_to_received_cost_when_current_qty_zero_or_negative() -> None:
    assert (
        calculate_mwa_cost(
            current_total_qty=0,
            current_unit_cost=Decimal("99.0000"),
            received_qty=5,
            received_unit_cost=Decimal("14.25"),
        )
        == Decimal("14.2500")
    )
    assert (
        calculate_mwa_cost(
            current_total_qty=-4,
            current_unit_cost=Decimal("10.0000"),
            received_qty=5,
            received_unit_cost=Decimal("15.5000"),
        )
        == Decimal("15.5000")
    )


def test_mwa_rounds_half_up_to_four_decimal_places() -> None:
    # (1 * 10 + 2 * 11) / 3 = 32 / 3 = 10.666666... -> 10.6667
    result = calculate_mwa_cost(
        current_total_qty=1,
        current_unit_cost=Decimal("10.0000"),
        received_qty=2,
        received_unit_cost=Decimal("11.0000"),
    )
    assert result == Decimal("10.6667")

    # Exact midpoint .00005 rounds up: (1 * 0 + 1 * 0.0001) / 2 = 0.00005 -> 0.0001
    midpoint = calculate_mwa_cost(
        current_total_qty=1,
        current_unit_cost=Decimal("0.0000"),
        received_qty=1,
        received_unit_cost=Decimal("0.0001"),
    )
    assert midpoint == Decimal("0.0001")


def test_mwa_allows_zero_unit_cost_receipt() -> None:
    result = calculate_mwa_cost(
        current_total_qty=10,
        current_unit_cost=Decimal("10.0000"),
        received_qty=10,
        received_unit_cost=Decimal("0"),
    )
    assert result == Decimal("5.0000")


def test_mwa_rejects_invalid_inputs() -> None:
    with pytest.raises(ValueError):
        calculate_mwa_cost(
            current_total_qty=5,
            current_unit_cost=Decimal("10.0000"),
            received_qty=0,
            received_unit_cost=Decimal("10.0000"),
        )
    with pytest.raises(ValueError):
        calculate_mwa_cost(
            current_total_qty=5,
            current_unit_cost=Decimal("10.0000"),
            received_qty=5,
            received_unit_cost=Decimal("-0.01"),
        )
