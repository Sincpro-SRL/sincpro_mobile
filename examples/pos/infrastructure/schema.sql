CREATE TABLE IF NOT EXISTS pos_catalog (
  company TEXT NOT NULL, sku TEXT NOT NULL, units INTEGER NOT NULL CHECK(typeof(units)='integer' AND units>0),
  PRIMARY KEY(company,sku)
);
CREATE TABLE IF NOT EXISTS pos_closing (
  scope TEXT NOT NULL, id TEXT NOT NULL, cashier TEXT NOT NULL, total INTEGER NOT NULL, cash INTEGER NOT NULL,
  count INTEGER NOT NULL CHECK(count>0), PRIMARY KEY(scope,id)
);
CREATE TABLE IF NOT EXISTS pos_sale (
  scope TEXT NOT NULL, id TEXT NOT NULL, cashier TEXT NOT NULL, number INTEGER NOT NULL,
  sku TEXT NOT NULL, units INTEGER NOT NULL CHECK(typeof(units)='integer' AND units>0),
  payment TEXT NOT NULL CHECK(payment IN ('cash','qr','card')), closing TEXT,
  PRIMARY KEY(scope,id), UNIQUE(scope,number), FOREIGN KEY(scope,closing) REFERENCES pos_closing(scope,id)
);
CREATE INDEX IF NOT EXISTS pos_open_sales ON pos_sale(scope,closing);
