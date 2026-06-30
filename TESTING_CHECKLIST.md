# Testing Checklist

This checklist verifies that all features are properly integrated with the Nomba Sandbox API and that internal ledgers accurately process the data.

## 1. Environment Setup
- [ ] Ensure `.env` is created based on `.env.example`.
- [ ] Set `NOMBA_BASE_URL="https://api.nomba.com/v1"` (or `https://api.sandbox.nomba.com/v1` if using a distinct sandbox URL).
- [ ] Set `NOMBA_CLIENT_ID`, `NOMBA_CLIENT_SECRET`, and `NOMBA_ACCOUNT_ID` with your sandbox credentials.
- [ ] Set `WEBHOOK_SECRET` matching your Nomba dashboard configuration.

## 2. Seed Data & Initialization
- [ ] Run the "Seed Sandbox" action (via the UI Settings tab) to generate dummy customers and invoices.
- [ ] Verify that demo Virtual Accounts ("acc_demo_dangote", "acc_demo_nestle") are created locally.

## 3. Virtual Account Provisioning
- [ ] Navigate to **Customers**.
- [ ] Create a new customer and provision a Virtual Account.
- [ ] Verify that the frontend displays the Nomba Bank Account Number generated via the sandbox.

## 4. Webhook Flow & Inbound Transfers
- [ ] Navigate to **Transactions**.
- [ ] Click "Simulate Webhook".
- [ ] Select a virtual account, enter an amount, and Dispatch.
- [ ] Verify that a transaction appears on the table.
- [ ] Verify that the reconciliation engine correctly applies this payment to pending invoices (check the **Reconciliation** tab).

## 5. Webhook Duplication & Idempotency
- [ ] Resend the exact same payload (same `transactionReference` or `eventId`).
- [ ] Verify that the system ignores it (WebhookLog records it but skips reconciliation).

## 6. Outbound Transfers & Value-Added Services
- [ ] Navigate to **Merchant Services**.
- [ ] Attempt a Bank Transfer. Ensure the ledger debit occurs and it's sent to Nomba.
- [ ] Attempt a Value-Added Service (Airtime, Data, Cable, Electricity, Betting).
- [ ] Verify that transactions over 500k enter the Pending Approvals queue.
- [ ] Approve a transaction and verify the outbound call to Nomba `vending/bills` endpoints.

## 7. Requery Logic
- [ ] On the **Transactions** page, click the "Requery" button next to any transaction.
- [ ] Verify it fetches the actual transaction status from the Nomba API.

## 8. Public REST API
- [ ] Navigate to **Developers**.
- [ ] Copy your API Key.
- [ ] Download the Postman Collection.
- [ ] Use Postman to call `GET /api/public/v1/virtual-accounts`.
- [ ] Use Postman to call `POST /api/public/v1/transfers` with idempotency headers.

## 9. API Docs
- [ ] Verify OpenAPI specification file (`openapi.json`) can be downloaded.
- [ ] Verify TypeScript SDK examples are correctly displaying in the UI.
