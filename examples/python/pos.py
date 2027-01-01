"""Offline register example. The host supplies an authorized operator and database path."""

import json
import sqlite3
from contextlib import contextmanager
from decimal import Decimal, InvalidOperation
from enum import StrEnum
from pathlib import Path

from sincpro_framework import ApplicationService, BoundedContext, DataTransferObject, Feature
from sincpro_framework.ddd.exceptions import AggregateNotFound
from sincpro_framework.entrypoints import RpcGateway
from sincpro_framework.entrypoints.entrypoint.decorators import rpc
from sincpro_framework.exceptions import ClientError, FailureKind


class Payment(StrEnum):
    CASH = "cash"
    QR = "qr"
    CARD = "card"


class RegisterConflict(ClientError):
    failure_kind = FailureKind.CONFLICT


class CommandSetPrice(DataTransferObject):
    sku: str
    amount: str


class QueryPrice(DataTransferObject):
    sku: str


class Price(DataTransferObject):
    sku: str
    units: str


class CommandSell(DataTransferObject):
    id: str
    sku: str
    payment: Payment


class QuerySale(DataTransferObject):
    id: str


class Sale(DataTransferObject):
    id: str
    sku: str
    units: str
    payment: Payment
    number: int


class CommandClose(DataTransferObject):
    id: str


class Closing(DataTransferObject):
    id: str
    total: str
    cash: str
    count: int


def required(value: str) -> str:
    if not value.strip():
        raise ClientError("Missing identifier")
    return value


def price_units(amount: str) -> int:
    try:
        value = Decimal(amount)
    except InvalidOperation:
        raise ClientError("Invalid price") from None
    if not value.is_finite() or value <= 0 or value > Decimal("92233720368547758.07"):
        raise ClientError("Invalid price")
    units = int(value * 100)
    if Decimal(units) / 100 != value:
        raise ClientError("Round the amount before storage")
    return units


@contextmanager
def transaction(path: Path):
    db = sqlite3.connect(path, isolation_level=None)
    try:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        with db:
            db.execute("BEGIN IMMEDIATE")
            yield db
    finally:
        db.close()


def register(path: Path, company: str, register_id: str, user: str) -> RpcGateway:
    required(company)
    required(register_id)
    required(user)
    scope = json.dumps([company, register_id], separators=(",", ":"), ensure_ascii=False)
    schema = Path(__file__).resolve().parents[1] / "pos" / "infrastructure" / "schema.sql"
    db = sqlite3.connect(path)
    try:
        db.executescript("BEGIN;\n" + schema.read_text(encoding="utf-8") + "\nCOMMIT;")
    finally:
        db.close()

    pos = BoundedContext("pos", log_after_execution=False)

    def product(db: sqlite3.Connection, sku: str) -> int:
        found = db.execute(
            "SELECT units FROM pos_catalog WHERE company=? AND sku=?", (company, required(sku))
        ).fetchone()
        if not found:
            raise AggregateNotFound("Unknown product")
        return found["units"]

    @pos.feature(CommandSetPrice)
    @rpc()
    class SetPrice(Feature):
        def execute(self, dto: CommandSetPrice) -> None:
            with transaction(path) as db:
                db.execute(
                    "INSERT INTO pos_catalog(company,sku,units) VALUES(?,?,?) "
                    "ON CONFLICT(company,sku) DO UPDATE SET units=excluded.units",
                    (company, required(dto.sku), price_units(dto.amount)),
                )

    @pos.feature(QueryPrice)
    @rpc()
    class ReadPrice(Feature):
        def execute(self, dto: QueryPrice) -> Price:
            with transaction(path) as db:
                return Price(sku=dto.sku, units=str(product(db, dto.sku)))

    @pos.feature(CommandSell)
    @rpc()
    class Sell(Feature):
        def execute(self, dto: CommandSell) -> Sale:
            key = required(dto.id)
            with transaction(path) as db:
                previous = db.execute(
                    "SELECT * FROM pos_sale WHERE scope=? AND id=?", (scope, key)
                ).fetchone()
                if previous:
                    if (previous["cashier"], previous["sku"], previous["payment"]) != (
                        user, dto.sku, dto.payment
                    ):
                        raise RegisterConflict("Receipt identity already used")
                    number, units = previous["number"], previous["units"]
                else:
                    units = product(db, dto.sku)
                    number = db.execute(
                        "SELECT COALESCE(MAX(number),0)+1 FROM pos_sale WHERE scope=?", (scope,)
                    ).fetchone()[0]
                    db.execute(
                        "INSERT INTO pos_sale(scope,id,cashier,number,sku,units,payment) "
                        "VALUES(?,?,?,?,?,?,?)",
                        (scope, key, user, number, dto.sku, units, dto.payment),
                    )
                return Sale(id=key, sku=dto.sku, payment=dto.payment, units=str(units), number=number)

    @pos.feature(QuerySale)
    @rpc()
    class ReadSale(Feature):
        def execute(self, dto: QuerySale) -> Sale:
            with transaction(path) as db:
                row = db.execute(
                    "SELECT id,sku,number,payment,CAST(units AS TEXT) units FROM pos_sale "
                    "WHERE scope=? AND id=?", (scope, required(dto.id))
                ).fetchone()
                if row is None:
                    raise AggregateNotFound("Unknown sale")
                return Sale(**dict(row))

    @pos.app_service(CommandClose)
    @rpc()
    class CloseRegister(ApplicationService):
        def execute(self, dto: CommandClose) -> Closing:
            key = required(dto.id)
            with transaction(path) as db:
                row = db.execute(
                    "SELECT * FROM pos_closing WHERE scope=? AND id=?", (scope, key)
                ).fetchone()
                if row:
                    if row["cashier"] != user:
                        raise RegisterConflict("Closing identity already used")
                    total, cash, count = row["total"], row["cash"], row["count"]
                else:
                    total, cash, count = db.execute(
                        "SELECT SUM(units),SUM(CASE WHEN payment=? THEN units ELSE 0 END),COUNT(*) "
                        "FROM pos_sale WHERE scope=? AND closing IS NULL", (Payment.CASH, scope)
                    ).fetchone()
                    if not count:
                        raise ClientError("No open sales")
                    db.execute(
                        "INSERT INTO pos_closing(scope,id,cashier,total,cash,count) VALUES(?,?,?,?,?,?)",
                        (scope, key, user, total, cash, count),
                    )
                    changed = db.execute(
                        "UPDATE pos_sale SET closing=? WHERE scope=? AND closing IS NULL", (key, scope)
                    ).rowcount
                    if changed != count:
                        raise RegisterConflict("Sales changed while closing")
                return Closing(id=key, total=str(total), cash=str(cash), count=count)

    return RpcGateway([pos])
