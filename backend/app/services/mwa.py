from decimal import ROUND_HALF_UP, Decimal

COST_QUANTUM = Decimal("0.0001")


def quantize_cost(value: Decimal) -> Decimal:
    return value.quantize(COST_QUANTUM, rounding=ROUND_HALF_UP)


def calculate_mwa_cost(
    *,
    current_total_qty: int,
    current_unit_cost: Decimal,
    received_qty: int,
    received_unit_cost: Decimal,
) -> Decimal:
    """Compute Moving Weighted Average unit cost rounded HALF_UP to 4 decimal places."""
    if received_qty <= 0:
        raise ValueError("received_qty must be greater than zero.")
    if received_unit_cost < Decimal("0"):
        raise ValueError("received_unit_cost must be non-negative.")

    q_curr = max(0, current_total_qty)
    c_in = quantize_cost(received_unit_cost)
    if q_curr <= 0:
        return c_in

    total_value = (Decimal(q_curr) * current_unit_cost) + (Decimal(received_qty) * c_in)
    total_qty = Decimal(q_curr + received_qty)
    return quantize_cost(total_value / total_qty)
