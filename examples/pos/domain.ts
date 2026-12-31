import { Command } from "@sincpro/client-framework";
import type { Operator } from "@sincpro/mobile/offline";

export enum Payment {
  CASH = "cash",
  QR = "qr",
  CARD = "card",
}
export enum Permission {
  CATALOG = "catalog",
  SELL = "sell",
  CLOSE = "close",
  READ = "read",
}
export const currency = "BOB";
export const scale = 2;
export interface Price {
  sku: string;
  units: string;
}
export interface Sale extends Price {
  id: string;
  payment: Payment;
  number: number;
}
export interface Closing {
  id: string;
  total: string;
  cash: string;
  count: number;
}

export class CommandSetPrice extends Command<void> {
  constructor(
    readonly owner: Operator,
    readonly sku: string,
    readonly amount: string,
  ) {
    super();
  }
}
export class ReadPrice extends Command<Price> {
  constructor(
    readonly owner: Operator,
    readonly sku: string,
  ) {
    super();
  }
}
export class CommandSell extends Command<Sale> {
  static readonly requiresOperator = true;
  constructor(
    readonly owner: Operator,
    readonly id: string,
    readonly sku: string,
    readonly payment: Payment,
  ) {
    super();
  }
}
export class ReadSale extends Command<Sale> {
  constructor(
    readonly owner: Operator,
    readonly id: string,
  ) {
    super();
  }
}
export class CommandClose extends Command<Closing> {
  static readonly requiresOperator = true;
  constructor(
    readonly owner: Operator,
    readonly id: string,
  ) {
    super();
  }
}
