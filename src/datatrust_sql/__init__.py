"""Check a metric against reviewed examples in isolated DuckDB databases."""

from .runner import check, exit_code

__all__ = ["check", "exit_code"]
