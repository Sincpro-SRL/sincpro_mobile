# A register on two runtimes

One fixture drives both implementations. [The scenario](scenario.json) starts with coffee at BOB 15.00. Three receipts record cash, QR and card. The register closes with BOB 45.00 total and BOB 15.00 cash. Prices are stored in integer centavos and cross the bridge as decimal strings. Recording the payment method never authorizes an external payment.

The host selects one database owner. The TypeScript and Python examples use separate databases with the [same schema](infrastructure/schema.sql). Choose one implementation for a register. Never switch providers or retry a charge based on a lost response.

- In Mobile, apply the schema at bootstrap. Register the use cases with `registerPos(session)`. Commands carry the original owner. Set up the stored queue with the same operator session before sending owner-bound Commands. Bind checkout UI to that session.
- In Python, start the gateway with the host's approved company, register and user. The Python example assumes a trusted single operator. Close access before changing identity. Keep the example gateway private. A production host must authorize each call.
- Give each gesture a stable ID before dispatch. A retry using the same ID and values returns the original receipt. Changed values conflict. A later price update affects future sales. A close includes all open sales in the company and register, across authorized cashiers.

From the Mobile checkout, `make test` exercises the TypeScript bus and SQLite. `make build` also tests the compiled package. With the Python framework installed, `make test-python-contract PYTHON=/path/to/python` restarts Python between requests. `make test-python-embedded PYTHON=/path/to/python` runs checkout in one interpreter on a desktop worker. The latter needs a C compiler, Node headers alongside Node and a shared CPython library with headers. Neither desktop check builds an Android or iOS app.
