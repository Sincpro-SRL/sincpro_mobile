import type { OfflineSession } from "@sincpro/mobile/offline";

import {
  CommandClose,
  CommandSell,
  CommandSetPrice,
  type Permission,
  ReadPrice,
  ReadSale,
} from "../domain";
import { registerDependencies } from "../infrastructure/dependencies";
import { createPosBoundedContext } from "../infrastructure/framework";
import { CloseRegister } from "./close.app_service";
import { GetPrice } from "./read_price.feature";
import { GetSale } from "./read_sale.feature";
import { Sell } from "./sell.feature";
import { SetPrice } from "./set_price.feature";

export function registerPos(session: OfflineSession<Permission>) {
  const posBoundedContext = createPosBoundedContext();
  registerDependencies(posBoundedContext, session);
  posBoundedContext.feature(CommandSetPrice)(SetPrice);
  posBoundedContext.feature(ReadPrice)(GetPrice);
  posBoundedContext.feature(CommandSell)(Sell);
  posBoundedContext.feature(ReadSale)(GetSale);
  posBoundedContext.appService(CommandClose)(CloseRegister);
  return posBoundedContext;
}
